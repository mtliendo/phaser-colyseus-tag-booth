/** Authoritative arena. Server and both Phaser views share these numbers. */
export const ARENA = {
  // Booth build sized for 3-8 players (typically 3-5): 1200x675, still 16:9.
  width: 1200,
  height: 675,
  spawnPadding: 40,
} as const;

export type Obstacle = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Axis-aligned obstacles. Coordinates are top-left. Gaps are all >= 3 player widths. */
export const OBSTACLES: Obstacle[] = [
  { id: "mid-block", x: 540, y: 278, width: 120, height: 120 },
  { id: "nw-bar", x: 170, y: 120, width: 200, height: 36 },
  { id: "se-bar", x: 830, y: 520, width: 200, height: 36 },
  { id: "ne-pillar", x: 900, y: 110, width: 44, height: 160 },
  { id: "sw-pillar", x: 256, y: 405, width: 44, height: 160 },
  { id: "w-cube", x: 80, y: 300, width: 60, height: 60 },
  { id: "e-cube", x: 1060, y: 315, width: 60, height: 60 },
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
