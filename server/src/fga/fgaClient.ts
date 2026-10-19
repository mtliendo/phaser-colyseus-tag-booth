import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConsistencyPreference,
  CredentialsMethod,
  OpenFgaClient,
  type TupleKey,
} from "@openfga/sdk";

/**
 * Process-wide Auth0 FGA (or any OpenFGA-compatible) client.
 *
 * Modes:
 *  - `auth0-fga`: FGA_STORE_ID + FGA_CLIENT_ID + FGA_CLIENT_SECRET set (Auth0 FGA, client credentials).
 *  - `openfga`:   FGA_STORE_ID + FGA_API_URL set, no client credentials (local OpenFGA for dev).
 *  - `local`:     nothing set. Same rules evaluated in memory so the booth still plays.
 *
 * Never logs credential values.
 */
export type FgaMode = "auth0-fga" | "openfga" | "local";

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

export function fgaMode(): FgaMode {
  if (env("FGA_MODE") === "local") return "local";
  if (!env("FGA_STORE_ID")) return "local";
  if (env("FGA_CLIENT_ID") && env("FGA_CLIENT_SECRET")) return "auth0-fga";
  // A credential-less remote only makes sense for a self-hosted OpenFGA, not Auth0 FGA.
  const url = env("FGA_API_URL");
  if (url && !/\.fga\.dev/.test(url)) return "openfga";
  return "local";
}

/** Why we're in local mode, for the host HUD and /health. */
export function localReason(): string {
  if (env("FGA_MODE") === "local") return "FGA_MODE=local";
  if (!env("FGA_STORE_ID")) return "no FGA store configured";
  if (!env("FGA_CLIENT_ID") || !env("FGA_CLIENT_SECRET")) return "FGA_CLIENT_ID/SECRET not set";
  return "FGA unavailable";
}

const here = dirname(fileURLToPath(import.meta.url));
const MODEL_PATH = resolve(here, "../../fga/model.json");

let client: OpenFgaClient | null = null;
let modelId: string | null = null;
let ready: Promise<void> | null = null;
let lastError: string | null = null;

export function fgaStatus(): { mode: FgaMode; modelId: string | null; ready: boolean; error: string | null } {
  return { mode: fgaMode(), modelId, ready: Boolean(client && modelId), error: lastError ?? (fgaMode() === "local" ? localReason() : null) };
}

function buildClient(): OpenFgaClient {
  const mode = fgaMode();
  const apiUrl = env("FGA_API_URL") ?? "https://api.us1.fga.dev";
  const storeId = env("FGA_STORE_ID")!;
  if (mode === "auth0-fga") {
    return new OpenFgaClient({
      apiUrl,
      storeId,
      credentials: {
        method: CredentialsMethod.ClientCredentials,
        config: {
          apiTokenIssuer: env("FGA_API_TOKEN_ISSUER") ?? "auth.fga.dev",
          apiAudience: env("FGA_API_AUDIENCE") ?? "https://api.us1.fga.dev/",
          clientId: env("FGA_CLIENT_ID")!,
          clientSecret: env("FGA_CLIENT_SECRET")!,
        },
      },
    });
  }
  return new OpenFgaClient({ apiUrl, storeId });
}

function sameModel(a: unknown, b: unknown): boolean {
  const norm = (m: any) => JSON.stringify({ s: m?.schema_version, t: m?.type_definitions, c: m?.conditions ?? {} });
  return norm(a) === norm(b);
}

/**
 * Connect once. Uses FGA_MODEL_ID when pinned; otherwise reuses the latest
 * model if it matches fga/model.json, else writes a new model version.
 */
let retryAfter = 0;
export function initFga(): Promise<void> {
  if (fgaMode() === "local") return Promise.resolve();
  if (ready) return ready;
  // After a failed connect, don't hammer the token endpoint on every write.
  if (Date.now() < retryAfter) return Promise.resolve();
  ready = (async () => {
    try {
      const c = buildClient();
      const pinned = env("FGA_MODEL_ID");
      if (pinned) {
        // Probe auth + model once so /health reflects reality.
        await c.readAuthorizationModel({ authorizationModelId: pinned });
        modelId = pinned;
      } else {
        const wanted = JSON.parse(readFileSync(MODEL_PATH, "utf8"));
        let latest: any = null;
        try {
          latest = (await c.readLatestAuthorizationModel()).authorization_model ?? null;
        } catch {
          latest = null;
        }
        if (latest && sameModel(latest, wanted)) {
          modelId = latest.id;
        } else {
          const res = await c.writeAuthorizationModel(wanted);
          modelId = res.authorization_model_id;
          console.log(`[fga] wrote authorization model ${modelId}`);
        }
      }
      c.authorizationModelId = modelId!;
      client = c;
      lastError = null;
      console.log(`[fga] mode=${fgaMode()} model=${modelId}`);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.error(`[fga] init failed (falling back to local rules): ${lastError}`);
      client = null;
      ready = null;
      retryAfter = Date.now() + 30_000;
    }
  })();
  return ready;
}

export function remoteReady(): boolean {
  return Boolean(client && modelId);
}

export async function fgaCheck(user: string, relation: string, object: string): Promise<boolean> {
  if (!client) throw new Error("FGA not ready");
  const res = await client.check(
    { user, relation, object },
    { consistency: ConsistencyPreference.HigherConsistency },
  );
  return Boolean(res.allowed);
}

export async function fgaWrite(writes: TupleKey[], deletes: TupleKey[]): Promise<void> {
  if (!client) throw new Error("FGA not ready");
  if (writes.length === 0 && deletes.length === 0) return;
  await client.write(
    {
      writes: writes.length ? writes : undefined,
      deletes: deletes.length ? deletes : undefined,
    },
    { transaction: { disable: false } },
  );
}

/**
 * Global token bucket so the whole server stays under the Auth0 FGA trial
 * limit (Check 20 rps). We budget 15 rps with a burst of 15.
 */
const CHECK_RPS = Number(env("FGA_CHECK_RPS") ?? 15);
let tokens = CHECK_RPS;
let lastRefill = Date.now();
export function takeCheckToken(): boolean {
  const now = Date.now();
  tokens = Math.min(CHECK_RPS, tokens + ((now - lastRefill) / 1000) * CHECK_RPS);
  lastRefill = now;
  if (tokens < 1) return false;
  tokens -= 1;
  return true;
}
