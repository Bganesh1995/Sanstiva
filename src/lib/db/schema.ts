import { runDatabaseMigrations } from "./migrations";
import { ensureBenchmarkDatasetSeeded } from "@/lib/benchmarks/benchmarksRepo";

const globalForSchema = globalThis as typeof globalThis & {
  __sanctivaSchemaReadyPromise?: Promise<void>;
};

export async function ensureDatabaseSchema(): Promise<void> {
  if (!globalForSchema.__sanctivaSchemaReadyPromise) {
    globalForSchema.__sanctivaSchemaReadyPromise = runDatabaseMigrations()
      .then(async (res) => {
        if (res.applied.length > 0) {
          console.info(
            `[Sanctiva DB] Applied migrations: ${res.applied.join(", ")}`
          );
        }
        await ensureBenchmarkDatasetSeeded();
      })
      .catch((err) => {
        globalForSchema.__sanctivaSchemaReadyPromise = undefined;
        throw err;
      });
  }
  return globalForSchema.__sanctivaSchemaReadyPromise;
}
