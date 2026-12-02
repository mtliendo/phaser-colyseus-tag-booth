import { CloseCode, Room, ServerError } from "colyseus";
import type { Client } from "colyseus";
import {
  ARENA,
  DEFAULT_RULES,
  MessageType,
  OBSTACLES,
  PLAYER_COLORS,
  RoomPhase,
  sanitizeNickname,
  type InputMessage,
  type JoinOptions,
  type SetNicknameMessage,
  type SetRuleMessage,
  type SetFgaRuleMessage,
  type SetShieldMessage,
  LIVE_RULE_KEYS,
} from "@tag/shared";
import { FGA_RULES, RoomFga } from "../fga/RoomFga.js";
import { verifyJoinToken, type AuthIdentity } from "../auth/verifyToken.js";
import { canTag } from "../rules/canTag.js";
import { moveWithCollisions, randomSpawn } from "../sim/physics.js";
import {
  ObstacleState,
  PlayerState,
  RulesState,
  ScoreState,
  TagRoomState,
} from "./schema.js";

const TICK_MS = 50;
const RECONNECT_SECONDS = 30;

type Occupant = {
  role: "host" | "player";
  authSub: string;
  input: { dx: number; dy: number };
};

/**
 * Authoritative tag room.
 *
 * Clients send input; this room simulates a fixed tick and broadcasts schema
 * state. Tag permission is exclusively `canTag()` in ../rules/canTag.ts.
 */
export class TagRoom extends Room<{ state: TagRoomState }> {
  maxClients = 64; // booth crowd (~60 players + host); load-tested to 75
  state = new TagRoomState();

  private occupants = new Map<string, Occupant>();
  private hostAuthSub: string | null = null;
  private colorCursor = 0;
  private fga!: RoomFga;

  onCreate(): void {
    this.fga = new RoomFga(this.roomId, () => this.syncFgaStats());
    this.state.fgaMode = this.fga.modeLabel();
    this.state.phase = RoomPhase.lobby;
    this.state.hostSessionId = "";
    this.state.itSessionId = "";
    this.state.remainingMs = DEFAULT_RULES.roundDurationMs;
    this.state.roundEndsAtMs = 0;
    this.state.mapWidth = ARENA.width;
    this.state.mapHeight = ARENA.height;
    this.state.rules = this.buildRules();

    for (const obstacle of OBSTACLES) {
      const row = new ObstacleState();
      row.id = obstacle.id;
      row.x = obstacle.x;
      row.y = obstacle.y;
      row.width = obstacle.width;
      row.height = obstacle.height;
      this.state.obstacles.push(row);
    }

    this.onMessage(MessageType.input, (client, message: InputMessage) => {
      this.onInput(client, message);
    });
    this.onMessage(MessageType.start, (client) => {
      this.onStart(client);
    });
    this.onMessage(MessageType.setNickname, (client, message: SetNicknameMessage) => {
      this.onSetNickname(client, message);
    });
    this.onMessage(MessageType.setRule, (client, message: SetRuleMessage) => {
      void this.onSetRule(client, message);
    });
    this.onMessage(MessageType.setFgaRule, (client, message: SetFgaRuleMessage) => {
      void this.onSetFgaRule(client, message);
    });
    this.onMessage(MessageType.setShield, (client, message: SetShieldMessage) => {
      void this.onSetShield(client, message);
    });

    this.setSimulationInterval((delta) => this.tick(delta), TICK_MS);
  }

  /**
   * Reject unauthenticated joins unless AUTH_MODE=guest.
   * `options.token` is the Auth0 access token, a `guest:<id>:<nick>` token,
   * or a `dev:` token when that path is enabled.
   */
  async onAuth(_client: Client, options: JoinOptions): Promise<AuthIdentity> {
    try {
      return await verifyJoinToken(options?.token, options);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unauthorized";
      throw new ServerError(401, reason);
    }
  }

