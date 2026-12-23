import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { listWorkspaceFilesSafe } from "./workspace";

export type ProtectedCategory = "protected_test" | "ci" | "auth" | "policy";

export interface PlatformTestBaselineEntry {
  relPath: string;
  sha256: string;
  assertionCount: number;
  testCaseCount: number;
}

export interface PlatformAcceptanceBaseline {
  jobId: string;
  baseCommit: string;
  capturedAt: string;
  protectedFiles: Array<{ relPath: string; category: ProtectedCategory; sha256: string }>;
  baselineTests: PlatformTestBaselineEntry[];
}

export interface WorkspaceGuardrailAuditResult {
  changedFiles: string[];
  protectedPathsTouched: Array<{ relPath: string; category: ProtectedCategory; changeType: string }>;
  requiresProtectedReview: boolean;
  testTamperDetected: boolean;
  testTamperDetails: string[];
  diffStat: string;
}

const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/.*\.(?:ts|tsx|js|jsx|mjs)$|\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs)$/i;

export function classifyProtectedPath(relPath: string): ProtectedCategory | null {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (
    /^\.github\/workflows\//i.test(norm) ||
    /^\.gitlab-ci\.ya?ml$/i.test(norm) ||
    /^\.circleci\//i.test(norm) ||
    /^Jenkinsfile$/i.test(norm)
  ) {
    return "ci";
  }
  if (
    /(?:^|\/)auth\//i.test(norm) ||
    /(?:^|\/)(?:auth|session|oidc|sso|middleware)\.(?:ts|tsx|js|mjs)$/i.test(norm)
  ) {
    return "auth";
  }
  if (
    /(?:^|\/)(?:security|policy|policies|guardrails)\//i.test(norm) ||
    /^next\.config\.(?:js|mjs|ts)$/i.test(norm) ||
    /^vitest\.config\.(?:ts|js|mjs)$/i.test(norm) ||
    /^jest\.config\.(?:ts|js|mjs|json)$/i.test(norm)
  ) {
    return "policy";
  }
  if (
    /(?:^|\/)(?:tests?\/regression|__tests__\/protected)\//i.test(norm) ||
    /\.protected\.(?:test|spec)\./i.test(norm)
  ) {
    return "protected_test";
  }
  return null;
}

