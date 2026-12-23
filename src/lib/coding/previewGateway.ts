import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getCodingRuntimeConfig } from "@/lib/config";
import { getAuthorizedCodingPreview } from "./codingRepo";

const BLOCKED_INTERNAL_PORTS = new Set([3000, 5432, 6333, 8080, 8081, 22, 2375, 2376]);
const SENSITIVE_PROXY_HEADERS = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "x-sanctiva-csrf",
  "x-csrf-token",
  "host",
]);

export function validateSeparatePreviewOrigin(portalOrigin: string): {
  ok: boolean;
  previewOrigin: string;
  reason: string | null;
} {
  const cfg = getCodingRuntimeConfig();
  try {
    const pUrl = new URL(cfg.previewOrigin);
    const sUrl = new URL(portalOrigin);
    if (pUrl.origin === sUrl.origin || pUrl.hostname === sUrl.hostname) {
      return {
        ok: false,
        previewOrigin: cfg.previewOrigin,
        reason: `Preview origin (${pUrl.origin}) must use a distinct hostname from portal (${sUrl.origin}) so cookies are isolated.`,
      };
    }
    return { ok: true, previewOrigin: cfg.previewOrigin, reason: null };
  } catch {
    return {
      ok: true,
      previewOrigin: cfg.previewOrigin,
      reason: null,
    };
  }
}

export function validatePreviewUpstreamTarget(
  targetHost: string | null,
  targetPort: number | null
): { ok: true; baseUrl: string } | { ok: false; reason: string } {
  if (!targetHost || !targetPort || !Number.isInteger(targetPort)) {
    return { ok: false, reason: "Preview upstream host/port is not configured." };
  }
  const normalizedHost = targetHost.trim().toLowerCase();
  if (
    normalizedHost === "169.254.169.254" ||
    normalizedHost.startsWith("169.254.") ||
    normalizedHost === "metadata.google.internal" ||
    normalizedHost === "sanctiva-db" ||
    normalizedHost === "sanctiva-brain" ||
    normalizedHost === "sanctiva-knowledge"
  ) {
    return {
      ok: false,
      reason: `Blocked unsafe preview upstream host "${targetHost}" (internal service / metadata SSRF protection).`,
    };
  }
  if (normalizedHost !== "127.0.0.1" && normalizedHost !== "::1") {
    return {
      ok: false,
      reason: `Blocked non-loopback preview upstream "${targetHost}". Previews only bind local sandbox interfaces.`,
    };
  }
  if (BLOCKED_INTERNAL_PORTS.has(targetPort) || targetPort < 3100 || targetPort > 3999) {
    return {
      ok: false,
      reason: `Blocked protected internal Sanctiva port ${targetPort}; preview targets must stay within 3100-3999.`,
    };
  }
  return { ok: true, baseUrl: `http://${normalizedHost}:${targetPort}` };
}

export function sanitizeHeadersForPreviewProxy(incoming: Headers): Headers {
  const cleaned = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (SENSITIVE_PROXY_HEADERS.has(lower) || lower.startsWith("x-sanctiva-")) {
      return;
    }
    cleaned.set(key, value);
  });
  return cleaned;
}

export function buildPreviewSecurityResponseHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy":
      "sandbox allow-scripts allow-forms; frame-ancestors 'self' http://127.0.0.1:3000 http://localhost:3000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  };
}

export async function proxyAuthenticatedPreviewRequest(input: {
  actor: AuthenticatedEmployee;
  previewId: string;
  subPath: string;
  method: string;
  headers: Headers;
  body?: ArrayBuffer | null;
}): Promise<Response> {
  const auth = await getAuthorizedCodingPreview(input.actor, input.previewId);
  if (!auth.ok) {
    return new Response(
      JSON.stringify({
        error: auth.error,
        code: auth.status === 410 ? "PREVIEW_EXPIRED" : "PREVIEW_FORBIDDEN",
      }),
      {
        status: auth.status,
        headers: {
          "Content-Type": "application/json",
          ...buildPreviewSecurityResponseHeaders(),
        },
      }
    );
  }

  const preview = auth.preview;
  if (preview.status !== "running") {
    return new Response(
      JSON.stringify({
        error:
          preview.blockerReason ??
          `Preview is not running (current status="${preview.status}").`,
        status: preview.status,
        previewUrl: preview.previewUrl,
        expiresAt: preview.expiresAt,
      }),
      {
        status: preview.status === "blocked" ? 503 : 409,
        headers: {
          "Content-Type": "application/json",
          ...buildPreviewSecurityResponseHeaders(),
        },
      }
    );
  }

  const upstreamCheck = validatePreviewUpstreamTarget(
    preview.targetHost,
    preview.targetPort
  );
  if (!upstreamCheck.ok) {
    return new Response(JSON.stringify({ error: upstreamCheck.reason }), {
      status: 403,
      headers: {
        "Content-Type": "application/json",
        ...buildPreviewSecurityResponseHeaders(),
      },
    });
  }

  const cleanSubPath = input.subPath.replace(/^\/+/, "");
  const upstreamUrl = `${upstreamCheck.baseUrl}/${cleanSubPath}`;
  const proxyHeaders = sanitizeHeadersForPreviewProxy(input.headers);

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: input.method,
      headers: proxyHeaders,
      body:
        input.method !== "GET" && input.method !== "HEAD" && input.body
          ? input.body
          : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      return new Response(
        JSON.stringify({ error: "Preview upstream redirects are blocked." }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            ...buildPreviewSecurityResponseHeaders(),
          },
        }
      );
    }

    const resHeaders = new Headers(buildPreviewSecurityResponseHeaders());
    const ct = upstreamRes.headers.get("content-type");
    if (ct) resHeaders.set("Content-Type", ct);
    // Explicitly strip any Set-Cookie from generated preview app
    const buf = await upstreamRes.arrayBuffer();
    return new Response(buf, {
      status: upstreamRes.status,
      headers: resHeaders,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: `Preview container unreachable: ${err instanceof Error ? err.message : String(err)}`,
      }),
      {
        status: 502,
        headers: {
          "Content-Type": "application/json",
          ...buildPreviewSecurityResponseHeaders(),
        },
      }
    );
  }
}
