import * as THREE from 'three';
import type { TextKind } from '../src/events.ts';
import { C } from './grid.ts';
import { type Flight, HOVER_DIST, type Slot } from './flight.ts';
import { wrapClamped } from './wrap.ts';

const W = 1024;
const H = 704;
const PAD = 28;
const HEADER = 62;
const LINE = 50;
const FONT = '600 40px Menlo, Monaco, Consolas, "Courier New", monospace';
const ROWS = Math.floor((H - HEADER - 16) / LINE);

/** Text goes on towers at least this far ahead, so there is time to read it. */
const MIN_AHEAD = 100;
/** How many blocks ahead to look for a tower. */
const LOOKAHEAD = 6;
const TYPE_RATE = 320; // characters per second
const TYPE_RANGE = 280; // start typing once the tower is this close
const POOL = 14;
const MAX_QUEUE = 90;

const COLORS: Record<TextKind, string> = {
  text: '#dcfbff',
  tool: '#ffc54d',
  result: '#62e6a0',
  prompt: '#ff74d8',
};
const MAX_ROWS: Record<TextKind, number> = { text: ROWS * 3, tool: 4, result: 7, prompt: 4 };

interface Row {
  kind: TextKind;
  text: string;
}

const rowChars = (rows: Row[]) => rows.reduce((n, r) => n + r.text.length + 1, 0);

class Panel {
  readonly mesh: THREE.Mesh;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private mat: THREE.MeshBasicMaterial;
  rows: Row[] = [];
  typed = 0;
  slot: Slot | null = null;
  cursor = false;
  /** The camera slows and turns toward this panel as it passes. */
  linger = false;
  private drawnTyped = -1;
  private drawnBlink = false;
  private sinceDraw = 1;
  private tag = '';
  private accent = '#3cf';

  constructor(maxAnisotropy: number) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = maxAnisotropy;
    this.mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, opacity: 0 });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
  }

  get free(): boolean {
    return this.slot === null;
  }

  attach(slot: Slot): void {
    this.slot = slot;
    this.rows = [];
    this.typed = 0;
    this.cursor = false;
    this.linger = false;
    this.drawnTyped = -1;
    this.mat.opacity = 0;
    const [r, g, b] = slot.color;
    this.accent = `rgb(${Math.round(60 + r * 195)},${Math.round(60 + g * 195)},${Math.round(60 + b * 195)})`;
    this.tag = '0x' + ((slot.idx * 2654435761) >>> 16).toString(16).toUpperCase().padStart(4, '0');
    this.mesh.position.copy(slot.pos);
    this.mesh.rotation.y = Math.atan2(slot.normal.x, slot.normal.z);
    this.mesh.scale.set(slot.width, (slot.width * H) / W, 1);
    this.mesh.visible = true;
  }

  release(): void {
    this.slot = null;
    this.mesh.visible = false;
  }

  /** Keeps the newest rows that fit, leaving `spare` rows free at the bottom. */
  fit(spare: number): void {
    while (this.rows.length > ROWS - spare) {
      const gone = this.rows.shift()!;
      this.typed = Math.max(0, this.typed - gone.text.length - 1);
    }
    this.drawnTyped = -1;
  }

  update(dt: number, time: number, typing: boolean): void {
    this.mat.opacity = Math.min(1, this.mat.opacity + dt * 2);
    const total = rowChars(this.rows);
    if (typing && this.typed < total) this.typed = Math.min(total, this.typed + TYPE_RATE * dt);
    const blink = this.cursor && Math.floor(time * 2.5) % 2 === 0;
    this.sinceDraw += dt;
    const changed = Math.floor(this.typed) !== this.drawnTyped || blink !== this.drawnBlink;
    if (changed && this.sinceDraw >= 0.05) this.draw(total, blink);
  }

  private draw(total: number, blink: boolean): void {
    const ctx = this.ctx;
    this.sinceDraw = 0;
    this.drawnTyped = Math.floor(this.typed);
    this.drawnBlink = blink;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0, 5, 12, 0.92)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = this.accent;
    ctx.fillRect(0, 0, W, HEADER - 10);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, H - 4);

    ctx.font = FONT;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = this.accent;
    ctx.fillText('CLAUDE // ' + this.tag, PAD, 40);
    if (this.cursor) {
      const label = 'INPUT REQUIRED';
      ctx.fillStyle = COLORS.prompt;
      ctx.fillText(label, W - PAD - ctx.measureText(label).width, 40);
    }

    const cw = ctx.measureText('M').width;
    let remaining = this.drawnTyped;
    let y = HEADER + LINE - 10;
    let caretX = PAD;
    let caretY = y;
    for (const row of this.rows) {
      if (remaining <= 0) break;
      const shown = row.text.slice(0, remaining);
      ctx.fillStyle = COLORS[row.kind];
      ctx.fillText(shown, PAD, y);
      caretX = PAD + shown.length * cw;
      caretY = y;
      remaining -= row.text.length + 1;
      y += LINE;
    }
    if (this.typed < total) {
      // Typing caret rides the end of the line being written.
      ctx.fillStyle = COLORS.text;
      ctx.fillRect(caretX + 2, caretY - 32, cw * 0.8, 40);
    } else if (this.cursor) {
      ctx.fillStyle = COLORS.prompt;
      ctx.fillText('>', PAD, y);
      if (blink) ctx.fillRect(PAD + cw * 2, y - 32, cw * 0.9, 40);
    }
    this.tex.needsUpdate = true;
  }
}

export interface Hover {
  panel: Panel;
  /** Path distance at which the camera is level with the hover point. */
  sStop: number;
  point: THREE.Vector3;
  face: THREE.Vector3;
}