  onJoin(client: Client, options: JoinOptions, auth: AuthIdentity): void {
    const role = options?.role === "host" ? "host" : "player";

    if (role === "host") {
      if (this.hostAuthSub !== null && this.hostAuthSub !== auth.sub) {
        throw new ServerError(403, "Only the original host can reclaim this room");
      }
      if (this.hostAuthSub === null && this.state.players.size > 0) {
        throw new ServerError(403, "Only the original host can claim this room");
      }
      if (this.state.hostSessionId && this.state.hostSessionId !== client.sessionId) {
        const existing = this.clients.find((c) => c.sessionId === this.state.hostSessionId);
        if (existing) {
          throw new ServerError(409, "This room already has a host");
        }
      }
      this.hostAuthSub = auth.sub;
      this.state.hostSessionId = client.sessionId;
      this.occupants.set(client.sessionId, { role: "host", authSub: auth.sub, input: { dx: 0, dy: 0 } });
      this.fga.addHost(auth.sub);
      return;
    }

    const existing = this.findPlayerByAuth(auth.sub);
    if (existing) {
      // Reconnect: take over the existing player slot.
      this.state.players.delete(existing.sessionId);
      existing.sessionId = client.sessionId;
      existing.connected = true;
      existing.nickname = sanitizeNickname(options?.nickname || existing.nickname || auth.nickname);
      this.state.players.set(client.sessionId, existing);
      if (this.state.itSessionId === existing.sessionId || existing.isIt) {
        this.state.itSessionId = client.sessionId;
        existing.isIt = true;
      }
      this.occupants.set(client.sessionId, { role: "player", authSub: auth.sub, input: { dx: 0, dy: 0 } });
      return;
    }

    if (this.state.phase === RoomPhase.results) {
      throw new ServerError(409, "This round is already over");
    }

    const player = new PlayerState();
    player.sessionId = client.sessionId;
    player.authSub = auth.sub;
    player.nickname = sanitizeNickname(options?.nickname || auth.nickname);
    player.color = PLAYER_COLORS[this.colorCursor % PLAYER_COLORS.length]!;
    this.colorCursor += 1;
    player.isIt = false;
    player.connected = true;
    player.immuneUntilMs = 0;
    player.timeItMs = 0;
    player.shielded = false;

    const occupied = [...this.state.players.values()].map((p) => ({ x: p.x, y: p.y }));
    const spawn = randomSpawn(this.state.rules.playerRadius, OBSTACLES, occupied);
    player.x = spawn.x;
    player.y = spawn.y;

    this.state.players.set(client.sessionId, player);
    this.occupants.set(client.sessionId, { role: "player", authSub: auth.sub, input: { dx: 0, dy: 0 } });
    this.fga.addPlayer(auth.sub);
  }

  onDispose(): void {
    this.fga.dispose();
  }

  async onLeave(client: Client, code?: number): Promise<void> {
    const occupant = this.occupants.get(client.sessionId);
    const player = this.state.players.get(client.sessionId);

    if (player) {
      player.connected = false;
    }

    if (code !== CloseCode.CONSENTED) {
      try {
        await this.allowReconnection(client, RECONNECT_SECONDS);
        if (player) player.connected = true;
        return;
      } catch {
        // Reconnect window expired or leave was consented.
      }
    }

    this.occupants.delete(client.sessionId);

    if (occupant?.role === "host" && this.state.hostSessionId === client.sessionId) {
      this.state.hostSessionId = "";
    }

    if (player) {
      const wasIt = player.isIt || this.state.itSessionId === client.sessionId;
      this.state.players.delete(client.sessionId);
      if (wasIt && this.state.phase === RoomPhase.playing) {
        this.reassignIt();
      }
    }

    if (
      this.state.phase === RoomPhase.playing &&
      this.connectedPlayerCount() === 0
    ) {
      this.finishRound();
    }
  }

  private onInput(client: Client, message: InputMessage): void {
    const occupant = this.occupants.get(client.sessionId);
    if (!occupant || occupant.role !== "player") return;
    if (this.state.phase !== RoomPhase.playing) return;
    occupant.input.dx = clampAxis(message?.dx);
    occupant.input.dy = clampAxis(message?.dy);
  }

