import crypto from "crypto";
import http from "http";
import { dbQuery, getPgPool } from "../src/lib/db/pool";

const BASE_URL = process.env.LOAD_BASE_URL || "http://127.0.0.1:3000";
const OIDC_PORT = Number(process.env.LOAD_OIDC_PORT || 3996);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

function startMockOidcIdp() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  jwk.kid = "load-phase8-key";
  jwk.use = "sig";
  jwk.alg = "RS256";
  const authCodes = new Map<string, { nonce: string }>();

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", `http://127.0.0.1:${OIDC_PORT}`);
    if (u.pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: `http://127.0.0.1:${OIDC_PORT}`,
          authorization_endpoint: `http://127.0.0.1:${OIDC_PORT}/authorize`,
          token_endpoint: `http://127.0.0.1:${OIDC_PORT}/token`,
          jwks_uri: `http://127.0.0.1:${OIDC_PORT}/jwks`,
        })
      );
      return;
    }
    if (u.pathname === "/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (u.pathname === "/authorize") {
      const code = crypto.randomBytes(12).toString("hex");
      authCodes.set(code, { nonce: u.searchParams.get("nonce") || "" });
      res.writeHead(302, {
        Location: `${u.searchParams.get("redirect_uri")}?code=${encodeURIComponent(
          code
        )}&state=${encodeURIComponent(u.searchParams.get("state") || "")}`,
      });
      res.end();
      return;
    }
    if (u.pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const entry = authCodes.get(params.get("code") || "");
      if (!entry) {
        res.writeHead(400);
        res.end("bad code");
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const headerB64 = Buffer.from(
        JSON.stringify({ alg: "RS256", typ: "JWT", kid: "load-phase8-key" })
      ).toString("base64url");
      const payloadB64 = Buffer.from(
        JSON.stringify({
          iss: `http://127.0.0.1:${OIDC_PORT}`,
          aud: process.env.OIDC_CLIENT_ID || "sanctiva-verify8-client",
          sub: "oidc-load8",
          email: "loadtest.load8@sanctiva.local",
          name: "Load Tester",
          department: "engineering",
          groups: ["platform-eng"],
          roles: ["employee"],
          nonce: entry.nonce,
          iat: now,
          exp: now + 300,
        })
      ).toString("base64url");
      const sig = crypto
        .sign("RSA-SHA256", Buffer.from(`${headerB64}.${payloadB64}`), privateKey)
        .toString("base64url");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id_token: `${headerB64}.${payloadB64}.${sig}`,
          access_token: "at",
          token_type: "Bearer",
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return server;
}

class ClientSession {
  cookies = new Map<string, string>();
  capture(res: Response) {
    const h = res.headers as unknown as { getSetCookie?: () => string[] };
    for (const raw of h.getSetCookie ? h.getSetCookie() : []) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  async fetch(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    if (this.cookies.size > 0) {
      headers.set(
        "Cookie",
        Array.from(this.cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join("; ")
      );
    }
    if (["POST", "PUT", "PATCH", "DELETE"].includes((init.method || "GET").toUpperCase())) {
      headers.set("X-Sanctiva-CSRF", decodeURIComponent(this.cookies.get("sanctiva_csrf") || ""));
    }
    const res = await fetch(`${BASE_URL}${pathname}`, { ...init, headers, redirect: "manual" });
    this.capture(res);
    return res;
  }
}

async function runControlPlaneSweep(client: ClientSession, concurrency: number, rounds = 3) {
  const latencies: number[] = [];
  let okCount = 0;
  let errorCount = 0;
  const started = Date.now();

  for (let r = 0; r < rounds; r++) {
    const batch = Array.from({ length: concurrency }, async (_, i) => {
      const t0 = Date.now();
      const endpoint = i % 3 === 0 ? "/api/projects" : i % 3 === 1 ? "/api/tasks" : "/api/coordination";
      const res = await client.fetch(endpoint);
      await res.arrayBuffer();
      const dt = Date.now() - t0;
      latencies.push(dt);
      if (res.status === 200) okCount += 1;
      else errorCount += 1;
    });
    await Promise.all(batch);
  }

  const totalWallMs = Math.max(1, Date.now() - started);
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    concurrency,
    requests: latencies.length,
    okCount,
    errorCount,
    rps: Math.round(((latencies.length * 1000) / totalWallMs) * 10) / 10,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

async function runInferenceWave(client: ClientSession, burstSize: number) {
  const latencies: number[] = [];
  const statuses: Record<number, number> = {};
  let retryAfterSeen = false;
  const started = Date.now();

  await Promise.all(
    Array.from({ length: burstSize }, async (_, idx) => {
      const t0 = Date.now();
      const res = await client.fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxOutputTokens: 96,
          messages: [
            {
              role: "user",
              content: `List 5 concise operational resilience checks for node #${idx}.`,
            },
          ],
        }),
      });
      if (res.status === 429 && res.headers.get("retry-after")) {
        retryAfterSeen = true;
      }
      await res.arrayBuffer();
      latencies.push(Date.now() - t0);
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
    })
  );

  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    burstSize,
    wallMs: Date.now() - started,
    statuses,
    retryAfterSeen,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

async function main() {
  const idp = startMockOidcIdp();
  await new Promise<void>((resolve) => idp.listen(OIDC_PORT, "127.0.0.1", resolve));

  try {
    const client = new ClientSession();
    const r1 = await client.fetch("/api/auth/oidc/login?redirectTo=/");
    const r2 = await fetch(r1.headers.get("location")!, { redirect: "manual" });
    const cb = new URL(r2.headers.get("location")!);
    await client.fetch(`${cb.pathname}${cb.search}`);

    const controlPlaneResults = [];
    for (const c of [1, 4, 8, 12]) {
      controlPlaneResults.push(await runControlPlaneSweep(client, c, 3));
    }

    const inferenceResults = [];
    for (const burst of [1, 2, 4, 8, 12]) {
      inferenceResults.push(await runInferenceWave(client, burst));
    }

    // Verify zero stuck scheduler slots after 12-request overload wave
    const recoveryRes = await client.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Reply READY." }],
      }),
    });
    await recoveryRes.arrayBuffer();

    const overloadAt8Or12 = inferenceResults.some((w) => (w.statuses[429] ?? 0) > 0);
    if (!overloadAt8Or12) {
      throw new Error("Expected predictable HTTP 429 overload responses when burst exceeds maxConcurrent=1 + maxQueueSize=4.");
    }
    if (recoveryRes.status !== 200) {
      throw new Error(`Scheduler did not recover after overload wave: HTTP ${recoveryRes.status}`);
    }

    console.log(
      "LOAD_TEST_JSON=" +
        JSON.stringify({
          controlPlaneResults,
          inferenceResults,
          postOverloadRecoveryStatus: recoveryRes.status,
        }, null, 2)
    );
  } finally {
    await dbQuery(`DELETE FROM employees WHERE email = 'loadtest.load8@sanctiva.local'`).catch(() => undefined);
    await getPgPool().end().catch(() => undefined);
    idp.close();
  }
}

main().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
