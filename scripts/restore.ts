import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import pg from "pg";

const { Pool } = pg;

interface BackupManifest {
  version: string;
  createdAt: string;
  databaseName: string;
  databaseFile: string;
  databaseSha256: string;
  databaseBytes: number;
  rowCounts: Record<string, number>;
  documentFiles: Array<{ relativePath: string; sha256: string; bytes: number }>;
}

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

function resolvePsqlBinary(): string {
  const bundled = path.resolve(
    process.cwd(),
    ".tools",
    "postgres-bin",
    "pgsql",
    "bin",
    process.platform === "win32" ? "psql.exe" : "psql"
  );
  if (fs.existsSync(bundled)) return bundled;
  return "psql";
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function getArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx > -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return null;
}

function resolveLatestBackupDir(): string {
  const explicit = getArgValue("--backup");
  if (explicit) return path.resolve(explicit);

  const backupsRoot = path.resolve(
    process.env.SANCTIVA_BACKUPS_PATH ?? path.resolve(process.cwd(), "backups")
  );
  if (!fs.existsSync(backupsRoot)) {
    throw new Error(`No backups directory found at ${backupsRoot}`);
  }
  const candidates = fs
    .readdirSync(backupsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(backupsRoot, d.name, "manifest.json")))
    .map((d) => d.name)
    .sort()
    .reverse();

  if (candidates.length === 0) {
    throw new Error(`No valid backup folders with manifest.json found in ${backupsRoot}`);
  }
  return path.join(backupsRoot, candidates[0]);
}

async function main() {
  loadEnvOverrides();
  const backupDir = resolveLatestBackupDir();
  const verifyOnly = process.argv.includes("--verify-only");
  const targetDbUrl =
    getArgValue("--target-db-url") ??
    process.env.DATABASE_URL ??
    "postgresql://sanctiva@127.0.0.1:5432/sanctiva";
  const targetDocsDir = path.resolve(
    getArgValue("--target-docs-dir") ??
      process.env.SANCTIVA_DOCUMENTS_PATH ??
      path.resolve(process.cwd(), "documents")
  );

  const manifestPath = path.join(backupDir, "manifest.json");
  const manifest = JSON.parse(
    fs.readFileSync(manifestPath, "utf-8")
  ) as BackupManifest;

  // 1. Verify backup integrity BEFORE restoring
  const dumpPath = path.join(backupDir, manifest.databaseFile);
  if (!fs.existsSync(dumpPath)) {
    throw new Error(`Missing database dump at ${dumpPath}`);
  }
  const actualDbSha = sha256File(dumpPath);
  if (actualDbSha !== manifest.databaseSha256) {
    throw new Error(
      `Database dump checksum mismatch! expected=${manifest.databaseSha256}, actual=${actualDbSha}`
    );
  }

  for (const df of manifest.documentFiles) {
    const backedFile = path.join(backupDir, "documents", df.relativePath);
    if (!fs.existsSync(backedFile)) {
      throw new Error(`Missing backed-up document file: ${df.relativePath}`);
    }
    const actualSha = sha256File(backedFile);
    if (actualSha !== df.sha256) {
      throw new Error(
        `Document checksum mismatch for ${df.relativePath}: expected=${df.sha256}, actual=${actualSha}`
      );
    }
  }

  if (verifyOnly) {
    console.log(
      JSON.stringify({
        ok: true,
        mode: "verify-only",
        backupDir,
        databaseSha256Verified: true,
        verifiedDocuments: manifest.documentFiles.length,
      }, null, 2)
    );
    return;
  }

  // 2. Restore PostgreSQL database via psql
  const parsedDb = new URL(targetDbUrl);
  const psqlBin = resolvePsqlBinary();
  const childEnv = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(parsedDb.password || ""),
  };
  const dbName = parsedDb.pathname.replace(/^\//, "") || "sanctiva";

  execFileSync(
    psqlBin,
    [
      "-h",
      parsedDb.hostname || "127.0.0.1",
      "-p",
      parsedDb.port || "5432",
      "-U",
      decodeURIComponent(parsedDb.username || "sanctiva"),
      "-d",
      dbName,
      "-v",
      "ON_ERROR_STOP=1",
      "-q",
      "-f",
      dumpPath,
    ],
    { env: childEnv, stdio: "pipe" }
  );

  // 3. Restore document files + verify restored checksums
  fs.mkdirSync(targetDocsDir, { recursive: true });
  for (const df of manifest.documentFiles) {
    const srcFile = path.join(backupDir, "documents", df.relativePath);
    const dstFile = path.join(targetDocsDir, df.relativePath);
    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
    fs.copyFileSync(srcFile, dstFile);
    const restoredSha = sha256File(dstFile);
    if (restoredSha !== df.sha256) {
      throw new Error(`Post-restore checksum mismatch for ${df.relativePath}`);
    }
  }

  // 4. Verify restored row counts match manifest!
  const pool = new Pool({ connectionString: targetDbUrl });
  const restoredCounts: Record<string, number> = {};
  for (const [tbl, expectedCount] of Object.entries(manifest.rowCounts)) {
    const res = await pool.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
    const actualCount = Number(res.rows[0]?.cnt ?? 0);
    restoredCounts[tbl] = actualCount;
    if (actualCount !== expectedCount) {
      await pool.end();
      throw new Error(
        `Post-restore row count mismatch on "${tbl}": expected=${expectedCount}, actual=${actualCount}`
      );
    }
  }
  await pool.end();

  console.log(
    JSON.stringify({
      ok: true,
      mode: "restored",
      backupDir,
      targetDatabase: dbName,
      targetDocsDir,
      restoredCounts,
      restoredDocuments: manifest.documentFiles.length,
    }, null, 2)
  );
}

main().catch((err) => {
  console.error("Restore failed:", err);
  process.exit(1);
});
