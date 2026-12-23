import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  getAgentWorkerHeartbeatStatus,
  getTaskExecutionDetails,
  listTaskEventsAfterCursor,
} from "@/lib/agents/tasksQueueRepo";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const taskId = context.params.id;
  const initial = await getTaskExecutionDetails(auth.session.employee, taskId);
  if (!initial.ok) {
    return NextResponse.json(
      { error: initial.error, code: initial.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: initial.status }
    );
  }

  const headerCursor = Number(req.headers.get("Last-Event-ID") ?? "");
  const queryCursor = Number(req.nextUrl.searchParams.get("afterEventId") ?? "");
  let cursor =
    Number.isInteger(headerCursor) && headerCursor >= 0
      ? headerCursor
      : Number.isInteger(queryCursor) && queryCursor >= 0
      ? queryCursor
      : 0;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const sendEvent = (eventName: string, data: unknown, eventId?: number) => {
        if (closed) return;
        const lines: string[] = [];
        if (eventId !== undefined) lines.push(`id: ${eventId}`);
        lines.push(`event: ${eventName}`);
        lines.push(`data: ${JSON.stringify(data)}`);
        controller.enqueue(encoder.encode(`${lines.join("\n")}\n\n`));
      };

      const onAbort = () => {
        closed = true;
      };
      req.signal.addEventListener("abort", onAbort, { once: true });

      try {
        // Send initial snapshot + unseen historical events after reconnect cursor
        const [worker, missedEvents] = await Promise.all([
          getAgentWorkerHeartbeatStatus(),
          listTaskEventsAfterCursor(taskId, cursor),
        ]);
        sendEvent("snapshot", {
          task: initial.data.task,
          job: initial.data.job,
          steps: initial.data.steps,
          toolCalls: initial.data.toolCalls,
          drafts: initial.data.drafts,
          workflowThread: initial.data.workflowThread,
          worker,
        });
        for (const ev of missedEvents) {
          cursor = Math.max(cursor, ev.id);
          sendEvent("task_event", ev, ev.id);
        }

        const isTerminal = (st: string) =>
          st === "completed" || st === "failed" || st === "cancelled";

        if (
          isTerminal(initial.data.task.status) ||
          initial.data.task.status === "awaiting_approval"
        ) {
          closed = true;
          controller.close();
          return;
        }

        let lastUpdatedAt = initial.data.task.updatedAt;
        let ticks = 0;

        while (!closed && !req.signal.aborted && ticks < 180) {
          await new Promise((r) => setTimeout(r, 1000));
          if (closed || req.signal.aborted) break;
          ticks += 1;

          const [details, newEvents, workerHb] = await Promise.all([
            getTaskExecutionDetails(auth.session.employee, taskId),
            listTaskEventsAfterCursor(taskId, cursor),
            getAgentWorkerHeartbeatStatus(),
          ]);

          if (!details.ok) {
            sendEvent("error", { error: details.error });
            break;
          }

          for (const ev of newEvents) {
            cursor = Math.max(cursor, ev.id);
            sendEvent("task_event", ev, ev.id);
          }

          if (
            details.data.task.updatedAt !== lastUpdatedAt ||
            newEvents.length > 0
          ) {
            lastUpdatedAt = details.data.task.updatedAt;
            sendEvent("snapshot", {
              task: details.data.task,
              job: details.data.job,
              steps: details.data.steps,
              toolCalls: details.data.toolCalls,
              drafts: details.data.drafts,
              workflowThread: details.data.workflowThread,
              worker: workerHb,
            });
          } else if (ticks % 5 === 0) {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          }

          if (
            isTerminal(details.data.task.status) ||
            details.data.task.status === "awaiting_approval"
          ) {
            break;
          }
        }
      } catch {
        // Ignore stream closed errors cleanly
      } finally {
        req.signal.removeEventListener("abort", onAbort);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
