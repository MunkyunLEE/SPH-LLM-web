export const UNIT_MM = { mm: 1, cm: 10, m: 1000, inch: 25.4 };

export function parseOBJ(text, unit = 'mm') {
  const s = UNIT_MM[unit] || 1;
  const pos = [];
  const tris = [];
  const tg = [];
  const groups = [];
  const gIndex = new Map();
  let cur = -1;
  const useGroup = (name) => {
    if (!gIndex.has(name)) {
      gIndex.set(name, groups.length);
      groups.push(name);
    }
    cur = gIndex.get(name);
  };
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : line.slice(sp + 1).trim();
    if (key === 'v') {
      const p = rest.split(/\s+/);
      pos.push(+p[0] * s, +p[1] * s, +p[2] * s);
    } else if (key === 'g' || key === 'o') {
      useGroup(rest || 'group');
    } else if (key === 'f') {
      if (cur < 0) useGroup('default');
      const nv = pos.length / 3;
      const idx = rest.split(/\s+/).map((t) => {
        const k = parseInt(t.split('/')[0], 10);
        return k < 0 ? nv + k : k - 1;
      });
      for (let i = 1; i + 1 < idx.length; i++) {
        tris.push(idx[0], idx[i], idx[i + 1]);
        tg.push(cur);
      }
    }
  }
  return pack(pos, tris, tg, groups);
}

export function parseSTL(buf, unit = 'mm', name = 'stl') {
  const s = UNIT_MM[unit] || 1;
  const u8 = new Uint8Array(buf);
  const head = new TextDecoder().decode(u8.slice(0, Math.min(512, u8.length)));
  const dv = new DataView(buf);
  const nBin = u8.length >= 84 ? dv.getUint32(80, true) : 0;
  const isBin = u8.length === 84 + nBin * 50 || !/^\s*solid[\s\S]*facet/.test(head);
  const pos = [];
  const tris = [];
  const tg = [];
  if (isBin) {
    for (let t = 0; t < nBin; t++) {
      const o = 84 + t * 50 + 12;
      for (let k = 0; k < 9; k++) pos.push(dv.getFloat32(o + k * 4, true) * s);
      const b = t * 3;
      tris.push(b, b + 1, b + 2);
      tg.push(0);
    }
  } else {
    const txt = new TextDecoder().decode(u8);
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    let m;
    while ((m = re.exec(txt))) pos.push(+m[1] * s, +m[2] * s, +m[3] * s);
    for (let t = 0; t < pos.length / 9; t++) {
      tris.push(3 * t, 3 * t + 1, 3 * t + 2);
      tg.push(0);
    }
  }
  return pack(pos, tris, tg, [name]);
}

function pack(pos, tris, tg, groups) {
  const P = new Float64Array(pos);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], P[i + k]);
    hi[k] = Math.max(hi[k], P[i + k]);
  }
  return { pos: P, tris: new Uint32Array(tris), triGroup: new Uint16Array(tg), groups, lo, hi };
}

export function mergeModels(models) {
  const pos = [];
  const tris = [];
  const tg = [];
  const groups = [];
  for (const m of models) {
    const vo = pos.length / 3;
    const go = groups.length;
    for (const v of m.pos) pos.push(v);
    for (const t of m.tris) tris.push(t + vo);
    for (const g of m.triGroup) tg.push(g + go);
    groups.push(...m.groups);
  }
  return pack(pos, tris, tg, groups);
}

export const TERRAIN_RE = /terrain|ground|topo|site|floor|지형|대지|바닥|지면/i;

export function defaultRoles(model) {
  const r = model.groups.map((g) => (TERRAIN_RE.test(g) ? 'terrain' : 'structure'));
  if (!r.includes('terrain')) {
    if (model.groups.length === 1) r[0] = 'terrain';
    else {
      const area = new Float64Array(model.groups.length);
      const P = model.pos;
      const T = model.tris;
      for (let t = 0; t < T.length / 3; t++) {
        const a = 3 * T[3 * t];
        const b = 3 * T[3 * t + 1];
        const c = 3 * T[3 * t + 2];
        const ux = P[b] - P[a];
        const uy = P[b + 1] - P[a + 1];
        const vx = P[c] - P[a];
        const vy = P[c + 1] - P[a + 1];
        area[model.triGroup[t]] += Math.abs(ux * vy - uy * vx);
      }
      let k = 0;
      for (let i = 1; i < area.length; i++) if (area[i] > area[k]) k = i;
      r[k] = 'terrain';
    }
  }
  return r;
}

export function openGroups(model, roles) {
  const P = model.pos;
  const T = model.tris;
  const ids = new Map();
  const weld = new Int32Array(P.length / 3);
  for (let v = 0; v < weld.length; v++) {
    const k = `${Math.round(P[3 * v] * 10)},${Math.round(P[3 * v + 1] * 10)},${Math.round(P[3 * v + 2] * 10)}`;
    let id = ids.get(k);
    if (id === undefined) { id = ids.size; ids.set(k, id); }
    weld[v] = id;
  }
  const per = new Map();
  for (let t = 0; t < T.length / 3; t++) {
    const g = model.triGroup[t];
    if (roles[g] !== 'structure') continue;
    if (!per.has(g)) per.set(g, new Map());
    const E = per.get(g);
    for (let e = 0; e < 3; e++) {
      const a = weld[T[3 * t + e]], b = weld[T[3 * t + ((e + 1) % 3)]];
      if (a === b) continue;
      const k = a < b ? a * 4194304 + b : b * 4194304 + a;
      E.set(k, (E.get(k) || 0) + 1);
    }
  }
  const out = [];
  for (const [g, E] of per) {
    let open = 0, nm = 0;
    for (const n of E.values()) { if (n === 1) open++; else if (n > 2) nm++; }
    if (open || nm) out.push({ group: g, name: model.groups[g], open, nonManifold: nm });
  }
  return out;
}
