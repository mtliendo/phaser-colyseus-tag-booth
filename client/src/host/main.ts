import QRCode from "qrcode";
import { startSim } from "./sim";
import type { Room } from "@colyseus/sdk";
import { displayName, guestIdFromSession, initAuth, isGuestMode, login, renderAuthActions } from "../auth";
import { createHostRoom, formatClock } from "../colyseus";
import { createGame } from "../game/createGame";
import { HostScene } from "../game/HostScene";
import { ARENA, SPEED_BOOST, SPEED_NORMAL } from "@tag/shared";
import {
  hexColor,
  listPlayers,
  type SyncedObstacle,
  type SyncedPlayer,
  type SyncedRules,
  type SyncedScore,
  type SyncedState,
} from "../state";

const actions = must("#auth-actions");
const statusEl = must("#host-status");
const timerEl = must("#host-timer");
const lobbyEl = must("#lobby");
const arenaWrap = must("#arena-wrap");
const resultsEl = must("#results");
const roomIdEl = must("#room-id");
const joinUrlEl = must("#join-url");
const qrEl = must<HTMLImageElement>("#qr");
const playerList = must("#player-list");
const liveList = must("#live-list");
const startBtn = must<HTMLButtonElement>("#start-btn");
const lobbyError = must("#lobby-error");
const itBanner = must("#it-banner");
const scoreboard = must("#scoreboard");
const rulesPanels = [...document.querySelectorAll<HTMLElement>("[data-rules-panel]")];
const fgaHuds = [must("#fga-hud"), must("#fga-hud-lobby")];

startSim(must<HTMLCanvasElement>("#sim"), must("#ticker"), () => !lobbyEl.hidden);
const liveTicker = must("#live-ticker");
let lastFga = "";

const session = await initAuth();
renderAuthActions(session, actions);

if (!session.authenticated || !session.token) {
  if (isGuestMode()) {
    statusEl.textContent = "Guest session missing";
    throw new Error("guest session missing");
  }
  statusEl.textContent = "Login required";
  await login();
  throw new Error("redirecting to login");
}

statusEl.textContent = `Host · ${displayName(session)}`;

let room: Room;
try {
  room = await createHostRoom(session.token, guestIdFromSession(session));
} catch (error) {
  statusEl.textContent = "Could not create room";
  showError(error);
  throw error;
}

const joinUrl = `${window.location.origin}/play?room=${room.roomId}`;
roomIdEl.textContent = room.roomId;
joinUrlEl.textContent = joinUrl;
qrEl.src = await QRCode.toDataURL(joinUrl, { margin: 1, width: 512 });

startBtn.addEventListener("click", () => {
  lobbyError.hidden = true;
  try {
    room.send("start");
  } catch (error) {
    showError(error);
  }
});

room.onError((code, message) => {
  showError(new Error(`${code}: ${message}`));
});
room.onMessage("ruleError", (msg: { message?: string }) => {
  showError(new Error(msg?.message ?? "Rule change failed"));
});

function sendRule(type: string, payload: unknown): void {
  try {
    room.send(type, payload);
  } catch (error) {
    showError(error);
  }
}

let lastRulesSig = "";
function renderRules(rules: SyncedRules | undefined): void {
  if (!rules) return;
  // Only rebuild when a rule changes. State patches arrive ~20x/s during a round,
  // and rebuilding every patch swaps the buttons out from under the host's click.
  const rulesSig = `${rules.taggingOn}|${rules.noTagBacks}|${rules.playerSpeed}`;
  if (rulesSig === lastRulesSig) return;
  lastRulesSig = rulesSig;
  const toggles: Array<{ label: string; on: boolean; flip: () => void }> = [
    {
      label: rules.taggingOn ? "Tagging: ON" : "Tagging: OFF",
      on: rules.taggingOn,
      flip: () => sendRule("setFgaRule", { rule: "tagging_on", on: !rules.taggingOn }),
    },
    {
      label: rules.noTagBacks ? "No tag-backs: ON" : "No tag-backs: OFF",
      on: rules.noTagBacks,
      flip: () => sendRule("setFgaRule", { rule: "no_tagbacks", on: !rules.noTagBacks }),
    },
    {
      label: rules.playerSpeed > SPEED_NORMAL ? "Speed boost: ON" : "Speed boost: OFF",
      on: rules.playerSpeed > SPEED_NORMAL,
      flip: () =>
        sendRule("setRule", {
          key: "playerSpeed",
          value: rules.playerSpeed > SPEED_NORMAL ? SPEED_NORMAL : SPEED_BOOST,
        }),
    },
  ];
  for (const panel of rulesPanels) {
    panel.replaceChildren();
    for (const t of toggles) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `btn ${t.on ? "on" : "off"}`;
      b.textContent = t.label;
      b.addEventListener("click", t.flip);
      panel.append(b);
    }
  }
}

