export const SET_KEYS = {
  dx: [0.05, 50], overlap: [0.05, 1], n: [0, 0.2], tEnd: [1, 172800], hWet: [0.0005, 1], cfl: [0.05, 0.5], spin: [0, 86400],
};
const SIDES = ['W', 'E', 'S', 'N'];
const SIDE_KO = { 서: 'W', 동: 'E', 남: 'S', 북: 'N' };

export function groupBoxes(model) {
  const out = {};
  const P = model.pos;
  const T = model.tris;
  for (let t = 0; t < T.length / 3; t++) {
    const g = model.groups[model.triGroup[t]];
    const b = out[g] || (out[g] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let j = 0; j < 3; j++) {
      const a = 3 * T[3 * t + j];
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k], P[a + k]);
        b[3 + k] = Math.max(b[3 + k], P[a + k]);
      }
    }
  }
  return out;
}

export function resolveAt(at, boxes) {
  const b = boxes[at.group];
  if (!b) throw new Error(`그룹 '${at.group}' 이 없습니다`);
  const cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2;
  const d = (at.dist ?? 3) * 1000;
  const side = SIDE_KO[at.side] || at.side || 'C';
  if (side === 'N') return [cx, b[4] + d];
  if (side === 'S') return [cx, b[1] - d];
  if (side === 'E') return [b[3] + d, cy];
  if (side === 'W') return [b[0] - d, cy];
  return [cx, cy];
}

export function circlePoly(c, r, n = 24) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n;
    out.push([c[0] + r * 1000 * Math.cos(a), c[1] + r * 1000 * Math.sin(a)]);
  }
  return out;
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : null);

