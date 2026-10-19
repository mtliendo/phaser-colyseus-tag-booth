import { SPEED_NORMAL } from "@tag/shared";
export type SyncedPlayer = {
  sessionId: string;
  authSub: string;
  nickname: string;
  color: number;
  x: number;
  y: number;
  isIt: boolean;
  connected: boolean;
  immuneUntilMs: number;
  timeItMs: number;
  shielded?: boolean;
};

export type SyncedObstacle = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SyncedScore = {
  sessionId: string;
  nickname: string;
  timeItMs: number;
  place: number;
};

export type SyncedState = {
  phase: string;
  hostSessionId: string;
  itSessionId: string;
  remainingMs: number;
  players: Map<string, SyncedPlayer>;
  obstacles: SyncedObstacle[];
  scores: SyncedScore[];
  mapWidth: number;
  mapHeight: number;
  rules: SyncedRules;
  fgaMode: string;
  fgaChecks: number;
  fgaAllows: number;
  fgaDenies: number;
  fgaWrites: number;
  fgaLast: string;
};

export type SyncedRules = {
  playerSpeed: number;
  tagRadius: number;
  tagBackImmunityMs: number;
  taggingOn: boolean;
  noTagBacks: boolean;
};

export function describeRules(rules: SyncedRules | undefined): string {
  if (!rules) return "";
  const parts = [
    rules.taggingOn ? "Tagging ON" : "Tagging OFF",
    rules.noTagBacks ? "No tag-backs" : "Tag-backs OK",
    rules.playerSpeed > SPEED_NORMAL ? "Speed boost" : "Normal speed",
  ];
  return parts.join(" · ");
}

export function hexColor(value: number): string {
  return `#${value.toString(16).padStart(6, "0")}`;
}

export function listPlayers(state: { players: Map<string, SyncedPlayer> }): SyncedPlayer[] {
  return [...state.players.values()];
}
