import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  activateOrUpdateModelApproval,
  reviewCapabilityProfile,
} from "@/lib/benchmarks/activationService";
import type { RoutableTaskCategory } from "@/lib/benchmarks/types";
import { getModelRegistryEntryById } from "@/lib/models/registryService";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:approve",
  });
  if (!auth.ok) return auth.response;

  let body: {
    action?: unknown;
    profileId?: unknown;
    approvedCategories?: unknown;
    reason?: unknown;
    humanReviewStatus?: unknown;
    reviewNotes?: unknown;
    caseVerdicts?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";

  if (action === "review_profile") {
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const status = body.humanReviewStatus;
    if (
      !profileId ||
      (status !== "approved" && status !== "rejected" && status !== "needs_changes")
    ) {
      return NextResponse.json(
        {
          error:
            'review_profile requires profileId and humanReviewStatus ("approved" | "rejected" | "needs_changes").',
        },
        { status: 400 }
      );
    }

    const revRes = await reviewCapabilityProfile({
      actor: auth.session.employee,
      profileId,
      humanReviewStatus: status,
      reviewNotes: typeof body.reviewNotes === "string" ? body.reviewNotes : undefined,
      caseVerdicts: Array.isArray(body.caseVerdicts)
        ? (body.caseVerdicts as Array<{
            resultId: number;
            verdict: "approved" | "rejected";
          }>)
        : undefined,
    });

    if (!revRes.ok) {
      return NextResponse.json({ error: revRes.error }, { status: revRes.status });
    }
    return NextResponse.json(
      { profile: revRes.profile },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (
    action !== "approve" &&
    action !== "restrict" &&
    action !== "disable" &&
    action !== "rollback"
  ) {
    return NextResponse.json(
      {
        error:
          'action must be one of "review_profile", "approve", "restrict", "disable", or "rollback".',
      },
      { status: 400 }
    );
  }

  const res = await activateOrUpdateModelApproval({
    actor: auth.session.employee,
    modelId: context.params.id,
    profileId: typeof body.profileId === "string" ? body.profileId.trim() : undefined,
    action,
    approvedCategories: Array.isArray(body.approvedCategories)
      ? (body.approvedCategories as RoutableTaskCategory[])
      : undefined,
    reason: typeof body.reason === "string" ? body.reason : undefined,
  });

  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, code: res.code },
      { status: res.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { model } = await getModelRegistryEntryById(context.params.id, req.signal);
  return NextResponse.json(
    {
      state: res.state,
      approvedCategories: res.approvedCategories,
      model,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
