# Sanctiva User Manual

Sanctiva provides a private workspace for AI chat, knowledge search, project work and software delivery. Your access depends on your role and resource permissions.

## Sign in

Open the portal URL provided by your administrator. Select **Sign in with Company OIDC** and follow your identity provider’s instructions. Local development installations can show an employee selector when explicitly enabled.

![Development sign-in screen](images/sanctiva-sign-in.png)

*Development sign-in screen with anonymized demo identities.*

## Chat

1. Open **AI Chat** and select **New** to start a conversation.
2. Choose an approved model or leave automatic routing enabled.
3. Enter your message and press Enter. Use Shift+Enter for a new line.
4. Enable knowledge retrieval when you need answers from documents you can access. Check the citations before relying on an answer.

If chat reports that no eligible model is available, ask an administrator to check the model’s benchmark, activation state and approved categories.

## Knowledge Base

Open **Knowledge Base** to upload supported PDF, DOCX or text files. Choose the intended visibility and project where available. Wait for indexing to finish before searching. Scanned PDFs without selectable text may require OCR before upload.

## Projects and agents

Open **Projects** to create or inspect projects you can access. Use **AI Agents** to review background work and its progress. Where a workflow requests approval, inspect the proposed action and its payload before approving it.

## Coding and delivery

1. Open a project and use Coding Studio to describe the application or change.
2. Answer any clarification questions and review the proposed plan.
3. Inspect the generated changes, test evidence and private preview when available.
4. Use the project’s delivery controls to prepare a package or stage a release. Review database migration and rollback evidence before approving a deployment.

Code execution requires a configured isolated sandbox. If it is unavailable, the system blocks execution and retains available work for review.

## Privacy and access

Private resources are restricted to their owners and explicitly authorized users. Department and shared visibility follow the configured access policy. Use the resource’s access controls to grant access where permitted.

## Administrator checklist

- Check model and database health in **Models**.
- Review benchmark results before approving model categories.
- Monitor worker health, audit events and usage in the administration views.
- Coordinate backups and recovery drills with the operator.

## Troubleshooting

- **Model unavailable:** Check the local server, model alias and activation state.
- **Documents do not appear in search:** Check indexing status, the embedding service and Qdrant connectivity.
- **A resource is forbidden:** Confirm ownership, visibility and grants with its owner.
- **A build cannot run:** Ask the operator to verify the isolated sandbox configuration.

