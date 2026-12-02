import { writeFileSync, readFileSync } from 'node:fs';
import { synthGrid, ritter, stoker, check, results } from './helpers.mjs';
import { SWECPU } from '../js/swe_cpu.js';
import { fillSpill } from '../js/fillspill.js';
import { buildGrid, cellsInRadius, WALL } from '../js/grid.js';
import { parseOBJ, parseSTL, defaultRoles, openGroups } from '../js/geom.js';
import { parse } from '../js/rules.js';
import { validateOps } from '../js/ops.js';

const here = new URL('.', import.meta.url).pathname;

{
  const G = synthGrid(60, 40, 1, (x, y) => 0.5 + 0.4 * Math.sin(x / 4) * Math.cos(y / 5) + (Math.hypot(x - 30, y - 20) < 5 ? 0.8 : 0));
  const h0 = new Float64Array(G.nx * G.ny);
  for (let c = 0; c < h0.length; c++) h0[c] = Math.max(0, 1 - G.bed[c]);
  const s = new SWECPU(G, { h0, n: 0.03, tEnd: 60 });
  s.run(60);
  let um = 0;
  let dh = 0;
  for (let c = 0; c < h0.length; c++) {
    if (s.h[c] > 1e-6) um = Math.max(um, Math.hypot(s.hu[c], s.hv[c]) / s.h[c]);
    dh = Math.max(dh, Math.abs(s.h[c] - h0[c]));
  }
  check('정지 수면 (울퉁불퉁 바닥 + 섬)', um < 1e-8 && dh < 1e-9, { 최대유속_m_s: um, 최대수심변화_m: dh, steps: s.steps });
}

function dam(hr, nx, tEnd, order = 1) {
  const L = 100;
  const dx = L / nx;
  const G = synthGrid(nx, 3, dx, () => 0);
  const h0 = new Float64Array(nx * 3);
  for (let j = 0; j < 3; j++) for (let i = 0; i < nx; i++) h0[j * nx + i] = (i + 0.5) * dx < 50 ? 1 : hr;
  const s = new SWECPU(G, { h0, n: 0, tEnd, cfl: order === 2 ? 0.4 : 0.45, order });
  s.run(tEnd);
  let e = 0;
  let ref = 0;
  const prof = [];
  for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    const ha = hr > 0 ? stoker(x, tEnd, 50, 1, hr) : ritter(x, tEnd, 50, 1);
    const hn = s.h[nx + i];
    e += Math.abs(hn - ha);
    ref += Math.abs(ha - (hr > 0 ? hr : 0)) + 1e-12;
    prof.push([+x.toFixed(3), +hn.toFixed(5), +ha.toFixed(5)]);
  }
  let front = 0;
  for (let i = 0; i < nx; i++) if (s.h[nx + i] > (hr > 0 ? hr + 0.01 : 0.005)) front = (i + 0.5) * dx;
  return { err: e / ref, front, prof, steps: s.steps };
}

const curves = {};
for (const nx of [200, 400]) {
  const r = dam(0, nx, 4);
  const fa = 50 + 2 * Math.sqrt(9.81) * 4;
  curves['ritter_' + nx] = r.prof;
  check(`댐 붕괴 마른 바닥 Ritter (${nx}칸, t=4 s)`, r.err < 0.2, { 상대L1오차: +r.err.toFixed(4), 정합성: +(1 - r.err).toFixed(3), 선단_수치_m: +r.front.toFixed(2), 선단_해석_m: +fa.toFixed(2), 참고: '수심 5 mm 기준 선단, 해석해 선단은 수심 0' });
}
for (const nx of [200, 400]) {
  const r = dam(0.1, nx, 4);
  curves['stoker_' + nx] = r.prof;
  check(`댐 붕괴 젖은 바닥 Stoker (hr=0.1, ${nx}칸, t=4 s)`, r.err < 0.2, { 상대L1오차: +r.err.toFixed(4), 정합성: +(1 - r.err).toFixed(3) });
}

for (const nx of [200, 400]) {
  const r1 = dam(0, nx, 4, 1);
  const r2 = dam(0, nx, 4, 2);
  curves['ritter2_' + nx] = r2.prof;
  check(`2차 정확도 Ritter (${nx}칸)`, r2.err < r1.err && r2.err < 0.2, { 오차_1차: +r1.err.toFixed(4), 오차_2차: +r2.err.toFixed(4), 선단_1차_m: +r1.front.toFixed(2), 선단_2차_m: +r2.front.toFixed(2) });
}
for (const nx of [200, 400]) {
  const r1 = dam(0.1, nx, 4, 1);
  const r2 = dam(0.1, nx, 4, 2);
  curves['stoker2_' + nx] = r2.prof;
  check(`2차 정확도 Stoker (${nx}칸)`, r2.err < r1.err && r2.err < 0.2, { 오차_1차: +r1.err.toFixed(4), 오차_2차: +r2.err.toFixed(4) });
}

