/** Authoritative arena. Server and both Phaser views share these numbers. */
export const ARENA = {
  // Booth build: 2x the starter (960x540) in each direction, 4x the area, for ~60 players.
  width: 1920,
  height: 1080,
  spawnPadding: 48,
} as const;

export type Obstacle = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Axis-aligned obstacles. Coordinates are top-left. */
export const OBSTACLES: Obstacle[] = [
  // Starter layout scaled 2x…
  { id: "mid-block", x: 840, y: 420, width: 240, height: 240 },
  { id: "left-bar", x: 280, y: 160, width: 320, height: 56 },
  { id: "right-bar", x: 1320, y: 864, width: 320, height: 56 },
  { id: "top-pillar", x: 1440, y: 180, width: 72, height: 260 },
  { id: "bottom-pillar", x: 380, y: 620, width: 72, height: 260 },
  // …plus a few extra hiding spots for a bigger crowd.
  { id: "nw-cube", x: 760, y: 140, width: 96, height: 96 },
  { id: "se-cube", x: 1064, y: 844, width: 96, height: 96 },
  { id: "w-cube", x: 120, y: 470, width: 96, height: 96 },
  { id: "e-cube", x: 1700, y: 514, width: 96, height: 96 },
  { id: "sw-bar", x: 640, y: 940, width: 220, height: 40 },
  { id: "ne-bar", x: 1060, y: 100, width: 220, height: 40 },
];

export const PLAYER_COLORS = [
  0xf43f5e, // rose
  0x22d3ee, // cyan
  0xa3e635, // lime
  0xfbbf24, // amber
  0xa78bfa, // violet
  0xfb7185, // pink
  0x38bdf8, // sky
  0xf97316, // orange
] as const;
