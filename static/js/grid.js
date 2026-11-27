export const WALL = 1e5;
export const NOCREST = -1e30;

export function autoDx(model, roles, cells = 512) {
  const b = domainBox(model, roles);
  const L = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]) / 1000;
  const raw = L / cells;
  const steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50];
  for (const s of steps) if (s >= raw * 0.999) return s;
  return steps[steps.length - 1];
}

export function domainBox(model, roles) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const P = model.pos;
  const T = model.tris;
  let any = false;
  for (let t = 0; t < T.length / 3; t++) {
    if (roles[model.triGroup[t]] !== 'terrain') continue;
    any = true;
    for (let j = 0; j < 3; j++) {
      const a = 3 * T[3 * t + j];
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], P[a + k]);
        hi[k] = Math.max(hi[k], P[a + k]);
      }
    }
  }
  return any ? { lo, hi } : { lo: model.lo.slice(), hi: model.hi.slice() };
}

export function buildGrid(model, roles, opt = {}) {
  const t0 = performance.now();
  const dx = opt.dx;
  const thr = opt.overlap ?? 0.5;
  const box = domainBox(model, roles);
  const org = [box.lo[0], box.lo[1], model.lo[2]];
  const nx = Math.max(2, Math.ceil((box.hi[0] - box.lo[0]) / 1000 / dx - 1e-9));
  const ny = Math.max(2, Math.ceil((box.hi[1] - box.lo[1]) / 1000 / dx - 1e-9));
  if (nx * ny > (opt.maxCells || 4.2e6)) throw new Error(`격자가 너무 많습니다 (${nx}×${ny}). 격자 크기를 키워 주세요.`);
  const N = nx * ny;
  const P = model.pos;
  const T = model.tris;
  const nt = T.length / 3;
  const X = new Float64Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    X[i] = (P[i] - org[0]) / 1000;
    X[i + 1] = (P[i + 1] - org[1]) / 1000;
    X[i + 2] = (P[i + 2] - org[2]) / 1000;
  }
  const ground = new Float32Array(N).fill(NaN);
  const zone = new Int16Array(N).fill(-1);
  const structTris = [];
  for (let t = 0; t < nt; t++) {
    const g = model.triGroup[t];
    if (roles[g] === 'ignore') continue;
    if (roles[g] !== 'terrain') {
      structTris.push(t);
      continue;
    }
    rasterTri(X, T, t, dx, nx, ny, 1, (i, j, z) => {
      const c = j * nx + i;
      if (!(ground[c] >= z)) {
        ground[c] = z;
        zone[c] = g;
      }
    });
  }
  let zmin = Infinity;
  let zmax = -Infinity;
  for (let c = 0; c < N; c++) if (ground[c] === ground[c]) {
    zmin = Math.min(zmin, ground[c]);
    zmax = Math.max(zmax, ground[c]);
  }
  if (!isFinite(zmin)) throw new Error('지형으로 지정된 면이 없습니다. 그룹 역할에서 지형을 하나 이상 지정해 주세요.');
  const sbox = new Map();
  for (const t of structTris) {
    const g = model.triGroup[t];
    if (!sbox.has(g)) sbox.set(g, [Infinity, Infinity, -Infinity, -Infinity]);
    const b = sbox.get(g);
    for (let j = 0; j < 3; j++) {
      const a = 3 * T[3 * t + j];
      b[0] = Math.min(b[0], X[a]); b[1] = Math.min(b[1], X[a + 1]);
      b[2] = Math.max(b[2], X[a]); b[3] = Math.max(b[3], X[a + 1]);
    }
  }
  const s = opt.sub || (N <= 150000 ? 3 : 2);
  const SX = nx * s;
  const SY = ny * s;
  const sdx = dx / s;
  const cnt = new Uint32Array(SX * SY + 1);
  let sTop = zmin;
  for (const t of structTris) {
    for (let j = 0; j < 3; j++) sTop = Math.max(sTop, X[3 * T[3 * t + j] + 2]);
    rasterTri(X, T, t, sdx, SX, SY, 0.5, (i, j) => cnt[j * SX + i + 1]++);
  }
  for (let k = 1; k <= SX * SY; k++) cnt[k] += cnt[k - 1];
  const zs = new Float32Array(cnt[SX * SY]);
  const fill = cnt.slice(0, SX * SY);
  for (const t of structTris) rasterTri(X, T, t, sdx, SX, SY, 0.5, (i, j, z) => (zs[fill[j * SX + i]++] = z));
  const dz = Math.max(dx, (sTop - zmin) / 240);
  const nz = Math.max(1, Math.ceil((sTop - zmin) / dz - 1e-9));
  const vz0 = zmin;
  const occ = new Float32Array(N * nz);
  const ivs = [];
  for (let sj = 0; sj < SY; sj++) for (let si = 0; si < SX; si++) {
    const a = cnt[sj * SX + si];
    const b = cnt[sj * SX + si + 1];
    if (b - a < 2) continue;
    const L = Array.from(zs.subarray(a, b)).sort((p, q) => p - q);
    ivs.length = 0;
    for (let k = 0; k + 1 < L.length; k += 2) if (L[k + 1] - L[k] > 1e-6) ivs.push(L[k], L[k + 1]);
    const c = (Math.floor(sj / s)) * nx + Math.floor(si / s);
    for (let k = 0; k < ivs.length; k += 2) {
      const z0 = ivs[k] - vz0;
      const z1 = ivs[k + 1] - vz0;
      const k0 = Math.max(0, Math.floor(z0 / dz));
      const k1 = Math.min(nz - 1, Math.floor((z1 - 1e-9) / dz));
      for (let q = k0; q <= k1; q++) {
        const ov = Math.min(z1, (q + 1) * dz) - Math.max(z0, q * dz);
        if (ov > 0) occ[c * nz + q] += ov;
      }
    }
  }
  const norm = 1 / (s * s * dz);
  const on = new Uint8Array(N * nz);
  for (let k = 0; k < on.length; k++) on[k] = occ[k] * norm >= thr - 1e-6 ? 1 : 0;
  const hClear = Math.max(dz, opt.clear ?? 0.5);
  const bed = new Float32Array(N);
  const solid = new Uint8Array(N);
  let nWall = 0;
  let nStruct = 0;
  for (let c = 0; c < N; c++) {
    const g = ground[c];
    if (g !== g) {
      bed[c] = WALL;
      nWall++;
      continue;
    }
    bed[c] = g;
    let k = Math.max(0, Math.floor((g - vz0) / dz) - 1);
    let top = -Infinity;
    for (; k < nz && vz0 + k * dz < g + hClear; k++) if (on[c * nz + k]) {
      let q = k;
      while (q < nz && on[c * nz + q]) q++;
      top = vz0 + q * dz;
      break;
    }
    if (top > g) {
      bed[c] = top;
      solid[c] = 1;
      nStruct++;
    }
  }
  const crestX = new Float32Array((nx - 1) * ny).fill(NOCREST);
  const crestY = new Float32Array(nx * (ny - 1)).fill(NOCREST);
  let nEdge = 0;
  if (structTris.length && opt.thinWalls !== false) nEdge = edgeCrests(X, T, structTris, dx, nx, ny, ground, solid, crestX, crestY, hClear);
  return {
    nx, ny, dx, org, ground, zone, bed, solid, crestX, crestY, sbox,
    vox: { nz, dz, z0: vz0, on, occ, norm },
    zmin, zmax: Math.max(zmax, sTop), groups: model.groups, roles: roles.slice(), overlap: thr,
    stats: { cells: N, wall: nWall, struct: nStruct, edges: nEdge, sub: s, voxels: on.reduce((a, b) => a + b, 0), ms: performance.now() - t0 },
  };
}

