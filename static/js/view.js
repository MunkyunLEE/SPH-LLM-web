import { THREE, ramp, surfaceMat, GROUP_COLORS } from '../core/js/viewer.js';
import { WALL, NOCREST } from './grid.js';

export function modelToLocal(model, org) {
  const P = model.pos;
  const X = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    X[i] = (P[i] - org[0]) / 1000;
    X[i + 1] = (P[i + 1] - org[1]) / 1000;
    X[i + 2] = (P[i + 2] - org[2]) / 1000;
  }
  return X;
}

export function drawModel(V, model, roles, org) {
  const g = V.group('model');
  V.clear(g);
  const X = modelToLocal(model, org);
  const per = model.groups.map(() => []);
  for (let t = 0; t < model.tris.length / 3; t++) per[model.triGroup[t]].push(model.tris[3 * t], model.tris[3 * t + 1], model.tris[3 * t + 2]);
  const meshes = [];
  per.forEach((idx, gi) => {
    if (!idx.length || roles[gi] === 'ignore') return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(X, 3));
    geo.setIndex(idx);
    const terr = roles[gi] === 'terrain';
    const flat = terr ? terrainGeo(X, idx) : geo.toNonIndexed();
    if (!terr) flat.computeVertexNormals();
    const col = terr ? 0xffffff : GROUP_COLORS[gi % GROUP_COLORS.length];
    const m = new THREE.Mesh(flat, terr ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }) : surfaceMat({ color: col, transparent: true, opacity: 0.22, depthWrite: false }));
    m.userData = { group: gi, terrain: terr };
    m.renderOrder = terr ? 0 : 5;
    g.add(m);
    meshes.push(m);
    if (!terr) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(flat, 30), new THREE.LineBasicMaterial({ color: 0xc8d4e0, transparent: true, opacity: 0.35 }));
      e.renderOrder = 6;
      g.add(e);
    }
  });
  return meshes;
}

const HYPSO = [[0, [0.33, 0.42, 0.25]], [0.3, [0.38, 0.47, 0.27]], [0.6, [0.47, 0.5, 0.33]], [0.85, [0.52, 0.47, 0.38]], [1, [0.62, 0.6, 0.56]]];

function terrainGeo(X, idx) {
  const used = new Map();
  const pos = [];
  const ind = [];
  for (const v of idx) {
    if (!used.has(v)) {
      used.set(v, pos.length / 3);
      pos.push(X[3 * v], X[3 * v + 1], X[3 * v + 2]);
    }
    ind.push(used.get(v));
  }
  const P = new Float32Array(pos);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setIndex(ind);
  g.computeVertexNormals();
  let lo = Infinity, hi = -Infinity;
  for (let i = 2; i < P.length; i += 3) { lo = Math.min(lo, P[i]); hi = Math.max(hi, P[i]); }
  const C = new Float32Array(P.length);
  const Nn = g.attributes.normal.array;
  const span = hi - lo;
  for (let i = 0; i < P.length / 3; i++) {
    const t = span > 0.5 ? (P[3 * i + 2] - lo) / span : 0.3;
    let k = 1;
    while (k < HYPSO.length - 1 && HYPSO[k][0] < t) k++;
    const [t0, a] = HYPSO[k - 1];
    const [t1, b] = HYPSO[k];
    const w = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    const slope = 1 - Math.abs(Nn[3 * i + 2]);
    for (let q = 0; q < 3; q++) C[3 * i + q] = (a[q] + (b[q] - a[q]) * w) * (1 - 0.35 * slope) + 0.12 * slope;
  }
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return g;
}

