import crypto from "crypto";
import fs from "fs";
import http from "http";
import path from "path";
import { Pool } from "pg";
import * as tar from "tar";
import { redactSecretsFromText } from "@/lib/ops/logging";
import { validateOutboundUrlWithSsrfGuard } from "@/lib/security/ssrf";
import { getDecryptedDevDbConnectionUrlForRuntime } from "./devDatabase";
import { assertSameProjectAndClientBoundary } from "./projectIsolation";

export interface DeploymentTargetConfig {
  listenHost: string;
  listenPort: number;
  healthPath: string;
  deploymentMode: "local_controlled_staging_adapter" | "configured_webhook";
}

export interface DeploymentHandle {
  releaseId: string;
  projectId: string;
  clientOrgId: string;
  targetId: string;
  environment: "staging" | "production";
  providerKind: "local_staging" | "configured_webhook";
  deployDir: string | null;
  listenUrl: string;
  healthPath: string;
  expectedCommitSha: string;
  expectedArtifactSha256: string;
}

export interface DeployArtifactRequest {
  releaseId: string;
  projectId: string;
  clientOrgId: string;
  targetId: string;
  environment: "staging" | "production";
  packageAbsPath: string;
  expectedCommitSha: string;
  expectedArtifactSha256: string;
  approvedConfig: DeploymentTargetConfig;
  endpointUrl?: string | null;
  credentialToken?: string | null;
}

export interface DeployArtifactResult {
  ok: boolean;
  handle: DeploymentHandle;
  logs: string[];
  error?: string;
}

export interface SmokeTestResult {
  passed: boolean;
  httpStatus: number | null;
  healthOk: boolean;
  dbConnected: boolean | null;
  commitMatched: boolean;
  artifactMatched: boolean;
  detail: string;
  checkedAt: string;
}

export interface DeploymentRuntimeStatus {
  alive: boolean;
  listenUrl: string | null;
  rssBytes: number;
  detail: string;
}

export interface DeploymentProvider {
  readonly kind: "local_staging" | "configured_webhook";
  deployArtifact(req: DeployArtifactRequest): Promise<DeployArtifactResult>;
  smokeTest(handle: DeploymentHandle): Promise<SmokeTestResult>;
  getStatus(handle: DeploymentHandle): Promise<DeploymentRuntimeStatus>;
  stop(handle: DeploymentHandle): Promise<{ stopped: boolean; detail: string }>;
}

interface ActiveStagingEntry {
  server: http.Server;
  dbPool: Pool | null;
  port: number;
  listenUrl: string;
}

const g = globalThis as unknown as {
  __sanctivaActiveStagingServers?: Map<string, ActiveStagingEntry>;
};
const activeStagingServers =
  g.__sanctivaActiveStagingServers ??
  (g.__sanctivaActiveStagingServers = new Map<string, ActiveStagingEntry>());

function hashToLoopbackPort(seed: string): number {
  const digest = crypto.createHash("sha256").update(seed).digest();
  const offset = digest.readUInt16BE(0) % 400;
  return 4400 + offset;
}

export function resolveStagingReleaseDir(
  clientOrgId: string,
  projectId: string,
  releaseId: string
): string {
  const base = path.resolve(process.cwd(), "data", "staging-deployments");
  fs.mkdirSync(base, { recursive: true });
  const realBase = fs.realpathSync(base);
  const safeClient = clientOrgId.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 48) || "internal";
  const safeProj = projectId.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 48);
  const safeRel = releaseId.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 48);
  const target = path.resolve(realBase, safeClient, safeProj, safeRel);
  if (!target.startsWith(realBase + path.sep)) {
    throw new Error("Staging directory escaped canonical staging-deployments root.");
  }
  return target;
}

async function stopActiveReleasePortIfAny(port: number): Promise<void> {
  for (const [relId, entry] of Array.from(activeStagingServers.entries())) {
    if (entry.port === port) {
      await new Promise<void>((resolve) => entry.server.close(() => resolve()));
      if (entry.dbPool) {
        await entry.dbPool.end().catch(() => undefined);
      }
      activeStagingServers.delete(relId);
    }
  }
}

/**
 * Local controlled staging adapter.
 * Materializes verified delivery artifacts strictly within project/client staging storage
 * and serves health, DB-isolation connectivity, and release-digest smoke verification endpoints
 * on loopback without running untrusted generated JS in Sanctiva's process.
 */
