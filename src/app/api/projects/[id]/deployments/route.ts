import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { CrossProjectBoundaryError } from "@/lib/coding/projectIsolation";
import {
  createOrConfigureDeploymentTarget,
  ensureDefaultStagingTarget,
  listProjectDeploymentState,
  proposeRelease,
  ReleasePipelineError,
} from "@/lib/coding/releaseManager";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const state = await listProjectDeploymentState({
      actor: auth.session.employee,
      projectId: context.params.id,
    });
    return NextResponse.json(state, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof CrossProjectBoundaryError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ReleasePipelineError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load deployments." },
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

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";
  const projectId = context.params.id;
  const actor = auth.session.employee;

  try {
    if (action === "ensure_staging") {
      const target = await ensureDefaultStagingTarget({ actor, projectId });
      return NextResponse.json({ target }, { status: 200 });
    }

    if (action === "configure_target") {
      const environment =
        body.environment === "production" ? "production" : "staging";
      const providerKind =
        body.providerKind === "configured_webhook"
          ? "configured_webhook"
          : "local_staging";
      const target = await createOrConfigureDeploymentTarget({
        actor,
        projectId,
        name: typeof body.name === "string" ? body.name : "",
        environment,
        providerKind,
        endpointUrl:
          typeof body.endpointUrl === "string" ? body.endpointUrl : undefined,
        credentialValue:
          typeof body.credentialValue === "string"
            ? body.credentialValue
            : undefined,
        enabled: body.enabled === true,
      });
      return NextResponse.json({ target }, { status: 201 });
    }

    if (action === "propose_release") {
      const release = await proposeRelease({
        actor,
        expectedProjectId: projectId,
        jobId: typeof body.jobId === "string" ? body.jobId : "",
        deliveryPackageId:
          typeof body.deliveryPackageId === "string" ? body.deliveryPackageId : "",
        targetId: typeof body.targetId === "string" ? body.targetId : undefined,
      });
      return NextResponse.json({ release }, { status: 201 });
    }

    return NextResponse.json(
      { error: `Unsupported deployment action "${action}".` },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof CrossProjectBoundaryError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ReleasePipelineError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Deployment action failed." },
      { status: 500 }
    );
  }
}