{
  const G = synthGrid(60, 40, 1, (x, y) => 0.5 + 0.4 * Math.sin(x / 4) * Math.cos(y / 5) + (Math.hypot(x - 30, y - 20) < 5 ? 0.8 : 0));
  const h0 = new Float64Array(G.nx * G.ny);
  for (let c = 0; c < h0.length; c++) h0[c] = Math.max(0, 1 - G.bed[c]);
  const s = new SWECPU(G, { h0, n: 0.03, tEnd: 60, order: 2 });
  s.run(60);
  let um = 0, dh = 0;
  for (let c = 0; c < h0.length; c++) {
    if (s.h[c] > 1e-6) um = Math.max(um, Math.hypot(s.hu[c], s.hv[c]) / s.h[c]);
    dh = Math.max(dh, Math.abs(s.h[c] - h0[c]));
  }
  check('2차 정확도 정지 수면', um < 1e-8 && dh < 1e-9, { 최대유속_m_s: um, 최대수심변화_m: dh });
}

{
  const nx = 200, ny = 6, dx = 1, S0 = 0.002, n = 0.03, Q = 6, B = ny * dx;
  const G = synthGrid(nx, ny, dx, (x) => 2 - S0 * x);
  const line = [];
  for (let j = 0; j < ny; j++) line.push(j * nx);
  const hn = Math.pow((n * Q) / (B * Math.sqrt(S0)), 3 / 5);
  const zOut = G.bed[nx - 1] + hn;
  const s = new SWECPU(G, { n, order: 2, tEnd: 3000, bc: { W: { type: 'wall' }, E: { type: 'level', z: zOut }, S: { type: 'wall' }, N: { type: 'wall' } }, sources: [{ cells: line, hydro: [[0, Q], [1e6, Q]] }] });
  s.run(3000);
  let hm = 0, k = 0;
  for (let j = 0; j < ny; j++) for (let i = 60; i < 140; i++) { hm += s.h[j * nx + i]; k++; }
  hm /= k;
  const b = s.balance();
  const qOut = (() => { let q = 0; for (let j = 0; j < ny; j++) q += s.hu[j * nx + 150] * dx; return q; })();
  check('등류 수심 (2차, 단면 유입 + 하류 수위 경계)', Math.abs(hm - hn) / hn < 0.05 && Math.abs(qOut - Q) / Q < 0.02 && Math.abs(b.err) / b.vin < 1e-6, { 등류수심_해석_m: +hn.toFixed(4), 수치_m: +hm.toFixed(4), 유량_m3_s: +qOut.toFixed(3), 부피오차: Math.abs(b.err) / b.vin });
}

{
  const G = synthGrid(80, 60, 0.5, (x, y) => 0.02 * x + 0.3 * Math.exp(-((x - 20) ** 2 + (y - 15) ** 2) / 20));
  for (let j = 10; j < 50; j++) G.crestX[j * 79 + 40] = 0.02 * 20 + 0.25;
  const src = cellsInRadius(G, 30 * 80 + 70, 1);
  const s = new SWECPU(G, { n: 0.02, tEnd: 400, order: 2, bc: { W: { type: 'open' }, E: { type: 'wall' }, S: { type: 'wall' }, N: { type: 'wall' } }, sources: [{ cells: src }], hydro: [[0, 0.2], [120, 0.2], [121, 0]], drains: [{ cells: [5 * 80 + 5], Q: 0.01 }] });
  s.run(400);
  const b = s.balance();
  check('2차 부피 보존 (면별 경계, 문턱, 배수구)', Math.abs(b.err) / b.vin < 1e-6, { 유입_m3: +b.vin.toFixed(3), 저류_m3: +b.stored.toFixed(3), 배수_m3: +b.drain.toFixed(3), 경계유출_m3: +b.bound.toFixed(3), 상대오차: Math.abs(b.err) / b.vin });
}