let lastFgaSig = "";
function renderFga(state: SyncedState): void {
  const sig = [state.fgaMode, state.fgaChecks, state.fgaAllows, state.fgaDenies, state.fgaWrites, state.fgaLast].join("|");
  if (sig !== lastFgaSig) {
    lastFgaSig = sig;
    for (const hud of fgaHuds) {
      hud.innerHTML =
        `<div class="fga-mode"><strong>Auth0 FGA</strong> · ${escapeHtml(state.fgaMode || "…")}</div>` +
        `<div class="stats">` +
        stat(state.fgaChecks, "checks") + stat(state.fgaAllows, "allowed", "allow") +
        stat(state.fgaDenies, "denied", "deny") + stat(state.fgaWrites, "tuple writes") +
        `</div>` +
        (state.fgaLast
          ? `<div class="last ${state.fgaLast.includes("DENY") ? "deny" : "allow"}">${escapeHtml(state.fgaLast)}</div>`
          : "");
    }
  }
  if (state.fgaLast && state.fgaLast !== lastFga) {
    lastFga = state.fgaLast;
    const li = document.createElement("li");
    li.className = state.fgaLast.includes("DENY") ? "deny" : "allow";
    li.textContent = state.fgaLast;
    liveTicker.prepend(li);
    while (liveTicker.children.length > 6) liveTicker.lastElementChild?.remove();
  }
}

function stat(n: number | undefined, label: string, cls = ""): string {
  return `<div class="stat ${cls}"><b>${n ?? 0}</b><span>${label}</span></div>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const scene = new HostScene();
let game: ReturnType<typeof createGame> | undefined;

room.onStateChange(() => {
  const state = room.state as SyncedState & {
    players: Map<string, SyncedPlayer>;
    obstacles: SyncedObstacle[];
    scores: SyncedScore[];
  };
  renderRules(state.rules);
  renderFga(state);
  const players = listPlayers(state);
  renderPlayerList(playerList, players);
  renderPlayerList(liveList, players);
  startBtn.disabled = players.filter((p) => p.connected).length < 2;
  lobbyEl.classList.toggle("has-players", players.length > 0);

  if (state.phase === "lobby") {
    lobbyEl.hidden = false;
    arenaWrap.hidden = true;
    resultsEl.hidden = true;
    timerEl.hidden = true;
  } else if (state.phase === "playing") {
    lobbyEl.hidden = true;
    arenaWrap.hidden = false;
    resultsEl.hidden = true;
    timerEl.hidden = false;
    timerEl.textContent = formatClock(state.remainingMs);
    const it = players.find((p) => p.isIt);
    itBanner.textContent = it ? `${it.nickname} is IT` : "No one is IT";
    itBanner.classList.toggle("is-it", Boolean(it));
    if (!game) {
      game = createGame("game-container", scene, { width: ARENA.width, height: ARENA.height });
    }
    scene.setSnapshot(players, [...state.obstacles]);
  } else if (state.phase === "results") {
    lobbyEl.hidden = true;
    arenaWrap.hidden = true;
    resultsEl.hidden = false;
    timerEl.hidden = true;
    renderScores([...state.scores]);
    game?.destroy(true);
    game = undefined;
  }
});

const listSigs = new WeakMap<HTMLElement, string>();
function renderPlayerList(list: HTMLElement, players: SyncedPlayer[]): void {
  // Rebuild only when the roster/IT/shield state changes; otherwise just update the
  // time text in place so the shield buttons stay clickable mid-round.
  const sig = players
    .map((p) => [p.sessionId, p.nickname, p.connected, p.isIt, p.shielded, p.color].join(","))
    .join("|");
  if (listSigs.get(list) === sig && players.length > 0) {
    for (const player of players) {
      const t = list.querySelector<HTMLElement>(`[data-time="${CSS.escape(player.sessionId)}"]`);
      if (t) t.textContent = player.isIt ? "IT" : formatMs(player.timeItMs);
    }
    return;
  }
  listSigs.set(list, sig);
  list.replaceChildren();
  if (players.length === 0) {
    const empty = document.createElement("li");
    empty.innerHTML = `<span class="muted">No players yet</span>`;
    list.append(empty);
    return;
  }
  for (const player of players) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = hexColor(player.color);
    name.append(dot, document.createTextNode(player.nickname + (player.connected ? "" : " (away)")));
    const extra = document.createElement("span");
    const time = document.createElement("span");
    time.dataset.time = player.sessionId;
    time.textContent = player.isIt ? "IT" : formatMs(player.timeItMs);
    extra.append(time);
    const shield = document.createElement("button");
    shield.type = "button";
    shield.className = `btn shield-btn ${player.shielded ? "on" : ""}`;
    shield.textContent = player.shielded ? "🛡 on" : "🛡";
    shield.title = "Shield (FGA tuple player#shielded)";
    shield.addEventListener("click", () =>
      sendRule("setShield", { sessionId: player.sessionId, on: !player.shielded }),
    );
    extra.append(shield);
    li.append(name, extra);
    list.append(li);
  }
}

function renderScores(scores: SyncedScore[]): void {
  scoreboard.replaceChildren();
  for (const row of scores) {
    const li = document.createElement("li");
    li.textContent = `${row.place}. ${row.nickname} — ${formatMs(row.timeItMs)} as IT`;
    scoreboard.append(li);
  }
}

function formatMs(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function showError(error: unknown): void {
  lobbyError.hidden = false;
  lobbyError.textContent = error instanceof Error ? error.message : String(error);
}

function must<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}
