import { WALL } from './grid.js';
import { G_ACC, hydroAt, prepare, HDRY, stageAt } from './swe_cpu.js';

const WGSL = /* wgsl */ `
struct P { nx:u32, ny:u32, order:u32, ns:u32, dx:f32, g:f32, n2:f32, cfl:f32, dtMax:f32, tEnd:f32, hWet:f32, wall:f32, oCx:u32, oCy:u32, oSrc:u32, oDr:u32, oSid:u32, p0:u32, p1:u32, p2:u32, bct:vec4u, bcz:vec4f, hy:array<vec4u, 8>, zy:array<vec4u, 4>, oZid:u32, nz:u32, q2:u32, q3:u32 };
struct St { fin:u32, rk:u32, q0:u32, q1:u32 };
struct F { f:vec3f, pl:f32, pr:f32 };
struct R { h:f32, u:f32, v:f32, z:f32 };
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var<storage, read> sIn:array<vec4f>;
@group(0) @binding(2) var<storage, read_write> sOut:array<vec4f>;
@group(0) @binding(3) var<storage, read> geo:array<f32>;
@group(0) @binding(4) var<storage, read_write> res:array<f32>;
@group(0) @binding(5) var<storage, read_write> ctl:array<f32>;
@group(0) @binding(6) var<storage, read_write> amax:array<atomic<u32>>;
@group(0) @binding(7) var<uniform> st:St;
@group(0) @binding(8) var<storage, read> slp:array<vec4f>;
@group(0) @binding(9) var<storage, read_write> s0:array<vec4f>;
@group(0) @binding(10) var<storage, read_write> slpW:array<vec4f>;

const HDRY = ${HDRY};

fn face(hl:f32, ul:f32, vl:f32, zl:f32, hr:f32, ur:f32, vr:f32, zr:f32, cr:f32) -> F {
  var o:F;
  let zf = max(max(zl, zr), cr);
  let a = max(0.0, hl + zl - zf);
  let b = max(0.0, hr + zr - zf);
  let g = p.g;
  o.pl = 0.5 * g * (hl * hl - a * a);
  o.pr = 0.5 * g * (hr * hr - b * b);
  o.f = vec3f(0.0);
  if (a <= 1e-9 && b <= 1e-9) { return o; }
  let ca = sqrt(g * a);
  let cb = sqrt(g * b);
  var sl = min(ul - ca, ur - cb);
  var sr = max(ul + ca, ur + cb);
  if (a <= 1e-9) { sl = ur - 2.0 * cb; }
  if (b <= 1e-9) { sr = ul + 2.0 * ca; }
  let fl = vec3f(a * ul, a * ul * ul + 0.5 * g * a * a, a * ul * vl);
  let fr = vec3f(b * ur, b * ur * ur + 0.5 * g * b * b, b * ur * vr);
  if (sl >= 0.0) { o.f = fl; return o; }
  if (sr <= 0.0) { o.f = fr; return o; }
  o.f = (sr * fl - sl * fr + sl * sr * (vec3f(b, b * ur, b * vr) - vec3f(a, a * ul, a * vl))) / (sr - sl);
  return o;
}

fn vel(s:vec4f) -> vec2f {
  if (s.x > 1e-6) { return s.yz / s.x; }
  return vec2f(0.0);
}

fn rec(q:u32, s:vec4f, side:f32, dirY:bool) -> R {
  var o:R;
  var sl = vec4f(0.0);
  if (p.order == 2u) { if (dirY) { sl = slp[2u * q + 1u]; } else { sl = slp[2u * q]; } }
  let k = 0.5 * side;
  let v = vel(s);
  o.h = s.x + k * sl.x;
  let e = s.x + geo[q] + k * sl.y;
  o.u = v.x + k * sl.z;
  o.v = v.y + k * sl.w;
  o.z = e - o.h;
  return o;
}

fn ghost(side:u32, s:vec4f, z:f32) -> R {
  var o:R;
  let t = p.bct[side];
  let v = vel(s);
  if (t == 0u) { o.h = 0.0; o.u = 0.0; o.v = 0.0; o.z = p.wall; return o; }
  o.u = v.x; o.v = v.y; o.z = z;
  if (t == 1u) { o.h = s.x; } else { o.h = max(0.0, p.bcz[side] - z); }
  return o;
}

fn crest(i:i32, j:i32, di:i32, dj:i32) -> f32 {
  let nx = i32(p.nx);
  if (di == 1) { return geo[p.oCx + u32(j * (nx - 1) + i)]; }
  if (di == -1) { return geo[p.oCx + u32(j * (nx - 1) + i - 1)]; }
  if (dj == 1) { return geo[p.oCy + u32(j * nx + i)]; }
  return geo[p.oCy + u32((j - 1) * nx + i)];
}

fn inside(i:i32, j:i32) -> bool { return i >= 0 && j >= 0 && i < i32(p.nx) && j < i32(p.ny); }

fn nbFace(c:u32, i:i32, j:i32, di:i32, dj:i32, s:vec4f, z:f32) -> F {
  let dirY = dj != 0;
  let side = f32(di + dj);
  let me = rec(c, s, side, dirY);
  var ot:R;
  var cr = -1e30;
  let ii = i + di;
  let jj = j + dj;
  if (inside(ii, jj)) {
    let q = u32(jj * i32(p.nx) + ii);
    ot = rec(q, sIn[q], -side, dirY);
    cr = crest(i, j, di, dj);
  } else {
    var sd = 0u;
    if (di == 1) { sd = 1u; }
    if (dj == -1) { sd = 2u; }
    if (dj == 1) { sd = 3u; }
    ot = ghost(sd, s, z);
  }
  if (!dirY) {
    if (side > 0.0) { return face(me.h, me.u, me.v, me.z, ot.h, ot.u, ot.v, ot.z, cr); }
    return face(ot.h, ot.u, ot.v, ot.z, me.h, me.u, me.v, me.z, cr);
  }
  if (side > 0.0) { return face(me.h, me.v, me.u, me.z, ot.h, ot.v, ot.u, ot.z, cr); }
  return face(ot.h, ot.v, ot.u, ot.z, me.h, me.v, me.u, me.z, cr);
}

fn mm(a:f32, b:f32) -> f32 {
  if (a * b <= 0.0) { return 0.0; }
  if (abs(a) < abs(b)) { return a; }
  return b;
}

fn okc(q:u32) -> bool { return sIn[q].x > HDRY && geo[q] < p.wall * 0.5; }

@compute @workgroup_size(16, 16)
fn slopes(@builtin(global_invocation_id) id:vec3u) {
  if (id.x >= p.nx || id.y >= p.ny) { return; }
  let i = i32(id.x);
  let j = i32(id.y);
  let nx = i32(p.nx);
  let c = id.y * p.nx + id.x;
  var ax = vec4f(0.0);
  var ay = vec4f(0.0);
  if (okc(c)) {
    let s = sIn[c];
    let e = s.x + geo[c];
    let v = vel(s);
    if (i > 0 && i + 1 < nx && okc(c - 1u) && okc(c + 1u) && crest(i, j, -1, 0) <= -1e29 && crest(i, j, 1, 0) <= -1e29) {
      let a = sIn[c - 1u];
      let b = sIn[c + 1u];
      var sh = mm(s.x - a.x, b.x - s.x);
      if (s.x - 0.5 * abs(sh) < 0.0) { sh = 0.0; }
      ax = vec4f(sh, mm(e - a.x - geo[c - 1u], b.x + geo[c + 1u] - e), mm(v.x - vel(a).x, vel(b).x - v.x), mm(v.y - vel(a).y, vel(b).y - v.y));
    }
    if (j > 0 && j + 1 < i32(p.ny) && okc(c - p.nx) && okc(c + p.nx) && crest(i, j, 0, -1) <= -1e29 && crest(i, j, 0, 1) <= -1e29) {
      let a = sIn[c - p.nx];
      let b = sIn[c + p.nx];
      var sh = mm(s.x - a.x, b.x - s.x);
      if (s.x - 0.5 * abs(sh) < 0.0) { sh = 0.0; }
      ay = vec4f(sh, mm(e - a.x - geo[c - p.nx], b.x + geo[c + p.nx] - e), mm(v.x - vel(a).x, vel(b).x - v.x), mm(v.y - vel(a).y, vel(b).y - v.y));
    }
  }
  slpW[2u * c] = ax;
  slpW[2u * c + 1u] = ay;
}

@compute @workgroup_size(16, 16)
fn step(@builtin(global_invocation_id) id:vec3u) {
  if (id.x >= p.nx || id.y >= p.ny) { return; }
  let i = i32(id.x);
  let j = i32(id.y);
  let c = id.y * p.nx + id.x;
  let s = sIn[c];
  let z = geo[c];
  let dt = ctl[1];
  let t = ctl[0];
  let N0 = p.nx * p.ny;
  var U = vec3f(0.0);
  if (z < p.wall * 0.5) {
    var wet = s.x > 1e-9;
    if (!wet) {
      if (i > 0) { wet = wet || sIn[c - 1u].x > 1e-9; }
      if (i + 1 < i32(p.nx)) { wet = wet || sIn[c + 1u].x > 1e-9; }
      if (j > 0) { wet = wet || sIn[c - p.nx].x > 1e-9; }
      if (j + 1 < i32(p.ny)) { wet = wet || sIn[c + p.nx].x > 1e-9; }
      wet = wet || (p.bct.x == 2u && i == 0) || (p.bct.y == 2u && i + 1 == i32(p.nx)) || (p.bct.z == 2u && j == 0) || (p.bct.w == 2u && j + 1 == i32(p.ny));
    }
    if (wet) {
      let fe = nbFace(c, i, j, 1, 0, s, z);
      let fw = nbFace(c, i, j, -1, 0, s, z);
      let fn_ = nbFace(c, i, j, 0, 1, s, z);
      let fs = nbFace(c, i, j, 0, -1, s, z);
      var Sx = 0.0;
      var Sy = 0.0;
      if (p.order == 2u && s.x > HDRY) {
        let a = slp[2u * c];
        let b = slp[2u * c + 1u];
        let e = s.x + z;
        let hW = s.x - 0.5 * a.x;
        let hE = s.x + 0.5 * a.x;
        Sx = 0.5 * p.g * (hW + hE) * ((e - 0.5 * a.y - hW) - (e + 0.5 * a.y - hE));
        let hS = s.x - 0.5 * b.x;
        let hN = s.x + 0.5 * b.x;
        Sy = 0.5 * p.g * (hS + hN) * ((e - 0.5 * b.y - hS) - (e + 0.5 * b.y - hN));
      }
      let k = dt / p.dx;
      U = s.xyz - k * vec3f(
        fe.f.x - fw.f.x + fn_.f.x - fs.f.x,
        fe.f.y + fe.pl - fw.f.y - fw.pr - Sx + fn_.f.z - fs.f.z,
        fe.f.z - fw.f.z + fn_.f.y + fn_.pl - fs.f.y - fs.pr - Sy);
    } else {
      U = s.xyz;
    }
    if (st.rk == 1u) { U = 0.5 * (s0[c].xyz + U); }
  }
  if (st.fin == 0u) {
    if (U.x <= 1e-6) { U = vec3f(max(U.x, 0.0), 0.0, 0.0); }
    sOut[c] = vec4f(U, 0.0);
    return;
  }
  var H = U.x;
  var HU = U.y;
  var HV = U.z;
  if (z < p.wall * 0.5) {
    let srcw = geo[p.oSrc + c];
    if (srcw > 0.0) { H = H + ctl[8u + u32(geo[p.oSid + c])] * srcw * dt; }
    let dr = geo[p.oDr + c];
    if (dr > 0.0 && H > 0.0) { H = H - min(H, dr * dt / (p.dx * p.dx)); }
  }
  if (H <= 1e-6) {
    H = max(H, 0.0);
    HU = 0.0;
    HV = 0.0;
  } else {
    let m = length(vec2f(HU, HV)) / H;
    let cf = p.g * p.n2 * m / pow(H, 4.0 / 3.0);
    HU = HU / (1.0 + dt * cf);
    HV = HV / (1.0 + dt * cf);
    atomicMax(&amax[0], bitcast<u32>(max(abs(HU), abs(HV)) / H + sqrt(p.g * H)));
  }
  if (p.nz > 0u && z < p.wall * 0.5) {
    let zi = u32(geo[p.oZid + c]);
    if (zi > 0u) {
      let need = ctl[15u + zi] - z - H;
      if (need > 0.0) {
        H = H + need;
        atomicMax(&amax[0], bitcast<u32>(max(abs(HU), abs(HV)) / H + sqrt(p.g * H)));
      }
    }
  }
  let out = vec4f(H, HU, HV, 0.0);
  if (st.rk == 1u) { s0[c] = out; } else { sOut[c] = out; }
  if (H > res[c]) { res[c] = H; }
  if (H > p.hWet) {
    if (res[N0 + c] < 0.0) { res[N0 + c] = t + dt; }
    let m = length(vec2f(HU, HV)) / H;
    if (m > res[2u * N0 + c]) { res[2u * N0 + c] = m; }
  }
}

fn stg(k:u32, t:f32) -> f32 {
  let o = p.zy[k].x;
  let n = p.zy[k].y;
  if (t <= geo[o]) { return geo[o + 1u]; }
  for (var m = 1u; m < n; m = m + 1u) {
    let a = vec2f(geo[o + 2u * (m - 1u)], geo[o + 2u * (m - 1u) + 1u]);
    let b = vec2f(geo[o + 2u * m], geo[o + 2u * m + 1u]);
    if (t <= b.x) {
      if (b.x > a.x) { return a.y + (b.y - a.y) * (t - a.x) / (b.x - a.x); }
      return b.y;
    }
  }
  return geo[o + 2u * (n - 1u) + 1u];
}

fn hyd(k:u32, t:f32) -> f32 {
  let o = p.hy[k].x;
  let n = p.hy[k].y;
  if (n == 0u) { return 0.0; }
  if (t < geo[o]) { return 0.0; }
  if (n == 1u) { return geo[o + 1u]; }
  for (var m = 1u; m < n; m = m + 1u) {
    let a = vec2f(geo[o + 2u * (m - 1u)], geo[o + 2u * (m - 1u) + 1u]);
    let b = vec2f(geo[o + 2u * m], geo[o + 2u * m + 1u]);
    if (t <= b.x) {
      if (b.x > a.x) { return a.y + (b.y - a.y) * (t - a.x) / (b.x - a.x); }
      return b.y;
    }
  }
  return 0.0;
}

@compute @workgroup_size(1)
fn fin() {
  let dt = ctl[1];
  let t = ctl[0] + dt;
  var qs = 0.0;
  for (var k = 0u; k < p.ns; k = k + 1u) { qs = qs + ctl[8u + k]; }
  ctl[3] = ctl[3] + qs * dt;
  if (dt > 0.0) { ctl[4] = ctl[4] + 1.0; }
  let sm = bitcast<f32>(atomicLoad(&amax[0]));
  atomicStore(&amax[0], 0u);
  var dn = min(p.cfl * p.dx / max(sm, 1e-6), p.dtMax);
  if (t + dn > p.tEnd) { dn = max(p.tEnd - t, 0.0); }
  if (t >= p.tEnd - 1e-6) { dn = 0.0; }
  for (var k = 0u; k < p.ns; k = k + 1u) { ctl[8u + k] = hyd(k, t); }
  for (var k = 0u; k < p.nz; k = k + 1u) { ctl[16u + k] = stg(k, t + dn); }
  ctl[0] = t;
  ctl[1] = dn;
}
`;

