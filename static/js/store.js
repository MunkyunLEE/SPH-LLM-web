const MAGIC = 'SWE1';

function bytesOf(a) {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

export async function encodeResult(S) {
  const m = S.model;
  const res = S.res;
  const G = S.G;
  const N = G.nx * G.ny;
  const parts = [];
  const blobs = [];
  const add = (name, arr) => {
    blobs.push({ name, type: arr.constructor.name, n: arr.length });
    parts.push(bytesOf(arr));
  };
  add('pos', m.pos);
  add('tris', m.tris);
  add('triGroup', m.triGroup);
  let hmaxAll = 0;
  for (const f of res.frames) for (let c = 0; c < N; c++) if (f.h[c] > hmaxAll) hmaxAll = f.h[c];
  const hs = Math.max(0.001, hmaxAll / 65000);
  const vs = 0.01;
  if (res.hmax) add('hmax', Float32Array.from(res.hmax));
  if (res.arr) add('arr', Float32Array.from(res.arr));
  if (res.vmax) add('vmax', Float32Array.from(res.vmax));
  const times = [];
  for (const f of res.frames) {
    times.push(f.t);
    const H = new Uint16Array(N);
    const U = new Int16Array(N);
    const W = new Int16Array(N);
    for (let c = 0; c < N; c++) {
      const h = f.h[c];
      H[c] = Math.min(65535, Math.round(h / hs));
      if (f.hu && h > 1e-3) {
        U[c] = Math.max(-32767, Math.min(32767, Math.round(f.hu[c] / h / vs)));
        W[c] = Math.max(-32767, Math.min(32767, Math.round(f.hv[c] / h / vs)));
      }
    }
    parts.push(bytesOf(H), bytesOf(U), bytesOf(W));
  }
  const head = {
    magic: MAGIC, version: 1, saved: new Date().toISOString(), name: S.name, groups: m.groups, roles: S.roles,
    P: S.P, sources: S.sources, drains: S.drains, zones: S.zones, lakes: S.lakes || [], tint: S.tint || 'mud',
    probes: S.probes.map((p) => ({ id: p.id, x: p.x, y: p.y, t: p.t || [], h: p.h || [] })),
    grid: { nx: G.nx, ny: G.ny, dx: G.dx, org: G.org },
    res: { kind: res.kind, t: res.t, vin: res.vin, stored: res.stored, v0: res.v0, wall: res.wall, device: res.device, runner: res.runner, steps: res.steps, quick: res.quick ? { vin: res.quick.vin, stored: res.quick.stored, lost: res.quick.lost, lakes: res.quick.lakes, ms: res.quick.ms } : null, times, hs, vs, hasVel: !!(res.frames[0] && res.frames[0].hu) },
    blobs,
  };
  const hj = new TextEncoder().encode(JSON.stringify(head));
  const len = new Uint32Array([hj.length]);
  const raw = new Blob([new TextEncoder().encode(MAGIC), bytesOf(len), hj, ...parts]);
  const gz = raw.stream().pipeThrough(new CompressionStream('gzip'));
  const out = await new Response(gz).blob();
  return { blob: out, raw: raw.size };
}

export async function decodeResult(file) {
  const ds = file.stream().pipeThrough(new DecompressionStream('gzip'));
  const buf = await new Response(ds).arrayBuffer();
  const u8 = new Uint8Array(buf);
  if (new TextDecoder().decode(u8.slice(0, 4)) !== MAGIC) throw new Error('결과 파일 형식이 아닙니다');
  const hl = new DataView(buf).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(u8.slice(8, 8 + hl)));
  let o = 8 + hl;
  const T = { Float64Array, Float32Array, Uint32Array, Uint16Array, Int16Array, Int32Array };
  const take = (type, n) => {
    const C = T[type];
    const bytes = n * C.BYTES_PER_ELEMENT;
    const a = new C(buf.slice(o, o + bytes));
    o += bytes;
    return a;
  };
  const arrays = {};
  for (const b of head.blobs) arrays[b.name] = take(b.type, b.n);
  const N = head.grid.nx * head.grid.ny;
  const frames = head.res.times.map((t) => {
    const H = take('Uint16Array', N);
    const U = take('Int16Array', N);
    const W = take('Int16Array', N);
    const h = new Float32Array(N);
    const hu = head.res.hasVel ? new Float32Array(N) : null;
    const hv = head.res.hasVel ? new Float32Array(N) : null;
    for (let c = 0; c < N; c++) {
      h[c] = H[c] * head.res.hs;
      if (hu) {
        hu[c] = U[c] * head.res.vs * h[c];
        hv[c] = W[c] * head.res.vs * h[c];
      }
    }
    return { t, h, hu, hv };
  });
  return { head, arrays, frames };
}

export function modelFrom(head, arrays) {
  const P = arrays.pos;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], P[i + k]);
    hi[k] = Math.max(hi[k], P[i + k]);
  }
  return { pos: P, tris: arrays.tris, triGroup: arrays.triGroup, groups: head.groups, lo, hi };
}