function rasterTri(X, T, t, h, nx, ny, mode, cb) {
  const a = 3 * T[3 * t];
  const b = 3 * T[3 * t + 1];
  const c = 3 * T[3 * t + 2];
  const ax = X[a], ay = X[a + 1], az = X[a + 2];
  const bx = X[b], by = X[b + 1], bz = X[b + 2];
  const cx = X[c], cy = X[c + 1], cz = X[c + 2];
  const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(det) < 1e-14) return;
  const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) / h - 0.5) - 1);
  const i1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx) / h - 0.5) + 1);
  const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) / h - 0.5) - 1);
  const j1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) / h - 0.5) + 1);
  const e = -1e-9;
  const jx = mode === 0.5 ? 3.17e-5 : 0;
  const jy = mode === 0.5 ? 2.13e-5 : 0;
  for (let j = j0; j <= j1; j++) {
    const py = (j + 0.5) * h + jy;
    for (let i = i0; i <= i1; i++) {
      const px = (i + 0.5) * h + jx;
      const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
      const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
      const l3 = 1 - l1 - l2;
      if (mode === 0.5) {
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      } else if (l1 < e || l2 < e || l3 < e) continue;
      cb(i, j, l1 * az + l2 * bz + l3 * cz);
    }
  }
}

function edgeCrests(X, T, list, dx, nx, ny, ground, solid, crestX, crestY, hClear) {
  const N = nx * ny;
  const head = new Int32Array(N).fill(-1);
  const next = [];
  const val = [];
  const tz = new Float32Array(list.length);
  list.forEach((t, li) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let j = 0; j < 3; j++) {
      const a = 3 * T[3 * t + j];
      x0 = Math.min(x0, X[a]); x1 = Math.max(x1, X[a]);
      y0 = Math.min(y0, X[a + 1]); y1 = Math.max(y1, X[a + 1]);
      z1 = Math.max(z1, X[a + 2]);
    }
    tz[li] = z1;
    const i0 = Math.max(0, Math.floor(x0 / dx - 0.5)), i1 = Math.min(nx - 1, Math.floor(x1 / dx + 0.5));
    const j0 = Math.max(0, Math.floor(y0 / dx - 0.5)), j1 = Math.min(ny - 1, Math.floor(y1 / dx + 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * nx + i;
      next.push(head[c]);
      val.push(li);
      head[c] = next.length - 1;
    }
  });
  const stamp = new Int32Array(list.length).fill(-1);
  let tick = 0;
  let n = 0;
  const test = (ca, cb, out, oi) => {
    if (solid[ca] || solid[cb]) return;
    const ga = ground[ca], gb = ground[cb];
    if (ga !== ga || gb !== gb) return;
    if (head[ca] < 0 && head[cb] < 0) return;
    tick++;
    const ax = ((ca % nx) + 0.5) * dx, ay = (Math.floor(ca / nx) + 0.5) * dx;
    const bx = ((cb % nx) + 0.5) * dx, by = (Math.floor(cb / nx) + 0.5) * dx;
    const gm = Math.max(ga, gb);
    const hs = [gm + 0.005, gm + Math.min(0.05, hClear * 0.2), gm + hClear * 0.5];
    let crest = NOCREST;
    for (const c of [ca, cb]) for (let k = head[c]; k >= 0; k = next[k]) {
      const li = val[k];
      if (stamp[li] === tick) continue;
      stamp[li] = tick;
      const t = list[li];
      for (const z of hs) if (segTri(X, T, t, ax, ay, bx, by, z)) {
        crest = Math.max(crest, tz[li]);
        break;
      }
    }
    if (crest > NOCREST) {
      out[oi] = crest;
      n++;
    }
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i + 1 < nx; i++) test(j * nx + i, j * nx + i + 1, crestX, j * (nx - 1) + i);
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i < nx; i++) test(j * nx + i, (j + 1) * nx + i, crestY, j * nx + i);
  return n;
}

