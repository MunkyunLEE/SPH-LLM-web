import { WALL, NOCREST } from './grid.js';

export const G_ACC = 9.81;
export const MAXSRC = 8;
export const HDRY = 1e-3;
export const SIDES = ['W', 'E', 'S', 'N'];
const BCT = { wall: 0, open: 1, level: 2 };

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

export function stageAt(tb, t) {
  if (t >= tb[tb.length - 1][0]) return tb[tb.length - 1][1];
  if (t <= tb[0][0]) return tb[0][1];
  return hydroAt(tb, t);
}

export function bcOf(cfg) {
  const d = cfg.open ? 'open' : 'wall';
  const out = {};
  for (const s of SIDES) {
    const b = (cfg.bc && cfg.bc[s]) || { type: d };
    out[s] = { t: BCT[b.type] ?? 0, z: b.z ?? 0 };
  }
  return out;
}

export function prepare(G, cfg) {
  const N = G.nx * G.ny;
  const A = G.dx * G.dx;
  const src = new Float32Array(N);
  const sid = new Float32Array(N);
  const list = (cfg.sources || []).slice(0, MAXSRC);
  const tabs = list.map((s) => (s.hydro || cfg.hydro || []).slice().sort((a, b) => a[0] - b[0]));
  list.forEach((s, k) => {
    const w = s.weights || s.cells.map(() => 1);
    const sw = w.reduce((a, b) => a + b, 0) || 1;
    s.cells.forEach((c, q) => {
      src[c] = w[q] / (sw * A);
      sid[c] = k;
    });
  });
  const drain = new Float32Array(N);
  for (const d of cfg.drains || []) for (const c of d.cells) drain[c] += d.Q / d.cells.length;
  const zid = new Float32Array(N);
  const stages = (cfg.stages || (cfg.stage ? [cfg.stage] : [])).slice(0, 4).map((z) => z.level.slice().sort((a, b) => a[0] - b[0]));
  (cfg.stages || (cfg.stage ? [cfg.stage] : [])).slice(0, 4).forEach((z, k) => { for (const c of z.cells) zid[c] = k + 1; });
  return { src, sid, drain, tabs, bc: bcOf(cfg), zid, stages };
}

const minmod = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

