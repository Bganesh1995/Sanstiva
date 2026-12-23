import type {
  GrantPermission,
  ResourceVisibility,
} from "@/lib/auth/types";
import type { ProjectStatus, TaskStatus } from "@/lib/persistence/types";

export function parseProjectStatus(raw: unknown): ProjectStatus | null {
  if (
    raw === "active" ||
    raw === "at_risk" ||
    raw === "blocked" ||
    raw === "completed" ||
    raw === "on_hold"
  ) {
    return raw;
  }
  return null;
}

export function parseVisibility(raw: unknown): ResourceVisibility | null {
  if (raw === "private" || raw === "department" || raw === "shared") {
    return raw;
  }
  return null;
}

export function parseGrantPermission(raw: unknown): GrantPermission | null {
  if (raw === "read" || raw === "write" || raw === "admin") {
    return raw;
  }
  return null;
}

export function parseTaskStatus(raw: unknown): TaskStatus | null {
  if (
    raw === "queued" ||
    raw === "running" ||
    raw === "awaiting_approval" ||
    raw === "completed" ||
    raw === "cancelled" ||
    raw === "failed"
  ) {
    return raw;
  }
  return null;
}
