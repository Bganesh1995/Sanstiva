import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getBrowserArtifactsDir } from "@/lib/coding/browserVerifier";
import { getAuthorizedCodingJob } from "@/lib/coding/codingRepo";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string; filename: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const jobRes = await getAuthorizedCodingJob(
    auth.session.employee,
    context.params.id,
    "read"
  );
  if (!jobRes.ok) {
    return NextResponse.json({ error: jobRes.error }, { status: jobRes.status });
  }

  const fname = context.params.filename;
  if (!/^[a-zA-Z0-9._-]+\.png$/.test(fname)) {
    return NextResponse.json({ error: "Invalid artifact filename." }, { status: 400 });
  }

  const dir = getBrowserArtifactsDir(jobRes.job.id);
  const fullPath = path.resolve(dir, fname);
  if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) {
    return NextResponse.json({ error: "Screenshot artifact not found." }, { status: 404 });
  }

  const buf = fs.readFileSync(fullPath);
  return new Response(buf, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
