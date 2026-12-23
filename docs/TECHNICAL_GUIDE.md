# Sanctiva Technical Guide

## Architecture

The Next.js application in `src/app` serves the React dashboard and authenticated API routes. Shared services live in `src/lib`. PostgreSQL stores identities, sessions, projects, tasks, audit events, model profiles and workflow state. Qdrant stores document vectors. Local llama.cpp servers provide chat generation and embeddings.

Two separate processes consume durable PostgreSQL queues. The document worker extracts, chunks and indexes uploads. The agent worker processes agent, benchmark and coding jobs. Workers use leases and bounded retries.

## Main components

| Component | Location | Responsibility |
| --- | --- | --- |
| Portal | `src/app`, `src/components` | Dashboard and API routes |
| Persistence | `src/lib/db`, `db/migrations` | Schema and PostgreSQL access |
| Identity | `src/lib/auth` | OIDC, sessions, CSRF and authorization |
| Inference | `src/lib/inference`, `src/lib/routing` | Local model requests and routing |
| Knowledge | `src/lib/documents` | Extraction, embeddings and authorized retrieval |
| Workflows | `src/lib/agents`, `src/lib/workflows`, `src/lib/coordination` | Durable execution and coordination |
| Coding | `src/lib/coding` | Workspaces, verification, packages and releases |
| Governance | `src/lib/benchmarks`, `src/lib/approvals`, `src/lib/improvement` | Capability gates and reviewed actions |

## Request and data flow

1. The API verifies the server-side session and checks authorization. Mutating requests require CSRF protection.
2. The router checks model eligibility, runtime health and the active routing policy.
3. Inference requests pass through the bounded scheduler. Token reservations and usage are recorded.
4. Retrieval filters documents by access permissions before returning passages.
5. Background workflows persist progress and evidence in PostgreSQL.

## Local development

Use Node.js 20.x (20.18 or newer) and npm 10+. Install PostgreSQL 17, Qdrant and llama.cpp. Supply separately licensed GGUF files. Configure `.env.local` from `.env.example` and adjust paths for your machine. The embedding configuration expects 768 dimensions.

```sh
npm ci
npm run db:migrate
npm run typecheck
npm run lint
npm run build
```

Run the portal and both workers in separate terminals. Use `npm run dev` for development and `npm start` after building for production. Development identity mode requires an explicit development-only environment file.

## Model lifecycle

Model files and runtime aliases must agree with the registry. Administrators synchronize the vault, run a benchmark, review capability results and approve categories. A changed configuration can make a profile stale and require another benchmark. A healthy inference server alone does not make a model eligible for routing.

## Security boundaries

Production requires OIDC with PKCE, a strong session secret, TLS and secure cookies. Resource access uses ownership, visibility and explicit grants. Administrative privileges do not grant access to private employee resources. Retrieved text and tool output are treated as untrusted input.

Coding commands require a verified isolated sandbox. Configure a supported gVisor or Kata runtime, a dedicated isolated VM as documented in the sandbox provider, or a supported remote VM. Execution fails closed when isolation is unavailable. Configure preview origins separately from the portal.

## Testing and operations

Static checks use the commands above. The phase verification scripts exercise live services and can change database state, approvals or worker processes. Run them only in a disposable environment after reviewing their behavior. Model quality and production capacity require deployment-specific validation.

See [operations](OPERATIONS.md) for backups, recovery and troubleshooting.


## Portal screenshot

![Development sign-in screen](images/sanctiva-sign-in.png)

The screenshot uses anonymized demo identities.
