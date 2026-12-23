import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { updateModelRuntimeConfiguration } from "@/lib/benchmarks/activationService";
import {
  listCapabilityProfiles,
  listModelApprovalHistory,
} from "@/lib/benchmarks/benchmarksRepo";
import {
  getModelRegistryEntryById,
  removeModelRegistryEntry,
} from "@/lib/models/registryService";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const modelId = context.params.id;
  const [{ model, readiness }, profiles, history] = await Promise.all([
    getModelRegistryEntryById(modelId, req.signal),
    listCapabilityProfiles(modelId, 20),
    listModelApprovalHistory(modelId, 25),
  ]);

  if (!model) {
    return NextResponse.json(
      { error: `Model "${modelId}" not found.`, code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  return NextResponse.json(
    { model, readiness, profiles, history },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:approve",
  });
  if (!auth.ok) return auth.response;

  let body: {
    endpointUrl?: string | null;
    configuredContextLimit?: number;
    dataLocationPolicy?: "local_only" | "private_network";
    hardwareTier?: string;
    generationDefaults?: { temperature?: number; maxOutputTokens?: number };
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const res = await updateModelRuntimeConfiguration({
    actor: auth.session.employee,
    modelId: context.params.id,
    endpointUrl: body.endpointUrl,
    configuredContextLimit: body.configuredContextLimit,
    dataLocationPolicy: body.dataLocationPolicy,
    hardwareTier: body.hardwareTier,
    generationDefaults: body.generationDefaults,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  const { model } = await getModelRegistryEntryById(context.params.id, req.signal);
  return NextResponse.json(
    { markedStale: res.markedStale, model },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:approve",
  });
  if (!auth.ok) return auth.response;

  let deleteFile = false;
  try {
    const body = (await req.json()) as { deleteFile?: unknown };
    deleteFile = Boolean(body?.deleteFile);
  } catch {
    // Optional body omitted
  }

  const res = await removeModelRegistryEntry({
    modelId: context.params.id,
    deleteFile,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  await recordAuditEvent({
    actorId: auth.session.employee.id,
    actorRole: auth.session.employee.role,
    action: "model.removed",
    resourceType: "model",
    resourceId: context.params.id,
    decision: "allow",
    reason: res.deletedFile
      ? `Removed model "${context.params.id}" from registry and deleted GGUF file from vault.`
      : `Removed model "${context.params.id}" from registry.`,
    metadata: {
      deletedFile: res.deletedFile,
      prunedFromConfig: res.prunedFromConfig,
    },
  });

  return NextResponse.json(res, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