export function isSoftware(a) {
  const i = (a && a.info) || {};
  return !!(i.isFallbackAdapter || a.isFallbackAdapter || /swiftshader|llvmpipe|software|warp/i.test(`${i.vendor} ${i.architecture} ${i.description}`));
}

export async function gpuAvailable() {
  if (!navigator.gpu) return null;
  try {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a || null;
  } catch (e) {
    return null;
  }
}

export class SWEGPU {
  static async create(G, cfg, adapter) {
    const a = adapter || (await gpuAvailable());
    if (!a) throw new Error('WebGPU 를 쓸 수 없습니다');
    const need = G.nx * G.ny * 32;
    const L = a.limits;
    if (L.maxStorageBuffersPerShaderStage < 8) throw new Error('이 GPU 는 저장 버퍼 8개를 지원하지 않습니다');
    const dev = await a.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: Math.min(L.maxStorageBufferBindingSize, Math.max(need, 134217728)), maxBufferSize: Math.min(L.maxBufferSize, Math.max(need, 268435456)), maxStorageBuffersPerShaderStage: Math.min(L.maxStorageBuffersPerShaderStage, 10) } });
    const s = new SWEGPU();
    s.init(dev, G, cfg, a);
    return s;
  }

  init(dev, G, cfg, adapter) {
    this.dev = dev;
    this.G = G;
    this.adapterInfo = adapter && adapter.info ? `${adapter.info.vendor || ''} ${adapter.info.architecture || ''} ${adapter.info.description || ''}`.trim() : '';
    this.cfg = { n: 0.03, cfl: 0.4, open: false, hWet: 0.01, tEnd: 600, dtMax: 5, order: 1, ...cfg };
    const { nx, ny } = G;
    const N = nx * ny;
    this.N = N;
    this.o2 = this.cfg.order === 2;
    const pr = prepare(G, this.cfg);
    this.tabs = pr.tabs;
    const nCx = (nx - 1) * ny;
    const nCy = nx * (ny - 1);
    const oCx = N, oCy = oCx + nCx, oSrc = oCy + nCy, oDr = oSrc + N, oSid = oDr + N, oZid = oSid + N, oHy = oZid + N;
    const hyOff = [];
    let len = oHy;
    for (const tb of this.tabs) {
      hyOff.push([len, tb.length]);
      len += 2 * tb.length;
    }
    const zyOff = [];
    for (const tb of pr.stages) {
      zyOff.push([len, tb.length]);
      len += 2 * tb.length;
    }
    const geo = new Float32Array(len + 2);
    geo.set(G.bed, 0);
    geo.set(G.crestX, oCx);
    geo.set(G.crestY, oCy);
    geo.set(pr.src, oSrc);
    geo.set(pr.drain, oDr);
    geo.set(pr.sid, oSid);
    geo.set(pr.zid, oZid);
    this.tabs.forEach((tb, s) => tb.forEach(([t, q], k) => { geo[hyOff[s][0] + 2 * k] = t; geo[hyOff[s][0] + 2 * k + 1] = q; }));
    pr.stages.forEach((tb, s) => tb.forEach(([t, q], k) => { geo[zyOff[s][0] + 2 * k] = Math.min(t, 3e8); geo[zyOff[s][0] + 2 * k + 1] = q; }));
    const U = GPUBufferUsage;
    const mk = (size, usage) => dev.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage });
    this.bGeo = mk(geo.byteLength, U.STORAGE | U.COPY_DST);
    dev.queue.writeBuffer(this.bGeo, 0, geo);
    this.bS = [mk(N * 16, U.STORAGE | U.COPY_DST | U.COPY_SRC), mk(N * 16, U.STORAGE | U.COPY_DST | U.COPY_SRC)];
    const st = new Float32Array(N * 4);
    for (let c = 0; c < N; c++) {
      if (cfg.h0) st[4 * c] = cfg.h0[c];
      if (cfg.hu0) st[4 * c + 1] = cfg.hu0[c];
      if (cfg.hv0) st[4 * c + 2] = cfg.hv0[c];
    }
    dev.queue.writeBuffer(this.bS[0], 0, st);
    this.bSl = mk(N * 32, U.STORAGE);
    this.bDummy = mk(16, U.STORAGE);
    this.bRes = mk(N * 12, U.STORAGE | U.COPY_DST | U.COPY_SRC);
    const r0 = new Float32Array(N * 3);
    r0.fill(-1, N, 2 * N);
    for (let c = 0; c < N; c++) if (st[4 * c] > 0) {
      r0[c] = st[4 * c];
      if (st[4 * c] > this.cfg.hWet) r0[N + c] = 0;
    }
    dev.queue.writeBuffer(this.bRes, 0, r0);
    this.bCtl = mk(128, U.STORAGE | U.COPY_DST | U.COPY_SRC);
    let s0 = 0;
    for (let c = 0; c < N; c++) if (st[4 * c] > 1e-6) s0 = Math.max(s0, Math.max(Math.abs(st[4 * c + 1]), Math.abs(st[4 * c + 2])) / st[4 * c] + Math.sqrt(G_ACC * st[4 * c]));
    const dt0 = Math.min(this.cfg.cfl * G.dx / Math.max(s0, Math.sqrt(G_ACC * 0.05)), this.cfg.dtMax);
    const c0 = new Float32Array(32);
    c0[1] = dt0;
    this.tabs.forEach((tb, k) => (c0[8 + k] = hydroAt(tb, 0)));
    pr.stages.forEach((tb, k) => (c0[16 + k] = stageAt(tb, dt0)));
    dev.queue.writeBuffer(this.bCtl, 0, c0);
    this.bMax = mk(16, U.STORAGE | U.COPY_DST);
    dev.queue.writeBuffer(this.bMax, 0, new Uint32Array(4));
    const pu = new ArrayBuffer(320);
    const pv = new DataView(pu);
    [nx, ny, this.cfg.order, this.tabs.length].forEach((v, k) => pv.setUint32(4 * k, v, true));
    [G.dx, G_ACC, this.cfg.n * this.cfg.n, this.cfg.cfl, this.cfg.dtMax, this.cfg.tEnd, this.cfg.hWet, WALL].forEach((v, k) => pv.setFloat32(16 + 4 * k, v, true));
    [oCx, oCy, oSrc, oDr, oSid].forEach((v, k) => pv.setUint32(48 + 4 * k, v, true));
    ['W', 'E', 'S', 'N'].forEach((s, k) => {
      pv.setUint32(80 + 4 * k, pr.bc[s].t, true);
      pv.setFloat32(96 + 4 * k, pr.bc[s].z, true);
    });
    hyOff.forEach(([o, n], k) => { pv.setUint32(112 + 16 * k, o, true); pv.setUint32(116 + 16 * k, n, true); });
    zyOff.forEach(([o, n], k) => { pv.setUint32(240 + 16 * k, o, true); pv.setUint32(244 + 16 * k, n, true); });
    pv.setUint32(304, oZid, true);
    pv.setUint32(308, zyOff.length, true);
    this.bP = mk(320, U.UNIFORM | U.COPY_DST);
    dev.queue.writeBuffer(this.bP, 0, pu);
    const stg = (fin, rk) => {
      const b = mk(16, U.UNIFORM | U.COPY_DST);
      dev.queue.writeBuffer(b, 0, new Uint32Array([fin, rk, 0, 0]));
      return b;
    };
    this.bSt = [stg(1, 0), stg(0, 0), stg(1, 1)];
    const mod = dev.createShaderModule({ code: WGSL });
    this.pStep = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'step' } });
    this.pSlope = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'slopes' } });
    this.pFin = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'fin' } });
    const E = (binding, buffer) => ({ binding, resource: { buffer } });
    const stepBG = (sIn, sOut, s0b, stage) => dev.createBindGroup({
      layout: this.pStep.getBindGroupLayout(0),
      entries: [E(0, this.bP), E(1, sIn), E(2, sOut), E(3, this.bGeo), E(4, this.bRes), E(5, this.bCtl), E(6, this.bMax), E(7, stage), E(8, this.bSl), E(9, s0b)],
    });
    const slopeBG = (sIn) => dev.createBindGroup({ layout: this.pSlope.getBindGroupLayout(0), entries: [E(0, this.bP), E(1, sIn), E(3, this.bGeo), E(10, this.bSl)] });
    const [A, B] = this.bS;
    this.bDummy2 = mk(16, U.STORAGE);
    if (this.o2) {
      this.bgA = stepBG(A, B, this.bDummy, this.bSt[1]);
      this.bgB = stepBG(B, this.bDummy, A, this.bSt[2]);
      this.bgSlA = slopeBG(A);
      this.bgSlB = slopeBG(B);
    } else {
      this.bgStep = [stepBG(A, B, this.bDummy, this.bSt[0]), stepBG(B, A, this.bDummy, this.bSt[0])];
    }
    this.bgFin = dev.createBindGroup({ layout: this.pFin.getBindGroupLayout(0), entries: [E(0, this.bP), E(3, this.bGeo), E(5, this.bCtl), E(6, this.bMax)] });
    this.cur = 0;
    this.wx = Math.ceil(nx / 16);
    this.wy = Math.ceil(ny / 16);
    this.rbCtl = mk(64, U.MAP_READ | U.COPY_DST);
    this.rbS = mk(N * 16, U.MAP_READ | U.COPY_DST);
    this.rbRes = mk(N * 12, U.MAP_READ | U.COPY_DST);
    this.t = 0;
    this.steps = 0;
    this.vin = 0;
  }

  encode(k) {
    const enc = this.dev.createCommandEncoder();
    const pass = enc.beginComputePass();
    const run = (pipe, bg, w = true) => {
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      if (w) pass.dispatchWorkgroups(this.wx, this.wy);
      else pass.dispatchWorkgroups(1);
    };
    for (let s = 0; s < k; s++) {
      if (this.o2) {
        run(this.pSlope, this.bgSlA);
        run(this.pStep, this.bgA);
        run(this.pSlope, this.bgSlB);
        run(this.pStep, this.bgB);
      } else {
        run(this.pStep, this.bgStep[this.cur]);
        this.cur ^= 1;
      }
      run(this.pFin, this.bgFin, false);
    }
    pass.end();
    enc.copyBufferToBuffer(this.bCtl, 0, this.rbCtl, 0, 64);
    this.dev.queue.submit([enc.finish()]);
  }

  async advance(k) {
    this.encode(k);
    await this.rbCtl.mapAsync(GPUMapMode.READ);
    const c = new Float32Array(this.rbCtl.getMappedRange().slice(0));
    this.rbCtl.unmap();
    this.t = c[0];
    this.dt = c[1];
    this.vin = c[3];
    this.steps = c[4];
    return c;
  }

  async read(withRes = true) {
    const enc = this.dev.createCommandEncoder();
    enc.copyBufferToBuffer(this.bS[this.cur], 0, this.rbS, 0, this.N * 16);
    if (withRes) enc.copyBufferToBuffer(this.bRes, 0, this.rbRes, 0, this.N * 12);
    this.dev.queue.submit([enc.finish()]);
    await this.rbS.mapAsync(GPUMapMode.READ);
    const st = new Float32Array(this.rbS.getMappedRange().slice(0));
    this.rbS.unmap();
    const h = new Float32Array(this.N);
    const hu = new Float32Array(this.N);
    const hv = new Float32Array(this.N);
    for (let c = 0; c < this.N; c++) {
      h[c] = st[4 * c];
      hu[c] = st[4 * c + 1];
      hv[c] = st[4 * c + 2];
    }
    const out = { h, hu, hv };
    if (withRes) {
      await this.rbRes.mapAsync(GPUMapMode.READ);
      const r = new Float32Array(this.rbRes.getMappedRange().slice(0));
      this.rbRes.unmap();
      out.hmax = r.subarray(0, this.N);
      out.arr = r.subarray(this.N, 2 * this.N);
      out.vmax = r.subarray(2 * this.N, 3 * this.N);
    }
    return out;
  }

  destroy() {
    for (const b of [this.bGeo, ...this.bS, this.bSl, this.bDummy, this.bDummy2, this.bRes, this.bCtl, this.bMax, this.bP, ...this.bSt, this.rbCtl, this.rbS, this.rbRes]) b.destroy();
    this.dev.destroy();
  }
}