{
  const G = synthGrid(80, 60, 0.5, (x, y) => 0.02 * x + 0.3 * Math.exp(-((x - 20) ** 2 + (y - 15) ** 2) / 20));
  for (let j = 10; j < 50; j++) G.crestX[j * 79 + 40] = 0.02 * 20 + 0.25;
  const src = cellsInRadius(G, 30 * 80 + 70, 1);
  const s = new SWECPU(G, { n: 0.02, tEnd: 400, sources: [{ cells: src }], hydro: [[0, 0.2], [120, 0.2], [121, 0]], drains: [{ cells: [5 * 80 + 5], Q: 0.01 }] });
  s.run(400);
  const b = s.balance();
  check('부피 보존 (닫힌 영역, 문턱, 배수구)', Math.abs(b.err) / b.vin < 1e-6, { 유입_m3: +b.vin.toFixed(3), 저류_m3: +b.stored.toFixed(3), 배수_m3: +b.drain.toFixed(3), 상대오차: Math.abs(b.err) / b.vin });
}

{
  const G = synthGrid(80, 60, 0.5, (x, y) => 0.02 * x);
  const src = cellsInRadius(G, 30 * 80 + 40, 1);
  const s = new SWECPU(G, { n: 0.02, tEnd: 200, open: true, sources: [{ cells: src }], hydro: [[0, 0.3], [200, 0.3]] });
  s.run(200);
  const b = s.balance();
  check('부피 보존 (열린 경계)', Math.abs(b.err) / b.vin < 1e-6, { 유입_m3: +b.vin.toFixed(3), 저류_m3: +b.stored.toFixed(3), 경계유출_m3: +b.bound.toFixed(3), 상대오차: Math.abs(b.err) / b.vin });
}

{
  const bedFn = (x, y) => {
    const b1 = 1.2 - 0.6 * Math.exp(-((x - 12) ** 2 + (y - 12) ** 2) / 40);
    const b2 = 1.2 - 0.9 * Math.exp(-((x - 32) ** 2 + (y - 14) ** 2) / 60);
    const ridge = 0.25 * Math.exp(-((x - 22) ** 2) / 6);
    return Math.min(b1, b2) + ridge + 0.002 * y;
  };
  const G = synthGrid(90, 60, 0.5, bedFn);
  const V = 60;
  const c0 = 24 * 90 + 24;
  const fs = fillSpill(G, [{ cells: [c0], V }], { open: false });
  check('빠른 판정 부피 보존', Math.abs(fs.stored + fs.lost - V) / V < 1e-9, { 유입_m3: V, 저류_m3: +fs.stored.toFixed(6), 손실_m3: fs.lost, 웅덩이수: fs.lakes, ms: +fs.ms.toFixed(2) });
  const s = new SWECPU(G, { n: 0.035, tEnd: 1800, sources: [{ cells: [c0] }], hydro: [[0, V / 60], [60, V / 60], [60.0001, 0]] });
  s.run(1800);
  const thr = 0.02;
  let inter = 0, uni = 0, hq = 0, hs = 0;
  for (let c = 0; c < G.nx * G.ny; c++) {
    const a = fs.depth[c] > thr, b = s.h[c] > thr;
    if (a && b) inter++;
    if (a || b) uni++;
    hq = Math.max(hq, fs.depth[c]);
    hs = Math.max(hs, s.h[c]);
  }
  const iou = inter / uni;
  check('빠른 판정 vs 시간 전개 (두 웅덩이 넘침, 30분 후)', iou >= 0.8, { 침수범위_IoU: +iou.toFixed(3), 최대수심_빠른판정_m: +hq.toFixed(3), 최대수심_천수_m: +hs.toFixed(3), 수심차: +(Math.abs(hq - hs) / hq).toFixed(3), 임계수심_m: thr });
}

{
  const G = synthGrid(40, 20, 1, (x) => (x > 30 ? -2 : 0));
  const fs = fillSpill(G, [{ cells: [10 * 40 + 5], V: 100 }], { open: true });
  check('빠른 판정 열린 경계 손실', Math.abs(fs.stored + fs.lost - 100) < 1e-9, { 저류_m3: +fs.stored.toFixed(3), 손실_m3: +fs.lost.toFixed(3) });
}

