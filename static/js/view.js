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
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    const terr = roles[gi] === 'terrain';
    const col = terr ? 0x8a9484 : GROUP_COLORS[gi % GROUP_COLORS.length];
    const m = new THREE.Mesh(flat, surfaceMat({ color: col, transparent: !terr, opacity: terr ? 1 : 0.22, depthWrite: terr }));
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
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      this.pos[3 * c] = (i + 0.5) * dx;
      this.pos[3 * c + 1] = (j + 0.5) * dx;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.idx = new Uint32Array(Math.max(6, (nx - 1) * (ny - 1) * 6));
    this.geo.setIndex(new THREE.BufferAttribute(this.idx, 1));
    this.geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(this.geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.05, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    g.add(this.mesh);
  }

  update(h, field, range, hDisp = 0.001) {
    const { nx, ny, bed } = this.G;
    const P = this.pos;
    const C = this.col;
    const N = nx * ny;
    const wet = new Uint8Array(N);
    const [lo, hi] = range;
    const inv = 1 / Math.max(hi - lo, 1e-9);
    for (let c = 0; c < N; c++) {
      const b = bed[c] >= WALL * 0.5 ? this.G.zmin : bed[c];
      const hh = h[c];
      wet[c] = hh > hDisp && bed[c] < WALL * 0.5 ? 1 : 0;
      P[3 * c + 2] = b + (wet[c] ? hh : -0.01);
      const v = field[c];
      if (v < 0 || v !== v) {
        C[3 * c] = 0.45; C[3 * c + 1] = 0.5; C[3 * c + 2] = 0.55;
      } else ramp((v - lo) * inv, C, 3 * c);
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
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.index.needsUpdate = true;
    this.geo.setDrawRange(0, n);
    this.geo.computeVertexNormals();
    return n / 3;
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