export function drawVoxels(V, G, maxInst = 350000) {
  const g = V.group('voxels');
  V.clear(g);
  const { nx, ny } = G;
  const { nz, dz, z0, on } = G.vox;
  const at = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : on[(j * nx + i) * nz + k]);
  const list = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    for (let k = 0; k < nz; k++) {
      if (!on[c * nz + k]) continue;
      if (at(i + 1, j, k) && at(i - 1, j, k) && at(i, j + 1, k) && at(i, j - 1, k) && at(i, j, k + 1) && at(i, j, k - 1)) continue;
      list.push(i, j, k);
    }
  }
  const n = Math.min(list.length / 3, maxInst);
  if (!n) return { shown: 0, total: 0 };
  const box = new THREE.BoxGeometry(G.dx * 0.96, G.dx * 0.96, dz * 0.96);
  const mat = new THREE.MeshStandardMaterial({ color: 0xff9f43, roughness: 0.7, transparent: true, opacity: 0.55, depthWrite: false });
  const im = new THREE.InstancedMesh(box, mat, n);
  const M = new THREE.Matrix4();
  for (let q = 0; q < n; q++) {
    M.makeTranslation((list[3 * q] + 0.5) * G.dx, (list[3 * q + 1] + 0.5) * G.dx, z0 + (list[3 * q + 2] + 0.5) * dz);
    im.setMatrixAt(q, M);
  }
  im.renderOrder = 4;
  g.add(im);
  return { shown: n, total: list.length / 3 };
}

export function drawCrests(V, G) {
  const g = V.group('crests');
  V.clear(g);
  const { nx, ny, dx, ground, crestX, crestY } = G;
  const p = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const cr = crestX[j * (nx - 1) + i];
    if (cr <= NOCREST) continue;
    const z = Math.max(ground[j * nx + i], ground[j * nx + i + 1]) + 0.02;
    const x = (i + 1) * dx;
    p.push(x, j * dx, z, x, (j + 1) * dx, z);
  }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i < nx; i++) {
    const cr = crestY[j * nx + i];
    if (cr <= NOCREST) continue;
    const z = Math.max(ground[j * nx + i], ground[(j + 1) * nx + i]) + 0.02;
    const y = (j + 1) * dx;
    p.push(i * dx, y, z, (i + 1) * dx, y, z);
  }
  if (!p.length) return 0;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xff3b6b }));
  l.renderOrder = 7;
  g.add(l);
  return p.length / 6;
}

export function drawBed(V, G) {
  const g = V.group('bed');
  V.clear(g);
  const { nx, ny, dx, bed, zmin } = G;
  const pos = new Float32Array(nx * ny * 3);
  const col = new Float32Array(nx * ny * 3);
  const span = Math.max(G.zmax - zmin, 1e-6);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    const b = bed[c] >= WALL * 0.5 ? zmin : bed[c];
    pos.set([(i + 0.5) * dx, (j + 0.5) * dx, b], 3 * c);
    const v = 0.35 + 0.5 * ((b - zmin) / span);
    col.set(G.solid[c] ? [0.95, 0.6, 0.25] : [v, v, v * 0.95], 3 * c);
  }
  const idx = [];
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = j * nx + i;
    if (bed[a] >= WALL * 0.5 || bed[a + 1] >= WALL * 0.5 || bed[a + nx] >= WALL * 0.5 || bed[a + nx + 1] >= WALL * 0.5) continue;
    idx.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })));
}

const WATER_VS = `
attribute float depth;
attribute vec2 vel;
attribute float foam;
varying vec3 vColor;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vDepth;
varying vec2 vVel;
varying float vFoam;
void main() {
  vColor = color;
  vDepth = depth;
  vVel = vel;
  vFoam = foam;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const WATER_FS = `
