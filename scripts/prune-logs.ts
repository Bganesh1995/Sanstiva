import { getPgPool } from "../src/lib/db/pool";
import { pruneExpiredOperationalRecords } from "../src/lib/ops/logging";

async function main() {
  const result = await pruneExpiredOperationalRecords(null);
  console.log(JSON.stringify(result, null, 2));
  await getPgPool().end();
}

main().catch((err) => {
  console.error("Log retention prune failed:", err);
  process.exit(1);
});
