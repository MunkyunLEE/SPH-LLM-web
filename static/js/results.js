import { $, el, fmt, download } from '../core/js/util.js';
import { chart, COLORS } from '../core/js/chart.js';
import { setLegend } from '../core/js/viewer.js';
import { WALL } from './grid.js';

export function fromQuick(S, r) {
  return { kind: 'quick', h: r.depth, hmax: r.depth, arr: null, vmax: null, frames: [{ t: 0, h: r.depth }], quick: r, fi: 0 };
}

export function isTimeField(f) {
  return TIMEF.includes(f);
}

export function fromTime(S, runner) {
  return { kind: 'time', frames: [], h: null, hmax: null, arr: null, vmax: null, fi: -1, live: true, lastPlot: 0, runner: runner.label };
}

const TIMEF = ['water', 'h', 'v'];

export function ingest(S, res, st, due) {
  res.h = st.h;
  res.hu = st.hu;
  res.hv = st.hv;
  res.hmax = st.hmax;
  res.arr = st.arr;
  res.vmax = st.vmax;
  res.t = st.t;
  res.vin = st.vin;
  res.steps = st.steps;
  if (due) {
    res.frames.push({ t: st.t, h: st.h.slice(), hu: st.hu.slice(), hv: st.hv.slice() });
    for (const p of S.probes) if (p.c >= 0) {
      p.t.push(st.t / 60);
      p.h.push(st.h[p.c] * 1000);
    }
  }
  if (!$('vLive').checked) return;
  const f = $('field').value;
  render(S, TIMEF.includes(f) ? f : 'water', st.h, null, st.hu, st.hv);
  const now = performance.now();
  if (now - res.lastPlot > 800) {
    res.lastPlot = now;
    plots(S);
    if (S.paintWet) S.paintWet();
  }
}

export function finish(S, res, st) {
  res.live = false;
  res.fi = res.frames.length - 1;
  const G = S.G;
  const A = G.dx * G.dx;
  let stored = 0;
  for (let c = 0; c < st.h.length; c++) stored += st.h[c] * A;
  res.stored = stored;
  show(S, null, $('field').value);
}

function stats(S, res) {
  const G = S.G;
  const A = G.dx * G.dx;
  const hw = S.P.hWet;
  const z = new Map();
  let area = 0;
  let hm = 0;
  let tlast = 0;
  for (let c = 0; c < G.nx * G.ny; c++) {
    const m = res.hmax[c];
    if (!(m > hw)) continue;
    area += A;
    hm = Math.max(hm, m);
    const a = res.arr ? res.arr[c] : -1;
    if (a > tlast) tlast = a;
    const k = G.zone[c];
    if (!z.has(k)) z.set(k, { n: 0, hmax: 0, arr: Infinity, sum: 0 });
    const e = z.get(k);
    e.n++;
    e.hmax = Math.max(e.hmax, m);
    e.sum += m;
    if (a >= 0) e.arr = Math.min(e.arr, a);
  }
  const zones = [];
  const total = new Map();
  for (let c = 0; c < G.nx * G.ny; c++) if (G.bed[c] < WALL * 0.5) total.set(G.zone[c], (total.get(G.zone[c]) || 0) + 1);
  for (const [k, n] of total) {
    const e = z.get(k) || { n: 0, hmax: 0, arr: Infinity, sum: 0 };
    zones.push({ name: k >= 0 ? G.groups[k] : '(없음)', area: e.n * A, frac: e.n / n, hmax: e.hmax, havg: e.n ? e.sum / e.n : 0, arr: isFinite(e.arr) ? e.arr : null });
  }
  zones.sort((a, b) => (a.arr ?? 1e18) - (b.arr ?? 1e18) || b.hmax - a.hmax);
  const around = [];
  for (const [g, b] of G.sbox || []) {
    const i0 = Math.max(0, Math.floor(b[0] / G.dx) - 1), i1 = Math.min(G.nx - 1, Math.floor(b[2] / G.dx) + 1);
    const j0 = Math.max(0, Math.floor(b[1] / G.dx) - 1), j1 = Math.min(G.ny - 1, Math.floor(b[3] / G.dx) + 1);
    let n = 0, w = 0, hmx = 0, ar = Infinity;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * G.nx + i;
      if (G.solid[c] || G.bed[c] >= WALL * 0.5) continue;
      n++;
      const m = res.hmax[c];
      if (!(m > hw)) continue;
      w++;
      hmx = Math.max(hmx, m);
      const a = res.arr ? res.arr[c] : -1;
      if (a >= 0) ar = Math.min(ar, a);
    }
    if (n) around.push({ name: G.groups[g], area: w * A, frac: w / n, hmax: hmx, havg: null, arr: isFinite(ar) ? ar : null });
  }
  around.sort((a, b) => (a.arr ?? 1e18) - (b.arr ?? 1e18) || b.hmax - a.hmax);
  return { area, hm, tlast, zones, around };
}

