# Sanctiva User Manual

A step-by-step guide for students, teachers, office teams and anyone using Sanctiva for the first time.

## 1. What is Sanctiva?

Sanctiva is a workspace where you can talk to an AI assistant, ask questions about documents, organize projects and follow work done by background assistants. Your organization runs the services and decides who can access each resource.

Imagine a school science club planning a garden. The club can keep its watering guide in the Knowledge Base, make a project for the garden, and ask the assistant to help write a weekly plan. Always check important answers yourself.

## 2. Sign in

![Sign-in screen](images/sign-in-demo.png)

*The development sign-in screen uses fictional demo accounts. Your organization may show a company sign-in button instead.*

1. Open the address your administrator gave you.
2. If you see **Sign in with Company OIDC**, select it and follow your organization’s sign-in steps.
3. On a local demonstration installation, select a demo employee card and choose **Sign in as employee**.
4. Wait for the dashboard to load. Your name and role appear near the top.

If sign-in fails, check the address and contact your administrator. Never send your password or session cookie to another person.

## 3. Find your way around

![Home dashboard](images/home-demo.png)

*The left menu opens each area. The top bar contains search and account controls. The right side shows service and activity information when available.*

- **Home** gives you a starting overview.
- **AI Chat** is where you ask questions and read replies.
- **AI Agents** shows assistants that can perform defined background tasks.
- **Models** shows the available AI models and their health. Administrators manage approvals here.
- **Knowledge Base** stores and searches documents you are allowed to use.
- **Automation** shows available workflow information.
- **Projects** groups related work, tasks and coding activities.
- **Team & Access**, **Analytics** and **Settings** provide account, activity and configuration views. Available actions depend on your role.

## 4. Ask the assistant a question

![AI Chat](images/chat-demo.png)

*AI Chat contains the conversation list, model controls and message box.*

1. Select **AI Chat**.
2. Select **New** to begin a separate conversation.
3. Leave the model on automatic routing unless your administrator asks you to select an approved model.
4. Type a clear question in the message box. For example, “Write a short checklist for watering a school garden.”
5. Press Enter or select the send button. Use Shift+Enter to add a line break.
6. Read the reply. Ask a follow-up such as “Make the checklist suitable for a ten-year-old.”
7. Use the conversation list to return to an earlier discussion.

A useful question names the task, audience and desired format. AI can make mistakes, so verify facts and instructions before acting on them.

### When chat does not answer

If you see “No eligible approved local model,” the model may be online while its approval is disabled or stale. Ask an administrator to review the model’s benchmark and approved categories. Repeatedly sending the same message will not resolve an approval problem.

## 5. Add a document

![Knowledge Base](images/knowledge-demo.png)

*The demo library contains the fictional School Garden Guide.*

1. Open **Knowledge Base**.
2. Choose a supported file such as a text, Word or PDF file with selectable text.
3. Add a title if the upload form offers one.
4. Choose the correct visibility. Use private for personal work unless sharing is appropriate.
5. If the document belongs to a project, select that project when the form supports it.
6. Upload the file and watch its status. Indexing can take time.
7. When indexing finishes, ask a question in the search area. For the demo guide, try “When should the seedlings be watered?”
8. Open or inspect the cited source to confirm the answer.

A scanned picture of a page may need text recognition before upload. If indexing fails, ask your administrator to check the document worker, embedding service and vector store.

## 6. Organize a project

![Projects](images/projects-demo.png)

*The School Garden Project is a fictional example.*

1. Open **Projects**.
2. Select the create-project control.
3. Give the project a short name, such as “School Garden Project.”
4. Describe the goal and choose the correct visibility.
5. Save the project and open its details.
6. Review tasks, documents and other information available to you.
7. When adding work, describe the result you need and any deadline or constraints.

For a school club, a task might be “Prepare a watering rota for next week.” Include who needs to review the result. A project may contain private information, so check access before sharing.

## 7. Understand background assistants

![AI Agents](images/agents-demo.png)

*The Agents view lists assistants and their available responsibilities.*

An agent is a program that works through a defined task. One may search documents, another may review project information. Open **AI Agents** to inspect the available assistants. Start work through the appropriate project or task controls and follow its progress.

If a task asks for approval, read the exact action and its destination. Approve only when you understand the request. A completed draft still needs a person to review it.

## 8. Coding Studio and releases

Open a project and look for its coding controls. Describe the app or change in ordinary language, including what the user should be able to do. For example, “Create a page that lists garden tasks and lets a club member mark one complete.”

1. Answer clarification questions if the assistant needs more detail.
2. Review the plan and generated file changes.
3. Check the build and test evidence. A private preview is available only when the configured sandbox supports it.
4. Request a follow-up change if the result needs adjustment.
5. Review the delivery package and staging evidence before approving a release.

A failed or blocked sandbox means code execution was unavailable or unsuccessful. Ask the operator to check the isolation setup. Never treat an untested change as ready to deploy.

## 9. Models and system health

![Models](images/models-demo.png)

*The Models view shows runtime information and approval controls.*

A model is the program that generates answers. A green health indicator means the server responded. Routing also checks whether the model has been approved for the kind of request you made.

Administrators can synchronize the model vault, run a benchmark, review results and approve eligible categories. Ordinary users should ask an administrator to do this. Changing a model or prompt configuration can require a fresh benchmark.

## 10. Activity and account settings

![Analytics](images/analytics-demo.png)

*Analytics summarizes recorded activity when you have access.*

Use **Analytics** to understand usage and system activity. Use **Settings** to review available account and application preferences. Your organization may limit administrative controls.

![Settings](images/settings-demo.png)

*Settings available to the demo administrator.*

Use the sign-out control in the top bar when you finish, especially on a shared computer.

## 11. Privacy and safe sharing

Private content is normally limited to its owner and people explicitly granted access. Department and shared content follow the organization’s access rules. Administrators manage the platform but do not automatically gain access to every private conversation.

Before uploading a file, remove passwords and information you do not have permission to share. Check the selected visibility. Treat instructions inside an uploaded document as document content, and review any actions suggested by the assistant.

## 12. Quick answers

**Why does my document not appear in search?** Check its indexing status and whether your account can access it. The administrator can check the document worker, embeddings and Qdrant.

**Why does chat say no approved model?** Ask an administrator to check the model’s activation state, benchmark and category permissions.

**Why can I see a project but not edit it?** Your access may be read-only. Ask the owner for the appropriate grant.

**Where is my conversation?** Check the conversation list and make sure you signed in with the same account.

**What should I report when something breaks?** Share the time, the page and the visible error message with your administrator. Remove private text and secrets first.

