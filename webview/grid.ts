/** Size of one city block: towers stand at multiples of C, avenues run halfway between. */
export const C = 80;

/** Deterministic hash of a grid cell to [0, 1). */
export function hash2(i: number, k: number, salt = 0): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(k, 668265263) ^ Math.imul(salt + 1, 362437);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export interface Tower {
  x: number;
  z: number;
  /** Size along x, z and height. */
  w: number;
  d: number;
  h: number;
  color: [number, number, number];
  seed: number;
}

const PALETTE: [number, number, number][] = [
  [0.1, 0.8, 1.0],
  [0.1, 0.8, 1.0],
  [0.15, 0.4, 1.0],
  [0.15, 0.4, 1.0],
  [1.0, 0.2, 0.75],
  [1.0, 0.65, 0.12],
  [0.2, 1.0, 0.55],
];

/** Towers tall enough to carry a text panel. */
export const PANEL_MIN_HEIGHT = 60;

/** The city is a pure function of the cell, so it is endless and the same every time you pass. */
export function towerAt(i: number, k: number): Tower | null {
  const r = hash2(i, k, 0);
  if (r < 0.07) return null; // open plaza
  const chip = r < 0.16; // low memory chip instead of a tower
  const t = hash2(i, k, 1);
  return {
    x: i * C,
    z: k * C,
    w: 36 + hash2(i, k, 2) * 12,
    d: 36 + hash2(i, k, 3) * 12,
    h: chip ? 6 + t * 10 : PANEL_MIN_HEIGHT + t * t * 150,
    color: PALETTE[Math.floor(hash2(i, k, 4) * PALETTE.length)],
    seed: hash2(i, k, 5),
  };
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