export function validateOps(ops, ctx) {
  const errors = [];
  const out = [];
  const ids = new Set([...(ctx.ids || [])]);
  const groups = new Set(ctx.groups || []);
  const boxes = ctx.boxes || {};
  if (!Array.isArray(ops)) return { ops: [], errors: ['ops 가 배열이 아닙니다'] };
  const posOf = (o, label) => {
    if (Array.isArray(o.pos) && o.pos.length >= 2 && num(o.pos[0]) != null && num(o.pos[1]) != null) return [num(o.pos[0]), num(o.pos[1])];
    if (o.at && typeof o.at === 'object') {
      try {
        return resolveAt(o.at, boxes);
      } catch (e) {
        errors.push(`${label}: ${e.message}`);
        return undefined;
      }
    }
    return null;
  };
  for (const o of ops) {
    if (!o || typeof o !== 'object') { errors.push('항목이 객체가 아닙니다'); continue; }
    if (o.op === 'set') {
      if (o.key in SET_KEYS) {
        const v = num(o.value);
        const [lo, hi] = SET_KEYS[o.key];
        if (v == null || v < lo || v > hi) { errors.push(`${o.key} 값 ${o.value} 이 범위 ${lo}~${hi} 밖입니다`); continue; }
        out.push({ op: 'set', key: o.key, value: v });
      } else if (o.key === 'order') {
        const v = num(o.value);
        if (v !== 1 && v !== 2) { errors.push('order 는 1 또는 2'); continue; }
        out.push({ op: 'set', key: 'order', value: v });
      } else if (o.key === 'device') {
        if (!['auto', 'gpu', 'cpu'].includes(o.value)) { errors.push('device 는 auto/gpu/cpu'); continue; }
        out.push(o);
      } else if (o.key === 'thin' || o.key === 'open') {
        out.push({ op: 'set', key: o.key, value: !!o.value });
      } else if (o.key === 'bc') {
        const side = SIDE_KO[o.side] || o.side;
        if (!SIDES.includes(side) || !['wall', 'open', 'level'].includes(o.value)) { errors.push('bc 는 side W/E/S/N, value wall/open/level'); continue; }
        const z = o.z != null ? num(o.z) : null;
        out.push({ op: 'set', key: 'bc', side, value: o.value, z });
      } else errors.push(`알 수 없는 설정 ${o.key}`);
    } else if (o.op === 'add') {
      if (!['source', 'drain', 'probe'].includes(o.what)) { errors.push(`add.what ${o.what}`); continue; }
      const pos = posOf(o, o.what);
      if (pos === undefined) continue;
      const q = { op: 'add', what: o.what, pos };
      if (o.what === 'source') {
        const mode = o.mode === 'flow' ? 'flow' : 'volume';
        q.mode = mode;
        if (mode === 'volume') {
          q.V = num(o.V);
          if (q.V == null || q.V <= 0 || q.V > 1e9) { errors.push('source V(m³) 가 필요합니다'); continue; }
          q.T = o.T == null ? null : Math.max(0, num(o.T) ?? 60);
        } else {
          q.Q = num(o.Q);
          if (q.Q == null || q.Q <= 0 || q.Q > 1e8) { errors.push('source Q(L/s) 가 필요합니다'); continue; }
          q.dur = o.dur == null ? null : Math.max(1, num(o.dur) ?? 600);
        }
        if (o.r != null) q.r = Math.max(0, Math.min(500, num(o.r) ?? 1));
        if (o.t0 != null) q.t0 = Math.max(0, num(o.t0) ?? 0);
      } else if (o.what === 'drain') {
        q.Q = Math.max(0, num(o.Q) ?? 10);
      }
      out.push(q);
    } else if (o.op === 'zone') {
      const c = posOf(o, 'zone');
      if (c === undefined) continue;
      let pts = null;
      if (Array.isArray(o.pts) && o.pts.length >= 3) pts = o.pts.map((p) => [num(p[0]), num(p[1])]).filter((p) => p[0] != null && p[1] != null);
      else if (c && num(o.radius) > 0) pts = circlePoly(c, num(o.radius));
      else if (c && Array.isArray(o.size)) {
        const w = num(o.size[0]) * 500, h = num(o.size[1]) * 500;
        pts = [[c[0] - w, c[1] - h], [c[0] + w, c[1] - h], [c[0] + w, c[1] + h], [c[0] - w, c[1] + h]];
      }
      if (!pts || pts.length < 3) { errors.push('zone 은 pts(3점 이상) 또는 중심 + radius/size 가 필요합니다'); continue; }
      const rise = num(o.rise) ?? 5;
      if (rise < 0 || rise > 200) { errors.push('zone rise 범위 0~200 m'); continue; }
      out.push({ op: 'zone', pts, rise, tRise: Math.max(1, num(o.tRise) ?? 900) });
    } else if (o.op === 'update') {
      if (!ids.has(o.id)) { errors.push(`id ${o.id} 가 없습니다`); continue; }
      const f = {};
      for (const k of ['V', 'T', 'Q', 'dur', 'r', 'rise', 'tRise', 't0']) if (o[k] != null) {
        const v = num(o[k]);
        if (v == null || v < 0) { errors.push(`${k} 값이 잘못되었습니다`); continue; }
        f[k] = v;
      }
      if (o.mode && ['volume', 'flow'].includes(o.mode)) f.mode = o.mode;
      if (o.scale != null) f.scale = num(o.scale);
      out.push({ op: 'update', id: o.id, fields: f });
    } else if (o.op === 'remove') {
      if (!ids.has(o.id)) { errors.push(`id ${o.id} 가 없습니다`); continue; }
      out.push({ op: 'remove', id: o.id });
    } else if (o.op === 'clear') {
      if (!['sources', 'drains', 'zones', 'probes', 'all'].includes(o.what)) { errors.push(`clear.what ${o.what}`); continue; }
      out.push({ op: 'clear', what: o.what });
    } else if (o.op === 'role') {
      if (!groups.has(o.group) || !['terrain', 'structure', 'ignore'].includes(o.role)) { errors.push(`role: 그룹 '${o.group}' 또는 역할 '${o.role}' 이 잘못되었습니다`); continue; }
      out.push({ op: 'role', group: o.group, role: o.role });
    } else if (o.op === 'run') {
      if (!['quick', 'time', 'grid'].includes(o.mode)) { errors.push('run.mode 는 quick/time/grid'); continue; }
      out.push({ op: 'run', mode: o.mode });
    } else if (o.op === 'view') {
      const q = { op: 'view' };
      if (o.field && ['water', 'h', 'hmax', 'arr', 'vmax', 'v'].includes(o.field)) q.field = o.field;
      if (o.zScale != null) q.zScale = Math.max(1, Math.min(5, num(o.zScale) ?? 1));
      out.push(q);
    } else errors.push(`알 수 없는 op ${o.op}`);
  }
  return { ops: out, errors };
}
