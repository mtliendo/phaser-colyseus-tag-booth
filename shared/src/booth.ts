/**
 * Public Auth0 tenant host for the booth (it ships in the client bundle and the
 * login URL anyway). Env vars AUTH0_DOMAIN / VITE_AUTH0_DOMAIN override it.
 */
export const BOOTH_AUTH0_DOMAIN = "demo-showcase.us.auth0.com";

/** True when a value looks like a real host (guards against blank/placeholder env). */
export function looksLikeHost(value: string | undefined | null): value is string {
  return typeof value === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value.trim().replace(/^https?:\/\//, "").replace(/\/$/, ""));
}