/** Puts incoming text on tower faces ahead of the camera, and manages the tower we stop at for input. */
export class Billboards {
  private panels: Panel[] = [];
  private queue: Row[] = [];
  /** Recent rows, to rebuild the prompt tower if the last message is already behind us. */
  private history: Row[] = [];
  private fill: Panel | null = null;
  private nextIdx = 0;
  /** Counts towers given queued text, so that every other one is lingered at. */
  private filled = 0;
  private cols: number;
  hover: Hover | null = null;

  constructor(
    scene: THREE.Scene,
    private flight: Flight,
    maxAnisotropy: number,
  ) {
    for (let i = 0; i < POOL; i++) {
      const p = new Panel(maxAnisotropy);
      this.panels.push(p);
      scene.add(p.mesh);
    }
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = FONT;
    this.cols = Math.floor((W - PAD * 2) / ctx.measureText('M').width);
  }

  private toRows(kind: TextKind, text: string): Row[] {
    const body = kind === 'prompt' ? '> ' + text : text;
    return wrapClamped(body, this.cols, MAX_ROWS[kind]).map((t) => ({ kind, text: t }));
  }

  enqueue(kind: TextKind, text: string): void {
    const rows = this.toRows(kind, text);
    if (!rows.length) return;
    if (this.queue.length || this.history.length) rows.unshift({ kind, text: '' });
    this.queue.push(...rows);
    this.history.push(...rows);
    if (this.history.length > ROWS) this.history.splice(0, this.history.length - ROWS);
    // Falling behind: drop the oldest tool output first, then the oldest of anything.
    while (this.queue.length > MAX_QUEUE) {
      const i = this.queue.findIndex((r) => r.kind === 'result');
      this.queue.splice(i >= 0 ? i : 0, 1);
    }
  }

  /** Next free tower face at least `minAhead` beyond the camera, in path order. */
  private claim(minAhead: number): Panel | null {
    const panel = this.panels.find((p) => p.free);
    if (!panel) return null;
    const odo = this.flight.odo;
    const from = Math.max(this.nextIdx, Math.floor(odo / C) * 2);
    const to = (Math.floor(odo / C) + LOOKAHEAD) * 2;
    for (let idx = from; idx < to; idx++) {
      const slot = this.flight.slot(idx >> 1, (idx & 1) as 0 | 1);
      if (!slot || slot.sFace - odo < minAhead) continue;
      this.nextIdx = idx + 1;
      panel.attach(slot);
      return panel;
    }
    return null;
  }

  private place(): void {
    const odo = this.flight.odo;
    while (this.queue.length) {
      const f = this.fill;
      const open = f && f.slot && f.rows.length < ROWS && f.slot.sFace - odo > 50 && f !== this.hover?.panel;
      if (!open) {
        this.fill = this.claim(MIN_AHEAD);
        if (!this.fill) return;
        this.fill.linger = this.filled++ % 2 === 0;
        // A fresh tower should not start with a blank spacer row.
        while (this.queue.length && this.queue[0].text === '') this.queue.shift();
        continue;
      }
      f.rows.push(this.queue.shift()!);
    }
  }

  /** Claude is waiting on the user: pick the tower to stop at and show the cursor there. */
  beginHover(reason?: string): void {
    if (this.hover) return;
    this.place();
    const odo = this.flight.odo;
    let panel = this.fill;
    const usable = panel && panel.slot && !this.queue.length && panel.slot.sFace - HOVER_DIST - odo >= 20;
    if (!usable) {
      panel = this.claim(HOVER_DIST + 40);
      if (!panel) return;
      panel.rows = this.history.length ? [...this.history] : [{ kind: 'text', text: 'READY.' }];
      while (panel.rows.length && panel.rows[0].text === '') panel.rows.shift();
      this.queue = [];
    }
    const p = panel!;
    if (reason) p.rows.push({ kind: 'tool', text: '' }, ...this.toRows('tool', reason));
    p.fit(2);
    p.cursor = true;
    this.fill = null;
    const slot = p.slot!;
    this.hover = { panel: p, sStop: slot.sFace - HOVER_DIST, point: slot.hover, face: slot.pos };
  }

  /** The user answered: show what they typed where the cursor was. */
  typePrompt(text: string): boolean {
    if (!this.hover) return false;
    const p = this.hover.panel;
    p.cursor = false;
    p.rows.push(...this.toRows('prompt', text));
    p.fit(0);
    return true;
  }

  endHover(): void {
    if (!this.hover) return;
    this.hover.panel.cursor = false;
    this.hover.panel.fit(0);
    this.hover = null;
  }

  /** The nearest tower ahead that is worth slowing down to read, if any. */
  focus(): Slot | null {
    const odo = this.flight.odo;
    let best: Slot | null = null;
    for (const p of this.panels) {
      if (!p.slot || !p.linger || !p.rows.length || p === this.hover?.panel) continue;
      if (p.slot.sFace <= odo) continue;
      if (!best || p.slot.sFace < best.sFace) best = p.slot;
    }
    return best;
  }

  clear(): void {
    this.queue = [];
    this.history = [];
    this.fill = null;
    this.hover = null;
    for (const p of this.panels) p.release();
  }

  update(dt: number, time: number): void {
    const odo = this.flight.odo;
    for (const p of this.panels) {
      if (p.slot && odo > p.slot.sFace + 4 && p !== this.hover?.panel) {
        if (p === this.fill) this.fill = null;
        p.release();
      }
    }
    this.place();
    for (const p of this.panels) {
      if (p.slot) p.update(dt, time, p.slot.sFace - odo < TYPE_RANGE);
    }
  }
}
