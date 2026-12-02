import * as THREE from 'three';
import { C, mulberry32, towerAt } from './grid.ts';

/** Towers are kept for this many blocks around the camera; fog hides the edge. */
const RADIUS = 6;
const SPAN = RADIUS * 2 + 1;
export const FOG_DENSITY = 0.005;

const FOG_GLSL = /* glsl */ `
  float fogFactor(float depth) {
    float f = depth * ${FOG_DENSITY.toFixed(4)};
    return exp(-f * f);
  }
`;

const TOWER_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSeed;
  varying vec2 vUv;
  varying vec2 vFace;
  varying vec3 vColor;
  varying float vSeed;
  varying float vY;
  varying float vDepth;
  varying float vSide;
  void main() {
    vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
    vec3 n = abs(normal);
    vFace = n.x > 0.5 ? sc.zy : (n.y > 0.5 ? sc.xz : sc.xy);
    vSide = 1.0 - n.y;
    vUv = uv;
    vColor = aColor;
    vSeed = aSeed;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vY = wp.y;
    vec4 mv = viewMatrix * wp;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const TOWER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uGlyphs;
  varying vec2 vUv;
  varying vec2 vFace;
  varying vec3 vColor;
  varying float vSeed;
  varying float vY;
  varying float vDepth;
  varying float vSide;
  ${FOG_GLSL}
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    // Distance in world units from the nearest edge of this face: bright rim, soft falloff.
    vec2 px = vUv * vFace;
    vec2 de = min(px, vFace - px);
    float m = min(de.x, de.y);
    float edge = 1.0 - smoothstep(0.12, 0.7, m);
    float a = 0.014 + exp(-m * 0.3) * 0.06;

    if (vSide > 0.5) {
      // Stacked memory planes, with bits sitting on them that blink.
      float fy = vY / 7.0;
      float plane = 1.0 - smoothstep(0.015, 0.06, abs(fract(fy) - 0.5));
      float cx = px.x / 3.5;
      vec2 id = vec2(floor(cx), floor(fy + 0.5));
      float h = hash(id + vSeed * 17.0);
      float lit = step(0.9, h) * (0.5 + 0.5 * sin(uTime * (1.0 + h * 5.0) + h * 60.0));
      float fx = fract(cx);
      float fb = fract(fy + 0.5);
      float cell = step(0.15, fx) * step(fx, 0.85) * step(0.06, fb) * step(fb, 0.4);
      a += plane * 0.12 + lit * cell * 0.4;

      // Faint data scrolling up some of the towers.
      vec2 guv = vec2(px.x / 30.0 + vSeed * 3.7, vY / 30.0 - uTime * 0.04 * (0.4 + vSeed));
      float g = texture2D(uGlyphs, guv).r;
      a += g * 0.16 * step(0.3, fract(vSeed * 13.0));
    }

    // Glass right next to the camera would flood the view; let it thin out.
    a *= 0.25 + 0.75 * smoothstep(8.0, 70.0, vDepth);
    vec3 col = vColor * a + mix(vColor, vec3(1.0), 0.3) * edge * 0.7;
    gl_FragColor = vec4(col * fogFactor(vDepth), 1.0);
  }
`;

const FLOOR_VERT = /* glsl */ `
  varying vec3 vWorld;
  varying float vDepth;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FLOOR_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorld;
  varying float vDepth;
  ${FOG_GLSL}
  float gridLine(vec2 p, float period, float width) {
    vec2 d = abs(fract(p / period - 0.5) - 0.5) * period;
    vec2 fw = fwidth(p) * 1.2;
    vec2 l = 1.0 - smoothstep(vec2(width), vec2(width) + fw, d);
    // Thin lines far away would shimmer; fade them instead.
    return max(l.x / (1.0 + fw.x * 0.6), l.y / (1.0 + fw.y * 0.6));
  }
  void main() {
    vec2 p = vWorld.xz;
    float minor = gridLine(p, 10.0, 0.08);
    // Avenue centre lines sit halfway between towers.
    float major = gridLine(p + ${(C / 2).toFixed(1)}, ${C.toFixed(1)}, 0.35);
    float pulse = 0.55 + 0.45 * sin((p.x + p.y) * 0.06 - uTime * 4.0);
    vec3 col = vec3(0.04, 0.2, 0.55) * minor * 0.6 + vec3(0.15, 0.85, 1.0) * major * pulse;
    gl_FragColor = vec4(col * fogFactor(vDepth), 1.0);
  }