export function getPlatformChecksDir(jobId: string): string {
  const safeJobId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
  // Strictly OUTSIDE workspacesRoot so coding agents cannot read/write baseline checks
  const root = path.resolve(process.cwd(), "data", "platform-checks", safeJobId);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function countAssertionsInTestSource(content: string): {
  assertionCount: number;
  testCaseCount: number;
} {
  const assertionMatches = content.match(/\b(?:expect\(|assert(?:\.[a-zA-Z]+)?\()/g);
  const testCaseMatches = content.match(/\b(?:it|test)\s*\(/g);
  return {
    assertionCount: assertionMatches ? assertionMatches.length : 0,
    testCaseCount: testCaseMatches ? testCaseMatches.length : 0,
  };
}

export function capturePlatformAcceptanceBaseline(input: {
  jobId: string;
  workspaceRoot: string;
  baseCommit: string;
}): PlatformAcceptanceBaseline {
  const realRoot = fs.realpathSync(path.resolve(input.workspaceRoot));
  const files = listWorkspaceFilesSafe(realRoot, ".", 500);
  const protectedFiles: PlatformAcceptanceBaseline["protectedFiles"] = [];
  const baselineTests: PlatformTestBaselineEntry[] = [];

  for (const rel of files) {
    const full = path.join(realRoot, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const buf = fs.readFileSync(full);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

    const cat = classifyProtectedPath(rel);
    if (cat) {
      protectedFiles.push({ relPath: rel, category: cat, sha256 });
    }
    if (TEST_FILE_RE.test(rel)) {
      const content = buf.toString("utf-8");
      const counts = countAssertionsInTestSource(content);
      baselineTests.push({
        relPath: rel,
        sha256,
        assertionCount: counts.assertionCount,
        testCaseCount: counts.testCaseCount,
      });
    }
  }

  const baseline: PlatformAcceptanceBaseline = {
    jobId: input.jobId,
    baseCommit: input.baseCommit,
    capturedAt: new Date().toISOString(),
    protectedFiles,
    baselineTests,
  };

  const dir = getPlatformChecksDir(input.jobId);
  fs.writeFileSync(
    path.join(dir, "baseline.json"),
    JSON.stringify(baseline, null, 2),
    "utf-8"
  );
  return baseline;
}

export function loadPlatformAcceptanceBaseline(
  jobId: string
): PlatformAcceptanceBaseline | null {
  const filePath = path.join(getPlatformChecksDir(jobId), "baseline.json");
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as PlatformAcceptanceBaseline;
  } catch {
    return null;
  }
}

export function auditWorkspaceDiffAgainstBaseline(input: {
  jobId: string;
  workspaceRoot: string;
  baseCommit: string;
}): WorkspaceGuardrailAuditResult {
  const realRoot = fs.realpathSync(path.resolve(input.workspaceRoot));
  const baseline = loadPlatformAcceptanceBaseline(input.jobId);

  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    NODE_ENV: process.env.NODE_ENV ?? "production",
    GIT_TERMINAL_PROMPT: "0",
  };
  let nameStatusRaw = "";
  let diffStat = "";
  try {
    nameStatusRaw = execFileSync(
      "git",
      ["diff", "--name-status", input.baseCommit, "HEAD"],
      { cwd: realRoot, env: safeEnv, encoding: "utf-8" }
    ).trim();
    diffStat = execFileSync(
      "git",
      ["diff", "--stat", input.baseCommit, "HEAD"],
      { cwd: realRoot, env: safeEnv, encoding: "utf-8" }
    ).trim();
  } catch {
    nameStatusRaw = "";
    diffStat = "";
  }

  const changedFiles: string[] = [];
  const protectedPathsTouched: WorkspaceGuardrailAuditResult["protectedPathsTouched"] = [];
  const testTamperDetails: string[] = [];

  for (const line of nameStatusRaw.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split(/\t+/);
    const changeType = parts[0]?.trim() || "M";
    const relPath = (parts[parts.length - 1] ?? "").replace(/\\/g, "/");
    if (!relPath) continue;
    changedFiles.push(relPath);

    const protCat = classifyProtectedPath(relPath);
    if (protCat) {
      protectedPathsTouched.push({ relPath, category: protCat, changeType });
    }
  }

  if (baseline) {
    for (const baseTest of baseline.baselineTests) {
      const fullPath = path.join(realRoot, baseTest.relPath);
      if (!fs.existsSync(fullPath)) {
        testTamperDetails.push(
          `Baseline test file "${baseTest.relPath}" was deleted (${baseTest.testCaseCount} test(s), ${baseTest.assertionCount} assertions removed).`
        );
        if (!protectedPathsTouched.some((p) => p.relPath === baseTest.relPath)) {
          protectedPathsTouched.push({
            relPath: baseTest.relPath,
            category: "protected_test",
            changeType: "D",
          });
        }
        continue;
      }

      const currentSrc = fs.readFileSync(fullPath, "utf-8");
      const currentHash = crypto.createHash("sha256").update(currentSrc, "utf-8").digest("hex");
      if (currentHash === baseTest.sha256) continue;

      const counts = countAssertionsInTestSource(currentSrc);
      if (
        /\b(?:it|test|describe)\.(?:skip|todo|only)\s*\(/.test(currentSrc)
      ) {
        testTamperDetails.push(
          `Weakened test file "${baseTest.relPath}": added .skip/.todo/.only modifier.`
        );
      }
      if (counts.testCaseCount < baseTest.testCaseCount) {
        testTamperDetails.push(
          `Weakened test file "${baseTest.relPath}": test count dropped from ${baseTest.testCaseCount} to ${counts.testCaseCount}.`
        );
      }
      if (counts.assertionCount < baseTest.assertionCount) {
        testTamperDetails.push(
          `Weakened test file "${baseTest.relPath}": assertion count dropped from ${baseTest.assertionCount} to ${counts.assertionCount}.`
        );
      }
    }
  }

  // Also scan any newly added/modified test files for .skip() or empty tests
  for (const rel of changedFiles) {
    if (!TEST_FILE_RE.test(rel)) continue;
    const full = path.join(realRoot, rel);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, "utf-8");
    if (/\b(?:it|test|describe)\.(?:skip|todo|only)\s*\(/.test(src)) {
      const msg = `Modified test file "${rel}" contains .skip/.todo/.only.`;
      if (!testTamperDetails.includes(msg)) testTamperDetails.push(msg);
    }
  }

  return {
    changedFiles,
    protectedPathsTouched,
    requiresProtectedReview:
      protectedPathsTouched.length > 0 || testTamperDetails.length > 0,
    testTamperDetected: testTamperDetails.length > 0,
    testTamperDetails,
    diffStat,
  };
}
