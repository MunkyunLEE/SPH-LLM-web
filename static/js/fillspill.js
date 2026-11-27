import { WALL, NOCREST } from './grid.js';

class Heap {
  constructor() {
    this.n = 0;
    this.k = new Float64Array(64);
    this.v = new Int32Array(64);
    this.c = new Float64Array(64);
  }
  push(k, v, c) {
    if (this.n === this.k.length) {
      const m = this.n * 2;
      const k2 = new Float64Array(m); k2.set(this.k); this.k = k2;
      const v2 = new Int32Array(m); v2.set(this.v); this.v = v2;
      const c2 = new Float64Array(m); c2.set(this.c); this.c = c2;
    }
    let i = this.n++;
    const K = this.k, V = this.v, C = this.c;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] <= k) break;
      K[i] = K[p]; V[i] = V[p]; C[i] = C[p];
      i = p;
    }
    K[i] = k; V[i] = v; C[i] = c;
  }
  pop() {
    const K = this.k, V = this.v, C = this.c;
    const n = --this.n;
    const k = K[n], v = V[n], c = C[n];
    let i = 0;
    for (;;) {
      let l = 2 * i + 1;
      if (l >= n) break;
      if (l + 1 < n && K[l + 1] < K[l]) l++;
      if (K[l] >= k) break;
      K[i] = K[l]; V[i] = V[l]; C[i] = C[l];
      i = l;
    }
    if (n > 0) { K[i] = k; V[i] = v; C[i] = c; }
  }
}

export function fillSpill(G, sources, opt = {}) {
  const t0 = performance.now();
  const { nx, ny, bed, crestX, crestY } = G;
  const N = nx * ny;
  const A = G.dx * G.dx;
  const OUT = N;
  const open = !!opt.open;
  const owner = new Int32Array(N).fill(-1);
  const parent = [];
  const level = [];
  const area = [];
  const heap = [];
  const find = (k) => {
    while (parent[k] !== k) {
      parent[k] = parent[parent[k]];
      k = parent[k];
    }
    return k;
  };
  const nb = (c, fn) => {
    const i = c % nx;
    const j = (c - i) / nx;
    if (i + 1 < nx) fn(c + 1, crestX[j * (nx - 1) + i]); else if (open) fn(OUT, NOCREST);
    if (i > 0) fn(c - 1, crestX[j * (nx - 1) + i - 1]); else if (open) fn(OUT, NOCREST);
    if (j + 1 < ny) fn(c + nx, crestY[j * nx + i]); else if (open) fn(OUT, NOCREST);
    if (j > 0) fn(c - nx, crestY[(j - 1) * nx + i]); else if (open) fn(OUT, NOCREST);
  };
  const key = (n, cr) => {
    if (n === OUT) return -Infinity;
    const b = owner[n] >= 0 ? Math.max(bed[n], level[find(owner[n])]) : bed[n];
    return Math.max(b, cr);
  };
  const pushNb = (k, c) => nb(c, (n, cr) => {
    if (n !== OUT && owner[n] >= 0 && find(owner[n]) === k) return;
    heap[k].push(key(n, cr), n, cr);
  });
  const newLake = (m) => {
    const id = parent.length;
    parent.push(id);
    level.push(bed[m]);
    area.push(1);
    heap.push(new Heap());
    owner[m] = id;
    pushNb(id, m);
    return id;
  };
  const merge = (a, b) => {
    let big = heap[a].n >= heap[b].n ? a : b;
    const sm = big === a ? b : a;
    const H = heap[sm];
    for (let q = 0; q < H.n; q++) heap[big].push(H.k[q], H.v[q], H.c[q]);
    heap[sm] = null;
    parent[sm] = big;
    area[big] += area[sm];
    level[big] = Math.max(level[a], level[b]);
    return big;
  };
  const descend = (c) => {
    let cur = c;
    for (let guard = 0; guard < N + 5; guard++) {
      let best = -1;
      let bestE = bed[cur];
      nb(cur, (n, cr) => {
        const e = key(n, cr);
        if (e < bestE - 1e-12) {
          bestE = e;
          best = n;
        }
      });
      if (best < 0) return cur;
      if (best === OUT || owner[best] >= 0) return best;
      cur = best;
    }
    return cur;
  };
  const target = (c) => {
    const m = owner[c] >= 0 ? c : descend(c);
    if (m === OUT) return -1;
    return owner[m] >= 0 ? find(owner[m]) : newLake(m);
  };
  const raise = (k0, v) => {
    let k = k0;
    for (let guard = 0; guard < 50 * N + 100; guard++) {
      k = find(k);
      const H = heap[k];
      if (H.n === 0) {
        level[k] += v / (area[k] * A);
        return 0;
      }
      const kk = H.k[0], n = H.v[0], cr = H.c[0];
      if (n !== OUT && owner[n] >= 0 && find(owner[n]) === k) {
        H.pop();
        continue;
      }
      const e = key(n, cr);
      if (e > kk + 1e-9) {
        H.pop();
        H.push(e, n, cr);
        continue;
      }
      if (e >= WALL * 0.5) {
        level[k] += v / (area[k] * A);
        return 0;
      }
      if (e > level[k]) {
        const need = area[k] * A * (e - level[k]);
        if (v <= need) {
          level[k] += v / (area[k] * A);
          return 0;
        }
        v -= need;
        level[k] = e;
      }
      if (n === OUT) return v;
      if (owner[n] >= 0) {
        const j = find(owner[n]);
        if (level[j] >= level[k] - 1e-9) {
          H.pop();
          k = merge(j, k);
          continue;
        }
        k = j;
        continue;
      }
      if (bed[n] < level[k] - 1e-9) {
        const m = descend(n);
        if (m === OUT) return v;
        k = owner[m] >= 0 ? find(owner[m]) : newLake(m);
        continue;
      }
      H.pop();
      owner[n] = k;
      area[k]++;
      pushNb(k, n);
    }
    return v;
  };
  let lost = 0;
  let vin = 0;
  for (const s of sources) {
    const cells = s.cells.filter((c) => bed[c] < WALL * 0.5);
    if (!cells.length || !(s.V > 0)) continue;
    vin += s.V;
    const k = target(cells[0]);
    if (k < 0) lost += s.V;
    else lost += raise(k, s.V);
  }
  const depth = new Float32Array(N);
  let stored = 0;
  let wet = 0;
  let hmax = 0;
  for (let c = 0; c < N; c++) if (owner[c] >= 0) {
    const d = Math.max(0, level[find(owner[c])] - bed[c]);
    depth[c] = d;
    stored += d * A;
    if (d > 0) wet++;
    if (d > hmax) hmax = d;
  }
  const lakes = new Set();
  for (let k = 0; k < parent.length; k++) if (find(k) === k && area[k] > 0) lakes.add(k);
  return { depth, vin, stored, lost, wetCells: wet, hmax, lakes: lakes.size, ms: performance.now() - t0 };
}
