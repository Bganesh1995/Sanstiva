import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  type BrowserJourneyStep,
  runIsolatedBrowserVerification,
} from "@/lib/coding/browserVerifier";
import { getAuthorizedCodingJob } from "@/lib/coding/codingRepo";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const jobRes = await getAuthorizedCodingJob(
    auth.session.employee,
    context.params.id,
    "write"
  );
  if (!jobRes.ok) {
    return NextResponse.json({ error: jobRes.error }, { status: jobRes.status });
  }

  let body: {
    targetUrl?: unknown;
    journeyName?: unknown;
    steps?: unknown;
    forwardAuthCookies?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rawUrl =
    typeof body.targetUrl === "string" && body.targetUrl.trim()
      ? body.targetUrl.trim()
      : jobRes.preview?.previewUrl ?? "";

  if (!rawUrl) {
    return NextResponse.json(
      { error: "No active preview URL or targetUrl available for verification." },
      { status: 409 }
    );
  }

  // Only allow testing the job's own approved preview URL (never arbitrary portal or external hosts)
  if (jobRes.preview && rawUrl !== jobRes.preview.previewUrl) {
    const parsedTarget = new URL(rawUrl);
    if (
      parsedTarget.hostname !== "127.0.0.1" &&
      parsedTarget.hostname !== "localhost"
    ) {
      return NextResponse.json(
        { error: "Browser verification restricted strictly to local/preview endpoints." },
        { status: 403 }
      );
    }
  }

  const cookieHeader =
    body.forwardAuthCookies === true ? req.headers.get("cookie") ?? "" : "";
  const extraHeaders = cookieHeader ? { Cookie: cookieHeader } : undefined;

  const verification = await runIsolatedBrowserVerification({
    actor: auth.session.employee,
    jobId: jobRes.job.id,
    previewId: jobRes.preview?.id ?? null,
    projectId: jobRes.job.projectId,
    testedCommit: jobRes.job.gitRevisionEnd || jobRes.job.gitRevisionStart || "HEAD",
    targetUrl: rawUrl,
    journeyName:
      typeof body.journeyName === "string" && body.journeyName.trim()
        ? body.journeyName.trim().slice(0, 120)
        : "Representative Preview User Journey",
    steps: Array.isArray(body.steps) ? (body.steps as BrowserJourneyStep[]) : undefined,
    extraHeaders,
  });

  return NextResponse.json({ ok: true, verification }, { status: 200 });
}
