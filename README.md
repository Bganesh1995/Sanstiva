# Sanctiva

A local-first AI workspace for chat, document search, project coordination and software delivery. Sanctiva connects a Next.js portal to PostgreSQL, Qdrant and local llama.cpp servers.

![Sanctiva development sign-in screen](docs/images/sanctiva-sign-in.png)

*Development sign-in screen with anonymized demo identities.*

## Features

- Chat with a locally hosted model and manage private conversations.
- Search authorized documents using embeddings and vector retrieval.
- Coordinate project tasks with background workers and approval controls.
- Review model benchmarks and approve eligible routing categories.
- Plan coding jobs, inspect changes and prepare releases with isolated execution controls.

## Quick start

Requirements include Node.js 20.18 or later within the 20.x series, npm 10+, PostgreSQL 17, Qdrant and compatible llama.cpp servers. Obtain model weights separately under their respective licenses.

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and configure the database, storage paths, inference endpoints and identity provider.
3. Configure the model vault in `config/models.json`. Start the chat server on port 8080 and the embedding server on port 8081, or update the corresponding URLs.
4. Start PostgreSQL and Qdrant, then run `npm run db:migrate`.
5. In separate terminals, run `npm run worker:documents` and `npm run worker:agents`.
6. Run `npm run dev` and open http://127.0.0.1:3000.

For local evaluation, put `AUTH_MODE=dev` and `ALLOW_DEV_AUTH=true` in `.env.development.local`. Production requires OIDC and a strong session secret. Development authentication is blocked in production.

A model must pass the applicable benchmark and administrator approval gates before chat routing works. In Models, inspect the model, run a benchmark, review the results and approve the eligible categories.

## Docker

The Compose configuration provides the portal, workers and supporting services. Copy `.env.example` to `.env` for Compose, set a URL-safe `SANCTIVA_DB_PASSWORD`, configure production OIDC and session settings, and supply the configured model files under `models/`. Start with `docker compose up --build`. See [operations](docs/OPERATIONS.md) for deployment and backup guidance.

## Documentation

- [User manual](docs/USER_MANUAL.md)
- [Technical guide](docs/TECHNICAL_GUIDE.md)
- [Operations runbook](docs/OPERATIONS.md)
- [Security guidance](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Verification

Run `npm run typecheck`, `npm run lint` and `npm run build`. Integration scripts under `scripts/verify-phase*.ts` require configured services and a disposable test database. Some scripts modify approvals or stop worker processes. Review them before running.

## License

Sanctiva is distributed under the [MIT License](LICENSE). Dependencies and separately obtained model weights retain their own licenses.


