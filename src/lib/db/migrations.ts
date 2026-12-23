import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getPgPool } from "./pool";

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

export async function runDatabaseMigrations(): Promise<MigrationResult> {
  const pool = getPgPool();
  const migrationsDir = path.resolve(process.cwd(), "db", "migrations");

  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Missing migrations directory at ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pool.query<{ filename: string; checksum: string }>(
    "SELECT filename, checksum FROM schema_migrations"
  );
  const appliedMap = new Map(
    appliedRes.rows.map((r) => [r.filename, r.checksum])
  );

  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  for (const file of files) {
    const fullPath = path.join(migrationsDir, file);
    const sql = fs.readFileSync(fullPath, "utf-8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");

    const existingChecksum = appliedMap.get(file);
    if (existingChecksum) {
      if (existingChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${file}. Do not mutate already-applied migration files.`
        );
      }
      alreadyApplied.push(file);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)",
        [file, checksum]
      );
      await client.query("COMMIT");
      applied.push(file);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  return { applied, alreadyApplied };
}
