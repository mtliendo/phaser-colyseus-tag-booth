import type { TupleKey } from "@openfga/sdk";
import { fgaCheck, fgaMode, fgaWrite, initFga, localReason, remoteReady, takeCheckToken } from "./fgaClient.js";

/** FGA rules the host can flip live. Each is a `room:<id>#<rule>@user:*` tuple. */
export type FgaRule = "tagging_on" | "no_tagbacks";
export const FGA_RULES: readonly FgaRule[] = ["tagging_on", "no_tagbacks"];

export type Decision = { allowed: boolean; reason: string; source: "fga" | "local" };

export type FgaStats = {
  checks: number;
  allows: number;
  denies: number;
  writes: number;
  last: string;
};

const WILDCARD = "user:*";
const key = (t: TupleKey) => `${t.object}#${t.relation}@${t.user}`;

/**
 * One instance per Colyseus room.
 *
 * - Keeps a local mirror of every tuple this room wrote (so writes never
 *   duplicate and deletes never miss, and so we can explain a deny).
 * - Serializes writes per room. While a write is in flight, tag checks
 *   pause (the 1.5s tag-back immunity hides that latency).
 * - Caches Check results per (epoch, tagger, target). The epoch bumps after
 *   every write that changes who can tag whom. Movement never touches FGA.
 */
export class RoomFga {
  readonly mode = fgaMode();
  readonly stats: FgaStats = { checks: 0, allows: 0, denies: 0, writes: 0, last: "" };