`;

/** A tile of hex bytes, sampled by the tower shader as ambient data. */
function glyphTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#fff';
  ctx.font = '600 18px Menlo, Monaco, Consolas, "Courier New", monospace';
  ctx.textBaseline = 'top';
  const rng = mulberry32(7);
  const hex = () => Math.floor(rng() * 256).toString(16).toUpperCase().padStart(2, '0');
  for (let row = 0; row < 16; row++) {
    if (rng() < 0.2) continue; // gaps between records
    const n = 4 + Math.floor(rng() * 9);
    let line = '';
    for (let b = 0; b < n; b++) line += hex() + ' ';
    ctx.fillText(line, 8, row * 32 + 8);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function dotTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

const ELECTRONS = 420;
const REACH = 330;

/** The towers, the circuit floor and the electrons racing over both. */
export class City {
  private towers: THREE.InstancedMesh;
  private towerMat: THREE.ShaderMaterial;
  private floor: THREE.Mesh;
  private floorMat: THREE.ShaderMaterial;
  private aColor: THREE.InstancedBufferAttribute;
  private aSeed: THREE.InstancedBufferAttribute;
  private cellI = NaN;
  private cellK = NaN;

  private ePos = new Float32Array(ELECTRONS * 3);
  private eDir = new Float32Array(ELECTRONS * 3);
  private eSpeed = new Float32Array(ELECTRONS);
  private eLen = new Float32Array(ELECTRONS);
  private eTop = new Float32Array(ELECTRONS);
  private trailPos: THREE.BufferAttribute;
  private headPos: THREE.BufferAttribute;
  private trailCol: THREE.BufferAttribute;
  private headCol: THREE.BufferAttribute;
  private rng = mulberry32(42);
  private seeded = false;

  constructor(scene: THREE.Scene) {
    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0); // stand on the floor
    const count = SPAN * SPAN;
    this.aColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.aSeed = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    box.setAttribute('aColor', this.aColor);
    box.setAttribute('aSeed', this.aSeed);
    this.towerMat = new THREE.ShaderMaterial({
      vertexShader: TOWER_VERT,
      fragmentShader: TOWER_FRAG,
      uniforms: { uTime: { value: 0 }, uGlyphs: { value: glyphTexture() } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.towers = new THREE.InstancedMesh(box, this.towerMat, count);
    this.towers.frustumCulled = false;
    this.towers.renderOrder = 1;
    scene.add(this.towers);

    this.floorMat = new THREE.ShaderMaterial({
      vertexShader: FLOOR_VERT,
      fragmentShader: FLOOR_FRAG,
      uniforms: { uTime: { value: 0 } },
    });
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1800, 1800), this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.frustumCulled = false;
    scene.add(this.floor);

    const trailGeo = new THREE.BufferGeometry();
    this.trailPos = new THREE.BufferAttribute(new Float32Array(ELECTRONS * 6), 3);
    this.trailCol = new THREE.BufferAttribute(new Float32Array(ELECTRONS * 6), 3);
    trailGeo.setAttribute('position', this.trailPos);
    trailGeo.setAttribute('color', this.trailCol);
    const trails = new THREE.LineSegments(
      trailGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    trails.frustumCulled = false;
    trails.renderOrder = 3;
    scene.add(trails);

    const headGeo = new THREE.BufferGeometry();
    this.headPos = new THREE.BufferAttribute(new Float32Array(ELECTRONS * 3), 3);
    this.headCol = new THREE.BufferAttribute(new Float32Array(ELECTRONS * 3), 3);
    headGeo.setAttribute('position', this.headPos);
    headGeo.setAttribute('color', this.headCol);
    const heads = new THREE.Points(
      headGeo,
      new THREE.PointsMaterial({
        size: 2.6,
        map: dotTexture(),
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    heads.frustumCulled = false;
    heads.renderOrder = 3;
    scene.add(heads);
  }

  private placeTowers(ci: number, ck: number): void {
    const m = new THREE.Matrix4();
    let n = 0;
    for (let di = -RADIUS; di <= RADIUS; di++) {
      for (let dk = -RADIUS; dk <= RADIUS; dk++) {
        const t = towerAt(ci + di, ck + dk);
        if (t) {
          m.makeScale(t.w, t.h, t.d).setPosition(t.x, 0, t.z);
          this.aColor.setXYZ(n, t.color[0], t.color[1], t.color[2]);
          this.aSeed.setX(n, t.seed);
        } else {
          m.makeScale(0, 0, 0);
        }
        this.towers.setMatrixAt(n++, m);
      }
    }
    this.towers.instanceMatrix.needsUpdate = true;
    this.aColor.needsUpdate = true;
    this.aSeed.needsUpdate = true;
  }

  /** Puts electron e somewhere new near the camera. */
  private spawn(e: number, cam: THREE.Vector3, anywhere: boolean): void {
    const r = this.rng;
    const o = e * 3;
    const kind = r();
    const tint = r();
    const col: [number, number, number] = tint < 0.6 ? [0.5, 0.95, 1] : tint < 0.85 ? [1, 0.8, 0.3] : [1, 0.4, 0.85];
    this.headCol.setXYZ(e, col[0], col[1], col[2]);
    this.trailCol.setXYZ(e * 2, col[0], col[1], col[2]);
    this.trailCol.setXYZ(e * 2 + 1, 0, 0, 0);
    this.eTop[e] = 0;

    if (kind < 0.22) {
      // Climbs the corner of a tower.
      for (let tries = 0; tries < 6; tries++) {
        const t = towerAt(
          Math.round(cam.x / C) + Math.floor((r() - 0.5) * 8),
          Math.round(cam.z / C) + Math.floor((r() - 0.5) * 8),
        );
        if (!t || t.h < 30) continue;
        this.ePos[o] = t.x + (r() < 0.5 ? -0.5 : 0.5) * (t.w + 0.4);
        this.ePos[o + 1] = anywhere ? r() * t.h : 0;
        this.ePos[o + 2] = t.z + (r() < 0.5 ? -0.5 : 0.5) * (t.d + 0.4);
        this.eDir[o] = 0;
        this.eDir[o + 1] = 1;
        this.eDir[o + 2] = 0;
        this.eSpeed[e] = 30 + r() * 60;
        this.eLen[e] = 5 + r() * 8;
        this.eTop[e] = t.h;
        return;
      }
    }
    // Runs along a floor grid line, or (some of them) through the air down a street.
    const alongX = r() < 0.5;
    const sign = r() < 0.5 ? -1 : 1;
    const aerial = kind > 0.8;
    const line = aerial
      ? (Math.round((alongX ? cam.z : cam.x) / C + (r() - 0.5) * 6 - 0.5) + 0.5) * C + (r() < 0.5 ? -14 : 14)
      : Math.round(((alongX ? cam.z : cam.x) + (r() - 0.5) * 2 * REACH) / 10) * 10;
    const start = (alongX ? cam.x : cam.z) + (anywhere ? (r() - 0.5) * 2 * REACH : -sign * REACH);
    this.ePos[o] = alongX ? start : line;
    this.ePos[o + 1] = aerial ? 8 + r() * 110 : 0.35;
    this.ePos[o + 2] = alongX ? line : start;
    this.eDir[o] = alongX ? sign : 0;
    this.eDir[o + 1] = 0;
    this.eDir[o + 2] = alongX ? 0 : sign;
    this.eSpeed[e] = 70 + r() * 150;
    this.eLen[e] = 8 + r() * 18;
  }

  update(cam: THREE.Vector3, time: number, dt: number): void {
    this.towerMat.uniforms.uTime.value = time;
    this.floorMat.uniforms.uTime.value = time;
    this.floor.position.set(cam.x, 0, cam.z);

    const ci = Math.round(cam.x / C);
    const ck = Math.round(cam.z / C);
    if (ci !== this.cellI || ck !== this.cellK) {
      this.cellI = ci;
      this.cellK = ck;
      this.placeTowers(ci, ck);
    }

    if (!this.seeded) {
      for (let e = 0; e < ELECTRONS; e++) this.spawn(e, cam, true);
      this.seeded = true;
    }
    for (let e = 0; e < ELECTRONS; e++) {
      const o = e * 3;
      const step = this.eSpeed[e] * dt;
      this.ePos[o] += this.eDir[o] * step;
      this.ePos[o + 1] += this.eDir[o + 1] * step;
      this.ePos[o + 2] += this.eDir[o + 2] * step;
      const gone =
        Math.abs(this.ePos[o] - cam.x) > REACH + 20 ||
        Math.abs(this.ePos[o + 2] - cam.z) > REACH + 20 ||
        (this.eTop[e] > 0 && this.ePos[o + 1] > this.eTop[e]);
      if (gone) this.spawn(e, cam, false);
      const x = this.ePos[o];
      const y = this.ePos[o + 1];
      const z = this.ePos[o + 2];
      const len = this.eLen[e];
      this.headPos.setXYZ(e, x, y, z);
      this.trailPos.setXYZ(e * 2, x, y, z);
      this.trailPos.setXYZ(e * 2 + 1, x - this.eDir[o] * len, Math.max(0, y - this.eDir[o + 1] * len), z - this.eDir[o + 2] * len);
    }
    this.headPos.needsUpdate = true;
    this.trailPos.needsUpdate = true;
    this.headCol.needsUpdate = true;
    this.trailCol.needsUpdate = true;
  }
}
