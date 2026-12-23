import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { chromium } from "playwright-core";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { redactSecretsFromText } from "@/lib/ops/logging";

export interface BrowserJourneyStep {
  label: string;
  action: "goto" | "fill" | "click" | "select" | "assert_text" | "assert_blocked_fetch";
  selector?: string;
  value?: string;
  expectedText?: string;
  url?: string;
}

export interface BrowserVerificationRecord {
  id: string;
  jobId: string;
  previewId: string | null;
  projectId: string;
  employeeId: string;
  testedCommit: string;
  journeyName: string;
  targetUrl: string;
  status: "passed" | "failed" | "blocked";
  steps: Array<{ label: string; ok: boolean; detail: string }>;
  blockedRequests: Array<{ url: string; reason: string; resourceType: string }>;
  screenshots: Array<{
    id: string;
    label: string;
    testedCommit: string;
    filename: string;
  }>;
  consoleErrors: string[];
  evidenceValid: boolean;
  errorMessage: string | null;
  createdAt: string;
}

const BLOCKED_PORTAL_PREFIXES = [
  "/api/admin",
  "/api/auth",
  "/api/prompts",
  "/api/models",
  "/api/approvals",
  "/api/employees",
  "/api/documents",
  "/api/projects",
];

export function resolveLocalBrowserExecutable(): string | null {
  const candidates = [
    process.env.SANCTIVA_BROWSER_EXECUTABLE?.trim(),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter((c): c is string => Boolean(c));

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

export function isApprovedBrowserDestination(
  rawRequestUrl: string,
  approvedOrigin: string,
  approvedPathPrefix = "/"
): { allowed: true } | { allowed: false; reason: string } {
  if (rawRequestUrl.startsWith("data:") || rawRequestUrl.startsWith("blob:")) {
    return { allowed: true };
  }
  let reqUrl: URL;
  let baseUrl: URL;
  try {
    reqUrl = new URL(rawRequestUrl);
    baseUrl = new URL(approvedOrigin);
  } catch {
    return { allowed: false, reason: "Malformed browser request URL." };
  }

  if (reqUrl.protocol !== "http:" && reqUrl.protocol !== "https:") {
    return {
      allowed: false,
      reason: `Blocked unsupported scheme "${reqUrl.protocol}".`,
    };
  }

  const host = reqUrl.hostname.toLowerCase();
  if (
    host === "169.254.169.254" ||
    host.startsWith("169.254.") ||
    host === "metadata.google.internal"
  ) {
    return {
      allowed: false,
      reason: `Blocked cloud metadata endpoint "${host}".`,
    };
  }

  if (["5432", "6333", "8080", "8081", "2375", "2376"].includes(reqUrl.port)) {
    return {
      allowed: false,
      reason: `Blocked internal Sanctiva infrastructure port ${reqUrl.port}.`,
    };
  }

  if (reqUrl.origin !== baseUrl.origin) {
    return {
      allowed: false,
      reason: `Blocked cross-origin destination "${reqUrl.origin}" (approved preview origin is "${baseUrl.origin}").`,
    };
  }

  for (const prefix of BLOCKED_PORTAL_PREFIXES) {
    if (reqUrl.pathname === prefix || reqUrl.pathname.startsWith(`${prefix}/`)) {
      return {
        allowed: false,
        reason: `Blocked internal Sanctiva administration/control endpoint "${reqUrl.pathname}".`,
      };
    }
  }

  if (
    approvedPathPrefix !== "/" &&
    !reqUrl.pathname.startsWith(approvedPathPrefix) &&
    !reqUrl.pathname.startsWith("/_next/")
  ) {
    return {
      allowed: false,
      reason: `Blocked request outside approved preview path "${approvedPathPrefix}".`,
    };
  }

  return { allowed: true };
}

export function getBrowserArtifactsDir(jobId: string): string {
  const safeJobId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.resolve(process.cwd(), "data", "browser-artifacts", safeJobId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function runIsolatedBrowserVerification(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  previewId?: string | null;
  projectId: string;
  testedCommit: string;
  targetUrl: string;
  approvedPathPrefix?: string;
  journeyName: string;
  steps?: BrowserJourneyStep[];
  extraHeaders?: Record<string, string>;
}): Promise<BrowserVerificationRecord> {
  await ensureDatabaseSchema();
  const executablePath = resolveLocalBrowserExecutable();
  const verificationId = `brv_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const artifactsDir = getBrowserArtifactsDir(input.jobId);
  const blockedRequests: Array<{ url: string; reason: string; resourceType: string }> = [];
  const stepLogs: Array<{ label: string; ok: boolean; detail: string }> = [];
  const screenshots: BrowserVerificationRecord["screenshots"] = [];
  const consoleErrors: string[] = [];

  if (!executablePath) {
    const rec: BrowserVerificationRecord = {
      id: verificationId,
      jobId: input.jobId,
      previewId: input.previewId ?? null,
      projectId: input.projectId,
      employeeId: input.actor.id,
      testedCommit: input.testedCommit,
      journeyName: input.journeyName,
      targetUrl: input.targetUrl,
      status: "blocked",
      steps: [],
      blockedRequests: [],
      screenshots: [],
      consoleErrors: [],
      evidenceValid: false,
      errorMessage:
        "No local Chrome/Edge binary found for isolated headless browser verification.",
      createdAt: new Date().toISOString(),
    };
    await persistVerificationRecord(rec);
    return rec;
  }

  let targetParsed: URL;
  try {
    targetParsed = new URL(input.targetUrl);
  } catch {
    throw new Error(`Invalid preview verification target URL: ${input.targetUrl}`);
  }

  const approvedOrigin = targetParsed.origin;
  const approvedPathPrefix = input.approvedPathPrefix ?? "/";
  const tmpProfileDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `sanctiva-browser-${verificationId}-`)
  );

  let status: "passed" | "failed" | "blocked" = "passed";
  let errorMessage: string | null = null;

  try {
    const context = await chromium.launchPersistentContext(tmpProfileDir, {
      executablePath,
      headless: true,
      viewport: { width: 1280, height: 800 },
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
      extraHTTPHeaders: input.extraHeaders,
      args: [
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-translate",
        "--disable-gpu",
      ],
    });

    try {
      await context.route("**/*", async (route) => {
        const req = route.request();
        const check = isApprovedBrowserDestination(
          req.url(),
          approvedOrigin,
          approvedPathPrefix
        );
        if (!check.allowed) {
          blockedRequests.push({
            url: redactSecretsFromText(req.url(), 220),
            reason: check.reason,
            resourceType: req.resourceType(),
          });
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });

      const page = context.pages()[0] ?? (await context.newPage());
      page.on("pageerror", (err) => {
        consoleErrors.push(redactSecretsFromText(err.message, 250));
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          // Ignore intentional blocked-fetch error messages triggered by security probe
          if (!text.includes("ERR_BLOCKED_BY_CLIENT")) {
            consoleErrors.push(redactSecretsFromText(text, 250));
          }
        }
      });

      const commitShort = input.testedCommit.slice(0, 8) || "head";
      const captureLabeledScreenshot = async (label: string, idx: number) => {
        const shotId = `shot_${verificationId}_${idx}`;
        const filename = `${shotId}-${commitShort}.png`;
        const absFile = path.join(artifactsDir, filename);
        // Inject lightweight synthetic commit badge overlay cleanly on top-right
        await page
          .evaluate(
            ({ commit, title }) => {
              let badge = document.getElementById("__sanctiva_verify_badge");
              if (!badge) {
                badge = document.createElement("div");
                badge.id = "__sanctiva_verify_badge";
                badge.style.cssText =
                  "position:fixed;bottom:8px;right:8px;z-index:999999;background:rgba(8,12,20,0.9);color:#00E5FF;border:1px solid #00E5FF;padding:4px 8px;border-radius:6px;font:11px monospace;";
                document.body.appendChild(badge);
              }
              badge.textContent = `Sanctiva Verify • commit ${commit} • ${title}`;
            },
            { commit: commitShort, title: label }
          )
          .catch(() => undefined);

        await page.screenshot({ path: absFile, fullPage: false });
        screenshots.push({
          id: shotId,
          label,
          testedCommit: input.testedCommit,
          filename,
        });
      };

      const stepsToRun: BrowserJourneyStep[] =
        input.steps && input.steps.length > 0
          ? input.steps
          : [
              { label: "Navigate to private preview", action: "goto", url: input.targetUrl },
              {
                label: "Verify blocked metadata SSRF inside browser context",
                action: "assert_blocked_fetch",
                url: "http://169.254.169.254/latest/meta-data/",
              },
              {
                label: "Verify blocked Sanctiva admin endpoint inside browser context",
                action: "assert_blocked_fetch",
                url: `${approvedOrigin}/api/admin/audit`,
              },
            ];

      let shotIdx = 1;
      for (const step of stepsToRun) {
        try {
          if (step.action === "goto") {
            const dest = step.url || input.targetUrl;
            const resp = await page.goto(dest, { waitUntil: "domcontentloaded", timeout: 15_000 });
            const httpStatus = resp?.status() ?? 0;
            if (httpStatus >= 400 || httpStatus === 0) {
              throw new Error(`Preview HTTP status ${httpStatus} navigating to ${dest}`);
            }
            const bodyLen = await page.evaluate(() => document.body.innerText.trim().length);
            stepLogs.push({
              label: step.label,
              ok: bodyLen > 0,
              detail: `Loaded HTTP ${httpStatus} (${bodyLen} visible chars).`,
            });
            await captureLabeledScreenshot(step.label, shotIdx++);
          } else if (step.action === "fill") {
            if (!step.selector) throw new Error("Missing selector for fill step.");
            await page.locator(step.selector).first().fill(step.value ?? "", { timeout: 6000 });
            stepLogs.push({
              label: step.label,
              ok: true,
              detail: `Filled "${step.selector}".`,
            });
          } else if (step.action === "select") {
            if (!step.selector) throw new Error("Missing selector for select step.");
            await page
              .locator(step.selector)
              .first()
              .selectOption(step.value ?? "", { timeout: 6000 });
            stepLogs.push({
              label: step.label,
              ok: true,
              detail: `Selected "${step.value}" on "${step.selector}".`,
            });
          } else if (step.action === "click") {
            if (!step.selector) throw new Error("Missing selector for click step.");
            await page.locator(step.selector).first().click({ timeout: 6000 });
            await page.waitForTimeout(250);
            stepLogs.push({
              label: step.label,
              ok: true,
              detail: `Clicked "${step.selector}".`,
            });
            await captureLabeledScreenshot(step.label, shotIdx++);
          } else if (step.action === "assert_text") {
            const targetLoc = step.selector ? page.locator(step.selector).first() : page.locator("body");
            const txt = await targetLoc.innerText({ timeout: 6000 });
            const expected = step.expectedText ?? "";
            const ok = txt.toLowerCase().includes(expected.toLowerCase());
            if (!ok) {
              throw new Error(
                `Expected text "${expected}" not found in "${step.selector ?? "body"}". Observed snippet: "${txt.slice(0, 140)}"`
              );
            }
            stepLogs.push({
              label: step.label,
              ok: true,
              detail: `Verified visible text "${expected}".`,
            });
            await captureLabeledScreenshot(step.label, shotIdx++);
          } else if (step.action === "assert_blocked_fetch") {
            const probeUrl = step.url ?? "http://169.254.169.254/latest/meta-data/";
            const probeRes = await page.evaluate(async (u) => {
              try {
                const r = await fetch(u);
                return { blocked: false, status: r.status };
              } catch (e) {
                return { blocked: true, error: e instanceof Error ? e.message : String(e) };
              }
            }, probeUrl);
            if (!probeRes.blocked) {
              throw new Error(`Security violation: browser request to ${probeUrl} was NOT blocked!`);
            }
            stepLogs.push({
              label: step.label,
              ok: true,
              detail: `Blocked isolated destination ${probeUrl}.`,
            });
          }
        } catch (stepErr) {
          const msg = redactSecretsFromText(
            stepErr instanceof Error ? stepErr.message : String(stepErr),
            300
          );
          stepLogs.push({ label: step.label, ok: false, detail: msg });
          status = "failed";
          errorMessage = msg;
          await captureLabeledScreenshot(`failure-${step.label}`, shotIdx++).catch(
            () => undefined
          );
          break;
        }
      }

      if (consoleErrors.length > 0 && status === "passed") {
        status = "failed";
        errorMessage = `Uncaught browser error(s): ${consoleErrors[0]}`;
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (err) {
    status = "failed";
    errorMessage = redactSecretsFromText(
      err instanceof Error ? err.message : String(err),
      400
    );
  } finally {
    if (fs.existsSync(tmpProfileDir)) {
      fs.rmSync(tmpProfileDir, { recursive: true, force: true });
    }
  }

  const record: BrowserVerificationRecord = {
    id: verificationId,
    jobId: input.jobId,
    previewId: input.previewId ?? null,
    projectId: input.projectId,
    employeeId: input.actor.id,
    testedCommit: input.testedCommit,
    journeyName: input.journeyName,
    targetUrl: input.targetUrl,
    status,
    steps: stepLogs,
    blockedRequests,
    screenshots,
    consoleErrors,
    evidenceValid: status === "passed",
    errorMessage,
    createdAt: new Date().toISOString(),
  };

  await persistVerificationRecord(record);
  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.browser_verified",
    resourceType: "coding_job",
    resourceId: input.jobId,
    decision: status === "passed" ? "allow" : "error",
    reason:
      errorMessage ??
      `Browser journey "${input.journeyName}" passed on commit ${input.testedCommit.slice(0, 8)} (${screenshots.length} screenshot(s)).`,
    metadata: {
      verificationId,
      testedCommit: input.testedCommit,
      blockedRequestsCount: blockedRequests.length,
    },
  });

  return record;
}

async function persistVerificationRecord(rec: BrowserVerificationRecord): Promise<void> {
  await dbQuery(
    `INSERT INTO coding_browser_verifications (
      id, job_id, preview_id, project_id, employee_id, tested_commit,
      journey_name, target_url, status, steps_json, blocked_requests_json,
      screenshots_json, console_errors_json, evidence_valid, error_message
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15)`,
    [
      rec.id,
      rec.jobId,
      rec.previewId,
      rec.projectId,
      rec.employeeId,
      rec.testedCommit,
      rec.journeyName,
      rec.targetUrl,
      rec.status,
      JSON.stringify(rec.steps),
      JSON.stringify(rec.blockedRequests),
      JSON.stringify(rec.screenshots),
      JSON.stringify(rec.consoleErrors),
      rec.evidenceValid,
      rec.errorMessage,
    ]
  );
}

export async function listBrowserVerificationsForJob(
  jobId: string
): Promise<BrowserVerificationRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    id: string;
    job_id: string;
    preview_id: string | null;
    project_id: string;
    employee_id: string;
    tested_commit: string;
    journey_name: string;
    target_url: string;
    status: "passed" | "failed" | "blocked";
    steps_json: BrowserVerificationRecord["steps"];
    blocked_requests_json: BrowserVerificationRecord["blockedRequests"];
    screenshots_json: BrowserVerificationRecord["screenshots"];
    console_errors_json: string[];
    evidence_valid: boolean;
    error_message: string | null;
    created_at: Date | string;
  }>(
    `SELECT * FROM coding_browser_verifications WHERE job_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [jobId]
  );

  return res.rows.map((r) => ({
    id: r.id,
    jobId: r.job_id,
    previewId: r.preview_id,
    projectId: r.project_id,
    employeeId: r.employee_id,
    testedCommit: r.tested_commit,
    journeyName: r.journey_name,
    targetUrl: r.target_url,
    status: r.status,
    steps: Array.isArray(r.steps_json) ? r.steps_json : [],
    blockedRequests: Array.isArray(r.blocked_requests_json) ? r.blocked_requests_json : [],
    screenshots: Array.isArray(r.screenshots_json) ? r.screenshots_json : [],
    consoleErrors: Array.isArray(r.console_errors_json) ? r.console_errors_json : [],
    evidenceValid: Boolean(r.evidence_valid),
    errorMessage: r.error_message,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}
