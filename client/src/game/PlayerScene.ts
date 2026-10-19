import Phaser from "phaser";
import { ARENA } from "@tag/shared";
import type { SyncedObstacle, SyncedPlayer } from "../state";
import { drawBackground, drawObstacles, pruneSprites, upsertPlayerSprite } from "./drawArena";

export class PlayerScene extends Phaser.Scene {
  private sprites = new Map<string, Phaser.GameObjects.Container>();
  private snapshot: { players: SyncedPlayer[]; obstacles: SyncedObstacle[]; me?: string } = {
    players: [],
    obstacles: [],
  };
  private paintedObstacles = false;

  constructor() {
    super({ key: "player" });
  }

  setSnapshot(players: SyncedPlayer[], obstacles: SyncedObstacle[], me?: string): void {
    this.snapshot = { players, obstacles, me };
  }

  create(): void {
    drawBackground(this, ARENA.width, ARENA.height);
    this.cameras.main.setBounds(0, 0, ARENA.width, ARENA.height);
    this.fitZoom();
    this.scale.on("resize", () => this.fitZoom());
  }

  /** Show ~VIEW_H world units vertically, never more than the arena in either axis. */
  private fitZoom(): void {
    const { width, height } = this.scale.gameSize;
    if (!width || !height) return;
    const VIEW_H = 460;
    const zoom = Math.max(height / VIEW_H, width / ARENA.width, height / ARENA.height);
    this.cameras.main.setSize(width, height);
    this.cameras.main.setZoom(zoom);
  }

  update(): void {
    if (!this.paintedObstacles && this.snapshot.obstacles.length > 0) {
      drawObstacles(this, this.snapshot.obstacles);
      this.paintedObstacles = true;
    }

    const living = new Set<string>();
    for (const player of this.snapshot.players) {
      living.add(player.sessionId);
      upsertPlayerSprite(this, this.sprites, player, player.sessionId === this.snapshot.me);
    }
    pruneSprites(this.sprites, living);

    const me = this.snapshot.players.find((p) => p.sessionId === this.snapshot.me);
    if (me) {
      this.cameras.main.centerOn(me.x, me.y);
    }
  }
}
