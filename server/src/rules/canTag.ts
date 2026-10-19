import type { RoomFga } from "../fga/RoomFga.js";
import type { PlayerState, TagRoomState } from "../rooms/schema.js";

export type TagDecisionContext = {
  nowMs: number;
  state: TagRoomState;
  /** Per-room Auth0 FGA gate (see ../fga/RoomFga.ts). */
  fga: RoomFga;
};

/** Start asking FGA once the target is this many tag radii away. */
const PREFETCH_FACTOR = 2.5;

/**
 * SINGLE TAG-DECISION HOOK
 * ------------------------
 * Every "can A tag B?" answer goes through this function.
 *
 * 1. Local physics first (phase, it, immunity, distance). These run every
 *    tick and never touch the network.
 * 2. Auth0 FGA second: `check(user:<tagger sub>, can_tag, player:<room>.<target sub>)`.
 *    The model (server/fga/model.fga) folds in the live rule tuples the host
 *    flips from /host: tagging_on, no_tagbacks, and per-player shields.
 *    Results are cached per rule epoch; checks start a bit before contact so
 *    the answer is ready when the players touch. Trial limit (20 rps) is
 *    respected by a global token bucket in ../fga/fgaClient.ts.
 */
export function canTag(
  tagger: PlayerState,
  target: PlayerState,
  room: TagDecisionContext,
): boolean {
  const { state, nowMs, fga } = room;
  const rules = state.rules;

  if (state.phase !== "playing") return false;
  if (!rules.allowTag) return false;

  if (!tagger.connected || !target.connected) return false;
  if (!tagger.isIt) return false;
  if (target.isIt) return false;
  if (tagger.sessionId === target.sessionId) return false;
  if (tagger.authSub && tagger.authSub === target.authSub) return false;

  const dx = tagger.x - target.x;
  const dy = tagger.y - target.y;
  const distSq = dx * dx + dy * dy;
  const reach = rules.tagRadius;
  const far = reach * PREFETCH_FACTOR;
  if (distSq > far * far) return false;

  const touching =
    distSq <= reach * reach && nowMs >= tagger.immuneUntilMs && nowMs >= target.immuneUntilMs;

  // --- Auth0 FGA hook ---
  return fga.decide(
    tagger.authSub,
    target.authSub,
    { tagger: tagger.nickname, target: target.nickname },
    !touching,
  );
}