uniform float time;
uniform float mode;
uniform float scale;
uniform vec3 shallow;
uniform vec3 deep;
varying vec3 vColor;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vDepth;
varying vec2 vVel;
varying float vFoam;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { return 0.55 * noise(p) + 0.3 * noise(p * 2.1 + 3.7) + 0.15 * noise(p * 4.3 + 9.1); }
vec2 grad(vec2 p) {
  float e = 0.08;
  return vec2(fbm(p + vec2(e, 0.0)) - fbm(p - vec2(e, 0.0)), fbm(p + vec2(0.0, e)) - fbm(p - vec2(0.0, e))) / (2.0 * e);
}
void main() {
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 L = normalize(vec3(0.35, -0.45, 0.82));
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  if (mode < 0.5) {
    float d = max(dot(n, L), 0.0) * 0.55 + 0.45;
    gl_FragColor = vec4(vColor * d, 0.9);
    return;
  }
  vec2 p = vWorld.xy / scale;
  float sp = length(vVel);
  float ph1 = fract(time * 0.35);
  float ph2 = fract(time * 0.35 + 0.5);
  vec2 g1 = grad(p * 1.3 - vVel * (ph1 - 0.5) * 1.6 / scale);
  vec2 g2 = grad(p * 1.3 - vVel * (ph2 - 0.5) * 1.6 / scale + 0.37);
  float w = abs(1.0 - 2.0 * ph1);
  vec2 gr = mix(g2, g1, w) * (0.05 + min(sp, 4.0) * 0.04);
  vec3 nn = normalize(n + vec3(-gr, 0.0));
  float fres = 0.03 + 0.97 * pow(1.0 - max(dot(nn, V), 0.0), 5.0);
  vec3 R = reflect(-V, nn);
  vec3 sky = mix(vec3(0.62, 0.70, 0.78), vec3(0.28, 0.42, 0.62), clamp(R.z, 0.0, 1.0));
  float k = 1.0 - exp(-vDepth / 1.2);
  vec3 body = mix(shallow, deep, k) * (max(dot(nn, L), 0.0) * 0.5 + 0.5);
  float spec = pow(max(dot(R, L), 0.0), 400.0) * 0.6;
  vec3 col = mix(body, sky, fres * 0.55) + spec;
  float fm = 0.7 * clamp(vFoam, 0.0, 1.0) * smoothstep(0.45, 0.8, fbm(p * 3.0 - vVel * time * 0.6 / scale));
  col = mix(col, vec3(0.93, 0.94, 0.92), fm);
  float a = clamp(0.78 + 0.2 * k + fres * 0.15 + fm, 0.0, 0.97) * smoothstep(0.0, 0.03, vDepth);
  gl_FragColor = vec4(col, a);
}`;

export class WaterLayer {
  constructor(V, G) {
    this.V = V;
    this.G = G;
    const g = V.group('water');
    V.clear(g);
    const { nx, ny, dx } = G;
    const N = nx * ny;
    this.pos = new Float32Array(N * 3);
    this.col = new Float32Array(N * 3);
    this.dep = new Float32Array(N);
    this.vel = new Float32Array(N * 2);
    this.foam = new Float32Array(N);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      this.pos[3 * c] = (i + 0.5) * dx;
      this.pos[3 * c + 1] = (j + 0.5) * dx;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.geo.setAttribute('depth', new THREE.BufferAttribute(this.dep, 1));
    this.geo.setAttribute('vel', new THREE.BufferAttribute(this.vel, 2));
    this.geo.setAttribute('foam', new THREE.BufferAttribute(this.foam, 1));
    this.idx = new Uint32Array(Math.max(6, (nx - 1) * (ny - 1) * 6));
    this.geo.setIndex(new THREE.BufferAttribute(this.idx, 1));
    this.geo.setDrawRange(0, 0);
    this.uni = { time: { value: 0 }, mode: { value: 1 }, scale: { value: Math.max(1.5, dx * 2.5) }, shallow: { value: new THREE.Color(0.34, 0.52, 0.58) }, deep: { value: new THREE.Color(0.08, 0.2, 0.28) } };
    this.mat = new THREE.ShaderMaterial({ uniforms: this.uni, vertexShader: WATER_VS, fragmentShader: WATER_FS, vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    g.add(this.mesh);
  }

  setTint(kind) {
    const t = { mud: [[0.42, 0.47, 0.46], [0.13, 0.2, 0.24]], clear: [[0.34, 0.52, 0.58], [0.08, 0.2, 0.28]] }[kind] || null;
    if (t) {
      this.uni.shallow.value.setRGB(...t[0]);
      this.uni.deep.value.setRGB(...t[1]);
    }
  }

  update(h, field, range, hDisp = 0.001, hu = null, hv = null, realistic = false) {
    const { nx, ny, bed } = this.G;
    const P = this.pos, C = this.col, D = this.dep, Vv = this.vel, Fm = this.foam;
    const N = nx * ny;
    const wet = new Uint8Array(N);
    const [lo, hi] = range;
    const inv = 1 / Math.max(hi - lo, 1e-9);
    this.uni.mode.value = realistic ? 1 : 0;
    for (let c = 0; c < N; c++) {
      const b = bed[c] >= WALL * 0.5 ? this.G.zmin : bed[c];
      const hh = h[c];
      wet[c] = hh > hDisp && bed[c] < WALL * 0.5 ? 1 : 0;
      P[3 * c + 2] = b + (wet[c] ? hh : -0.01);
      D[c] = wet[c] ? hh : 0;
      let u = 0, v = 0;
      if (hu && hh > 1e-3) { u = hu[c] / hh; v = hv[c] / hh; }
      Vv[2 * c] = u;
      Vv[2 * c + 1] = v;
      const fr = hh > 0.01 ? Math.hypot(u, v) / Math.sqrt(9.81 * hh) : 0;
      Fm[c] = Math.min(1, Math.max(0, (fr - 1.3) / 1.2)) * Math.min(1, hh / 0.05);
      const val = field[c];
      if (val < 0 || val !== val) { C[3 * c] = 0.45; C[3 * c + 1] = 0.5; C[3 * c + 2] = 0.55; }
      else ramp((val - lo) * inv, C, 3 * c);
    }
    let n = 0;
    const I = this.idx;
    for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
      const a = j * nx + i;
      const w = wet[a] + wet[a + 1] + wet[a + nx] + wet[a + nx + 1];
      if (w < 3) continue;
      if (w === 4) {
        I[n++] = a; I[n++] = a + 1; I[n++] = a + nx + 1;
        I[n++] = a; I[n++] = a + nx + 1; I[n++] = a + nx;
      } else if (!wet[a]) { I[n++] = a + 1; I[n++] = a + nx + 1; I[n++] = a + nx; }
      else if (!wet[a + 1]) { I[n++] = a; I[n++] = a + nx + 1; I[n++] = a + nx; }
      else if (!wet[a + nx + 1]) { I[n++] = a; I[n++] = a + 1; I[n++] = a + nx; }
      else { I[n++] = a; I[n++] = a + 1; I[n++] = a + nx + 1; }
    }
    for (const k of ['position', 'color', 'depth', 'vel', 'foam']) this.geo.attributes[k].needsUpdate = true;
    this.geo.index.needsUpdate = true;
    this.geo.setDrawRange(0, n);
    this.geo.computeVertexNormals();
    return n / 3;
  }
}

export class Tracers {
  constructor(V, G, count) {
    this.G = G;
    const g = V.group('tracers');
    V.clear(g);
    const N = G.nx * G.ny;
    this.n = count || Math.min(40000, Math.max(3000, Math.round(N / 10)));
    this.x = new Float32Array(this.n);
    this.y = new Float32Array(this.n);
    this.age = new Float32Array(this.n);
    this.life = new Float32Array(this.n);
    this.pos = new Float32Array(this.n * 6);
    this.col = new Float32Array(this.n * 6);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.mesh = new THREE.LineSegments(this.geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.mesh.renderOrder = 8;
    this.mesh.frustumCulled = false;
    g.add(this.mesh);
    this.wet = new Int32Array(0);
    this.nWet = 0;
    this.live = false;
  }

  field(h, hu, hv) {
    this.h = h;
    this.hu = hu;
    this.hv = hv;
    const N = h.length;
    if (this.wet.length !== N) this.wet = new Int32Array(N);
    let k = 0;
    for (let c = 0; c < N; c++) if (h[c] > 0.03) this.wet[k++] = c;
    this.nWet = k;
    if (!this.live && k) {
      for (let p = 0; p < this.n; p++) this.spawn(p, true);
      this.live = true;
    }
  }

  spawn(p, rnd) {
    const { dx, nx } = this.G;
    if (!this.nWet) { this.x[p] = -1; return; }
    const c = this.wet[Math.floor(Math.random() * this.nWet)];
    this.x[p] = ((c % nx) + Math.random()) * dx;
    this.y[p] = (Math.floor(c / nx) + Math.random()) * dx;
    this.life[p] = 2 + Math.random() * 4;
    this.age[p] = rnd ? Math.random() * this.life[p] : 0;
  }

  sample(x, y) {
    const { dx, nx, ny } = this.G;
    const fx = x / dx - 0.5, fy = y / dx - 0.5;
    const i = Math.max(0, Math.min(nx - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(ny - 2, Math.floor(fy)));
    const a = fx - i, b = fy - j;
    let u = 0, v = 0, h = 0, wsum = 0;
    for (const [di, dj, w] of [[0, 0, (1 - a) * (1 - b)], [1, 0, a * (1 - b)], [0, 1, (1 - a) * b], [1, 1, a * b]]) {
      const c = (j + dj) * nx + i + di;
      const hh = this.h[c];
      h += hh * w;
      if (hh > 1e-3) {
        u += (this.hu[c] / hh) * w;
        v += (this.hv[c] / hh) * w;
        wsum += w;
      }
    }
    if (wsum > 0) { u /= wsum; v /= wsum; }
    const c0 = Math.round(fy) * nx + Math.round(fx);
    const bb = this.G.bed[Math.max(0, Math.min(nx * ny - 1, c0))];
    return [u, v, h, bb];
  }

  step(dtv) {
    if (!this.h || !this.live) return;
    const { dx, nx, ny } = this.G;
    const X = this.x, Y = this.y, P = this.pos, C = this.col;
    const Lx = nx * dx, Ly = ny * dx;
    const tail = Math.max(dx * 0.6, 0.4);
    for (let p = 0; p < this.n; p++) {
      this.age[p] += dtv;
      if (X[p] < 0 || this.age[p] > this.life[p]) this.spawn(p, false);
      if (X[p] < 0) { P.fill(0, 6 * p, 6 * p + 6); C.fill(0, 6 * p, 6 * p + 6); continue; }
      let [u, v, h, bb] = this.sample(X[p], Y[p]);
      const xm = X[p] + 0.5 * u * dtv, ym = Y[p] + 0.5 * v * dtv;
      if (xm > 0 && ym > 0 && xm < Lx && ym < Ly) [u, v] = this.sample(xm, ym);
      X[p] += u * dtv;
      Y[p] += v * dtv;
      if (h < 0.03 || X[p] <= 0 || Y[p] <= 0 || X[p] >= Lx || Y[p] >= Ly) { this.spawn(p, false); continue; }
      const sp = Math.hypot(u, v);
      const L = Math.min(sp * 0.8, 4 * dx) + 1e-3;
      const z = bb + h + 0.03;
      const k = sp > 1e-4 ? L / sp : 0;
      P[6 * p] = X[p]; P[6 * p + 1] = Y[p]; P[6 * p + 2] = z;
      P[6 * p + 3] = X[p] - u * k; P[6 * p + 4] = Y[p] - v * k; P[6 * p + 5] = z;
      const fade = Math.min(1, this.age[p] / 0.6, (this.life[p] - this.age[p]) / 0.8);
      const br = 0.45 * Math.min(1, 0.2 + sp / 4) * fade * Math.min(1, L / tail);
      C[6 * p] = br; C[6 * p + 1] = br; C[6 * p + 2] = br;
      C[6 * p + 3] = 0; C[6 * p + 4] = 0; C[6 * p + 5] = 0;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
}

export function marker(V, kind, x, y, z, r) {
  const col = { source: 0x4cc2ff, drain: 0xffc857, probe: 0xff5fa8 }[kind];
  const s = Math.max(r, V.diag / 250);
  const geo = kind === 'drain' ? new THREE.ConeGeometry(s, s * 2, 16).rotateX(-Math.PI / 2) : kind === 'probe' ? new THREE.OctahedronGeometry(s * 0.8) : new THREE.SphereGeometry(s, 20, 14);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.35, depthTest: false }));
  m.position.set(x, y, z + s);
  m.renderOrder = 9;
  return m;
}

export function tintWet(meshes, G, hmax, hw, on) {
  for (const m of meshes) {
    if (!m.userData.terrain) continue;
    const g = m.geometry;
    const col = g.attributes.color;
    if (!col) continue;
    if (!m.userData.base) m.userData.base = col.array.slice();
    const B = m.userData.base;
    const C = col.array;
    const P = g.attributes.position.array;
    for (let v = 0; v < P.length / 3; v++) {
      let k = 0;
      if (on && hmax && G) {
        const i = Math.floor(P[3 * v] / G.dx), j = Math.floor(P[3 * v + 1] / G.dx);
        let mx = 0;
        for (let dj = -1; dj <= 0; dj++) for (let di = -1; di <= 0; di++) {
          const ii = Math.min(G.nx - 1, Math.max(0, i + di)), jj = Math.min(G.ny - 1, Math.max(0, j + dj));
          mx = Math.max(mx, hmax[jj * G.nx + ii]);
        }
        if (mx > hw) k = 0.45 + 0.4 * Math.min(1, mx / 2);
      }
      C[3 * v] = B[3 * v] * (1 - k) + 0.28 * k;
      C[3 * v + 1] = B[3 * v + 1] * (1 - k) + 0.24 * k;
      C[3 * v + 2] = B[3 * v + 2] * (1 - k) + 0.2 * k;
    }
    col.needsUpdate = true;
  }
}

export function zoneLine(V, pts, closed, color = 0xffd84d) {
  const p = [];
  for (const q of pts) p.push(q[0], q[1], q[2]);
  if (closed && pts.length > 2) p.push(pts[0][0], pts[0][1], pts[0][2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
  l.renderOrder = 10;
  return l;
}

const WL_VS = `
attribute float wl;
varying float vZ;
varying float vWl;
void main() {
  vZ = position.z;
  vWl = wl;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const WL_FS = `
uniform float band;
varying float vZ;
varying float vWl;
void main() {
  if (vZ > vWl) discard;
  float d = vWl - vZ;
  vec3 c = d < band ? vec3(0.35, 0.95, 1.0) : vec3(0.42, 0.3, 0.17) * (0.75 + 0.25 * smoothstep(0.0, 1.0, d));
  gl_FragColor = vec4(c, d < band ? 1.0 : 0.9);
}`;

export function wetOverlay(meshes, G, hmax, hw, on) {
  for (const m of meshes) {
    if (m.userData.terrain) continue;
    let ov = m.userData.ov;
    if (!on || !hmax || !G) {
      if (ov) ov.visible = false;
      continue;
    }
    if (!ov) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', m.geometry.attributes.position);
      g.setAttribute('wl', new THREE.BufferAttribute(new Float32Array(m.geometry.attributes.position.count), 1));
      ov = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { band: { value: 0.06 } }, vertexShader: WL_VS, fragmentShader: WL_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
      ov.renderOrder = 6;
      ov.frustumCulled = false;
      m.add(ov);
      m.userData.ov = ov;
    }
    ov.visible = true;
    const P = ov.geometry.attributes.position.array;
    const W = ov.geometry.attributes.wl.array;
    const { nx, ny, dx, bed, solid } = G;
    for (let v = 0; v < W.length; v++) {
      const i = Math.floor(P[3 * v] / dx), j = Math.floor(P[3 * v + 1] / dx);
      let wl = -1e9;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const c = jj * nx + ii;
        if (solid[c] || !(hmax[c] > hw)) continue;
        wl = Math.max(wl, bed[c] + hmax[c]);
      }
      W[v] = wl;
    }
    ov.geometry.attributes.wl.needsUpdate = true;
  }
}
