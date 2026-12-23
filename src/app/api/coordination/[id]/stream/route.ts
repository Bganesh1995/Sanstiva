import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getAgentWorkerHeartbeatStatus } from "@/lib/agents/tasksQueueRepo";
import { listPrivateReportDraftsForEmployee } from "@/lib/agents/tools";
import {
  getAuthorizedCoordinationRun,
  listCoordinationEventsAfterCursor,
} from "@/lib/coordination/coordinationRepo";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const runId = context.params.id;
  const initial = await getAuthorizedCoordinationRun(auth.session.employee, runId);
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
        const [worker, missedEvents, draftsAll] = await Promise.all([
          getAgentWorkerHeartbeatStatus(),
          listCoordinationEventsAfterCursor(runId, cursor),
          listPrivateReportDraftsForEmployee(auth.session.employee),
        ]);
        const drafts = draftsAll.filter(
          (d) => d.coordinationRunId === runId || d.id === initial.run.draftId
        );

        sendEvent("snapshot", {
          run: initial.run,
          subtasks: initial.subtasks,
          drafts,
          worker,
        });
        for (const ev of missedEvents) {
          cursor = Math.max(cursor, ev.id);
          sendEvent("coordination_event", ev, ev.id);
        }

        const isTerminal = (st: string) =>
          st === "completed" ||
          st === "failed" ||
          st === "cancelled" ||
          st === "awaiting_clarification";

        if (isTerminal(initial.run.status)) {
          closed = true;
          controller.close();
          return;
        }

        let lastUpdatedAt = initial.run.updatedAt;
        let ticks = 0;

        while (!closed && !req.signal.aborted && ticks < 240) {
          await new Promise((r) => setTimeout(r, 1000));
          if (closed || req.signal.aborted) break;
          ticks += 1;

          const [details, newEvents, workerHb, latestDraftsAll] =
            await Promise.all([
              getAuthorizedCoordinationRun(auth.session.employee, runId),
              listCoordinationEventsAfterCursor(runId, cursor),
              getAgentWorkerHeartbeatStatus(),
              listPrivateReportDraftsForEmployee(auth.session.employee),
            ]);

          if (!details.ok) {
            sendEvent("error", { error: details.error });
            break;
          }

          for (const ev of newEvents) {
            cursor = Math.max(cursor, ev.id);
            sendEvent("coordination_event", ev, ev.id);
          }

          if (details.run.updatedAt !== lastUpdatedAt || newEvents.length > 0) {
            lastUpdatedAt = details.run.updatedAt;
            const runDrafts = latestDraftsAll.filter(
              (d) =>
                d.coordinationRunId === runId || d.id === details.run.draftId
            );
            sendEvent("snapshot", {
              run: details.run,
              subtasks: details.subtasks,
              drafts: runDrafts,
              worker: workerHb,
            });
          }

          if (isTerminal(details.run.status)) {
            break;
          }
        }
      } catch (err) {
        sendEvent("error", {
          error: err instanceof Error ? err.message : "SSE stream failure.",
        });
      } finally {
        req.signal.removeEventListener("abort", onAbort);
        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
