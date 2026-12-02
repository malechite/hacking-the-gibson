import * as THREE from 'three';
import { C, mulberry32, PANEL_MIN_HEIGHT, towerAt } from './grid.ts';

/** Corner radius of the flight path. */
const R = 30;
/** How far in front of a tower face the camera hovers while waiting for input. */
export const HOVER_DIST = 27;
/** Height of the centre of a text panel. */
export const PANEL_Y = 36;

/** A tower face beside the flight path that can carry a text panel. */
export interface Slot {
  /** Orders slots along the path. */
  idx: number;
  /** Path distance at which the camera is level with the face. */
  sFace: number;
  pos: THREE.Vector3;
  normal: THREE.Vector3;
  width: number;
  hover: THREE.Vector3;
  color: [number, number, number];
}

/**
 * The route through the city: a walk over avenue intersections, one block per step,
 * with rounded corners. Distance along it (`odo`) is the only moving part.
 */
export class Flight {
  /** Intersections, as grid coordinates. way[0] has absolute index `base`. */
  private way: [number, number][] = [
    [0, 0],
    [0, 1],
  ];
  private base = 0;
  private sinceTurn = 0;
  private rng = mulberry32(1995);
  odo = 0;

  private w(n: number): [number, number] {
    while (this.base + this.way.length - 1 < n) this.extend();
    return this.way[n - this.base];
  }

  private extend(): void {
    const a = this.way[this.way.length - 2];
    const b = this.way[this.way.length - 1];
    let di = b[0] - a[0];
    let dk = b[1] - a[1];
    if (this.sinceTurn >= 2 && this.rng() < 0.3) {
      [di, dk] = this.rng() < 0.5 ? [-dk, di] : [dk, -di];
      this.sinceTurn = 0;
    } else {
      this.sinceTurn++;
    }
    this.way.push([b[0] + di, b[1] + dk]);
  }

  /** Drop intersections well behind the camera. */
  trim(): void {
    const keepFrom = Math.floor(this.odo / C) - 2;
    while (this.base < keepFrom) {
      this.way.shift();
      this.base++;
    }
  }

  private dir(n: number): [number, number] {
    const a = this.w(n);
    const b = this.w(n + 1);
    return [b[0] - a[0], b[1] - a[1]];
  }

  /** Position on the path at distance s (y is left at 0). */
  point(s: number, out: THREE.Vector3): THREE.Vector3 {
    const n = Math.round(s / C);
    const ds = s - n * C;
    if (n - 1 >= this.base && Math.abs(ds) < R) {
      const din = this.dir(n - 1);
      const dout = this.dir(n);
      if (din[0] !== dout[0] || din[1] !== dout[1]) {
        const wp = this.w(n);
        const wx = (wp[0] + 0.5) * C;
        const wz = (wp[1] + 0.5) * C;
        const t = (ds + R) / (2 * R);
        const a = (1 - t) * (1 - t);
        const c = t * t;
        // Quadratic Bezier from R before the corner to R after it; the corner is the control point.
        return out.set(wx - a * R * din[0] + c * R * dout[0], 0, wz - a * R * din[1] + c * R * dout[1]);
      }
    }
    const seg = Math.max(this.base, Math.floor(s / C));
    const f = s / C - seg;
    const a = this.w(seg);
    const b = this.w(seg + 1);
    return out.set((a[0] + (b[0] - a[0]) * f + 0.5) * C, 0, (a[1] + (b[1] - a[1]) * f + 0.5) * C);
  }

  /** The tower face on one side of path segment n that looks back toward the oncoming camera. */
  slot(n: number, side: 0 | 1): Slot | null {
    if (n < this.base) return null;
    const a = this.w(n);
    const [ti, tk] = this.dir(n);
    const sign = side === 0 ? -1 : 1;
    // Segment midpoint is at grid coordinate a + t/2 + 0.5; step half a block sideways to reach a tower.
    const ci = a[0] + 0.5 + ti * 0.5 + sign * -tk * 0.5;
    const ck = a[1] + 0.5 + tk * 0.5 + sign * ti * 0.5;
    const tower = towerAt(Math.round(ci), Math.round(ck));
    if (!tower || tower.h < PANEL_MIN_HEIGHT) return null;
    const along = ti !== 0 ? tower.w : tower.d;
    const across = ti !== 0 ? tower.d : tower.w;
    const off = along / 2 + 0.5;
    const pos = new THREE.Vector3(tower.x - ti * off, PANEL_Y, tower.z - tk * off);
    const normal = new THREE.Vector3(-ti, 0, -tk);
    return {
      idx: n * 2 + side,
      sFace: n * C + C / 2 - along / 2,
      pos,
      normal,
      width: across - 4,
      hover: pos.clone().addScaledVector(normal, HOVER_DIST),
      color: tower.color,
    };
  }
}