export function summary(S, res) {
  const s = stats(S, res);
  res.zoneRows = s.zones;
  const G = S.G;
  const items = [];
  const add = (k, v) => {
    const sp = el('span');
    sp.append(el('b', '', k), document.createTextNode(v));
    items.push(sp);
  };
  add('방식', res.kind === 'quick' ? '빠른 판정 (fill-spill)' : `시간 전개 HLL · ${res.runner || ''}`);
  add('격자', `${G.nx} × ${G.ny} · ${G.dx} m`);
  add('침수 면적', `${fmt(s.area)} m² (수심 > ${fmt(S.P.hWet * 1000)} mm)`);
  add('최대 수심', `${fmt(s.hm)} m`);
  if (res.kind === 'quick') {
    add('유입', `${fmt(res.quick.vin)} m³`);
    add('고임', `${fmt(res.quick.stored)} m³`);
    add('영역 밖', `${fmt(res.quick.lost)} m³`);
  } else {
    add('물리 시간', `${fmt(res.t)} s`);
    if (res.wall) add('계산 시간', `${res.wall.toFixed(1)} s`);
    if (res.v0) add('초기 물 (저수지·순간 방출·초기 흐름)', `${fmt(res.v0)} m³`);
    add('유입 누계', `${fmt(res.vin)} m³`);
    if (res.stored != null) add('남은 물', `${fmt(res.stored)} m³`);
    if (s.tlast > 0) add('마지막 새 침수', `${fmt(s.tlast / 60)} 분`);
  }
  const n = [];
  if (res.kind === 'quick') n.push('빠른 판정은 물이 충분히 오래 고인 최종 상태입니다. 배수구와 시간은 고려하지 않습니다.');
  else if (res.stored != null) n.push('남은 물 = 유입 − 배수구 − 바깥 경계 유출. 단정밀도 GPU 누적이라 0.1% 안팎 차이는 정상입니다.');
  $('summary').replaceChildren(...items, ...n.map((t) => el('span', 'note', t)));
  const tb = document.createElement('table');
  tb.append(el('caption', '', '구역별 침수 (지형·바닥 그룹 기준, 먼저 잠기는 순)'));
  const hr = document.createElement('tr');
  for (const h of ['구역', '침수 면적 m²', '비율', '최대 수심 m', '평균 수심 m', '침수 시작']) hr.append(el('th', '', h));
  tb.append(hr);
  for (const z of s.zones) {
    const tr = document.createElement('tr');
    for (const v of [z.name, fmt(z.area), `${Math.round(z.frac * 100)}%`, fmt(z.hmax), fmt(z.havg), z.arr == null ? (res.kind === 'quick' ? '-' : '잠기지 않음') : `${fmt(z.arr / 60)} 분`]) tr.append(el('td', '', v));
    tb.append(tr);
  }
  const tables = [tb];
  if (s.around.length) {
    const t2 = document.createElement('table');
    t2.append(el('caption', '', '구조물 주변 (외곽 상자 + 1칸, 막히지 않은 칸 · 필로티 아래 포함)'));
    const h2 = document.createElement('tr');
    for (const h of ['구조물', '젖은 면적 m²', '비율', '최대 수심 m', '침수 시작']) h2.append(el('th', '', h));
    t2.append(h2);
    for (const z of s.around) {
      const tr = document.createElement('tr');
      for (const v of [z.name, fmt(z.area), `${Math.round(z.frac * 100)}%`, fmt(z.hmax), z.arr == null ? (res.kind === 'quick' ? '-' : '잠기지 않음') : `${fmt(z.arr / 60)} 분`]) tr.append(el('td', '', v));
      t2.append(tr);
    }
    tables.push(t2);
  }
  res.aroundRows = s.around;
  $('tables').replaceChildren(...tables);
}

