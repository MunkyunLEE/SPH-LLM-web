import { WALL, NOCREST } from './grid.js';

export const G_ACC = 9.81;

export function hydroAt(tab, t) {
  if (!tab.length) return 0;
  if (t <= tab[0][0]) return t < tab[0][0] ? 0 : tab[0][1];
  for (let k = 1; k < tab.length; k++) if (t <= tab[k][0]) {
    const [t0, q0] = tab[k - 1];
    const [t1, q1] = tab[k];
    return t1 > t0 ? q0 + ((q1 - q0) * (t - t0)) / (t1 - t0) : q1;
  }
  return 0;
}

export const MAXSRC = 8;

export function prepare(G, cfg) {
  const N = G.nx * G.ny;
  const A = G.dx * G.dx;
  const src = new Float32Array(N);
  const sid = new Float32Array(N);
  const list = (cfg.sources || []).slice(0, MAXSRC);
  const tabs = list.map((s) => (s.hydro || cfg.hydro || []).slice().sort((a, b) => a[0] - b[0]));
  list.forEach((s, k) => {
    const w = 1 / (s.cells.length * A);
    for (const c of s.cells) {
      src[c] = w;
      sid[c] = k;
    }
  });
  const drain = new Float32Array(N);
  for (const d of cfg.drains || []) for (const c of d.cells) drain[c] += d.Q / d.cells.length;
  return { src, sid, drain, tabs };
}

export class SWECPU {
  constructor(G, cfg) {
    this.G = G;
    this.cfg = { n: 0.03, cfl: 0.4, open: false, hWet: 0.01, tEnd: 600, ...cfg };
    const N = G.nx * G.ny;
    this.h = new Float64Array(N);
    this.hu = new Float64Array(N);
    this.hv = new Float64Array(N);
    if (cfg.h0) this.h.set(cfg.h0);
    this.hmax = new Float32Array(N);
    this.arr = new Float32Array(N).fill(-1);
    this.vmax = new Float32Array(N);
    const p = prepare(G, this.cfg);
    this.src = p.src;
    this.sid = p.sid;
    this.drain = p.drain;
    this.tabs = p.tabs;
    this.t = 0;
    this.steps = 0;
    this.vin = 0;
    this.vdrain = 0;
    this.vbound = 0;
    this.v0 = this.stored();
    const nfx = (G.nx + 1) * G.ny;
    const nfy = G.nx * (G.ny + 1);
    this.fx = new Float64Array(nfx * 5);
    this.fy = new Float64Array(nfy * 5);
    this.dt = this.cfg.cfl * G.dx / Math.max(this.waveSpeed(), Math.sqrt(G_ACC * 0.05));
    this.trackMax();
  }

  stored() {
    let s = 0;
    for (let c = 0; c < this.h.length; c++) s += this.h[c];
    return s * this.G.dx * this.G.dx;
  }

  waveSpeed() {
    let m = 0;
    const { h, hu, hv } = this;
    for (let c = 0; c < h.length; c++) if (h[c] > 1e-6) {
      const u = Math.abs(hu[c] / h[c]);
      const v = Math.abs(hv[c] / h[c]);
      m = Math.max(m, Math.max(u, v) + Math.sqrt(G_ACC * h[c]));
    }
    return m;
  }

  trackMax() {
    const { h, hu, hv, hmax, arr, vmax } = this;
    const hw = this.cfg.hWet;
    for (let c = 0; c < h.length; c++) {
      if (h[c] > hmax[c]) hmax[c] = h[c];
      if (arr[c] < 0 && h[c] > hw) arr[c] = this.t;
      if (h[c] > hw) {
        const s = Math.hypot(hu[c], hv[c]) / h[c];
        if (s > vmax[c]) vmax[c] = s;
      }
    }
  }

  face(hl, ul, vl, zl, hr, ur, vr, zr, cr, out, o) {
    const zf = Math.max(zl, zr, cr);
    const a = Math.max(0, hl + zl - zf);
    const b = Math.max(0, hr + zr - zf);
    const g = G_ACC;
    out[o + 3] = 0.5 * g * (hl * hl - a * a);
    out[o + 4] = 0.5 * g * (hr * hr - b * b);
    if (a <= 1e-9 && b <= 1e-9) {
      out[o] = 0; out[o + 1] = 0; out[o + 2] = 0;
      return;
    }
    const ca = Math.sqrt(g * a);
    const cb = Math.sqrt(g * b);
    let sl = Math.min(ul - ca, ur - cb);
    let sr = Math.max(ul + ca, ur + cb);
    if (a <= 1e-9) sl = ur - 2 * cb;
    if (b <= 1e-9) sr = ul + 2 * ca;
    const fl0 = a * ul, fl1 = a * ul * ul + 0.5 * g * a * a, fl2 = a * ul * vl;
    const fr0 = b * ur, fr1 = b * ur * ur + 0.5 * g * b * b, fr2 = b * ur * vr;
    if (sl >= 0) { out[o] = fl0; out[o + 1] = fl1; out[o + 2] = fl2; return; }
    if (sr <= 0) { out[o] = fr0; out[o + 1] = fr1; out[o + 2] = fr2; return; }
    const d = 1 / (sr - sl);
    out[o] = (sr * fl0 - sl * fr0 + sl * sr * (b - a)) * d;
    out[o + 1] = (sr * fl1 - sl * fr1 + sl * sr * (b * ur - a * ul)) * d;
    out[o + 2] = (sr * fl2 - sl * fr2 + sl * sr * (b * vr - a * vl)) * d;
  }

