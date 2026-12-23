import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  getCodingOperationsSummary,
  runCodingRetentionAndOrphanSweep,
} from "@/lib/coding/operationsManager";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const projectId = req.nextUrl.searchParams.get("projectId")?.trim() || null;

  try {
    const summary = await getCodingOperationsSummary({
      actor: auth.session.employee,
      projectId,
    });
    return NextResponse.json(summary, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load coding operations.";
    const status = /permission|denied|administrator|forbidden/i.test(msg)
      ? 403
      : /not found/i.test(msg)
      ? 404
      : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  if (auth.session.employee.role !== "admin") {
    return NextResponse.json(
      { error: "Forbidden: retention and orphan sweep requires administrator role." },
      { status: 403 }
    );
  }

  let body: { dryRun?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }

  try {
    const retention = await runCodingRetentionAndOrphanSweep({
      actor: auth.session.employee,
      dryRun: body.dryRun === true,
    });
    return NextResponse.json({ retention }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Retention sweep failed." },
      { status: 500 }
    );
  }
}