function fieldData(S, res, f, h) {
  const N = S.G.nx * S.G.ny;
  if (f === 'h') return { surf: h, val: h, title: '수심 (m)' };
  if (f === 'hmax') return { surf: res.hmax, val: res.hmax, title: '최대 수심 (m)' };
  if (f === 'arr') {
    if (!res.arr) return { surf: res.hmax, val: res.hmax, title: '최대 수심 (m) · 도달 시간 없음' };
    const v = new Float32Array(N);
    for (let c = 0; c < N; c++) v[c] = res.arr[c] < 0 ? -1 : res.arr[c] / 60;
    return { surf: res.hmax, val: v, title: '도달 시간 (분)' };
  }
  if (f === 'vmax') {
    if (!res.vmax) return { surf: res.hmax, val: res.hmax, title: '최대 수심 (m) · 유속 없음' };
    return { surf: res.hmax, val: res.vmax, title: '최대 유속 (m/s)' };
  }
  if (f === 'v') {
    if (!res.hu) return { surf: h, val: h, title: '수심 (m) · 유속 없음' };
    const v = new Float32Array(N);
    for (let c = 0; c < N; c++) v[c] = h[c] > 1e-3 ? Math.hypot(res.hu[c], res.hv[c]) / h[c] : 0;
    return { surf: h, val: v, title: '유속 (m/s)' };
  }
  return { surf: h, val: h, title: '' };
}

function render(S, f, h, fixHi, hu, hv) {
  const res = S.res;
  if (!res || !S.water) return;
  if (hu && S.tr) S.tr.field(h, hu, hv);
  if (f === 'water') {
    S.water.update(h, h, [0, 1], Math.min(0.002, S.P.hWet * 0.5), hu, hv, true);
    $('legend').hidden = true;
    return;
  }
  const d = fieldData(S, { ...res, hu: hu || res.hu, hv: hv || res.hv }, f, h);
  if (d.title) d.title += fixHi ? ' · 색 범위 고정' : ' · 색 상한 99%';
  let hi = 1;
  if (fixHi) hi = fixHi;
  else {
    const vals = [];
    for (let c = 0; c < d.val.length; c++) if (d.surf[c] > S.P.hWet * 0.5 && d.val[c] >= 0) vals.push(d.val[c]);
    if (vals.length) {
      const f32 = Float32Array.from(vals).sort();
      hi = f32[Math.min(f32.length - 1, Math.floor(f32.length * 0.99))] || f32[f32.length - 1] || 1;
    }
  }
  S.water.update(d.surf, d.val, [0, hi], Math.min(0.002, S.P.hWet * 0.5), hu, hv, false);
  $('legend').hidden = false;
  setLegend($('legend'), d.title, 0, hi, fmt);
}

function lockHi(S, res) {
  if (!res.fixHi) {
    const v = Float32Array.from(res.hmax).filter((x) => x > S.P.hWet).sort();
    res.fixHi = v.length ? v[Math.floor(v.length * 0.99)] || v[v.length - 1] : 1;
  }
  return res.fixHi;
}