export class SWECPU {
  constructor(G, cfg) {
    this.G = G;
    this.cfg = { n: 0.03, cfl: 0.4, open: false, hWet: 0.01, tEnd: 600, order: 1, dtMax: 5, ...cfg };
    const N = G.nx * G.ny;
    this.N = N;
    this.h = new Float64Array(N);
    this.hu = new Float64Array(N);
    this.hv = new Float64Array(N);
    if (cfg.h0) this.h.set(cfg.h0);
    if (cfg.hu0) this.hu.set(cfg.hu0);
    if (cfg.hv0) this.hv.set(cfg.hv0);
    this.hmax = new Float32Array(N);
    this.arr = new Float32Array(N).fill(-1);
    this.vmax = new Float32Array(N);
    const p = prepare(G, this.cfg);
    Object.assign(this, { src: p.src, sid: p.sid, drain: p.drain, tabs: p.tabs, bc: p.bc });
    this.t = 0;
    this.steps = 0;
    this.vin = 0;
    this.vdrain = 0;
    this.vbound = 0;
    this.vforce = 0;
    this.stages = (cfg.stages || (cfg.stage ? [cfg.stage] : [])).slice(0, 4).map((z) => ({ cells: Int32Array.from(z.cells), tab: z.level.slice().sort((a, b) => a[0] - b[0]) }));
    this.v0 = this.stored();
    this.fx = new Float64Array((G.nx + 1) * G.ny * 5);
    this.fy = new Float64Array(G.nx * (G.ny + 1) * 5);
    this.sx = new Float64Array(N * 4);
    this.sy = new Float64Array(N * 4);
    this.r = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
    if (this.cfg.order === 2) this.u1 = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
    this.dt = Math.min(this.cfg.cfl * G.dx / Math.max(this.waveSpeed(), Math.sqrt(G_ACC * 0.05)), this.cfg.dtMax);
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
      m = Math.max(m, Math.max(Math.abs(hu[c]), Math.abs(hv[c])) / h[c] + Math.sqrt(G_ACC * h[c]));
    }
    return m;
  }

  trackMax() {
    const { h, hu, hv, hmax, arr, vmax } = this;
    const hw = this.cfg.hWet;
    for (let c = 0; c < h.length; c++) {
      if (h[c] > hmax[c]) hmax[c] = h[c];
      if (h[c] > hw) {
        if (arr[c] < 0) arr[c] = this.t;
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

  slopes(h, hu, hv) {
    const { nx, ny, bed, crestX, crestY } = this.G;
    const { sx, sy } = this;
    sx.fill(0);
    sy.fill(0);
    if (this.cfg.order !== 2) return;
    const ok = (c) => h[c] > HDRY && bed[c] < WALL * 0.5;
    const vel = (c, m) => m[c] / h[c];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      if (!ok(c)) continue;
      const e = h[c] + bed[c];
      const u = vel(c, hu), v = vel(c, hv);
      if (i > 0 && i + 1 < nx && ok(c - 1) && ok(c + 1) && crestX[j * (nx - 1) + i - 1] <= NOCREST && crestX[j * (nx - 1) + i] <= NOCREST) {
        let sh = minmod(h[c] - h[c - 1], h[c + 1] - h[c]);
        const se = minmod(e - h[c - 1] - bed[c - 1], h[c + 1] + bed[c + 1] - e);
        if (h[c] - 0.5 * Math.abs(sh) < 0) sh = 0;
        sx[4 * c] = sh;
        sx[4 * c + 1] = se;
        sx[4 * c + 2] = minmod(u - vel(c - 1, hu), vel(c + 1, hu) - u);
        sx[4 * c + 3] = minmod(v - vel(c - 1, hv), vel(c + 1, hv) - v);
      }
      if (j > 0 && j + 1 < ny && ok(c - nx) && ok(c + nx) && crestY[(j - 1) * nx + i] <= NOCREST && crestY[j * nx + i] <= NOCREST) {
        let sh = minmod(h[c] - h[c - nx], h[c + nx] - h[c]);
        const se = minmod(e - h[c - nx] - bed[c - nx], h[c + nx] + bed[c + nx] - e);
        if (h[c] - 0.5 * Math.abs(sh) < 0) sh = 0;
        sy[4 * c] = sh;
        sy[4 * c + 1] = se;
        sy[4 * c + 2] = minmod(u - vel(c - nx, hu), vel(c + nx, hu) - u);
        sy[4 * c + 3] = minmod(v - vel(c - nx, hv), vel(c + nx, hv) - v);
      }
    }
  }

  rec(c, s, side, h, hu, hv) {
    const { bed } = this.G;
    const k = 0.5 * side;
    const hh = h[c] + k * s[4 * c];
    const e = h[c] + bed[c] + k * s[4 * c + 1];
    const u = (h[c] > 1e-6 ? hu[c] / h[c] : 0) + k * s[4 * c + 2];
    const v = (h[c] > 1e-6 ? hv[c] / h[c] : 0) + k * s[4 * c + 3];
    return [hh, u, v, e - hh];
  }

  ghost(side, c, h, hu, hv) {
    const b = this.bc[side];
    const bed = this.G.bed[c];
    const u = h[c] > 1e-6 ? hu[c] / h[c] : 0;
    const v = h[c] > 1e-6 ? hv[c] / h[c] : 0;
    if (b.t === 0) return [0, 0, 0, WALL];
    if (b.t === 1) return [h[c], u, v, bed];
    return [Math.max(0, b.z - bed), u, v, bed];
  }

  residual(h, hu, hv, R) {
    const { nx, ny, dx, bed, crestX, crestY } = this.G;
    const { fx, fy, sx, sy } = this;
    this.slopes(h, hu, hv);
    let vb = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i <= nx; i++) {
      const f = (j * (nx + 1) + i) * 5;
      const L = j * nx + i - 1;
      const Rc = j * nx + i;
      if (i === 0 || i === nx) {
        const c = i === 0 ? Rc : L;
        const g = this.ghost(i === 0 ? 'W' : 'E', c, h, hu, hv);
        const q = this.rec(c, sx, i === 0 ? -1 : 1, h, hu, hv);
        if (q[0] <= 1e-9 && g[0] <= 1e-9) { fx.fill(0, f, f + 5); continue; }
        if (i === 0) this.face(g[0], g[1], g[2], g[3], q[0], q[1], q[2], q[3], NOCREST, fx, f);
        else this.face(q[0], q[1], q[2], q[3], g[0], g[1], g[2], g[3], NOCREST, fx, f);
        vb += i === 0 ? -fx[f] : fx[f];
        continue;
      }
      if (h[L] <= 1e-9 && h[Rc] <= 1e-9) { fx.fill(0, f, f + 5); continue; }
      const a = this.rec(L, sx, 1, h, hu, hv);
      const b = this.rec(Rc, sx, -1, h, hu, hv);
      this.face(a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], crestX[j * (nx - 1) + i - 1], fx, f);
    }
    for (let j = 0; j <= ny; j++) for (let i = 0; i < nx; i++) {
      const f = (j * nx + i) * 5;
      const B = (j - 1) * nx + i;
      const T = j * nx + i;
      if (j === 0 || j === ny) {
        const c = j === 0 ? T : B;
        const g = this.ghost(j === 0 ? 'S' : 'N', c, h, hu, hv);
        const q = this.rec(c, sy, j === 0 ? -1 : 1, h, hu, hv);
        if (q[0] <= 1e-9 && g[0] <= 1e-9) { fy.fill(0, f, f + 5); continue; }
        if (j === 0) this.face(g[0], g[2], g[1], g[3], q[0], q[2], q[1], q[3], NOCREST, fy, f);
        else this.face(q[0], q[2], q[1], q[3], g[0], g[2], g[1], g[3], NOCREST, fy, f);
        vb += j === 0 ? -fy[f] : fy[f];
        continue;
      }
      if (h[B] <= 1e-9 && h[T] <= 1e-9) { fy.fill(0, f, f + 5); continue; }
      const a = this.rec(B, sy, 1, h, hu, hv);
      const b = this.rec(T, sy, -1, h, hu, hv);
      this.face(a[0], a[2], a[1], a[3], b[0], b[2], b[1], b[3], crestY[(j - 1) * nx + i], fy, f);
    }
    const k = 1 / dx;
    const g = G_ACC;
    const o2 = this.cfg.order === 2;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      const fw = (j * (nx + 1) + i) * 5;
      const fe = fw + 5;
      const fs = (j * nx + i) * 5;
      const fn = fs + nx * 5;
      R[0][c] = -k * (fx[fe] - fx[fw] + fy[fn] - fy[fs]);
      let Sx = 0, Sy = 0;
      if (o2 && h[c] > HDRY) {
        const e = h[c] + bed[c];
        const hW = h[c] - 0.5 * sx[4 * c], hE = h[c] + 0.5 * sx[4 * c];
        Sx = 0.5 * g * (hW + hE) * ((e - 0.5 * sx[4 * c + 1] - hW) - (e + 0.5 * sx[4 * c + 1] - hE));
        const hS = h[c] - 0.5 * sy[4 * c], hN = h[c] + 0.5 * sy[4 * c];
        Sy = 0.5 * g * (hS + hN) * ((e - 0.5 * sy[4 * c + 1] - hS) - (e + 0.5 * sy[4 * c + 1] - hN));
      }
      R[1][c] = -k * (fx[fe + 1] + fx[fe + 3] - fx[fw + 1] - fx[fw + 4] - Sx + fy[fn + 2] - fy[fs + 2]);
      R[2][c] = -k * (fx[fe + 2] - fx[fw + 2] + fy[fn + 1] + fy[fn + 3] - fy[fs + 1] - fy[fs + 4] - Sy);
    }
    return vb * dx;
  }

  step() {
    const { dx } = this.G;
    const { h, hu, hv, r } = this;
    const dt = this.dt;
    const N = this.N;
    if (this.cfg.order === 2) {
      const [a, b, d] = this.u1;
      const q1 = this.residual(h, hu, hv, r);
      for (let c = 0; c < N; c++) {
        a[c] = h[c] + dt * r[0][c];
        b[c] = hu[c] + dt * r[1][c];
        d[c] = hv[c] + dt * r[2][c];
        if (a[c] <= 1e-6) { a[c] = Math.max(a[c], 0); b[c] = 0; d[c] = 0; }
      }
      const q2 = this.residual(a, b, d, r);
      for (let c = 0; c < N; c++) {
        h[c] = 0.5 * (h[c] + a[c] + dt * r[0][c]);
        hu[c] = 0.5 * (hu[c] + b[c] + dt * r[1][c]);
        hv[c] = 0.5 * (hv[c] + d[c] + dt * r[2][c]);
      }
      this.vbound += 0.5 * (q1 + q2) * dt;
    } else {
      const q1 = this.residual(h, hu, hv, r);
      for (let c = 0; c < N; c++) {
        h[c] += dt * r[0][c];
        hu[c] += dt * r[1][c];
        hv[c] += dt * r[2][c];
      }
      this.vbound += q1 * dt;
    }
    const g = G_ACC;
    const n2 = this.cfg.n * this.cfg.n;
    const qs = this.tabs.map((tb) => hydroAt(tb, this.t));
    const A = dx * dx;
    let smax = 0;
    for (let c = 0; c < N; c++) {
      let H = h[c], HU = hu[c], HV = hv[c];
      if (this.src[c] > 0) H += qs[this.sid[c]] * this.src[c] * dt;
      if (this.drain[c] > 0 && H > 0) {
        const rr = Math.min(H, (this.drain[c] * dt) / A);
        H -= rr;
        this.vdrain += rr * A;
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
    for (const zs of this.stages) {
      const tb = zs.tab;
      const L = stageAt(tb, this.t + dt);
      const bed = this.G.bed;
      let add = 0;
      for (const c of zs.cells) {
        const need = L - bed[c] - h[c];
        if (need > 0) {
          h[c] += need;
          add += need;
          smax = Math.max(smax, Math.max(Math.abs(hu[c]), Math.abs(hv[c])) / h[c] + Math.sqrt(g * h[c]));
        }
      }
      this.vforce += add * A;
    }
    for (const q of qs) this.vin += q * dt;
    this.t += dt;
    this.steps++;
    this.trackMax();
    this.dt = Math.min(this.cfg.cfl * dx / Math.max(smax, 1e-6), this.cfg.dtMax);
    if (this.t + this.dt > this.cfg.tEnd) this.dt = Math.max(this.cfg.tEnd - this.t, 1e-9);
    return dt;
  }

  run(tEnd, maxSteps = 1e9) {
    while (this.t < tEnd - 1e-9 && maxSteps-- > 0) this.step();
  }

  balance() {
    const st = this.stored();
    const vin = this.vin + this.vforce;
    return { vin, force: this.vforce, stored: st - this.v0, drain: this.vdrain, bound: this.vbound, err: vin - (st - this.v0) - this.vdrain - this.vbound };
  }
}