  private onStart(client: Client): void {
    const occupant = this.occupants.get(client.sessionId);
    if (
      client.sessionId !== this.state.hostSessionId ||
      !occupant ||
      occupant.role !== "host" ||
      occupant.authSub !== this.hostAuthSub
    ) {
      client.send("ruleError", { message: "Only the host can start the round" });
      return;
    }
    if (this.state.phase !== RoomPhase.lobby) {
      client.send("ruleError", { message: "Round already started" });
      return;
    }
    if (this.connectedPlayerCount() < this.state.rules.minPlayersToStart) {
      client.send("ruleError", {
        message: `Need at least ${this.state.rules.minPlayersToStart} players`,
      });
      return;
    }

    this.state.scores.clear();
    for (const player of this.state.players.values()) {
      player.timeItMs = 0;
      player.isIt = false;
      player.immuneUntilMs = 0;
    }

    const it = this.pickRandomConnectedPlayer();
    if (!it) {
      throw new ServerError(400, "No players to start");
    }
    it.isIt = true;
    this.state.itSessionId = it.sessionId;
    it.immuneUntilMs = Date.now() + this.state.rules.tagBackImmunityMs;
    this.fga.setIt(it.authSub);

    this.state.phase = RoomPhase.playing;
    this.state.remainingMs = this.state.rules.roundDurationMs;
    this.state.roundEndsAtMs = Date.now() + this.state.rules.roundDurationMs;
  }

  private onSetNickname(client: Client, message: SetNicknameMessage): void {
    const player = this.state.players.get(client.sessionId);
    if (!player) return;
    player.nickname = sanitizeNickname(message?.nickname || player.nickname);
  }

  /**
   * Host live rules (local physics knobs). FGA-backed rules go through
   * `setFgaRule` / `setShield` below. Host-only, authorized by FGA
   * `room#can_change_rules`.
   */
  private async onSetRule(client: Client, message: SetRuleMessage): Promise<void> {
    if (!(await this.authorizeHost(client))) return;
    if (!this.state.rules.allowLiveRuleChanges) return;
    const key = message?.key;
    const value = message?.value;
    if (typeof key !== "string" || !(LIVE_RULE_KEYS as readonly string[]).includes(key)) {
      client.send("ruleError", { message: "Unknown rule" });
      return;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5000) {
      client.send("ruleError", { message: "Rule value out of range" });
      return;
    }
    (this.state.rules as unknown as Record<string, unknown>)[key] = value;
  }

  private async onSetFgaRule(client: Client, message: SetFgaRuleMessage): Promise<void> {
    if (!(await this.authorizeHost(client))) return;
    const rule = message?.rule;
    if (!FGA_RULES.includes(rule)) {
      client.send("ruleError", { message: "Unknown FGA rule" });
      return;
    }
    const on = Boolean(message?.on);
    await this.fga.setRule(rule, on);
    if (rule === "tagging_on") this.state.rules.taggingOn = on;
    if (rule === "no_tagbacks") this.state.rules.noTagBacks = on;
  }

  private async onSetShield(client: Client, message: SetShieldMessage): Promise<void> {
    if (!(await this.authorizeHost(client))) return;
    const player = this.state.players.get(String(message?.sessionId ?? ""));
    if (!player) return;
    const on = Boolean(message?.on);
    await this.fga.setShield(player.authSub, on);
    player.shielded = on;
  }

  /** Host session + FGA `can_change_rules` on the room. */
  private async authorizeHost(client: Client): Promise<boolean> {
    const occupant = this.occupants.get(client.sessionId);
    if (
      client.sessionId !== this.state.hostSessionId ||
      !occupant ||
      occupant.role !== "host" ||
      occupant.authSub !== this.hostAuthSub
    ) {
      client.send("ruleError", { message: "Only the host can change rules" });
      return false;
    }
    const ok = await this.fga.canChangeRules(occupant.authSub);
    if (!ok) client.send("ruleError", { message: "FGA denied can_change_rules" });
    return ok;
  }

  private syncFgaStats(): void {
    if (!this.fga) return;
    const s = this.fga.stats;
    this.state.fgaMode = this.fga.modeLabel();
    this.state.fgaChecks = s.checks;
    this.state.fgaAllows = s.allows;
    this.state.fgaDenies = s.denies;
    this.state.fgaWrites = s.writes;
    this.state.fgaLast = s.last;
  }