export function show(S, V, f) {
  const res = S.res;
  if (!res) return;
  const fr = res.frames[res.fi] || res.frames[res.frames.length - 1];
  if (res.live) render(S, TIMEF.includes(f) ? f : 'water', res.h, null, res.hu, res.hv);
  else if (TIMEF.includes(f) && fr) render(S, f, fr.h, f === 'h' ? lockHi(S, res) : null, fr.hu, fr.hv);
  else render(S, f, fr ? fr.h : res.h, null, fr && fr.hu, fr && fr.hv);
  if (S.paintWet) S.paintWet();
  if (!res.live) {
    summary(S, res);
    plots(S);
    $('resultbar').hidden = res.frames.length < 2;
    $('frame').max = Math.max(0, res.frames.length - 1);
    $('frame').value = res.fi;
    $('frameLabel').textContent = fr ? `${fmt(fr.t / 60)} 분 (${res.fi + 1}/${res.frames.length})` : '';
  }
}

export function showAt(S, tp) {
  const res = S.res;
  const F = res.frames;
  if (!F.length) return;
  let k = 0;
  let lo = 0, hi = F.length - 1;
  if (tp <= F[0].t) k = 0;
  else if (tp >= F[hi].t) k = hi;
  else {
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (F[m].t <= tp) lo = m; else hi = m;
    }
    k = lo;
  }
  const a = F[k], b = F[Math.min(k + 1, F.length - 1)];
  const w = b.t > a.t ? Math.min(1, Math.max(0, (tp - a.t) / (b.t - a.t))) : 0;
  const N = a.h.length;
  if (!res.buf || res.buf[0].length !== N) res.buf = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const [H, U, Vv] = res.buf;
  const hasV = a.hu && b.hu;
  for (let c = 0; c < N; c++) {
    H[c] = a.h[c] + (b.h[c] - a.h[c]) * w;
    if (hasV) {
      U[c] = a.hu[c] + (b.hu[c] - a.hu[c]) * w;
      Vv[c] = a.hv[c] + (b.hv[c] - a.hv[c]) * w;
    }
  }
  res.fi = k;
  let f = $('field').value;
  if (!TIMEF.includes(f)) {
    f = 'water';
    $('field').value = f;
  }
  render(S, f, H, f === 'h' ? lockHi(S, res) : null, hasV ? U : null, hasV ? Vv : null);
  $('frame').value = k;
  $('frameLabel').textContent = `${fmt(tp / 60)} 분 (${k + 1}/${F.length})`;
  res.tp = tp;
}

export function showFrame(S, V, i) {
  const res = S.res;
  if (!res || !res.frames[i]) return;
  showAt(S, res.frames[i].t);
}

let playing = null;
export function togglePlay(S, V) {
  if (playing) {
    cancelAnimationFrame(playing.raf);
    playing = null;
    $('play').textContent = '▶';
    return;
  }
  const res = S.res;
  if (!res || res.live || res.frames.length < 2) return;
  const F = res.frames;
  const t0 = F[0].t, t1 = F[F.length - 1].t;
  let tp = res.tp ?? F[res.fi].t;
  if (tp >= t1 - 1e-6) tp = t0;
  let last = performance.now();
  $('play').textContent = '⏸';
  const tick = (now) => {
    const sp = +$('speed').value || (t1 - t0) / 20;
    tp += ((now - last) / 1000) * sp;
    last = now;
    if (tp > t1) tp = t0;
    showAt(S, tp);
    playing.raf = requestAnimationFrame(tick);
  };
  playing = { raf: requestAnimationFrame(tick) };
}

export function plots(S) {
  const box = $('plots');
  box.innerHTML = '';
  const ps = S.probes.filter((p) => p.t && p.t.length > 1);
  if (!ps.length) return;
  const w = el('div', 'plot');
  const tt = el('div', 'ptitle');
  tt.append(el('span', '', '프로브 수심 (mm) — 시간 (분)'));
  w.append(tt);
  const cols = COLORS;
  w.append(chart({ series: ps.map((p) => ({ name: p.id, x: p.t, y: p.h })), xlabel: '시간 (분)' }));
  const lg = el('div', 'legend');
  ps.forEach((p, k) => {
    const s = el('span');
    const i = el('i');
    i.style.background = cols[k % cols.length];
    s.append(i, document.createTextNode(`${p.id} 최대 ${fmt(Math.max(...p.h))} mm`));
    lg.append(s);
  });
  w.append(lg);
  box.append(w);
}