{
  const txt = readFileSync(here + 'fixture_room.obj', 'utf8');
  const m = parseOBJ(txt, 'mm');
  const roles = defaultRoles(m);
  const G = buildGrid(m, roles, { dx: 0.25, overlap: 0.5 });
  const i = (x) => Math.floor(x / 0.25);
  let blocked = 0;
  for (let j = i(0.5); j < i(4.5); j++) if (G.crestX[j * (G.nx - 1) + i(5) - 1] > -1e29 || G.crestX[j * (G.nx - 1) + i(5)] > -1e29 || G.solid[j * G.nx + i(5)]) blocked++;
  const doorOpen = G.crestX[i(5.5) * (G.nx - 1) + i(5)] < -1e29 && G.crestX[i(5.5) * (G.nx - 1) + i(5) - 1] < -1e29 && !G.solid[i(5.5) * G.nx + i(5)];
  const pil = !G.solid[i(2) * G.nx + i(8)];
  const col = G.solid[i(3) * G.nx + i(8.75)] === 1;
  check('복셀화: 얇은 벽(0.1 m) 막힘 · 문 열림 · 필로티 통과', blocked === i(4.5) - i(0.5) && doorOpen && pil, { 벽구간_막힌칸: blocked, 벽구간_칸수: i(4.5) - i(0.5), 문_열림: doorOpen, 필로티_아래_열림: pil, 기둥_막힘: col, 얇은벽_경계면: G.stats.edges, ms: +G.stats.ms.toFixed(1) });
  const fs = fillSpill(G, [{ cells: [i(2) * G.nx + i(2)], V: 3 }], { open: false });
  let east = 0;
  for (let j = 0; j < G.ny; j++) for (let q = i(5.3); q < G.nx; q++) east += fs.depth[j * G.nx + q] * 0.0625;
  check('복셀 격자 위 빠른 판정: 문으로만 넘어감', fs.stored > 2.999 && east > 0, { 저류_m3: +fs.stored.toFixed(4), 벽_건너편_m3: +east.toFixed(4) });
}

{
  const C = [
    ['이 위치에서 50 m³ 넘쳐', (r) => r.ops[0].mode === 'volume' && r.ops[0].V === 50 && r.ops[0].T == null],
    ['20 L/s 로 10분 동안 새', (r) => r.ops[0].mode === 'flow' && r.ops[0].Q === 20 && r.ops[0].dur === 600],
    ['500 m³ 가 순간 붕괴', (r) => r.ops[0].V === 500 && r.ops[0].T === 0],
    ['(120, 45) m 에서 3 m³/s 로 30분', (r) => r.ops[0].pos[0] === 120000 && r.ops[0].Q === 3000 && r.ops[0].dur === 1800],
    ['격자 0.5 m', (r) => r.ops[0].key === 'dx' && r.ops[0].value === 0.5],
    ['격자 20 cm 로 해줘', (r) => r.ops[0].value === 0.2],
    ['겹침 기준 40%', (r) => r.ops[0].key === 'overlap' && r.ops[0].value === 0.4],
    ['해석 시간 2시간', (r) => r.ops[0].key === 'tEnd' && r.ops[0].value === 7200],
    ['경계 열어줘', (r) => r.ops.length === 4 && r.ops.every((o) => o.key === 'bc' && o.value === 'open')],
    ['배수구 5 L/s', (r) => r.ops[0].what === 'drain' && r.ops[0].Q === 5],
    ['200 L/min 로 5분', (r) => Math.abs(r.ops[0].Q - 200 / 60) < 1e-9 && r.ops[0].dur === 300],
    ['빠른 판정', (r) => r.run === 'quick'],
    ['해석 실행', (r) => r.run === 'time'],
    ['되돌려줘', (r) => r.undo],
    ['날씨 어때', (r) => !r.ops.length && r.notes.length],
    ['범람 영역 수위 3 m 올려', (r) => r.ops[0].op === 'update' && r.ops[0].id === '*zones' && r.ops[0].fields.rise === 3],
    ['범람 영역 수위 2 m 를 20분 동안 올려', (r) => r.ops[0].fields.rise === 2 && r.ops[0].fields.tRise === 1200],
    ['bld_09 주변 반경 30 m 범람 영역 수위 4 m', (r) => r.ops[0].op === 'zone' && r.ops[0].at.group === 'bld_09' && r.ops[0].radius === 30 && r.ops[0].rise === 4],
    ['남쪽 경계 열어', (r) => r.ops.length === 1 && r.ops[0].key === 'bc' && r.ops[0].side === 'S' && r.ops[0].value === 'open'],
    ['서쪽 경계 막고 동쪽 경계 열어', (r) => r.ops.length === 2 && r.ops[0].side === 'W' && r.ops[0].value === 'wall' && r.ops[1].side === 'E' && r.ops[1].value === 'open'],
    ['2차 정확도로', (r) => r.ops[0].key === 'order' && r.ops[0].value === 2],
    ['초기 흐름 10분', (r) => r.ops[0].key === 'spin' && r.ops[0].value === 600],
    ['배수구가 막혔다고 쳐', (r) => r.ops[0].op === 'update' && r.ops[0].id === '*drains' && r.ops[0].fields.Q === 0],
    ['유량 두 배로', (r) => r.ops[0].op === 'update' && r.ops[0].fields.scale === 2],
    ['10분 뒤부터 새', (r) => r.ops[0].op === 'update' && r.ops[0].fields.t0 === 600],
    ['bld_09 남쪽 5 m 떨어진 곳에서 30 L/s 로 10분', (r) => r.ops[0].op === 'add' && r.ops[0].at.group === 'bld_09' && r.ops[0].at.side === 'S' && r.ops[0].at.dist === 5 && r.ops[0].Q === 30],
    ['최대 수심으로 보여줘', (r) => r.ops[0].op === 'view' && r.ops[0].field === 'hmax'],
    ['높이 3배', (r) => r.ops[0].op === 'view' && r.ops[0].zScale === 3 && r.ops.length === 1],
    ['어디가 먼저 잠겨?', (r) => r.question],
    ['건물 몇 동 잠겨?', (r) => r.question],
    ['bld_09 은 언제 잠겨?', (r) => r.question],
  ];
  const bad = C.filter(([t, f]) => { try { return !f(parse(t, { groups: ['bld_09', 'terrain'] })); } catch (e) { return true; } }).map(([t]) => t);
  check(`문장 규칙 해석 (${C.length}문장)`, !bad.length, { 실패: bad });
}

