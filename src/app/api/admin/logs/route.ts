import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  getLogRetentionPolicy,
  pruneExpiredOperationalRecords,
} from "@/lib/ops/logging";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    adminOperation: "admin:logs:manage",
  });
  if (!auth.ok) return auth.response;

  return NextResponse.json(
    { policy: getLogRetentionPolicy() },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:logs:manage",
  });
  if (!auth.ok) return auth.response;

  const result = await pruneExpiredOperationalRecords(auth.session.employee);
  return NextResponse.json(result, { status: 200 });
}