  private tick(delta: number): void {
    if (this.state.phase !== RoomPhase.playing) return;

    const now = Date.now();
    const dt = Math.min(delta, 100) / 1000;
    this.state.remainingMs = Math.max(0, this.state.roundEndsAtMs - now);

    const speed = this.state.rules.playerSpeed;
    const radius = this.state.rules.playerRadius;

    for (const [sessionId, player] of this.state.players) {
      if (!player.connected) continue;
      const occupant = this.occupants.get(sessionId);
      if (!occupant) continue;
      const { dx, dy } = occupant.input;
      const mag = Math.hypot(dx, dy);
      if (mag > 0) {
        const vx = (dx / mag) * speed * dt;
        const vy = (dy / mag) * speed * dt;
        const next = moveWithCollisions(player.x, player.y, vx, vy, radius, OBSTACLES);
        player.x = next.x;
        player.y = next.y;
      }
      if (player.isIt) {
        player.timeItMs += Math.min(delta, 100);
      }
    }

    this.resolveTags(now);

    if (this.state.remainingMs <= 0) {
      this.finishRound();
    }
  }

  private resolveTags(nowMs: number): void {
    const it = this.state.players.get(this.state.itSessionId);
    if (!it || !it.connected) {
      this.reassignIt();
      return;
    }

    for (const target of this.state.players.values()) {
      if (!canTag(it, target, { nowMs, state: this.state, fga: this.fga })) continue;
      this.transferIt(it, target, nowMs);
      break;
    }
  }

  private transferIt(tagger: PlayerState, target: PlayerState, nowMs: number): void {
    tagger.isIt = false;
    target.isIt = true;
    this.state.itSessionId = target.sessionId;
    const immune = nowMs + this.state.rules.tagBackImmunityMs;
    tagger.immuneUntilMs = immune;
    target.immuneUntilMs = immune;
    this.fga.recordTag(tagger.authSub, target.authSub);
  }

  private reassignIt(): void {
    const next = this.pickRandomConnectedPlayer();
    for (const player of this.state.players.values()) {
      player.isIt = false;
    }
    if (!next) {
      this.state.itSessionId = "";
      this.fga.setIt(null);
      if (this.state.phase === RoomPhase.playing) {
        this.finishRound();
      }
      return;
    }
    next.isIt = true;
    this.state.itSessionId = next.sessionId;
    next.immuneUntilMs = Date.now() + this.state.rules.tagBackImmunityMs;
    this.fga.setIt(next.authSub);
  }

  private finishRound(): void {
    this.state.phase = RoomPhase.results;
    this.state.remainingMs = 0;
    this.state.roundEndsAtMs = 0;

    const ranked = [...this.state.players.values()].sort((a, b) => a.timeItMs - b.timeItMs);
    this.state.scores.clear();
    ranked.forEach((player, index) => {
      const row = new ScoreState();
      row.sessionId = player.sessionId;
      row.nickname = player.nickname;
      row.timeItMs = player.timeItMs;
      row.place = index + 1;
      this.state.scores.push(row);
    });
  }

  private pickRandomConnectedPlayer(): PlayerState | undefined {
    const connected = [...this.state.players.values()].filter((p) => p.connected);
    if (connected.length === 0) return undefined;
    return connected[Math.floor(Math.random() * connected.length)];
  }

  private connectedPlayerCount(): number {
    return [...this.state.players.values()].filter((p) => p.connected).length;
  }

  private findPlayerByAuth(authSub: string): PlayerState | undefined {
    return [...this.state.players.values()].find((p) => p.authSub === authSub);
  }

  private buildRules(): RulesState {
    const rules = new RulesState();
    rules.roundDurationMs = DEFAULT_RULES.roundDurationMs;
    rules.tagBackImmunityMs = DEFAULT_RULES.tagBackImmunityMs;
    rules.playerSpeed = DEFAULT_RULES.playerSpeed;
    rules.tagRadius = DEFAULT_RULES.tagRadius;
    rules.playerRadius = DEFAULT_RULES.playerRadius;
    rules.allowTag = DEFAULT_RULES.allowTag;
    rules.allowLiveRuleChanges = DEFAULT_RULES.allowLiveRuleChanges;
    rules.minPlayersToStart = DEFAULT_RULES.minPlayersToStart;
    rules.taggingOn = DEFAULT_RULES.taggingOn;
    rules.noTagBacks = DEFAULT_RULES.noTagBacks;
    return rules;
  }
}

function clampAxis(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.max(-1, Math.min(1, n));
}