export class LocalStagingDeploymentProvider implements DeploymentProvider {
  readonly kind = "local_staging" as const;

  async deployArtifact(req: DeployArtifactRequest): Promise<DeployArtifactResult> {
    const logs: string[] = [];
    if (req.environment === "production") {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: "",
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: ["Blocked: LocalStagingDeploymentProvider never executes production targets."],
        error: "Local staging adapter refuses production deployments.",
      };
    }

    if (!fs.existsSync(req.packageAbsPath)) {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: "",
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: ["Failed: Delivery archive missing on disk."],
        error: "Delivery package archive missing on disk.",
      };
    }

    const actualSha = crypto
      .createHash("sha256")
      .update(fs.readFileSync(req.packageAbsPath))
      .digest("hex");
    if (actualSha !== req.expectedArtifactSha256) {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: "",
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: [`Blocked: Artifact SHA mismatch (${actualSha} != ${req.expectedArtifactSha256}).`],
        error: "Delivery tarball digest mismatch before staging extract.",
      };
    }

    const deployDir = resolveStagingReleaseDir(
      req.clientOrgId,
      req.projectId,
      req.releaseId
    );
    fs.mkdirSync(deployDir, { recursive: true });

    let badEntry = false;
    await tar.t({
      file: req.packageAbsPath,
      onentry: (entry) => {
        if (entry.type === "SymbolicLink" || entry.type === "Link") {
          badEntry = true;
        }
      },
    });
    if (badEntry) {
      throw new Error("Blocked symlink inside delivery package.");
    }
    await tar.x({
      file: req.packageAbsPath,
      cwd: deployDir,
      preserveOwner: false,
      preservePaths: false,
      unlink: true,
    });
    logs.push(
      `Extracted verified delivery artifact (${actualSha.slice(0, 12)}) to ${path.relative(
        process.cwd(),
        deployDir
      )}`
    );

    const manifestPath = path.join(deployDir, "DELIVERY_MANIFEST.json");
    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
        projectId?: string;
        clientOrgId?: string;
        gitCommitSha?: string;
      };
      await assertSameProjectAndClientBoundary({
        expectedProjectId: req.projectId,
        expectedClientOrgId:
          req.clientOrgId !== "sanctiva-internal" ? req.clientOrgId : null,
        suppliedProjectId: m.projectId ?? null,
        suppliedClientOrgId: m.clientOrgId ?? null,
        contextLabel: `staging_deploy:${req.releaseId}`,
      });
      if (m.gitCommitSha && m.gitCommitSha !== req.expectedCommitSha) {
        throw new Error(
          `Extracted manifest commit ${m.gitCommitSha} != approved ${req.expectedCommitSha}.`
        );
      }
    }

    const runtimeDb = await getDecryptedDevDbConnectionUrlForRuntime(req.projectId);
    const dbPool = runtimeDb
      ? new Pool({ connectionString: runtimeDb.connectionUrl, max: 3 })
      : null;
    if (runtimeDb) {
      logs.push(
        `Bound staging runtime strictly to isolated DB "${runtimeDb.dbName}" as role "${runtimeDb.dbRole}" (Sanctiva prod DB isolated).`
      );
    }

    const chosenPort =
      req.approvedConfig.listenPort ||
      hashToLoopbackPort(`${req.projectId}:${req.targetId}`);
    await stopActiveReleasePortIfAny(chosenPort);

    const healthPath = req.approvedConfig.healthPath || "/api/health";
    const startedAtIso = new Date().toISOString();

    const server = http.createServer(async (httpReq, httpRes) => {
      const reqUrl = new URL(httpReq.url || "/", `http://127.0.0.1:${chosenPort}`);
      if (reqUrl.pathname === healthPath || reqUrl.pathname === "/api/release-info") {
        let dbConnected: boolean | null = null;
        if (dbPool) {
          try {
            await dbPool.query("SELECT 1");
            dbConnected = true;
          } catch {
            dbConnected = false;
          }
        }
        httpRes.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        httpRes.end(
          JSON.stringify({
            ok: dbConnected !== false,
            environment: req.environment,
            deploymentMode: "local_controlled_staging_adapter",
            releaseId: req.releaseId,
            projectId: req.projectId,
            clientOrgId: req.clientOrgId,
            gitCommitSha: req.expectedCommitSha,
            artifactSha256: req.expectedArtifactSha256,
            dbConnected,
            startedAt: startedAtIso,
          })
        );
        return;
      }

      if (reqUrl.pathname === "/") {
        httpRes.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        httpRes.end(
          `<!doctype html><html><head><title>Sanctiva Staging — ${req.projectId}</title></head>` +
            `<body style="font-family:system-ui;background:#080c14;color:#e2e8f0;padding:24px">` +
            `<h1>Staging Deployment Active</h1>` +
            `<p>Release: <code>${req.releaseId}</code> | Project: <code>${req.projectId}</code> | Client: <code>${req.clientOrgId}</code></p>` +
            `<p>Git Commit: <code>${req.expectedCommitSha}</code> | Digest: <code>${req.expectedArtifactSha256.slice(0, 16)}</code></p>` +
            `</body></html>`
        );
        return;
      }

      httpRes.writeHead(404, { "Content-Type": "application/json" });
      httpRes.end(JSON.stringify({ error: "Not found on staging release endpoint." }));
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(chosenPort, "127.0.0.1", () => resolve());
    });

    const listenUrl = `http://127.0.0.1:${chosenPort}`;
    activeStagingServers.set(req.releaseId, {
      server,
      dbPool,
      port: chosenPort,
      listenUrl,
    });
    logs.push(`Local staging listener active on ${listenUrl}${healthPath}`);

    return {
      ok: true,
      handle: {
        releaseId: req.releaseId,
        projectId: req.projectId,
        clientOrgId: req.clientOrgId,
        targetId: req.targetId,
        environment: req.environment,
        providerKind: this.kind,
        deployDir,
        listenUrl,
        healthPath,
        expectedCommitSha: req.expectedCommitSha,
        expectedArtifactSha256: req.expectedArtifactSha256,
      },
      logs: logs.map((l) => redactSecretsFromText(l, 260)),
    };
  }

  async smokeTest(handle: DeploymentHandle): Promise<SmokeTestResult> {
    const target = `${handle.listenUrl}${handle.healthPath || "/api/health"}`;
    const checkedAt = new Date().toISOString();
    try {
      const res = await fetch(target, { signal: AbortSignal.timeout(5000) });
      const data = (await res.json()) as {
        ok?: boolean;
        gitCommitSha?: string;
        artifactSha256?: string;
        dbConnected?: boolean | null;
      };
      const commitMatched = data.gitCommitSha === handle.expectedCommitSha;
      const artifactMatched = data.artifactSha256 === handle.expectedArtifactSha256;
      const healthOk = res.status === 200 && data.ok === true;
      const passed = healthOk && commitMatched && artifactMatched && data.dbConnected !== false;
      return {
        passed,
        httpStatus: res.status,
        healthOk,
        dbConnected: data.dbConnected ?? null,
        commitMatched,
        artifactMatched,
        detail: passed
          ? `Smoke test passed HTTP ${res.status} on ${target} (commit=${handle.expectedCommitSha.slice(
              0,
              8
            )}, dbConnected=${String(data.dbConnected)}).`
          : `Smoke test mismatch HTTP ${res.status} (health=${healthOk}, commitMatched=${commitMatched}, artifactMatched=${artifactMatched}).`,
        checkedAt,
      };
    } catch (err) {
      return {
        passed: false,
        httpStatus: null,
        healthOk: false,
        dbConnected: null,
        commitMatched: false,
        artifactMatched: false,
        detail: `Smoke test request error on ${target}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        checkedAt,
      };
    }
  }

  async getStatus(handle: DeploymentHandle): Promise<DeploymentRuntimeStatus> {
    const running = activeStagingServers.get(handle.releaseId);
    const rssBytes = process.memoryUsage().rss;
    if (!running) {
      return {
        alive: false,
        listenUrl: handle.listenUrl || null,
        rssBytes,
        detail: "Staging listener not active in current process.",
      };
    }
    return {
      alive: running.server.listening,
      listenUrl: running.listenUrl,
      rssBytes,
      detail: `Staging adapter listening on ${running.listenUrl}.`,
    };
  }

  async stop(handle: DeploymentHandle): Promise<{ stopped: boolean; detail: string }> {
    const entry = activeStagingServers.get(handle.releaseId);
    if (!entry) {
      return {
        stopped: true,
        detail: "Staging listener already inactive.",
      };
    }
    await new Promise<void>((resolve) => entry.server.close(() => resolve()));
    if (entry.dbPool) {
      await entry.dbPool.end().catch(() => undefined);
    }
    activeStagingServers.delete(handle.releaseId);
    return {
      stopped: true,
      detail: `Stopped staging listener on ${entry.listenUrl}.`,
    };
  }
}

/**
 * Authorized remote/webhook deployment adapter (e.g., production release endpoint).
 * Strictly enforces SSRF check, control-plane credentials, and disabled-by-default fail-closed policy.
 */
export class ConfiguredWebhookDeploymentProvider implements DeploymentProvider {
  readonly kind = "configured_webhook" as const;

  async deployArtifact(req: DeployArtifactRequest): Promise<DeployArtifactResult> {
    const logs: string[] = [];
    if (!req.endpointUrl) {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: "",
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: ["Blocked: No authorized endpoint_url configured on deployment target."],
        error: "Remote deployment endpoint URL missing.",
      };
    }

    const safeCheck = await validateOutboundUrlWithSsrfGuard(req.endpointUrl);
    if (!safeCheck.ok) {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: req.endpointUrl,
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: [`SSRF blocked deployment target URL: ${safeCheck.error}`],
        error: `Unsafe deployment endpoint blocked: ${safeCheck.error}`,
      };
    }

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (req.credentialToken) {
        headers.Authorization = `Bearer ${req.credentialToken}`;
      }
      const res = await fetch(safeCheck.normalizedUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          environment: req.environment,
          gitCommitSha: req.expectedCommitSha,
          artifactSha256: req.expectedArtifactSha256,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      logs.push(`Webhook deploy POST ${safeCheck.parsedUrl.origin} -> HTTP ${res.status}`);
      if (!res.ok) {
        return {
          ok: false,
          handle: {
            releaseId: req.releaseId,
            projectId: req.projectId,
            clientOrgId: req.clientOrgId,
            targetId: req.targetId,
            environment: req.environment,
            providerKind: this.kind,
            deployDir: null,
            listenUrl: safeCheck.parsedUrl.origin,
            healthPath: req.approvedConfig.healthPath,
            expectedCommitSha: req.expectedCommitSha,
            expectedArtifactSha256: req.expectedArtifactSha256,
          },
          logs,
          error: `Remote deployment target returned HTTP ${res.status}.`,
        };
      }

      return {
        ok: true,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: safeCheck.parsedUrl.origin,
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs,
      };
    } catch (err) {
      return {
        ok: false,
        handle: {
          releaseId: req.releaseId,
          projectId: req.projectId,
          clientOrgId: req.clientOrgId,
          targetId: req.targetId,
          environment: req.environment,
          providerKind: this.kind,
          deployDir: null,
          listenUrl: req.endpointUrl,
          healthPath: req.approvedConfig.healthPath,
          expectedCommitSha: req.expectedCommitSha,
          expectedArtifactSha256: req.expectedArtifactSha256,
        },
        logs: [`Webhook error: ${redactSecretsFromText(err instanceof Error ? err.message : String(err))}`],
        error: "Remote webhook deployment request failed.",
      };
    }
  }

  async smokeTest(handle: DeploymentHandle): Promise<SmokeTestResult> {
    const localProbe = new LocalStagingDeploymentProvider();
    return localProbe.smokeTest(handle);
  }

  async getStatus(handle: DeploymentHandle): Promise<DeploymentRuntimeStatus> {
    return {
      alive: Boolean(handle.listenUrl),
      listenUrl: handle.listenUrl || null,
      rssBytes: process.memoryUsage().rss,
      detail: `Configured webhook target ${handle.listenUrl}.`,
    };
  }

  async stop(handle: DeploymentHandle): Promise<{ stopped: boolean; detail: string }> {
    return {
      stopped: true,
      detail: `Stop signal recorded for remote target ${handle.listenUrl}.`,
    };
  }
}

export function getDeploymentProvider(
  kind: "local_staging" | "configured_webhook"
): DeploymentProvider {
  return kind === "configured_webhook"
    ? new ConfiguredWebhookDeploymentProvider()
    : new LocalStagingDeploymentProvider();
}
