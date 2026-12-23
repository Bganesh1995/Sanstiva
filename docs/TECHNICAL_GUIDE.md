# Sanctiva Technical Guide

An illustrated introduction for curious readers, students and new maintainers. The guide explains how the pieces work together and gives a practical path for setting up a local installation.

## 1. The big picture

Sanctiva has a web portal, a database, two AI services and a search index. Think of the portal as a front desk. The database keeps records, the chat model writes answers, the embedding model turns text into numbers, and the search index finds similar passages.

The portal is built with Next.js and React. PostgreSQL stores accounts, projects, tasks and activity. Qdrant stores searchable document vectors. llama.cpp serves the local chat and embedding models. Two workers handle jobs that take longer than a normal page request.

![Home dashboard](images/home-demo.png)

*The dashboard brings the services together in one browser window.*

## 2. Follow one chat request

![AI Chat](images/chat-demo.png)

1. You type a question in the chat box.
2. The browser sends it to the portal with your signed-in session.
3. The portal checks your identity and the model’s approval status.
4. If knowledge retrieval is enabled, the portal checks document permissions and searches for relevant passages.
5. The local model generates an answer. The portal displays it and records usage information.

The model can be healthy while chat is blocked. A model also needs an approved capability profile for the requested category.

## 3. Follow a document

![Knowledge Base](images/knowledge-demo.png)

When you upload a document, the portal stores the file and creates a job. The document worker extracts text, splits it into smaller pieces and sends those pieces to the embedding service. The embedding service creates lists of numbers called vectors. Qdrant uses those vectors to find similar passages.

When you search, the portal checks access in PostgreSQL and returns only authorized passages. This process is often called retrieval-augmented generation, or RAG. It helps the assistant answer from relevant documents.

## 4. Understand projects and workers

![Projects](images/projects-demo.png)

A project groups related tasks and documents. Each project has an owner and a visibility setting. Grants can give other people specific access.

![AI Agents](images/agents-demo.png)

An agent worker takes queued jobs from PostgreSQL, performs the permitted steps and records progress. A lease is a temporary claim on a job. If a worker stops, an expired lease allows recovery according to the retry rules.

Coding workflows can prepare a separate workspace, record changes in Git and collect verification evidence. Running generated commands requires a strongly isolated sandbox. The default system blocks execution when it cannot verify isolation.

## 5. Models and approvals

![Models](images/models-demo.png)

A model registry records model files, runtime addresses and approval state. A benchmark measures capabilities on a defined set of cases. An administrator reviews the results and approves eligible categories such as general chat or document questions.

Changing the model artifact, runtime configuration or relevant prompts can make an older profile stale. Run a new benchmark when required. Keep approvals tied to actual results.

## 6. Install a local development copy

You need Node.js 20.18 or later in the 20.x series, npm 10 or later, PostgreSQL 17, Qdrant and llama.cpp. Obtain compatible model files separately and check their licenses. The repository does not include model weights.

1. Download or clone the repository. Open a terminal in its folder.
2. Run the following commands to install application dependencies.

```sh
npm ci
```

3. Copy `.env.example` to `.env.local`. Set `DATABASE_URL` to your own PostgreSQL connection and adjust the storage paths and service addresses.
4. Configure model filenames in `config/models.json`. Start the chat server with the matching model alias. Start the embedding server with the configured embedding model and dimensions.
5. Start PostgreSQL and Qdrant. Apply the database migrations.

```sh
npm run db:migrate
```

6. In a development-only file named `.env.development.local`, set `AUTH_MODE=dev` and `ALLOW_DEV_AUTH=true`. Keep this file private.
7. Open separate terminals for the workers and portal.

```sh
npm run worker:documents
npm run worker:agents
npm run dev
```

8. Open `http://127.0.0.1:3000`. Sign in with a demo account. An administrator must benchmark and approve a model before chat can route to it.

The commands above are separate long-running processes. Leave each terminal open while testing. Stop each process with Ctrl+C when finished.

## 7. Use Docker Compose

Compose can run the portal, workers, database, search index and model servers together. Supply the model files under `models/` and copy `.env.example` to `.env`. Set a unique URL-safe database password, OIDC settings and a strong session secret. Review the identity provider redirect URL before starting.

```sh
docker compose up --build
```

The migration service runs before the portal and workers. Container GPU support depends on your host and Docker configuration. The default Compose configuration does not provide a coding sandbox automatically.

To stop the containers while keeping named data volumes, run `docker compose down`. Back up data before changing or removing volumes.

## 8. Security in everyday terms

Signing in proves who you are. Authorization decides what you may see or change. The server checks both for protected requests. CSRF protection helps prevent another website from using your signed-in session to submit changes.

Production uses an organization identity provider through OIDC. Use TLS, secure cookies and a unique session secret. Keep database passwords, uploaded files, model weights and backups outside Git. Restrict access to service ports.

Documents and tool output can contain misleading instructions. The application treats that material as untrusted. Review sensitive actions and generated code before approving them.

## 9. Monitor and troubleshoot

![Analytics](images/analytics-demo.png)

*Analytics helps operators inspect recorded activity.*

- If the portal does not open, check the portal logs and database connection.
- If chat is unavailable, check the model server health, alias and approval state.
- If documents remain unindexed, check worker logs, the embedding endpoint and Qdrant connectivity.
- If a job stops, inspect its status and lease before retrying it.
- If code execution is blocked, verify the configured sandbox backend. Keep execution disabled until isolation is available.

## 10. Verify a change

Run the checks below from the project folder.

```sh
npm run typecheck
npm run lint
npm run build
```

Integration scripts can change approvals, create records or stop workers. Run them in a disposable environment after reading the script. Back up PostgreSQL, uploaded documents and Qdrant before operational changes.

## 11. Find the source

- `src/app` contains pages and API routes.
- `src/components` contains the visible dashboard controls.
- `src/lib/auth` handles identity and access checks.
- `src/lib/documents` handles indexing and retrieval.
- `src/lib/agents` and `src/lib/workflows` handle background work.
- `src/lib/coding` contains workspace and delivery logic.
- `db/migrations` contains numbered database changes.

## 12. Small glossary

**API** is a way for programs to ask each other for data or actions.

**Database** is an organized store of records. **Vector** is a list of numbers used to compare text by similarity.

**Model** is the software that generates or encodes text. **Benchmark** is a repeatable evaluation of its capabilities.

**Sandbox** is an isolated environment for running code. **Migration** is a numbered change to the database structure.

**OIDC** is a standard used by identity providers to sign users in. **CSRF** is an attack that tries to misuse an existing browser session.

