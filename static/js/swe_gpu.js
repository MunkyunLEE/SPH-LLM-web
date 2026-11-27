import { WALL } from './grid.js';
import { G_ACC, hydroAt, prepare } from './swe_cpu.js';

const WGSL = /* wgsl */ `
struct P { nx:u32, ny:u32, open:u32, ns:u32, dx:f32, g:f32, n2:f32, cfl:f32, dtMax:f32, tEnd:f32, hWet:f32, wall:f32, oCx:u32, oCy:u32, oSrc:u32, oDr:u32, oSid:u32, p0:u32, p1:u32, p2:u32, hy:array<vec4u, 8> };
struct F { f:vec3f, pl:f32, pr:f32 };
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var<storage, read> sIn:array<vec4f>;
@group(0) @binding(2) var<storage, read_write> sOut:array<vec4f>;
@group(0) @binding(3) var<storage, read> geo:array<f32>;
@group(0) @binding(4) var<storage, read_write> res:array<f32>;
@group(0) @binding(5) var<storage, read_write> ctl:array<f32>;
@group(0) @binding(6) var<storage, read_write> amax:array<atomic<u32>>;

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
  let ul3 = vec3f(a, a * ul, a * vl);
  let ur3 = vec3f(b, b * ur, b * vr);
  o.f = (sr * fl - sl * fr + sl * sr * (ur3 - ul3)) / (sr - sl);
  return o;
}

fn vel(s:vec4f) -> vec2f {
  if (s.x > 1e-6) { return s.yz / s.x; }
  return vec2f(0.0);
}

struct N { s:vec4f, z:f32, c:f32 };

fn nb(c:u32, i:i32, j:i32, di:i32, dj:i32, own:vec4f, z0:f32) -> N {
  var o:N;
  let ii = i + di;
  let jj = j + dj;
  let nx = i32(p.nx);
  let ny = i32(p.ny);
  if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) {
    if (p.open == 1u) { o.s = own; o.z = z0; } else { o.s = vec4f(0.0); o.z = p.wall; }
    o.c = -1e30;
    return o;
  }
  let q = u32(jj * nx + ii);
  o.s = sIn[q];
  o.z = geo[q];
  if (di == 1) { o.c = geo[p.oCx + u32(j * (nx - 1) + i)]; }
  if (di == -1) { o.c = geo[p.oCx + u32(j * (nx - 1) + i - 1)]; }
  if (dj == 1) { o.c = geo[p.oCy + u32(j * nx + i)]; }
  if (dj == -1) { o.c = geo[p.oCy + u32((j - 1) * nx + i)]; }
  return o;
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
  if (z >= p.wall * 0.5) { sOut[c] = vec4f(0.0); return; }
  let E = nb(c, i, j, 1, 0, s, z);
  let W = nb(c, i, j, -1, 0, s, z);
  let Nn = nb(c, i, j, 0, 1, s, z);
  let S = nb(c, i, j, 0, -1, s, z);
  let srcw = geo[p.oSrc + c];
  if (s.x <= 1e-9 && E.s.x <= 1e-9 && W.s.x <= 1e-9 && Nn.s.x <= 1e-9 && S.s.x <= 1e-9 && srcw <= 0.0) { sOut[c] = vec4f(0.0); return; }
  let v0 = vel(s);
  let vE = vel(E.s);
  let vW = vel(W.s);
  let vN = vel(Nn.s);
  let vS = vel(S.s);
  let fe = face(s.x, v0.x, v0.y, z, E.s.x, vE.x, vE.y, E.z, E.c);
  let fw = face(W.s.x, vW.x, vW.y, W.z, s.x, v0.x, v0.y, z, W.c);
  let fn_ = face(s.x, v0.y, v0.x, z, Nn.s.x, vN.y, vN.x, Nn.z, Nn.c);
  let fs = face(S.s.x, vS.y, vS.x, S.z, s.x, v0.y, v0.x, z, S.c);
  let k = dt / p.dx;
  var H = s.x - k * (fe.f.x - fw.f.x + fn_.f.x - fs.f.x);
  var HU = s.y - k * (fe.f.y + fe.pl - fw.f.y - fw.pr + fn_.f.z - fs.f.z);
  var HV = s.z - k * (fe.f.z - fw.f.z + fn_.f.y + fn_.pl - fs.f.y - fs.pr);
  if (srcw > 0.0) { H = H + ctl[8u + u32(geo[p.oSid + c])] * srcw * dt; }
  let dr = geo[p.oDr + c];
  if (dr > 0.0 && H > 0.0) { H = H - min(H, dr * dt / (p.dx * p.dx)); }
  var sp = 0.0;
  if (H <= 1e-6) {
    H = max(H, 0.0); HU = 0.0; HV = 0.0;
  } else {
    let m = length(vec2f(HU, HV)) / H;
    let cf = p.g * p.n2 * m / pow(H, 4.0 / 3.0);
    HU = HU / (1.0 + dt * cf);
    HV = HV / (1.0 + dt * cf);
    sp = max(abs(HU), abs(HV)) / H + sqrt(p.g * H);
    atomicMax(&amax[0], bitcast<u32>(sp));
  }
  sOut[c] = vec4f(H, HU, HV, 0.0);
  if (H > res[c]) { res[c] = H; }
  if (H > p.hWet) {
    if (res[N0 + c] < 0.0) { res[N0 + c] = t + dt; }
    let m = length(vec2f(HU, HV)) / H;
    if (m > res[2u * N0 + c]) { res[2u * N0 + c] = m; }
  }
}

fn hyd(k:u32, t:f32) -> f32 {
  let o = p.hy[k].x;
  let n = p.hy[k].y;
  if (n == 0u) { return 0.0; }
  let t0 = geo[o];
  if (t < t0) { return 0.0; }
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
    if (!a) return null;
    return a;
  } catch (e) {
    return null;
  }
}

export class SWEGPU {
  static async create(G, cfg, adapter) {
    const a = adapter || (await gpuAvailable());
    if (!a) throw new Error('WebGPU 를 쓸 수 없습니다');
    const need = (G.nx * G.ny * 16);
    const dev = await a.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: Math.min(a.limits.maxStorageBufferBindingSize, Math.max(need * 2, 134217728)), maxBufferSize: Math.min(a.limits.maxBufferSize, Math.max(need * 2, 268435456)) } });
    const s = new SWEGPU();
    s.init(dev, G, cfg, a);
    return s;
  }

  init(dev, G, cfg, adapter) {
    this.dev = dev;
    this.G = G;
    this.adapterInfo = adapter && adapter.info ? `${adapter.info.vendor || ''} ${adapter.info.architecture || ''} ${adapter.info.description || ''}`.trim() : '';
    this.cfg = { n: 0.03, cfl: 0.4, open: false, hWet: 0.01, tEnd: 600, dtMax: 5, ...cfg };
    const { nx, ny } = G;
    const N = nx * ny;
    this.N = N;
    const pr = prepare(G, this.cfg);
    this.tabs = pr.tabs;
    const nCx = (nx - 1) * ny;
    const nCy = nx * (ny - 1);
    const oCx = N, oCy = oCx + nCx, oSrc = oCy + nCy, oDr = oSrc + N, oSid = oDr + N, oHy = oSid + N;
    const hyOff = [];
    let len = oHy;
    for (const tb of this.tabs) {
      hyOff.push([len, tb.length]);
      len += 2 * tb.length;
    }
    const geo = new Float32Array(len + 2);
    geo.set(G.bed, 0);
    geo.set(G.crestX, oCx);
    geo.set(G.crestY, oCy);
    geo.set(pr.src, oSrc);
    geo.set(pr.drain, oDr);
    geo.set(pr.sid, oSid);
    this.tabs.forEach((tb, s) => tb.forEach(([t, q], k) => { geo[hyOff[s][0] + 2 * k] = t; geo[hyOff[s][0] + 2 * k + 1] = q; }));
    const U = GPUBufferUsage;
    const mk = (size, usage) => dev.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage });
    this.bGeo = mk(geo.byteLength, U.STORAGE | U.COPY_DST);
    dev.queue.writeBuffer(this.bGeo, 0, geo);
    this.bS = [mk(N * 16, U.STORAGE | U.COPY_DST | U.COPY_SRC), mk(N * 16, U.STORAGE | U.COPY_DST | U.COPY_SRC)];
    const st = new Float32Array(N * 4);
    if (cfg.h0) for (let c = 0; c < N; c++) st[4 * c] = cfg.h0[c];
    dev.queue.writeBuffer(this.bS[0], 0, st);
    this.bRes = mk(N * 12, U.STORAGE | U.COPY_DST | U.COPY_SRC);
    const r0 = new Float32Array(N * 3);
    r0.fill(-1, N, 2 * N);
    if (cfg.h0) for (let c = 0; c < N; c++) {
      r0[c] = cfg.h0[c];
      if (cfg.h0[c] > this.cfg.hWet) r0[N + c] = 0;
    }
    dev.queue.writeBuffer(this.bRes, 0, r0);
    this.bCtl = mk(64, U.STORAGE | U.COPY_DST | U.COPY_SRC);
    let s0 = 0;
    if (cfg.h0) for (let c = 0; c < N; c++) if (cfg.h0[c] > 0) s0 = Math.max(s0, Math.sqrt(G_ACC * cfg.h0[c]));
    const dt0 = Math.min(this.cfg.cfl * G.dx / Math.max(s0, Math.sqrt(G_ACC * 0.05)), this.cfg.dtMax);
    const c0 = new Float32Array(16);
    c0[1] = dt0;
    this.tabs.forEach((tb, k) => (c0[8 + k] = hydroAt(tb, 0)));
    dev.queue.writeBuffer(this.bCtl, 0, c0);
    this.bMax = mk(16, U.STORAGE | U.COPY_DST);
    dev.queue.writeBuffer(this.bMax, 0, new Uint32Array(4));
    const pu = new ArrayBuffer(208);
    const pv = new DataView(pu);
    hyOff.forEach(([o, n], k) => { pv.setUint32(80 + 16 * k, o, true); pv.setUint32(84 + 16 * k, n, true); });
    const u32 = [nx, ny, this.cfg.open ? 1 : 0, this.tabs.length];
    u32.forEach((v, k) => pv.setUint32(4 * k, v, true));
    [G.dx, G_ACC, this.cfg.n * this.cfg.n, this.cfg.cfl, this.cfg.dtMax, this.cfg.tEnd, this.cfg.hWet, WALL].forEach((v, k) => pv.setFloat32(16 + 4 * k, v, true));
    [oCx, oCy, oSrc, oDr, oSid].forEach((v, k) => pv.setUint32(48 + 4 * k, v, true));
    this.bP = mk(208, U.UNIFORM | U.COPY_DST);
    dev.queue.writeBuffer(this.bP, 0, pu);
    const mod = dev.createShaderModule({ code: WGSL });
    this.pStep = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'step' } });
    this.pFin = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'fin' } });
    const bg = (pipe, a, b) => dev.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: pipe === this.pStep
        ? [this.bP, this.bS[a], this.bS[b], this.bGeo, this.bRes, this.bCtl, this.bMax].map((buffer, binding) => ({ binding, resource: { buffer } }))
        : [[0, this.bP], [3, this.bGeo], [5, this.bCtl], [6, this.bMax]].map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    this.bgStep = [bg(this.pStep, 0, 1), bg(this.pStep, 1, 0)];
    this.bgFin = bg(this.pFin);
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
    for (let s = 0; s < k; s++) {
      pass.setPipeline(this.pStep);
      pass.setBindGroup(0, this.bgStep[this.cur]);
      pass.dispatchWorkgroups(this.wx, this.wy);
      pass.setPipeline(this.pFin);
      pass.setBindGroup(0, this.bgFin);
      pass.dispatchWorkgroups(1);
      this.cur ^= 1;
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
    for (const b of [this.bGeo, ...this.bS, this.bRes, this.bCtl, this.bMax, this.bP, this.rbCtl, this.rbS, this.rbRes]) b.destroy();
    this.dev.destroy();
  }
}
