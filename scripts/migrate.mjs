import crypto from "crypto";
import fs from "fs";
import path from "path";
import pg from "pg";

const { Pool } = pg;

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envLocalPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envLocalPath)) {
    for (const rawLine of fs.readFileSync(envLocalPath, "utf-8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq > 0 && line.slice(0, eq).trim() === "DATABASE_URL") {
        const val = line.slice(eq + 1).trim();
        if (val) return val;
      }
    }
  }
  return "postgresql://sanctiva@127.0.0.1:5432/sanctiva";
}

async function main() {
  const databaseUrl = loadDatabaseUrl();

  const pool = new Pool({ connectionString: databaseUrl });
  const migrationsDir = path.resolve(process.cwd(), "db", "migrations");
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

  const appliedRes = await pool.query(
    "SELECT filename, checksum FROM schema_migrations"
  );
  const appliedMap = new Map(
    appliedRes.rows.map((r) => [r.filename, r.checksum])
  );

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf-8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");
    if (appliedMap.has(file)) {
      if (appliedMap.get(file) !== checksum) {
        throw new Error(`Checksum mismatch on applied migration ${file}`);
      }
      console.log(`Skipped (already applied): ${file}`);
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
      console.log(`Applied migration: ${file}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  await pool.end();
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