  step() {
    const G = this.G;
    const { nx, ny, dx, bed, crestX, crestY } = G;
    const { h, hu, hv, fx, fy } = this;
    const open = this.cfg.open;
    const dt = this.dt;
    const vel = (c, n) => (h[c] > 1e-6 ? n[c] / h[c] : 0);
    for (let j = 0; j < ny; j++) for (let i = 0; i <= nx; i++) {
      const f = (j * (nx + 1) + i) * 5;
      const L = j * nx + i - 1;
      const R = j * nx + i;
      if (i === 0 || i === nx) {
        const c = i === 0 ? R : L;
        if (h[c] <= 1e-9 && !open) { fx.fill(0, f, f + 5); continue; }
        const u = vel(c, hu), v = vel(c, hv);
        if (open) this.face(h[c], u, v, bed[c], h[c], u, v, bed[c], NOCREST, fx, f);
        else if (i === 0) this.face(0, 0, 0, WALL, h[c], u, v, bed[c], NOCREST, fx, f);
        else this.face(h[c], u, v, bed[c], 0, 0, 0, WALL, NOCREST, fx, f);
        continue;
      }
      if (h[L] <= 1e-9 && h[R] <= 1e-9) { fx.fill(0, f, f + 5); continue; }
      this.face(h[L], vel(L, hu), vel(L, hv), bed[L], h[R], vel(R, hu), vel(R, hv), bed[R], crestX[j * (nx - 1) + i - 1], fx, f);
    }
    for (let j = 0; j <= ny; j++) for (let i = 0; i < nx; i++) {
      const f = (j * nx + i) * 5;
      const B = (j - 1) * nx + i;
      const T = j * nx + i;
      if (j === 0 || j === ny) {
        const c = j === 0 ? T : B;
        if (h[c] <= 1e-9 && !open) { fy.fill(0, f, f + 5); continue; }
        const u = vel(c, hu), v = vel(c, hv);
        if (open) this.face(h[c], v, u, bed[c], h[c], v, u, bed[c], NOCREST, fy, f);
        else if (j === 0) this.face(0, 0, 0, WALL, h[c], v, u, bed[c], NOCREST, fy, f);
        else this.face(h[c], v, u, bed[c], 0, 0, 0, WALL, NOCREST, fy, f);
        continue;
      }
      if (h[B] <= 1e-9 && h[T] <= 1e-9) { fy.fill(0, f, f + 5); continue; }
      this.face(h[B], vel(B, hv), vel(B, hu), bed[B], h[T], vel(T, hv), vel(T, hu), bed[T], crestY[(j - 1) * nx + i], fy, f);
    }
    const k = dt / dx;
    const g = G_ACC;
    const n2 = this.cfg.n * this.cfg.n;
    const qs = this.tabs.map((tb) => hydroAt(tb, this.t));
    const A = dx * dx;
    let vb = 0;
    if (open) {
      for (let j = 0; j < ny; j++) vb += fx[(j * (nx + 1) + nx) * 5] - fx[(j * (nx + 1)) * 5];
      for (let i = 0; i < nx; i++) vb += fy[(ny * nx + i) * 5] - fy[i * 5];
      this.vbound += vb * dx * dt;
    }
    let smax = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      const fw = (j * (nx + 1) + i) * 5;
      const fe = fw + 5;
      const fs = (j * nx + i) * 5;
      const fn = fs + nx * 5;
      let H = h[c] - k * (fx[fe] - fx[fw] + fy[fn] - fy[fs]);
      let HU = hu[c] - k * (fx[fe + 1] + fx[fe + 3] - fx[fw + 1] - fx[fw + 4] + fy[fn + 2] - fy[fs + 2]);
      let HV = hv[c] - k * (fx[fe + 2] - fx[fw + 2] + fy[fn + 1] + fy[fn + 3] - fy[fs + 1] - fy[fs + 4]);
      if (this.src[c] > 0) H += qs[this.sid[c]] * this.src[c] * dt;
      if (this.drain[c] > 0 && H > 0) {
        const r = Math.min(H, (this.drain[c] * dt) / A);
        H -= r;
        this.vdrain += r * A;
      }
      if (H <= 1e-6) {
        H = Math.max(H, 0);
        HU = 0;
        HV = 0;
      } else {
        const s = Math.hypot(HU, HV) / H;
        const cf = (g * n2 * s) / Math.pow(H, 4 / 3);
        HU /= 1 + dt * cf;
        HV /= 1 + dt * cf;
        smax = Math.max(smax, Math.max(Math.abs(HU), Math.abs(HV)) / H + Math.sqrt(g * H));
      }
      h[c] = H;
      hu[c] = HU;
      hv[c] = HV;
    }
    for (const q of qs) this.vin += q * dt;
    this.t += dt;
    this.steps++;
    this.trackMax();
    this.dt = Math.min(this.cfg.cfl * dx / Math.max(smax, 1e-6), this.cfg.dtMax || 5);
    if (this.t + this.dt > this.cfg.tEnd) this.dt = Math.max(this.cfg.tEnd - this.t, 1e-9);
    return dt;
  }

  run(tEnd, maxSteps = 1e9) {
    while (this.t < tEnd - 1e-9 && maxSteps-- > 0) this.step();
  }

  balance() {
    const st = this.stored();
    return { vin: this.vin, stored: st - this.v0, drain: this.vdrain, bound: this.vbound, err: this.vin - (st - this.v0) - this.vdrain - this.vbound };
  }
}
