import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { DEMO, DEMO_LENGTH } from '../src/demo.ts';
import type { GibsonEvent, GibsonState, ToWebview } from '../src/events.ts';
import { City, FOG_DENSITY } from './city.ts';
import { Flight } from './flight.ts';
import { Billboards } from './towerText.ts';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

const SPEED: Record<GibsonState, number> = { running: 38, background: 30, idle: 14, waiting: 38 };
/** After the user answers, linger this long so their prompt can be seen typing. */
const DEPART_HOLD = 1.3;

/** Passing a tower with text on it: the glance builds over this stretch of path ahead of the face... */
const GAZE_IN: [number, number] = [170, 110];
/** ...and lets go over this one, so the camera is looking down the avenue again as it goes by. */
const GAZE_OUT: [number, number] = [60, 24];
/** Fraction of cruise speed shed at the height of a glance. */
const GAZE_SLOW = 0.42;
/** How far the look target is pulled from the avenue toward the tower. */
const GAZE_TURN = 0.5;
/** Lean into the glance, in radians. */
const GAZE_ROLL = 0.05;

const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

const CRT = {
  uniforms: { tDiffuse: { value: null }, uLines: { value: 600 }, uFringe: { value: 0.004 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uLines;
    uniform float uFringe;
    varying vec2 vUv;
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 off = c * r2 * uFringe;
      vec3 col = vec3(
        texture2D(tDiffuse, vUv + off).r,
        texture2D(tDiffuse, vUv).g,
        texture2D(tDiffuse, vUv - off).b);
      col *= 0.93 + 0.07 * sin(vUv.y * uLines * 3.14159);
      col *= 1.0 - r2 * 0.9;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

class Gibson {
  private renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(62, 1, 0.5, 900);
  private composer: EffectComposer;
  private crt: ShaderPass;
  private glow: UnrealBloomPass;
  private city: City;
  private flight = new Flight();
  private boards: Billboards;
  private hud = document.createElement('div');

  private state: GibsonState = 'idle';
  private jobs = 0;
  private speedMul = 1;
  private bloom = true;
  private time = 0;
  private v = 0;
  private hoverBlend = 0;
  private holdUntil = 0;
  private roll = 0;
  private gaze = 0;
  private gazeAt = new THREE.Vector3();
  private look = new THREE.Vector3();
  private lookReady = false;

  private p = new THREE.Vector3();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private target = new THREE.Vector3();

  constructor() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setClearColor(0x000000);
    document.body.appendChild(this.renderer.domElement);
    this.scene.fog = new THREE.FogExp2(0x000000, FOG_DENSITY);

    this.city = new City(this.scene);
    this.boards = new Billboards(this.scene, this.flight, this.renderer.capabilities.getMaxAnisotropy());

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.glow = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.38, 0.35, 0.3);
    this.composer.addPass(this.glow);
    this.crt = new ShaderPass(CRT);
    this.composer.addPass(this.crt);
    this.composer.addPass(new OutputPass());

    const s = this.hud.style;
    s.position = 'fixed';
    s.left = '12px';
    s.bottom = '10px';
    s.font = '11px Menlo, Monaco, Consolas, monospace';
    s.letterSpacing = '0.12em';
    s.color = '#49d6ff';
    s.opacity = '0.75';
    s.pointerEvents = 'none';
    s.whiteSpace = 'pre';
    document.body.appendChild(this.hud);

    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.boards.enqueue('text', 'HACKING THE GIBSON\n\nListening for Claude Code in this workspace.');
  }

  private resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.crt.uniforms.uLines.value = h / 2;
  }

  /** Preview only (?more=2): turn everything up. 1 is the normal scene. */
  amplify(n: number): void {
    const k = Math.min(5, Math.max(1, n));
    this.speedMul = 1 + (k - 1) * 0.9;
    this.glow.strength = 0.38 * (1 + (k - 1) * 0.6);
    this.glow.radius = Math.min(1, 0.35 + (k - 1) * 0.12);
    this.crt.uniforms.uFringe.value = 0.004 * (1 + (k - 1) * 2.5);
    this.camera.fov = Math.min(100, 62 + (k - 1) * 10);
    this.camera.updateProjectionMatrix();
  }

  handle(msg: ToWebview): void {
    if (msg.type === 'config') {
      this.speedMul = msg.speed;
      this.bloom = msg.bloom;
    } else if (msg.type === 'reset') {
      this.boards.clear();
      this.state = 'idle';
      this.holdUntil = 0;
    } else if (msg.type === 'event') {
      this.onEvent(msg.event);
    }
  }

  private onEvent(ev: GibsonEvent): void {
    if (ev.kind === 'state') {
      const prev = this.state;
      this.state = ev.state;
      this.jobs = ev.jobs ?? 0;
      if (ev.state === 'waiting' && prev !== 'waiting') this.boards.beginHover(ev.reason);
      else if (ev.state !== 'waiting' && prev === 'waiting') this.boards.endHover();
      return;
    }
    if (ev.kind === 'prompt' && this.state === 'waiting' && this.boards.typePrompt(ev.text)) {
      this.holdUntil = this.time + DEPART_HOLD;
      return;
    }
    this.boards.enqueue(ev.kind, ev.text);
  }

  step(dt: number): void {
    this.time += dt;
    const f = this.flight;
    const hover = this.boards.hover;
    const holding = this.time < this.holdUntil;

    // Speed: cruise, or brake so we arrive level with the tower we are stopping at.
    // Ease off and glance at a tower with text on it as we come up to it.
    const focus = hover || holding || this.state === 'waiting' ? null : this.boards.focus();
    let gazeTarget = 0;
    if (focus) {
      const ahead = focus.sFace - f.odo;
      gazeTarget = smooth(GAZE_IN[0], GAZE_IN[1], ahead) * smooth(GAZE_OUT[1], GAZE_OUT[0], ahead);
      // Only take up a new tower once the last glance has mostly let go, so the view never snaps across.
      if (this.gaze < 0.08 || this.gazeAt.distanceToSquared(focus.pos) < 1) this.gazeAt.copy(focus.pos);
      else if (this.gazeAt.distanceToSquared(focus.pos) >= 1) gazeTarget = 0;
    }
    this.gaze += (gazeTarget - this.gaze) * (1 - Math.exp(-dt * 2.2));

    let vTarget = SPEED[this.state] * this.speedMul * (1 - GAZE_SLOW * this.gaze);
    if (hover) vTarget = Math.min(vTarget, Math.max(0, hover.sStop - f.odo) * 1.4);
    else if (this.state === 'waiting' || holding) vTarget = 0;
    this.v += (vTarget - this.v) * (1 - Math.exp(-dt * 2.5));
    if (hover) this.v = Math.min(this.v, Math.max(0, hover.sStop - f.odo) * 3);
    f.odo += this.v * dt;
    f.trim();

    // While waiting, slide off the avenue to sit square in front of the tower.
    const blendTarget = hover ? 1 - Math.min(1, Math.max(0, (hover.sStop - f.odo) / 55)) : holding ? this.hoverBlend : 0;
    this.hoverBlend += (blendTarget - this.hoverBlend) * (1 - Math.exp(-dt * 2.2));
    const h = this.hoverBlend * this.hoverBlend * (3 - 2 * this.hoverBlend);

    f.point(f.odo, this.p);
    this.p.y = 34 + 5 * Math.sin(f.odo * 0.013);
    f.point(f.odo + 50, this.target);
    this.target.y = this.p.y - 1.5;
    if (hover) {
      this.hoverPoint.copy(hover.point);
      this.hoverFace.copy(hover.face);
    }
    if (h > 0.0005) {
      this.p.lerp(this.hoverPoint, h);
      this.p.y += Math.sin(this.time * 0.8) * 0.5 * h;
      this.target.lerp(this.hoverFace, h);
    }
    const g = this.gaze * (1 - h);
    if (g > 0.0005) this.target.lerp(this.gazeAt, GAZE_TURN * g);
    if (!this.lookReady) {
      this.look.copy(this.target);
      this.lookReady = true;
    }
    this.look.lerp(this.target, 1 - Math.exp(-dt * 5));

    // Bank into turns: compare heading now with heading a little further on.
    f.point(f.odo + 2, this.a).sub(f.point(f.odo, this.b)).normalize();
    const ax = this.a.x;
    const az = this.a.z;
    f.point(f.odo + 42, this.a).sub(f.point(f.odo + 40, this.b)).normalize();
    const turn = ax * this.a.z - az * this.a.x;
    // Which side the tower is on, to lean toward it.
    this.b.copy(this.gazeAt).sub(this.p);
    const side = Math.sign(ax * this.b.z - az * this.b.x);
    const rollTarget = (turn * 0.3 + side * GAZE_ROLL * this.gaze) * (1 - h);
    this.roll += (rollTarget - this.roll) * (1 - Math.exp(-dt * 2));

    this.camera.position.copy(this.p);
    this.camera.lookAt(this.look);
    this.camera.rotateZ(this.roll);

    this.city.update(this.camera.position, this.time, dt);
    this.boards.update(dt, this.time);

    const label =
      this.state === 'waiting'
        ? 'AWAITING INPUT'
        : this.state === 'running'
          ? 'UPLINK ACTIVE'
          : this.state === 'background'
            ? `BACKGROUND JOBS: ${this.jobs}`
            : 'STANDBY';
    this.hud.textContent = `GIBSON // ${label} // ${String(Math.round(this.v * 10)).padStart(3, '0')} KPS`;
  }

  private hoverPoint = new THREE.Vector3();
  private hoverFace = new THREE.Vector3();

  render(): void {
    if (this.bloom) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}

const gibson = new Gibson();
const inVsCode = typeof acquireVsCodeApi === 'function';

// Outside VS Code (webview/preview.html) there is no extension to feed us, so loop the demo.
let demoClock = 0;
let demoNext = 0;
function demoStep(dt: number): void {
  demoClock += dt;
  while (demoNext < DEMO.length && DEMO[demoNext].at <= demoClock) {
    gibson.handle({ type: 'event', event: DEMO[demoNext++].event });
  }
  if (demoClock > DEMO_LENGTH) {
    demoClock = 0;
    demoNext = 0;
  }
}

function advance(dt: number): void {
  if (!inVsCode) demoStep(dt);
  gibson.step(dt);
}

if (inVsCode) {
  window.addEventListener('message', (e) => gibson.handle(e.data as ToWebview));
  acquireVsCodeApi().postMessage({ type: 'ready' });
} else {
  // ?warp=20 jumps 20 seconds into the demo before the first frame (for screenshots).
  const params = new URLSearchParams(location.search);
  if (params.get('bloom') === '0') gibson.handle({ type: 'config', speed: 1, bloom: false });
  // ?more=2 turns up speed, glow, colour fringing and field of view (1 to 5).
  const more = Number(params.get('more') ?? 1);
  if (more > 1) gibson.amplify(more);
  const warp = Number(params.get('warp') ?? 0);
  for (let t = 0; t < warp; t += 1 / 30) advance(1 / 30);
}

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  advance(dt);
  gibson.render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