function segTri(X, T, t, ax, ay, bx, by, z) {
  const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
  const v0x = X[a], v0y = X[a + 1], v0z = X[a + 2];
  const e1x = X[b] - v0x, e1y = X[b + 1] - v0y, e1z = X[b + 2] - v0z;
  const e2x = X[c] - v0x, e2y = X[c + 1] - v0y, e2z = X[c + 2] - v0z;
  const dx = bx - ax, dy = by - ay;
  const px = dy * e2z, py = -dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const sx = ax - v0x, sy = ay - v0y, sz = z - v0z;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy) * inv;
  if (v < 0 || u + v > 1) return false;
  const w = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return w >= 0 && w <= 1;
}

export function cellOf(G, xm, ym) {
  const i = Math.floor(xm / G.dx);
  const j = Math.floor(ym / G.dx);
  if (i < 0 || j < 0 || i >= G.nx || j >= G.ny) return -1;
  return j * G.nx + i;
}

export function worldToGrid(G, X, Y) {
  return [(X - G.org[0]) / 1000, (Y - G.org[1]) / 1000];
}

export function cellsInRadius(G, c, r) {
  const i0 = c % G.nx;
  const j0 = Math.floor(c / G.nx);
  const k = Math.max(0, Math.floor(r / G.dx));
  const out = [];
  for (let j = j0 - k; j <= j0 + k; j++) for (let i = i0 - k; i <= i0 + k; i++) {
    if (i < 0 || j < 0 || i >= G.nx || j >= G.ny) continue;
    if ((i - i0) ** 2 + (j - j0) ** 2 > k * k + 1e-9) continue;
    const q = j * G.nx + i;
    if (G.bed[q] < WALL * 0.5) out.push(q);
  }
  if (!out.length && G.bed[c] < WALL * 0.5) out.push(c);
  return out;
}
