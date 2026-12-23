import { Pool, QueryResult, QueryResultRow } from "pg";
import { getServerConfig } from "@/lib/config";

export class DatabaseError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = "DatabaseError";
    this.statusCode = statusCode;
  }
}

export interface DatabaseHealthStatus {
  ready: boolean;
  latencyMs: number;
  message: string;
}

const globalForPg = globalThis as typeof globalThis & {
  __sanctivaPgPool?: Pool;
  __sanctivaPgUrl?: string;
};

export function getPgPool(): Pool {
  const { databaseUrl } = getServerConfig();

  if (globalForPg.__sanctivaPgPool && globalForPg.__sanctivaPgUrl === databaseUrl) {
    return globalForPg.__sanctivaPgPool;
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
  });

  globalForPg.__sanctivaPgPool = pool;
  globalForPg.__sanctivaPgUrl = databaseUrl;
  return pool;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const pool = getPgPool();
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new DatabaseError(`PostgreSQL query failed: ${detail}`, 503);
  }
}

export async function checkDatabaseHealth(): Promise<DatabaseHealthStatus> {
  const start = Date.now();
  try {
    await dbQuery("SELECT 1 AS ok");
    return {
      ready: true,
      latencyMs: Date.now() - start,
      message: "PostgreSQL connection operational",
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ready: false,
      latencyMs: Date.now() - start,
      message: detail,
    };
  }
}
