import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  createDeliveryPackage,
  DeliveryPackageError,
  listDeliveryPackagesForJob,
  rebuildAndVerifyDeliveryPackage,
} from "@/lib/coding/deliveryPackage";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const packages = await listDeliveryPackagesForJob({
      actor: auth.session.employee,
      jobId: context.params.id,
    });
    return NextResponse.json(
      { packages },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof DeliveryPackageError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list delivery packages." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { action?: unknown; packageId?: unknown; verifyRebuild?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }

  try {
    if (body.action === "rebuild") {
      const packageId = typeof body.packageId === "string" ? body.packageId.trim() : "";
      if (!packageId) {
        return NextResponse.json({ error: "packageId is required for rebuild." }, { status: 400 });
      }
      const pkg = await rebuildAndVerifyDeliveryPackage({
        actor: auth.session.employee,
        packageId,
      });
      return NextResponse.json({ package: pkg }, { status: 200 });
    }

    const pkg = await createDeliveryPackage({
      actor: auth.session.employee,
      jobId: context.params.id,
      verifyRebuild: body.verifyRebuild !== false,
    });
    return NextResponse.json({ package: pkg }, { status: 201 });
  } catch (err) {
    if (err instanceof DeliveryPackageError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create delivery package." },
      { status: 500 }
    );
  }
}
