import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import pg from "pg";

const { Pool } = pg;

function loadEnvOverrides() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (k && !process.env[k]) {
        process.env[k] = v;
      }
    }
  }
}

function resolvePgDumpBinary(): string {
  const bundled = path.resolve(
    process.cwd(),
    ".tools",
    "postgres-bin",
    "pgsql",
    "bin",
    process.platform === "win32" ? "pg_dump.exe" : "pg_dump"
  );
  if (fs.existsSync(bundled)) return bundled;
  return "pg_dump";
}

function sha256File(filePath: string): { sha256: string; bytes: number } {
  const data = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash("sha256").update(data).digest("hex"),
    bytes: data.length,
  };
}

function copyTreeWithChecksums(
  srcDir: string,
  destDir: string,
  rootSrc = srcDir
): Array<{ relativePath: string; sha256: string; bytes: number }> {
  if (!fs.existsSync(srcDir)) return [];
  fs.mkdirSync(destDir, { recursive: true });
  const records: Array<{ relativePath: string; sha256: string; bytes: number }> = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      records.push(...copyTreeWithChecksums(srcPath, dstPath, rootSrc));
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const { sha256, bytes } = sha256File(dstPath);
      records.push({
        relativePath: path.relative(rootSrc, srcPath).replace(/\\/g, "/"),
        sha256,
        bytes,
      });
    }
  }
  return records;
}

async function main() {
  loadEnvOverrides();
  const dbUrlStr =
    process.env.DATABASE_URL ??
    "postgresql://sanctiva@127.0.0.1:5432/sanctiva";
  const dbUrl = new URL(dbUrlStr);
  const docsDir = path.resolve(
    process.env.SANCTIVA_DOCUMENTS_PATH ?? path.resolve(process.cwd(), "documents")
  );
  const backupsRoot = path.resolve(
    process.env.SANCTIVA_BACKUPS_PATH ?? path.resolve(process.cwd(), "backups")
  );

  const argOutIndex = process.argv.indexOf("--out");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir =
    argOutIndex > -1 && process.argv[argOutIndex + 1]
      ? path.resolve(process.argv[argOutIndex + 1])
      : path.join(backupsRoot, `sanctiva-backup-${stamp}`);

  fs.mkdirSync(backupDir, { recursive: true });

  // 1. PostgreSQL logical backup via pg_dump (credentials passed via env only, never CLI)
  const dumpFile = path.join(backupDir, "database.sql");
  const pgDumpBin = resolvePgDumpBinary();
  const childEnv = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(dbUrl.password || ""),
  };
  const dbHost = dbUrl.hostname || "127.0.0.1";
  const dbPort = dbUrl.port || "5432";
  const dbUser = decodeURIComponent(dbUrl.username || "sanctiva");
  const dbName = dbUrl.pathname.replace(/^\//, "") || "sanctiva";

  execFileSync(
    pgDumpBin,
    [
      "-h",
      dbHost,
      "-p",
      dbPort,
      "-U",
      dbUser,
      "-d",
      dbName,
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      "--format=plain",
      "-f",
      dumpFile,
    ],
    { env: childEnv, stdio: "pipe" }
  );

  const dbCheck = sha256File(dumpFile);

  // 2. Capture exact source row counts for deterministic restore verification
  const pool = new Pool({ connectionString: dbUrlStr });
  const rowCounts: Record<string, number> = {};
  const tables = [
    "employees",
    "conversations",
    "messages",
    "projects",
    "tasks",
    "documents",
    "document_chunks",
    "report_drafts",
    "coordination_runs",
    "action_approvals",
    "model_registry",
    "routing_policies",
    "prompt_templates",
    "langgraph_workflow_threads",
    "workflow_tuning_profiles",
    "optimization_proposals",
    "pilot_workflow_rollouts",
    "coding_workspaces",
    "coding_jobs",
    "coding_previews",
    "coding_repository_credentials",
    "coding_workspace_revisions",
    "coding_browser_verifications",
    "coding_git_actions",
    "project_dev_databases",
    "project_dev_migrations",
    "project_secret_references",
    "coding_dependency_audits",
    "coding_delivery_packages",
    "deployment_targets",
    "coding_releases",
    "coding_retention_runs",
  ];
  for (const tbl of tables) {
    const r = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
    rowCounts[tbl] = Number(r.rows[0]?.cnt ?? 0);
  }
  await pool.end();

  // 3. Copy document originals directory + compute per-file SHA-256 digests
  const docsDest = path.join(backupDir, "documents");
  const documentFiles = copyTreeWithChecksums(docsDir, docsDest);

  // 4. Best-effort Qdrant collection snapshot metadata check
  const qdrantUrl = (process.env.QDRANT_BASE_URL ?? "http://127.0.0.1:6333").replace(/\/+$/, "");
  const qdrantCollection = process.env.QDRANT_COLLECTION_NAME ?? "sanctiva_documents";
  let qdrantSnapshot: Record<string, unknown> = {
    captured: false,
    note: "Qdrant offline during backup; vectors reconstruct cleanly from PostgreSQL documents + backed-up files.",
  };
  try {
    const snapRes = await fetch(
      `${qdrantUrl}/collections/${encodeURIComponent(qdrantCollection)}/snapshots`,
      { method: "POST", signal: AbortSignal.timeout(4000) }
    );
    if (snapRes.ok) {
      const snapJson = (await snapRes.json()) as { result?: { name?: string } };
      qdrantSnapshot = {
        captured: true,
        collection: qdrantCollection,
        snapshotName: snapJson.result?.name ?? null,
      };
    }
  } catch {
    // Keep offline fallback note cleanly
  }

  const manifest = {
    version: "phase8-v1",
    createdAt: new Date().toISOString(),
    databaseName: dbName,
    databaseFile: "database.sql",
    databaseSha256: dbCheck.sha256,
    databaseBytes: dbCheck.bytes,
    rowCounts,
    documentsSourceDir: docsDir,
    documentFilesCount: documentFiles.length,
    documentFiles,
    qdrantSnapshot,
  };

  fs.writeFileSync(
    path.join(backupDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf-8"
  );

  console.log(
    JSON.stringify({
      ok: true,
      backupDir,
      databaseBytes: dbCheck.bytes,
      databaseSha256: dbCheck.sha256,
      documentFilesCount: documentFiles.length,
      rowCounts,
      qdrantSnapshot,
    }, null, 2)
  );
}

main().catch((err) => {
  console.error("Backup failed:", err);
  process.exit(1);
});