  private tuples = new Map<string, TupleKey>();
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private epoch = 0;
  private cache = new Map<string, boolean>();
  private inFlight = new Set<string>();
  private pendingJoins: TupleKey[] = [];
  private joinTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly roomId: string,
    private readonly onChange: () => void,
  ) {
    void initFga();
  }

  // ---- ids -------------------------------------------------------------
  room(): string {
    return `room:${this.roomId}`;
  }
  user(sub: string): string {
    return `user:${sub}`;
  }
  player(sub: string): string {
    return `player:${this.roomId}.${sub}`;
  }

  get remote(): boolean {
    return this.mode !== "local" && remoteReady();
  }

  modeLabel(): string {
    if (this.mode === "local") return `local rules (${localReason()})`;
    return remoteReady() ? `${this.mode} · Check + Write live` : `${this.mode} (connecting…)`;
  }

  // ---- mirror reads (local evaluator + deny reasons) --------------------
  private has(object: string, relation: string, user: string): boolean {
    return this.tuples.has(`${object}#${relation}@${user}`);
  }
  ruleOn(rule: FgaRule): boolean {
    return this.has(this.room(), rule, WILDCARD);
  }
  isShielded(sub: string): boolean {
    return this.has(this.player(sub), "shielded", WILDCARD);
  }
  isHost(sub: string): boolean {
    return this.has(this.room(), "host", this.user(sub));
  }

  /** Same logic as fga/model.fga `player#can_tag`, evaluated on the mirror. */
  private localCanTag(taggerSub: string, targetSub: string): Decision {
    const target = this.player(targetSub);
    if (!this.has(target, "room", this.room())) return { allowed: false, reason: "not in room", source: "local" };
    if (!this.has(this.room(), "it", this.user(taggerSub))) return { allowed: false, reason: "not it", source: "local" };
    if (!this.ruleOn("tagging_on")) return { allowed: false, reason: "tagging off", source: "local" };
    if (this.isShielded(targetSub)) return { allowed: false, reason: "shielded", source: "local" };
    if (this.ruleOn("no_tagbacks") && this.has(target, "last_tagged", this.user(taggerSub))) {
      return { allowed: false, reason: "no tag-backs", source: "local" };
    }
    return { allowed: true, reason: "allowed", source: "local" };
  }

  // ---- writes ----------------------------------------------------------
  private mutate(writes: TupleKey[], deletes: TupleKey[], label: string): Promise<void> {
    const w = writes.filter((t) => !this.tuples.has(key(t)));
    const d = deletes.filter((t) => this.tuples.has(key(t)));
    // Drop a tuple that is both deleted and re-written in the same batch.
    const wk = new Set(w.map(key));
    const dk = new Set(d.map(key));
    const writesF = w.filter((t) => !dk.has(key(t)));
    const deletesF = d.filter((t) => !wk.has(key(t)));
    for (const t of deletesF) this.tuples.delete(key(t));
    for (const t of writesF) this.tuples.set(key(t), t);
    if (writesF.length === 0 && deletesF.length === 0) return this.chain;

    this.pending += 1;
    this.epoch += 1;
    this.cache.clear();
    const run = async () => {
      if (this.mode === "local") return;
      await initFga();
      if (!remoteReady()) return;
      for (let i = 0; i < Math.max(writesF.length, deletesF.length); i += 50) {
        await fgaWrite(writesF.slice(i, i + 50), deletesF.slice(i, i + 50));
      }
      this.stats.writes += writesF.length + deletesF.length;
    };
    this.chain = this.chain
      .then(run)
      .catch((error) => {
        console.error(`[fga] write failed (${label}): ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.pending -= 1;
        this.epoch += 1;
        this.cache.clear();
        this.onChange();
      });
    return this.chain;
  }

  /** Host joins: room#host plus the default rules (tagging on). */
  addHost(sub: string): void {
    this.mutate(
      [
        { user: this.user(sub), relation: "host", object: this.room() },
        { user: WILDCARD, relation: "tagging_on", object: this.room() },
      ],
      [],
      "host",
    );
  }

  /** Player joins are batched (QR rush) into one write every 300ms. */
  addPlayer(sub: string): void {
    this.pendingJoins.push(
      { user: this.room(), relation: "room", object: this.player(sub) },
      { user: this.user(sub), relation: "owner", object: this.player(sub) },
    );
    if (this.joinTimer) return;
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null;
      const batch = this.pendingJoins.splice(0);
      this.mutate(batch, [], "joins");
    }, 300);
  }

  private flushJoins(): void {
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    const batch = this.pendingJoins.splice(0);
    if (batch.length) this.mutate(batch, [], "joins");
  }

  private itDeletes(): TupleKey[] {
    return [...this.tuples.values()].filter((t) => t.object === this.room() && t.relation === "it");
  }
  private lastTaggedDeletes(): TupleKey[] {
    return [...this.tuples.values()].filter((t) => t.relation === "last_tagged");
  }

  /** Round start / reassign: exactly one `it`, and clear tag history. */
  setIt(sub: string | null): void {
    this.flushJoins();
    const writes = sub ? [{ user: this.user(sub), relation: "it", object: this.room() }] : [];
    this.mutate(writes, [...this.itDeletes(), ...this.lastTaggedDeletes()], "set it");
  }

  /** One write per successful tag: move `it`, record who tagged whom. */
  recordTag(taggerSub: string, targetSub: string): void {
    this.mutate(
      [
        { user: this.user(targetSub), relation: "it", object: this.room() },
        { user: this.user(targetSub), relation: "last_tagged", object: this.player(taggerSub) },
      ],
      [...this.itDeletes(), ...this.lastTaggedDeletes()],
      "tag",
    );
  }

  setRule(rule: FgaRule, on: boolean): Promise<void> {
    const t = { user: WILDCARD, relation: rule, object: this.room() };
    return on ? this.mutate([t], [], `rule ${rule}`) : this.mutate([], [t], `rule ${rule}`);
  }

  setShield(sub: string, on: boolean): Promise<void> {
    const t = { user: WILDCARD, relation: "shielded", object: this.player(sub) };
    return on ? this.mutate([t], [], "shield") : this.mutate([], [t], "shield");
  }

  /** Host authorization for rule changes: `room#can_change_rules`. */
  async canChangeRules(sub: string): Promise<boolean> {
    await this.chain;
    if (!this.remote) return this.isHost(sub);
    try {
      return await fgaCheck(this.user(sub), "can_change_rules", this.room());
    } catch (error) {
      console.error(`[fga] can_change_rules check failed: ${error instanceof Error ? error.message : error}`);
      return this.isHost(sub);
    }
  }

  // ---- tag decision ----------------------------------------------------
  /**
   * Synchronous answer for the sim loop. `prefetch` asks FGA ahead of time
   * (target is close but not touching) so the answer is cached on contact.
   * Returns false while an answer is still pending.
   */
  decide(taggerSub: string, targetSub: string, names: { tagger: string; target: string }, prefetch: boolean): boolean {
    if (this.pending > 0) return false;

    if (!this.remote) {
      if (prefetch) return false;
      const d = this.localCanTag(taggerSub, targetSub);
      this.record(d, names);
      return d.allowed;
    }

    const k = `${this.epoch}|${taggerSub}|${targetSub}`;
    const cached = this.cache.get(k);
    if (cached !== undefined) {
      return prefetch ? false : cached;
    }
    if (!this.inFlight.has(k) && takeCheckToken()) {
      this.inFlight.add(k);
      const epochAtStart = this.epoch;
      fgaCheck(this.user(taggerSub), "can_tag", this.player(targetSub))
        .then((allowed) => {
          if (this.disposed || epochAtStart !== this.epoch) return;
          this.cache.set(k, allowed);
          const reason = allowed ? "allowed" : this.localCanTag(taggerSub, targetSub).reason;
          this.record({ allowed, reason: allowed ? "allowed" : reason || "denied", source: "fga" }, names);
        })
        .catch((error) => {
          console.error(`[fga] check failed: ${error instanceof Error ? error.message : error}`);
        })
        .finally(() => this.inFlight.delete(k));
    }
    return false;
  }

  private lastLocalLog = new Map<string, number>();
  private record(d: Decision, names: { tagger: string; target: string }): void {
    // Local mode decides every tick; only count each pair once a second.
    if (d.source === "local") {
      const k = `${names.tagger}>${names.target}>${d.allowed}`;
      const now = Date.now();
      if ((this.lastLocalLog.get(k) ?? 0) > now - 1000) return;
      this.lastLocalLog.set(k, now);
    }
    this.stats.checks += 1;
    if (d.allowed) this.stats.allows += 1;
    else this.stats.denies += 1;
    this.stats.last = `${names.tagger} → ${names.target}: ${d.allowed ? "ALLOW" : `DENY (${d.reason})`} · ${d.source === "fga" ? "FGA Check" : "local"}`;
    this.onChange();
  }

  /** Room closed: delete every tuple this room wrote. */
  dispose(): void {
    this.disposed = true;
    if (this.joinTimer) clearTimeout(this.joinTimer);
    const all = [...this.tuples.values()];
    if (all.length === 0 || this.mode === "local") return;
    this.mutate([], all, "cleanup").catch(() => undefined);
  }
}
