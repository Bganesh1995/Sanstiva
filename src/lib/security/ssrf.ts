import dns from "dns/promises";
import net from "net";

export interface OutboundUrlCheckOptions {
  /** Optional explicit host or host:port allowlist (lowercased). If provided and empty, all targets are denied. */
  allowlist?: Set<string>;
  /** Require https:// for any non-loopback hostname (default true). */
  requireHttpsNonLoopback?: boolean;
  /** Allow private LAN / loopback targets (e.g. local inference/Qdrant or explicit local webhook allowlist). */
  allowPrivateNetwork?: boolean;
  /** Resolve DNS for non-IP hostnames and verify returned IPs are not cloud-metadata or disallowed ranges. */
  resolveDns?: boolean;
}

export type OutboundUrlCheckResult =
  | { ok: true; normalizedUrl: string; parsedUrl: URL }
  | { ok: false; error: string };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function stripIpv6Brackets(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function isNonStandardNumericIpLiteral(hostname: string): boolean {
  const clean = stripIpv6Brackets(hostname);
  if (/^\d+$/.test(clean) || /^0x[0-9a-f]+$/i.test(clean)) return true;
  const parts = clean.split(".");
  if (parts.length === 4 && parts.some((p) => /^0[0-7]+$/.test(p) || /^0x/i.test(p))) {
    return true;
  }
  return false;
}

/**
 * Returns true if IPv4/IPv6 address belongs to cloud metadata, unspecified,
 * multicast, CGNAT, or link-local ranges that must NEVER be contacted via SSRF.
 */
export function isBlockedMetadataOrReservedIp(rawIp: string): boolean {
  let ip = stripIpv6Brackets(rawIp);
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
  }

  if (net.isIPv4(ip)) {
    const octets = ip.split(".").map(Number);
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8 ("this network")
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 cloud metadata & APIPA
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10 (incl. Alibaba metadata 100.100.100.200)
    if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip.startsWith("fe80:") || ip.startsWith("ff")) {
      return true; // Unspecified, link-local (AWS IPv6 metadata fd00:ec2::254 also caught below), multicast
    }
    if (ip.startsWith("fd00:ec2:") || ip.startsWith("fe8")) {
      return true;
    }
    return false;
  }

  return false;
}

export function isLoopbackIpOrHost(hostname: string): boolean {
  let clean = stripIpv6Brackets(hostname);
  if (clean.startsWith("::ffff:")) clean = clean.slice(7);
  if (LOOPBACK_HOSTS.has(clean)) return true;
  if (net.isIPv4(clean)) {
    return clean.startsWith("127.");
  }
  return false;
}

export function isPrivateNetworkIp(rawIp: string): boolean {
  let ip = stripIpv6Brackets(rawIp);
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (isLoopbackIpOrHost(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (net.isIPv6(ip)) {
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
  }
  return false;
}

/**
 * Validates outbound HTTP/HTTPS URLs against protocol smuggling, embedded
 * credentials, non-canonical numeric IP literals, metadata/reserved IPs,
 * allowlist membership, and DNS-rebinding targets.
 */
export async function validateOutboundUrlWithSsrfGuard(
  rawUrl: string,
  options: OutboundUrlCheckOptions = {}
): Promise<OutboundUrlCheckResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1F\x7F]/.test(trimmed)) {
    return { ok: false, error: "Invalid URL: contains empty or control characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid outbound URL." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: `Unsupported outbound protocol "${parsed.protocol}". Only http/https are permitted.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "Outbound URL must not embed credentials.",
    };
  }

  const hostLower = stripIpv6Brackets(parsed.hostname);
  const hostPortLower = parsed.host.toLowerCase();

  if (isNonStandardNumericIpLiteral(hostLower)) {
    return {
      ok: false,
      error: "Non-canonical numeric/hex/octal IP literals are blocked.",
    };
  }

  if (net.isIP(hostLower) && isBlockedMetadataOrReservedIp(hostLower)) {
    return {
      ok: false,
      error: `Target IP "${hostLower}" is in a blocked metadata or reserved range.`,
    };
  }

  if (options.allowlist !== undefined) {
    if (options.allowlist.size === 0) {
      return {
        ok: false,
        error: "No outbound target hosts are allowlisted.",
      };
    }
    if (!options.allowlist.has(hostLower) && !options.allowlist.has(hostPortLower)) {
      return {
        ok: false,
        error: `Target host "${parsed.host}" is not in the configured allowlist.`,
      };
    }
  }

  const requireHttpsNonLoopback = options.requireHttpsNonLoopback ?? true;
  if (
    requireHttpsNonLoopback &&
    parsed.protocol === "http:" &&
    !isLoopbackIpOrHost(hostLower)
  ) {
    return {
      ok: false,
      error: "Non-loopback outbound targets must use https:// transport security.",
    };
  }

  const allowPrivate = options.allowPrivateNetwork ?? false;
  if (!allowPrivate && net.isIP(hostLower) && isPrivateNetworkIp(hostLower)) {
    return {
      ok: false,
      error: `Private or loopback IP "${hostLower}" is not allowed without explicit policy permission.`,
    };
  }

  if (options.resolveDns !== false && !net.isIP(hostLower)) {
    try {
      const resolved = await dns.lookup(hostLower, { all: true });
      for (const entry of resolved) {
        if (isBlockedMetadataOrReservedIp(entry.address)) {
          return {
            ok: false,
            error: `Resolved IP "${entry.address}" for "${hostLower}" falls in a blocked metadata or reserved range.`,
          };
        }
        if (!allowPrivate && isPrivateNetworkIp(entry.address)) {
          return {
            ok: false,
            error: `Resolved private IP "${entry.address}" for "${hostLower}" violates outbound SSRF policy.`,
          };
        }
      }
    } catch {
      // Allow allowlisted local aliases (e.g. Docker container names in test/sandbox DNS) only when allowlisted
      if (!options.allowlist) {
        return {
          ok: false,
          error: `Could not safely resolve outbound host "${hostLower}".`,
        };
      }
    }
  }

  return { ok: true, normalizedUrl: parsed.toString(), parsedUrl: parsed };
}

/**
 * Outbound fetch wrapper enforcing redirect: "error" so SSRF redirect chains
 * (301/302/307/308) can never bypass host/IP allowlists.
 */
export async function safeOutboundFetch(
  url: string,
  init: RequestInit = {},
  ssrfCheck?: OutboundUrlCheckOptions
): Promise<Response> {
  let targetUrl = url;
  if (ssrfCheck) {
    const check = await validateOutboundUrlWithSsrfGuard(url, ssrfCheck);
    if (!check.ok) {
      throw new Error(`SSRF_BLOCKED: ${check.error}`);
    }
    targetUrl = check.normalizedUrl;
  }

  return fetch(targetUrl, {
    ...init,
    redirect: "error",
  });
}
