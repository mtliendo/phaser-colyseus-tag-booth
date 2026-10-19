/**
 * Live-tunable tag rules. These values live on the Colyseus room state so a
 * later agent can patch them mid-game (host controls) and/or consult OpenFGA
 * inside `canTag()` before applying a tag.
 */
export type RulesConfig = {
  /** Round length in milliseconds. Default: 90 seconds. */
  roundDurationMs: number;
  /** After a successful tag, neither player can tag again until this elapses. */
  tagBackImmunityMs: number;
  /** Movement speed in world units per second. */
  playerSpeed: number;
  /** Distance at which a tag registers (center-to-center). */
  tagRadius: number;
  /** Player body radius used for wall collision. */
  playerRadius: number;
  /** Master switch for tagging. Flip this from host controls later. */
  allowTag: boolean;
  /** When true, the host `setRule` message is accepted. Off in this starter. */
  allowLiveRuleChanges: boolean;
  /** Minimum players required to start a round. */
  minPlayersToStart: number;
  /** Mirror of the FGA rule tuple room#tagging_on@user:* (display only; FGA decides). */
  taggingOn: boolean;
  /** Mirror of the FGA rule tuple room#no_tagbacks@user:* (display only; FGA decides). */
  noTagBacks: boolean;
};

export const DEFAULT_RULES: RulesConfig = {
  roundDurationMs: 90_000,
  tagBackImmunityMs: 1_500,
  playerSpeed: 240,
  tagRadius: 40,
  playerRadius: 16,
  allowTag: true,
  allowLiveRuleChanges: true,
  minPlayersToStart: 2,
  taggingOn: true,
  noTagBacks: false,
};

export const DEV_RULES: Partial<RulesConfig> = {
  // Keep the same gameplay; the sim script uses a shorter wait, not a shorter round.
};

/** Local (non-FGA) rules the host may patch with `setRule`. */
export const LIVE_RULE_KEYS = ["playerSpeed", "tagRadius", "tagBackImmunityMs"] as const;
export const SPEED_NORMAL = 240;
export const SPEED_BOOST = 360;
