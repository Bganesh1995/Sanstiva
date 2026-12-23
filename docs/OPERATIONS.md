# Operations Runbook

## Start services

1. Start PostgreSQL and apply migrations with `npm run db:migrate`.
2. Start Qdrant with telemetry disabled and configure `QDRANT_BASE_URL`.
3. Start the chat and embedding llama.cpp servers. Match model aliases and paths to configuration.
4. Start `npm run worker:documents` and `npm run worker:agents` in separate processes.
5. Start the portal with `npm run dev` for development or `npm run build` followed by `npm start` for production.

For production, configure OIDC, a unique session secret, TLS and secure cookies. Restrict network access to database, vector and inference services. Review model approvals before enabling routing.

## Check health

Use the Models view to inspect inference and database readiness. Check worker logs and queue status. The default local endpoints are port 8080 for chat, 8081 for embeddings and 6333 for Qdrant. Verify the configured endpoints if your deployment differs.

## Back up and restore

Use `npm run ops:backup` with a protected backup directory and the required PostgreSQL tools installed. Backups can contain sensitive documents and database records. Store them with restricted access and test restoration in a separate environment using `npm run ops:restore`. Review the script options before restoring.

Maintain a separate backup of Qdrant data or snapshots. Test recovery and document your recovery objectives before production use.

## Troubleshoot

- **No eligible model:** Check the activation state, category approvals and profile fingerprint. Benchmark and review the model if required.
- **Indexing fails:** Check the document worker, embedding server and Qdrant. Confirm the embedding dimensions match the collection.
- **Worker stalls:** Inspect lease and retry status before restarting the worker.
- **Coding execution blocked:** Verify the configured isolation backend. Keep execution disabled if a strong sandbox is unavailable.

## Shutdown

Stop the portal and workers gracefully, then stop inference and Qdrant. Shut PostgreSQL down using its normal service manager or `pg_ctl` with the configured data directory.

