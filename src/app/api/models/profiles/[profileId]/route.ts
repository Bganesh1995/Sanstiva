import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getCapabilityProfileWithResults } from "@/lib/benchmarks/benchmarksRepo";

export async function GET(
  req: NextRequest,
  context: { params: { profileId: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const detail = await getCapabilityProfileWithResults(context.params.profileId);
  if (!detail) {
    return NextResponse.json(
      { error: `Capability profile "${context.params.profileId}" not found.` },
      { status: 404 }
    );
  }

  return NextResponse.json(detail, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