{
  const box = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nv 0 0 1\nv 1 0 1\nv 0 1 1\nv 1 1 1\n';
  const faces = ['1 3 4 2', '5 6 8 7', '1 2 6 5', '3 7 8 4', '1 5 7 3', '2 4 8 6'];
  const closed = parseOBJ('g terrain\nv -5 -5 0\nv 5 -5 0\nv 5 5 0\nv -5 5 0\nf 1 2 3 4\ng closedbox\n' + box.replace(/v (\S+) (\S+) (\S+)/g, (m, a, b, c) => `v ${a} ${b} ${c}`).replace(/^/, '') + faces.map((f) => 'f ' + f.split(' ').map((k) => +k + 4).join(' ')).join('\n') + '\ng openbox\n' + box + faces.slice(1).map((f) => 'f ' + f.split(' ').map((k) => +k + 12).join(' ')).join('\n'));
  const og = openGroups(closed, defaultRoles(closed));
  const tri = [];
  const V = [[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]];
  for (const f of faces) { const q = f.split(' ').map((k) => V[+k - 1]); tri.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]); }
  const txt = 'solid b\n' + tri.map((t) => 'facet normal 0 0 0\nouter loop\n' + t.map((p) => `vertex ${p.join(' ')}`).join('\n') + '\nendloop\nendfacet').join('\n') + '\nendsolid b\n';
  const stl = parseSTL(new TextEncoder().encode(txt).buffer, 'mm', 'b');
  const og2 = openGroups(stl, ['structure']);
  check('열린 메쉬 판정 (닫힌 상자 / 한 면 없는 상자 / STL 용접)', og.length === 1 && og[0].name === 'openbox' && og[0].open === 4 && og2.length === 0, { 결과: og.map((o) => `${o.name}:${o.open}`), STL_닫힘: og2.length === 0 });
}

{
  const ctx = { ids: ['s1', 'z2', '*zones', '*last'], groups: ['terrain', 'bld_01'], boxes: { bld_01: [10000, 20000, 0, 20000, 30000, 9000] } };
  const v = validateOps([
    { op: 'set', key: 'dx', value: 0.5 },
    { op: 'set', key: 'dx', value: 999 },
    { op: 'set', key: 'bc', side: '남', value: 'open' },
    { op: 'add', what: 'source', at: { group: 'bld_01', side: 'S', dist: 5 }, mode: 'flow', Q: 30, dur: 600 },
    { op: 'add', what: 'source', at: { group: 'nope' }, mode: 'volume', V: 10 },
    { op: 'zone', at: { group: 'bld_01', side: 'C' }, radius: 20, rise: 3 },
    { op: 'update', id: 'z2', rise: 2 },
    { op: 'update', id: 'z9', rise: 2 },
    { op: 'role', group: 'bld_01', role: 'ignore' },
    { op: 'run', mode: 'time' },
    { op: 'fly' },
  ], ctx);
  const ok = v.ops.length === 7 && v.errors.length === 4 && v.ops[1].side === 'S' && v.ops[2].pos[0] === 15000 && v.ops[2].pos[1] === 15000 && v.ops[3].pts.length === 24;
  check('LLM 지시 검증 (범위·그룹·id·알 수 없는 op 거르기)', ok, { 통과: v.ops.length, 거름: v.errors });
}

writeFileSync(here + 'results.json', JSON.stringify({ date: new Date().toISOString(), results, curves }, null, 1));
const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `\n${bad.length}개 실패` : `\n모두 통과 (${results.length}개)`);
process.exit(bad.length ? 1 : 0);