export function pickInfo(S, X, Y) {
  const G = S.G;
  if (!G) return;
  const c = Math.floor((Y - G.org[1]) / 1000 / G.dx) * G.nx + Math.floor((X - G.org[0]) / 1000 / G.dx);
  if (c < 0 || c >= G.nx * G.ny) return;
  const res = S.res;
  const lines = [`(${fmt(X / 1000)}, ${fmt(Y / 1000)}) m · 칸 ${c % G.nx}, ${Math.floor(c / G.nx)}`];
  const b = G.bed[c];
  lines.push(b >= WALL * 0.5 ? '지형 없음 (벽 처리)' : `계산 바닥 ${fmt((b * 1000 + G.org[2]) / 1000)} m${G.solid[c] ? ' (구조물로 막힘)' : ''}`);
  if (res) {
    const fr = res.frames[res.fi];
    if (fr) lines.push(`수심 ${fmt(fr.h[c] * 1000)} mm`);
    if (res.hmax) lines.push(`최대 수심 ${fmt(res.hmax[c] * 1000)} mm`);
    if (res.arr) lines.push(res.arr[c] >= 0 ? `도달 ${fmt(res.arr[c] / 60)} 분` : '잠기지 않음');
  }
  const h = $('hud');
  h.innerHTML = '';
  const d = el('div', 'pickinfo');
  for (const l of lines) d.append(el('div', '', l));
  h.append(d);
}

function blob(text, name, type = 'text/csv') {
  download(URL.createObjectURL(new Blob(['﻿' + text], { type })), name);
}

export function exportCsv(S) {
  const res = S.res;
  if (!res) return;
  const G = S.G;
  const rows = ['x_mm,y_mm,bed_z_mm,max_depth_mm,arrival_s,max_speed_m_s'];
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) {
    const c = j * G.nx + i;
    if (!(res.hmax[c] > S.P.hWet)) continue;
    rows.push([(G.org[0] + (i + 0.5) * G.dx * 1000).toFixed(1), (G.org[1] + (j + 0.5) * G.dx * 1000).toFixed(1), (G.org[2] + G.bed[c] * 1000).toFixed(1), (res.hmax[c] * 1000).toFixed(1), res.arr ? res.arr[c].toFixed(1) : '', res.vmax ? res.vmax[c].toFixed(3) : ''].join(','));
  }
  blob(rows.join('\n'), 'max_depth.csv');
}

export function exportAsc(S) {
  const res = S.res;
  if (!res) return;
  const G = S.G;
  const out = [`ncols ${G.nx}`, `nrows ${G.ny}`, `xllcorner ${(G.org[0] / 1000).toFixed(3)}`, `yllcorner ${(G.org[1] / 1000).toFixed(3)}`, `cellsize ${G.dx}`, 'NODATA_value -9999'];
  for (let j = G.ny - 1; j >= 0; j--) {
    const r = [];
    for (let i = 0; i < G.nx; i++) {
      const c = j * G.nx + i;
      r.push(G.bed[c] >= WALL * 0.5 ? '-9999' : res.hmax[c].toFixed(4));
    }
    out.push(r.join(' '));
  }
  blob(out.join('\n'), 'max_depth_m.asc', 'text/plain');
}

export function exportZones(S) {
  const res = S.res;
  if (!res || !res.zoneRows) return;
  const rows = ['zone,flooded_area_m2,fraction,max_depth_m,mean_depth_m,arrival_min'];
  for (const z of res.zoneRows) rows.push([z.name, z.area.toFixed(2), z.frac.toFixed(3), z.hmax.toFixed(4), z.havg.toFixed(4), z.arr == null ? '' : (z.arr / 60).toFixed(2)].join(','));
  for (const z of res.aroundRows || []) rows.push(['around:' + z.name, z.area.toFixed(2), z.frac.toFixed(3), z.hmax.toFixed(4), '', z.arr == null ? '' : (z.arr / 60).toFixed(2)].join(','));
  blob(rows.join('\n'), 'zones.csv');
}
