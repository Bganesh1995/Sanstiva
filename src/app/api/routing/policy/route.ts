import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import type { RoutableTaskCategory } from "@/lib/benchmarks/types";
import {
  createAndActivateRoutingPolicy,
  getRoutingPolicyByVersion,
  listRecentRoutingDecisions,
  listRoutingPolicies,
  rollbackRoutingPolicy,
} from "@/lib/routing/policyRepo";
import type {
  CategoryThresholdRule,
  RoutingRankingWeights,
} from "@/lib/routing/types";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const [activePolicy, policies, allDecisions] = await Promise.all([
    getRoutingPolicyByVersion(),
    listRoutingPolicies(15),
    listRecentRoutingDecisions(40),
  ]);

  // Privacy guard: non-admins only see their own routing decision log
  const decisions =
    auth.session.employee.role === "admin"
      ? allDecisions
      : allDecisions.filter((d) => d.actorId === auth.session.employee.id);

  return NextResponse.json(
    { activePolicy, policies, decisions },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:routing:manage",
  });
  if (!auth.ok) return auth.response;

  let body: {
    action?: unknown;
    targetVersion?: unknown;
    policyName?: unknown;
    description?: unknown;
    categoryThresholds?: unknown;
    rankingWeights?: unknown;
    fallbackEnabled?: unknown;
    allowExternalProviders?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "rollback") {
    const res = await rollbackRoutingPolicy({
      actor: auth.session.employee,
      targetVersion:
        typeof body.targetVersion === "number" ? body.targetVersion : undefined,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }
    return NextResponse.json(
      { policy: res.policy },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const current = await getRoutingPolicyByVersion();
  const nextThresholds =
    typeof body.categoryThresholds === "object" && body.categoryThresholds !== null
      ? (body.categoryThresholds as Record<RoutableTaskCategory, CategoryThresholdRule>)
      : current.categoryThresholds;
  const nextWeights =
    typeof body.rankingWeights === "object" && body.rankingWeights !== null
      ? (body.rankingWeights as RoutingRankingWeights)
      : current.rankingWeights;

  const created = await createAndActivateRoutingPolicy({
    actor: auth.session.employee,
    policyName:
      typeof body.policyName === "string" && body.policyName.trim()
        ? body.policyName.trim()
        : `Custom Policy v${current.version + 1}`,
    description:
      typeof body.description === "string"
        ? body.description
        : current.description,
    categoryThresholds: nextThresholds,
    rankingWeights: nextWeights,
    fallbackEnabled:
      typeof body.fallbackEnabled === "boolean"
        ? body.fallbackEnabled
        : current.fallbackEnabled,
    allowExternalProviders: body.allowExternalProviders === true,
  });

  if (!created.ok) {
    return NextResponse.json({ error: created.error }, { status: created.status });
  }

  return NextResponse.json(
    { policy: created.policy },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}
