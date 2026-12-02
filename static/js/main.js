import { THREE, createViewer, setLegend } from '../core/js/viewer.js';
import { $, el, fmt, download } from '../core/js/util.js';
import { parseOBJ, parseSTL, mergeModels, defaultRoles, openGroups } from './geom.js';
import { buildGrid, autoDx, domainBox, cellOf, worldToGrid, cellsInRadius, WALL } from './grid.js';
import { fillSpill } from './fillspill.js';
import { createRunner } from './runner.js';
import { gpuAvailable, isSoftware } from './swe_gpu.js';
import { drawModel, drawVoxels, drawCrests, drawBed, WaterLayer, Tracers, marker, tintWet, wetOverlay, zoneLine } from './view.js';
import { zoneSetup } from './floodzone.js';
import { parse as parseRule, CHIPS } from './rules.js';
import { validateOps, groupBoxes } from './ops.js';
import { answer, resultFacts } from './qa.js';
import { ask as llmAsk, context as llmContext, cfgLoad, cfgSave, configured } from './llm.js';
import * as R from './results.js';
import { encodeResult, decodeResult, modelFrom } from './store.js';

const V = createViewer($('gl'), $('gizmo'));
V.start();
const DEF = { dx: 1, overlap: 0.5, thin: true, open: false, bc: { W: 'wall', E: 'wall', S: 'wall', N: 'wall' }, bcz: {}, order: 2, spin: 0, n: 0.03, tEnd: 1800, cfl: 0.4, hWet: 0.01, device: 'auto' };
const BCN = { wall: '막힘', open: '열림', level: '수위 고정' };
for (const k of ['W', 'E', 'S', 'N']) for (const [v, t] of Object.entries(BCN)) $('bc' + k).append(new Option(t, v));
const S = { zones: [], draft: null, model: null, roles: [], name: '', G: null, P: { ...DEF }, sources: [], drains: [], probes: [], meshes: [], water: null, res: null, run: null, pick: null, undo: [], presets: [], seq: 1, mode: 'out' };
window.__S = S;
window.__V = V;
window.__R = R;

const note = (msg, err) => {
  $('runInfo').textContent = msg;
  $('runInfo').style.color = err ? 'var(--err)' : '';
};

function snapshot() {
  return JSON.stringify({ P: S.P, sources: S.sources, drains: S.drains, zones: S.zones, probes: S.probes.map((p) => ({ id: p.id, x: p.x, y: p.y })) });
}
function pushUndo() {
  S.undo.push(snapshot());
  if (S.undo.length > 50) S.undo.shift();
  $('undo').disabled = false;
}
function restore(js) {
  const o = JSON.parse(js);
  const regrid = o.P.dx !== S.P.dx || o.P.overlap !== S.P.overlap || o.P.thin !== S.P.thin;
  S.P = o.P;
  S.sources = o.sources;
  S.drains = o.drains;
  S.zones = o.zones || [];
  S.probes = o.probes.map((p) => ({ ...p, t: [], h: [] }));
  syncForm();
  if (regrid && S.model) makeGrid();
  else refresh();
}

function syncForm() {
  const P = S.P;
  $('dx').value = P.dx;
  $('overlap').value = Math.round(P.overlap * 100);
  $('thin').checked = P.thin;
  for (const k of ['W', 'E', 'S', 'N']) $('bc' + k).value = (P.bc || DEF.bc)[k];
  $('order').value = String(P.order || 2);
  $('spin').value = +((P.spin || 0) / 60).toFixed(3);
  $('device').value = P.device;
  $('tEnd').value = +(P.tEnd / 60).toFixed(3);
  $('n').value = P.n;
  $('cfl').value = P.cfl;
  $('hWet').value = +(P.hWet * 1000).toFixed(2);
}
function readForm() {
  const P = S.P;
  P.dx = +$('dx').value || P.dx;
  P.overlap = Math.min(1, Math.max(0.05, (+$('overlap').value || 50) / 100));
  P.thin = $('thin').checked;
  P.bc = {};
  for (const k of ['W', 'E', 'S', 'N']) P.bc[k] = $('bc' + k).value;
  P.open = Object.values(P.bc).some((v) => v !== 'wall');
  P.order = +$('order').value;
  P.spin = Math.max(0, (+$('spin').value || 0) * 60);
  P.device = $('device').value;
  P.tEnd = (+$('tEnd').value || 30) * 60;
  P.n = +$('n').value;
  P.cfl = Math.min(0.5, Math.max(0.05, +$('cfl').value || 0.4));
  P.hWet = Math.max(0.0005, (+$('hWet').value || 10) / 1000);
}
for (const id of ['bcW', 'bcE', 'bcS', 'bcN', 'order', 'spin', 'device', 'tEnd', 'n', 'cfl', 'hWet']) $(id).addEventListener('change', () => { pushUndo(); readForm(); refresh(); });
for (const id of ['dx', 'overlap', 'thin']) $(id).addEventListener('change', () => { pushUndo(); readForm(); $('gridState').textContent = '다시 만들어야 함'; });

async function loadFiles(files) {
  const unit = $('fileUnit').value;
  const ms = [];
  for (const f of files) {
    if (/\.stl$/i.test(f.name)) ms.push(parseSTL(f.buf || (await f.file.arrayBuffer()), unit, f.name.replace(/\.stl$/i, '')));
    else ms.push(parseOBJ(f.text ?? (await f.file.text()), unit));
  }
  const m = ms.length === 1 ? ms[0] : mergeModels(ms);
  S.model = m;
  S.name = files.map((f) => f.name).join(', ');
  S.roles = defaultRoles(m);
  S.boxes = groupBoxes(m);
  S.G = null;
  S.res = null;
  clearResult();
  return m;
}

function orgOf() {
  const b = domainBox(S.model, S.roles);
  return [b.lo[0], b.lo[1], S.model.lo[2]];
}

function showModel(fit = true) {
  const org = S.G ? S.G.org : orgOf();
  S.org = org;
  S.meshes = drawModel(V, S.model, S.roles, org);
  if (fit) {
    const lo = [0, 0, 0];
    const hi = [(S.model.hi[0] - org[0]) / 1000, (S.model.hi[1] - org[1]) / 1000, (S.model.hi[2] - org[2]) / 1000];
    V.fitBox([(S.model.lo[0] - org[0]) / 1000, (S.model.lo[1] - org[1]) / 1000, lo[2]], hi);
  }
  const m = S.model;
  const sz = [0, 1, 2].map((k) => ((m.hi[k] - m.lo[k]) / 1000).toFixed(1));
  $('modelInfo').textContent = `${S.name}\n삼각형 ${fmt(m.tris.length / 3)} · 그룹 ${m.groups.length} · 크기 ${sz.join(' × ')} m\n원점 이동 (${org.map((v) => Math.round(v)).join(', ')}) mm, 내부 계산은 m`;
  renderGroups();
  markers();
}

function checkClosed() {
  S.openG = S.model ? openGroups(S.model, S.roles).filter((o) => o.open > 0) : [];
  S.openSet = new Set(S.openG.map((o) => o.group));
}

function renderGroups() {
  checkClosed();
  const L = $('groupList');
  L.innerHTML = '';
  S.model.groups.forEach((g, i) => {
    const it = el('div', 'item');
    const top = el('div', 'top');
    top.append(el('span', 'grow', g));
    if (S.openSet.has(i)) {
      const w = el('span', 'warnbadge', '열린 메쉬');
      w.title = '닫히지 않은 메쉬입니다. 복셀 판정이 빗나갈 수 있습니다.';
      top.append(w);
    }
    const sel = document.createElement('select');
    for (const [v, t] of [['terrain', '지형 · 바닥'], ['structure', '구조물'], ['ignore', '계산 제외']]) {
      const o = new Option(t, v);
      o.selected = S.roles[i] === v;
      sel.append(o);
    }
    sel.onchange = () => {
      S.roles[i] = sel.value;
      checkClosed();
      warnings();
      S.G = null;
      $('gridState').textContent = '다시 만들어야 함';
      showModel(false);
    };
    top.append(sel);
    it.append(top);
    L.append(it);
  });
}

function makeGrid() {
  if (!S.model) return note('먼저 형상을 불러와 주세요', true);
  readForm();
  try {
    S.G = buildGrid(S.model, S.roles, { dx: S.P.dx, overlap: S.P.overlap, thinWalls: S.P.thin });
  } catch (e) {
    return note(e.message, true);
  }
  const G = S.G;
  showModel(false);
  const vx = drawVoxels(V, G);
  const ne = drawCrests(V, G);
  drawBed(V, G);
  S.water = new WaterLayer(V, G);
  S.water.setTint(S.tint || 'mud');
  S.tr = new Tracers(V, G);
  S.res = null;
  clearResult();
  applyVis();
  $('gridState').textContent = `${G.nx} × ${G.ny}`;
  $('gridInfo').textContent = `칸 ${fmt(G.nx * G.ny)} (${G.dx} m) · 높이 방향 ${G.vox.nz}층 (${fmt(G.vox.dz)} m)\n켜진 복셀 ${fmt(G.stats.voxels)}${vx.total > vx.shown ? ` (표시 ${fmt(vx.shown)})` : ''} · 막힌 칸 ${fmt(G.stats.struct)} · 얇은 벽 경계면 ${fmt(ne)}\n복셀 판정: 칸 안 ${G.stats.sub}×${G.stats.sub} 수직선, 겹침 ${Math.round(G.overlap * 100)}% 이상 · ${G.stats.ms.toFixed(0)} ms`;
  refresh();
}

function cellAt(o) {
  const G = S.G;
  const [x, y] = worldToGrid(G, o.x, o.y);
  return cellOf(G, x, y);
}
function lineCells(o) {
  const G = S.G;
  const [a, b] = o.line;
  const [x0, y0] = worldToGrid(G, a[0], a[1]);
  const [x1, y1] = worldToGrid(G, b[0], b[1]);
  const L = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(L / (G.dx * 0.5)));
  const set = new Set();
  for (let k = 0; k <= n; k++) {
    const c = cellOf(G, x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
    if (c >= 0 && G.bed[c] < WALL * 0.5) set.add(c);
  }
  const cells = [...set];
  const zmin = Math.min(...cells.map((c) => G.bed[c]));
  const top = zmin + (o.depthRef || 3);
  const w = cells.map((c) => Math.pow(Math.max(0, top - G.bed[c]), 5 / 3));
  const keep = cells.map((c, i) => [c, w[i]]).filter(([, x]) => x > 0);
  return { cells: keep.map((q) => q[0]), weights: keep.map((q) => q[1]) };
}
function cellsFor(o) {
  if (o.line) return lineCells(o).cells;
  const c = cellAt(o);
  return c < 0 ? [] : cellsInRadius(S.G, c, o.r ?? 0);
}
const tableVolume = (tb) => tb.reduce((a, p, k) => (k ? a + ((p[1] + tb[k - 1][1]) / 2) * (p[0] - tb[k - 1][0]) : 0), 0);
const srcVolume = (s) => (s.mode === 'volume' ? s.V : s.mode === 'table' ? tableVolume(s.table || []) : (s.Q * (s.dur || 0)) / 1000);
const local = (o, zOff = 0) => {
  const px = o.line ? (o.line[0][0] + o.line[1][0]) / 2 : o.x;
  const py = o.line ? (o.line[0][1] + o.line[1][1]) / 2 : o.y;
  const x = (px - S.org[0]) / 1000;
  const y = (py - S.org[1]) / 1000;
  let z = 0;
  if (S.G) {
    const c = cellOf(S.G, x, y);
    if (c >= 0) z = S.G.bed[c] >= WALL * 0.5 ? S.G.zmin : S.G.bed[c];
  }
  return [x, y, z + zOff];
};

function markers() {
  const g = V.group('markers');
  V.clear(g);
  if (!S.model) return;
  for (const s of S.sources) g.add(marker(V, 'source', ...local(s), Math.max(0.3, s.r || 0.3)));
  for (const d of S.drains) g.add(marker(V, 'drain', ...local(d), 0.3));
  for (const p of S.probes) g.add(marker(V, 'probe', ...local(p), 0.3));
  const zp = (q) => local({ x: q[0], y: q[1] }, 0.4);
  for (const z of S.zones) g.add(zoneLine(V, z.pts.map(zp), true));
  if (S.draft && S.draft.length) g.add(zoneLine(V, S.draft.map(zp), false, 0xff9f43));
}

function listRow(L, o, desc, fields) {
  const it = el('div', 'item');
  const top = el('div', 'top');
  const lab = el('span', 'grow');
  lab.append(el('span', 'id', o.id), document.createTextNode(desc));
  const x = el('button', 'x', '×');
  x.type = 'button';
  top.append(lab, x);
  it.append(top);
  if (fields) {
    const ed = el('div', 'edit');
    for (const f of fields) ed.append(f);
    it.append(ed);
  }
  L.append(it);
  return x;
}
function numField(label, obj, key, k = 1, cb) {
  const w = el('label', '', label);
  const i = document.createElement('input');
  i.type = 'number';
  i.step = 'any';
  i.value = obj[key] == null ? '' : +(obj[key] / k).toFixed(4);
  i.onchange = () => {
    pushUndo();
    obj[key] = i.value === '' ? null : +i.value * k;
    (cb || refresh)();
  };
  w.append(i);
  return w;
}

function refresh() {
  const sl = $('srcList');
  sl.innerHTML = '';
  S.sources.forEach((s, k) => {
    const mode = document.createElement('select');
    mode.append(new Option('총량', 'volume', false, s.mode === 'volume'), new Option('유량', 'flow', false, s.mode === 'flow'));
    mode.onchange = () => { pushUndo(); s.mode = mode.value; refresh(); };
    const wm = el('label', '', '방식');
    wm.append(mode);
    if (s.mode === 'table') mode.append(new Option('시간-유량표', 'table', false, true));
    const f = s.mode === 'volume'
      ? [wm, numField('총량 m³', s, 'V'), numField('방출 s (0=순간)', s, 'T'), numField('반경 m', s, 'r')]
      : s.mode === 'table' ? [wm, numField('반경 m', s, 'r')]
      : [wm, numField('유량 L/s', s, 'Q'), numField('지속 s', s, 'dur'), numField('반경 m', s, 'r')];
    const desc = s.mode === 'volume' ? `${fmt(s.V)} m³ · ${s.T === 0 ? '순간' : (s.T ?? 60) + ' s'}` : s.mode === 'table' ? `시간-유량표 최대 ${fmt(Math.max(...s.table.map((p) => p[1])))} m³/s · ${fmt(srcVolume(s))} m³` : `${fmt(s.Q)} L/s × ${fmt(s.dur)} s = ${fmt(srcVolume(s))} m³`;
    listRow(sl, s, desc, f).onclick = () => { pushUndo(); S.sources.splice(k, 1); refresh(); };
  });
  $('srcCount').textContent = S.sources.length ? `${S.sources.length}개 · 합계 ${fmt(S.sources.reduce((a, s) => a + srcVolume(s), 0))} m³` : '';
  const zl = $('zList');
  zl.innerHTML = '';
  S.zones.forEach((z, k) => listRow(zl, z, `꼭짓점 ${z.pts.length}개 · +${fmt(z.rise)} m / ${fmt(z.tRise / 60)}분`, [numField('상승 m', z, 'rise'), numField('상승 시간 분', z, 'tRise', 60)]).onclick = () => { pushUndo(); S.zones.splice(k, 1); refresh(); });
  $('zCount').textContent = S.zones.length ? `${S.zones.length}개` : '';
  const dl = $('drList');
  dl.innerHTML = '';
  S.drains.forEach((d, k) => listRow(dl, d, `${fmt(d.Q)} L/s`, [numField('용량 L/s', d, 'Q')]).onclick = () => { pushUndo(); S.drains.splice(k, 1); refresh(); });
  $('drCount').textContent = S.drains.length ? `${S.drains.length}개` : '';
  const pl = $('prList');
  pl.innerHTML = '';
  S.probes.forEach((p, k) => listRow(pl, p, `(${fmt(p.x / 1000)}, ${fmt(p.y / 1000)}) m`).onclick = () => { S.probes.splice(k, 1); refresh(); R.plots(S); });
  $('prCount').textContent = S.probes.length ? `${S.probes.length}개` : '';
  if (!S.sources.length && !S.zones.length) $('srcList').append(el('div', 'empty', '유입 위치가 없습니다. 화면에서 찍거나, 범람 영역을 그리거나, 문장으로 지정해 주세요.'));
  warnings();
  markers();
}

function estimate() {
  const box = $('estimate');
  if (!S.G) { box.textContent = ''; return; }
  const G = S.G;
  const N = G.nx * G.ny;
  let hRef = 1.5;
  for (const s of S.sources) if (s.mode === 'volume' && s.T === 0) hRef = Math.max(hRef, s.V / (Math.PI * Math.max(s.r || 1, G.dx) ** 2));
  for (const L of S.lakes || []) hRef = Math.max(hRef, ((L.z - G.org[2]) / 1000 - G.zmin) * 0.7);
  for (const z of S.zones) hRef = Math.max(hRef, 3 + (z.rise || 0));
  const dt = (S.P.cfl * G.dx) / (2.5 + Math.sqrt(9.81 * hRef));
  const steps = (S.P.tEnd + (S.P.spin || 0)) / dt;
  const cost = N * steps * (S.P.order === 2 ? 2.6 : 1);
  const get = (k, d) => { try { return +localStorage.getItem('swe_thr_' + k) || d; } catch (e) { return d; } };
  const fmtT = (x) => (x < 90 ? `${x.toFixed(0)}초` : x < 5400 ? `${(x / 60).toFixed(1)}분` : `${(x / 3600).toFixed(1)}시간`);
  const g = get('GPU', 0), c = get('CPU', 8e6);
  const gtxt = g ? `GPU ${fmtT(cost / g)} (실측 속도)` : `GPU ${fmtT(cost / 5e8)} ~ ${fmtT(cost / 3e9)} (가정)`;
  box.textContent = `예상 계산 시간: ${gtxt} · CPU ${fmtT(cost / c)}\n스텝 약 ${fmt(Math.round(steps))} × 칸 ${fmt(N)}${S.P.order === 2 ? ' × 2차' : ''}, 마른 칸 건너뛰기로 더 짧아질 수 있음`;
}

function warnings() {
  const w = [];
  if (S.model && S.openG && S.openG.length) {
    const names = S.openG.slice(0, 4).map((o) => `${o.name}(구멍 모서리 ${o.open}개)`).join(', ');
    w.push([`구조물 메쉬 ${S.openG.length}개가 닫혀 있지 않습니다: ${names}${S.openG.length > 4 ? ' 외' : ''}. 건물은 닫힌 메쉬여야 복셀 판정이 정확합니다. Rhino 에서 구멍을 메우고(FillMeshHoles, MeshRepair) 다시 내보내거나, 주황색 복셀이 건물을 제대로 덮는지 확인해 주세요.`, 1]);
  }
  if (S.model && !S.G) w.push(['격자를 아직 만들지 않았습니다. 실행하면 자동으로 만듭니다.']);
  if (S.G) {
    for (const s of S.sources) if (!cellsFor(s).length) w.push([`${s.id}: 계산 영역 밖이거나 막힌 칸입니다`, 1]);
    const N = S.G.nx * S.G.ny;
    if (N > 1.5e6) w.push([`칸 ${fmt(N)}: CPU 로는 오래 걸립니다`]);
  }
  if (S.sources.length > 8) w.push(['유입은 8개까지만 계산합니다', 1]);
  $('warnings').replaceChildren(...w.map(([t, e]) => el('div', e ? 'err' : '', t)));
  estimate();
}

function addAt(kind, X, Y, extra = {}) {
  pushUndo();
  if (kind === 'source') S.sources.push({ id: 's' + S.seq++, x: X, y: Y, r: S.P.dx * 1.5, mode: 'volume', V: 50, T: 60, Q: 20, dur: 600, ...extra });
  if (kind === 'drain') S.drains.push({ id: 'd' + S.seq++, x: X, y: Y, Q: 10, ...extra });
  if (kind === 'probe') S.probes.push({ id: 'p' + S.seq++, x: X, y: Y, t: [], h: [] });
  refresh();
}

function arm(kind) {
  S.pick = S.pick === kind ? null : kind;
  if (S.pick === 'zone') S.draft = [];
  else if (S.draft) { S.draft = null; markers(); }
  for (const [k, id] of [['source', 'pickSrc'], ['drain', 'pickDrain'], ['probe', 'pickProbe'], ['zone', 'pickZone']]) $(id).classList.toggle('armed', S.pick === k);
  $('gl').classList.toggle('pick', !!S.pick);
  $('hud').textContent = S.pick === 'zone' ? '지형을 차례로 클릭해 범람 영역을 그리고, 더블클릭이나 Enter 로 닫아 주세요 (Backspace 한 점 지우기, Esc 취소)' : S.pick ? '지형을 클릭해 위치를 지정해 주세요 (Esc 취소)' : '';
}
function closeZone() {
  if (!S.draft || S.draft.length < 3) return note('범람 영역은 꼭짓점이 3개 이상 필요합니다', true);
  pushUndo();
  S.zones.push({ id: 'z' + S.seq++, pts: S.draft.slice(), rise: 5, tRise: 900 });
  S.draft = null;
  arm('zone');
  refresh();
}
$('pickZone').onclick = () => arm('zone');
$('gl').addEventListener('dblclick', () => S.pick === 'zone' && closeZone());
addEventListener('keydown', (e) => {
  if (S.pick !== 'zone') return;
  if (e.key === 'Enter') closeZone();
  if (e.key === 'Backspace' && S.draft && S.draft.length) { S.draft.pop(); markers(); }
});
$('pickSrc').onclick = () => arm('source');
$('pickDrain').onclick = () => arm('drain');
$('pickProbe').onclick = () => arm('probe');
addEventListener('keydown', (e) => e.key === 'Escape' && S.pick && arm(S.pick));

const ray = new THREE.Raycaster();
let down = null;
$('gl').addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
$('gl').addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
  const r = $('gl').getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), V.camera);
  const targets = S.meshes.filter((m) => m.userData.terrain);
  if (V.groups.bed && V.groups.bed.visible) targets.push(...V.groups.bed.children);
  const hit = ray.intersectObjects(targets, false)[0];
  if (!hit) return;
  const X = hit.point.x * 1000 + S.org[0];
  const Y = hit.point.y * 1000 + S.org[1];
  if (S.pick === 'zone') {
    const last = S.draft[S.draft.length - 1];
    if (!last || Math.hypot(last[0] - X, last[1] - Y) > 1) S.draft.push([X, Y]);
    markers();
    return;
  }
  if (S.pick) {
    addAt(S.pick, X, Y);
    arm(S.pick);
    return;
  }
  R.pickInfo(S, X, Y, hit.point.z);
});

function hydroOf(s) {
  if (s.mode === 'table') {
    const tb = s.table || [];
    const last = tb.length ? tb[tb.length - 1][0] : 0;
    return [...tb, [last + 1e-3, 0]];
  }
  const t0 = s.t0 || 0;
  const sh = (tb) => tb.map(([t, q]) => [t + t0, q]);
  if (s.mode === 'flow') {
    const q = s.Q / 1000;
    return sh([[0, q], [Math.max(s.dur || 0, 1e-3), q], [Math.max(s.dur || 0, 1e-3) + 1e-3, 0]]);
  }
  const T = s.T == null ? 60 : s.T;
  const q = s.V / T;
  return sh([[0, q], [T, q], [T + 1e-3, 0]]);
}

function solverCfg() {
  const G = S.G;
  const A = G.dx * G.dx;
  const N = G.nx * G.ny;
  let h0 = null;
  const sources = [];
  for (const s of S.sources.slice(0, 8)) {
    const cells = cellsFor(s);
    if (!cells.length) continue;
    if (s.mode === 'volume' && s.T === 0 && !s.t0) {
      h0 = h0 || new Float64Array(N);
      for (const c of cells) h0[c] += s.V / (cells.length * A);
    } else if (s.line) sources.push({ ...lineCells(s), hydro: hydroOf(s) });
    else sources.push({ cells, hydro: hydroOf(s) });
  }
  const zs = S.zones.length ? zoneSetup(G, S.zones.map((z) => ({ poly: z.pts, rise: z.rise ?? 0, tRise: z.tRise ?? 900 }))) : null;
  if (zs && zs.h0) {
    h0 = h0 || new Float64Array(N);
    for (let c = 0; c < N; c++) h0[c] = Math.max(h0[c], zs.h0[c]);
  }
  for (const L of S.lakes || []) {
    h0 = h0 || new Float64Array(N);
    const zl = (L.z - G.org[2]) / 1000;
    const i0 = Math.max(0, Math.floor((L.x0 - G.org[0]) / 1000 / G.dx)), i1 = Math.min(G.nx - 1, Math.floor((L.x1 - G.org[0]) / 1000 / G.dx));
    const j0 = Math.max(0, Math.floor((L.y0 - G.org[1]) / 1000 / G.dx)), j1 = Math.min(G.ny - 1, Math.floor((L.y1 - G.org[1]) / 1000 / G.dx));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * G.nx + i;
      if (G.bed[c] < zl) h0[c] += zl - G.bed[c];
    }
  }
  const drains = S.drains.map((d) => ({ cells: cellsFor({ ...d, r: 0 }), Q: d.Q / 1000 })).filter((d) => d.cells.length);
  const bc = {};
  for (const k of ['W', 'E', 'S', 'N']) bc[k] = { type: S.P.bc[k], z: S.P.bcz && S.P.bcz[k] != null ? (S.P.bcz[k] - G.org[2]) / 1000 : 0 };
  return { n: S.P.n, cfl: S.P.cfl, open: S.P.open, bc, order: S.P.order, hWet: S.P.hWet, tEnd: S.P.tEnd, sources, drains, h0, stages: zs ? zs.zones.map((z) => z.stage) : [], zoneInfo: zs ? zs.zones : [], dtMax: 5 };
}

function ensureGrid() {
  readForm();
  if (!S.model) {
    note('먼저 형상을 불러와 주세요', true);
    return false;
  }
  if (!S.G || S.G.dx !== S.P.dx || S.G.overlap !== S.P.overlap) makeGrid();
  if (!S.G) return false;
  if (!S.sources.length && !S.zones.length) {
    note('물 유입 위치나 범람 영역이 없습니다', true);
    return false;
  }
  return true;
}

function runQuick() {
  if (!ensureGrid()) return;
  const src = S.sources.map((s) => ({ cells: cellsFor(s), V: srcVolume(s) }));
  const r = fillSpill(S.G, src.filter((q) => q.cells.length), { open: S.P.open });
  if (S.zones.length) {
    const zs = zoneSetup(S.G, S.zones.map((z) => ({ poly: z.pts, rise: z.rise ?? 0, tRise: z.tRise ?? 900 })));
    for (const z of zs.zones) {
      const L = z.L0 + (z.stage.level[1][1] - z.L0);
      for (const c of z.cells) r.depth[c] = Math.max(r.depth[c], L - S.G.bed[c]);
    }
  }
  S.res = R.fromQuick(S, r);
  note(`빠른 판정 ${r.ms.toFixed(0)} ms · 유입 ${fmt(r.vin)} m³ · 고임 ${fmt(r.stored)} m³ · 영역 밖 ${fmt(r.lost)} m³ · 웅덩이 ${r.lakes}곳${S.drains.length ? ' · 배수구는 빠른 판정에서 무시' : ''}${S.zones.length ? ' · 범람 영역은 목표 수위까지 채운 모습만 표시 (넘쳐 흐르는 과정은 시간 전개에서)' : ''}`);
  R.show(S, V, $('field').value);
}

async function runTime() {
  if (S.run) return;
  if (!ensureGrid()) return;
  const G = S.G;
  const cfg = solverCfg();
  const N = G.nx * G.ny;
  const maxFrames = Math.max(20, Math.min(240, Math.floor(3e8 / (12 * N))));
  if (S.P.spin > 0 && cfg.sources.length) {
    try {
      note('초기 흐름 만드는 중 (평상시 유량으로 ' + fmt(S.P.spin / 60) + '분)…');
      const sc = { ...cfg, tEnd: S.P.spin, sources: cfg.sources.map((s) => ({ ...s, hydro: [[0, s.hydro[0][1]], [1e9, s.hydro[0][1]]] })) };
      const sr = await createRunner(G, sc, S.P.device);
      S.run = sr;
      $('stop').disabled = false;
      let st = null;
      while (S.run === sr) {
        st = await sr.advance(120, false);
        note(`초기 흐름 ${fmt(st.t)} / ${fmt(S.P.spin)} s`);
        if (st.t >= S.P.spin - 1e-6 || st.dt <= 0) break;
      }
      const fin = await sr.advance(1, true);
      sr.destroy();
      if (S.run !== sr) { S.run = null; $('stop').disabled = true; return note('정지했습니다'); }
      S.run = null;
      cfg.h0 = Float64Array.from(fin.h);
      cfg.hu0 = Float64Array.from(fin.hu);
      cfg.hv0 = Float64Array.from(fin.hv);
    } catch (e) {
      S.run = null;
      return note('초기 흐름 계산 오류: ' + e.message, true);
    }
  }
  const every = S.P.tEnd / maxFrames;
  for (const p of S.probes) { p.t = []; p.h = []; p.c = cellAt(p); }
  let runner;
  try {
    note('계산 준비 중…');
    runner = await createRunner(G, cfg, S.P.device);
  } catch (e) {
    return note(e.message, true);
  }
  const res = R.fromTime(S, runner);
  res.v0 = cfg.h0 ? cfg.h0.reduce((a, b) => a + b, 0) * G.dx * G.dx : 0;
  S.res = res;
  S.run = runner;
  $('stop').disabled = false;
  $('runTime').disabled = true;
  const wall0 = performance.now();
  let nextFrame = 0;
  let last = null;
  let lastRead = 0;
  try {
    while (S.run === runner) {
      const due = runner.t >= nextFrame - 1e-6 || runner.t >= S.P.tEnd - 1e-6;
      const live = $('vLive').checked;
      const rd = due || (live && performance.now() - lastRead > (runner.kind === 'GPU' ? 90 : 250));
      const st = await runner.advance(rd ? 30 : live ? 60 : 150, rd);
      if (rd) {
        lastRead = performance.now();
        last = st;
        R.ingest(S, res, st, due);
        if (due) nextFrame = Math.floor(st.t / every + 1) * every;
      }
      const el2 = (performance.now() - wall0) / 1000;
      note(`${runner.label} · ${fmt(st.t)} / ${fmt(S.P.tEnd)} s · 스텝 ${fmt(st.steps)} · dt ${fmt(st.dt)} s · 경과 ${el2.toFixed(1)} s · 실제 시간 대비 ${fmt(st.t / Math.max(el2, 1e-3))}배`);
      if (st.t >= S.P.tEnd - 1e-6 || st.dt <= 0) {
        if (!rd) {
          last = await runner.advance(1, true);
          R.ingest(S, res, last, true);
        }
        break;
      }
    }
  } catch (e) {
    note('계산 오류: ' + e.message, true);
  }
  const wall = (performance.now() - wall0) / 1000;
  res.wall = wall;
  res.device = runner.label;
  if (last) R.finish(S, res, last);
  runner.destroy();
  S.run = null;
  $('stop').disabled = true;
  $('runTime').disabled = false;
  if (last) {
    note(`완료 · ${runner.label} · 물리 ${fmt(last.t)} s 를 ${wall.toFixed(1)} s 에 계산 (${fmt(last.steps)} 스텝, 칸 ${fmt(N)}, ${S.P.order}차)`);
    try { localStorage.setItem('swe_thr_' + runner.kind, String((N * last.steps * (S.P.order === 2 ? 2.6 : 1)) / Math.max(wall, 1e-3))); } catch (e) {}
    estimate();
  }
}

$('buildGrid').onclick = makeGrid;
$('autoDx').onclick = () => {
  if (!S.model) return;
  pushUndo();
  S.P.dx = autoDx(S.model, S.roles);
  syncForm();
  $('gridState').textContent = '다시 만들어야 함';
};
$('runQuick').onclick = runQuick;
$('runTime').onclick = runTime;
$('stop').onclick = () => { S.run = null; };
$('undo').onclick = () => {
  const s = S.undo.pop();
  if (s) restore(s);
  $('undo').disabled = !S.undo.length;
};
$('field').onchange = () => R.show(S, V, $('field').value);
$('frame').oninput = () => R.showFrame(S, V, +$('frame').value);
$('play').onclick = () => R.togglePlay(S, V);
$('fit').onclick = () => S.model && showModel(true);
$('shot').onclick = () => download(V.snapshot(2400), 'flood.png');
$('expCsv').onclick = () => R.exportCsv(S);
$('expAsc').onclick = () => R.exportAsc(S);
$('expZone').onclick = () => R.exportZones(S);
$('saveRes').onclick = async () => {
  if (!S.res || S.res.live) return note('저장할 결과가 없습니다', true);
  try {
    $('storeInfo').textContent = '저장 중…';
    const { blob, raw } = await encodeResult(S);
    const base = (S.name || 'flood').replace(/\.(obj|stl)/gi, '').replace(/[^\w가-힣.-]+/g, '_').slice(0, 40);
    download(URL.createObjectURL(blob), `${base}_result.swe`);
    $('storeInfo').textContent = `저장했습니다: ${(blob.size / 1048576).toFixed(1)} MB (압축 전 ${(raw / 1048576).toFixed(1)} MB), 프레임 ${S.res.frames.length}장`;
  } catch (e) {
    $('storeInfo').textContent = '저장 실패: ' + e.message;
  }
};
$('loadRes').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    $('storeInfo').textContent = '불러오는 중…';
    const t0 = performance.now();
    const { head, arrays, frames } = await decodeResult(f);
    S.model = modelFrom(head, arrays);
    S.boxes = groupBoxes(S.model);
    S.name = head.name;
    S.roles = head.roles;
    S.P = { ...DEF, ...head.P };
    S.sources = head.sources || [];
    S.drains = head.drains || [];
    S.zones = head.zones || [];
    S.lakes = head.lakes || [];
    S.tint = head.tint;
    S.probes = (head.probes || []).map((p) => ({ ...p }));
    S.undo = [];
    syncForm();
    showModel(true);
    makeGrid();
    if (!S.G || S.G.nx !== head.grid.nx || S.G.ny !== head.grid.ny) throw new Error('격자가 저장 당시와 다릅니다');
    for (const p of S.probes) p.c = cellAt(p);
    const r = head.res;
    S.res = { kind: r.kind, frames, h: frames[frames.length - 1].h, hu: frames[frames.length - 1].hu, hv: frames[frames.length - 1].hv, hmax: arrays.hmax, arr: arrays.arr || null, vmax: arrays.vmax || null, t: r.t, vin: r.vin, stored: r.stored, v0: r.v0, wall: r.wall, device: r.device, runner: r.runner, steps: r.steps, quick: r.quick, fi: frames.length - 1, live: false, lastPlot: 0 };
    if (S.tr && frames[0].hu) S.tr.field(S.res.h, S.res.hu, S.res.hv);
    R.show(S, V, $('field').value);
    $('storeInfo').textContent = `불러왔습니다: ${head.name} · 저장 ${new Date(head.saved).toLocaleString('ko-KR')} · 프레임 ${frames.length}장 · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    note(`저장된 결과를 불러왔습니다 (${r.kind === 'quick' ? '빠른 판정' : `시간 전개 ${fmt(r.t)} s`}). 재생 버튼으로 다시 볼 수 있습니다.`);
  } catch (err) {
    $('storeInfo').textContent = '불러오기 실패: ' + err.message;
  }
  e.target.value = '';
};
$('expJson').onclick = () => download(URL.createObjectURL(new Blob([JSON.stringify({ file: S.name, roles: Object.fromEntries((S.model?.groups || []).map((g, i) => [g, S.roles[i]])), ...JSON.parse(snapshot()) }, null, 1)], { type: 'application/json' })), 'flood_case.json');

function applyVis() {
  const vis = { model: 'vModel', voxels: 'vVox', crests: 'vCrest', bed: 'vBed', water: 'vWater', tracers: 'vTr' };
  for (const [g, id] of Object.entries(vis)) V.group(g).visible = $(id).checked;
}
for (const id of ['vModel', 'vVox', 'vCrest', 'vBed', 'vWater', 'vTr']) $(id).onchange = applyVis;
$('zScale').onchange = () => { V.scene.scale.z = +$('zScale').value; };
S.paintWet = () => {
  const on = $('vWetT').checked && S.mode === 'out';
  tintWet(S.meshes, S.G, S.res && S.res.hmax, S.P.hWet, on);
  wetOverlay(S.meshes, S.G, S.res && S.res.hmax, S.P.hWet, on);
};
$('vWetT').onchange = () => S.paintWet();
let lastAnim = performance.now();
const anim = (now) => {
  const dt = Math.min(0.1, (now - lastAnim) / 1000);
  lastAnim = now;
  if (S.water) S.water.uni.time.value = now / 1000;
  if (S.tr && $('vTr').checked && S.mode === 'out' && (!S.run || $('vLive').checked)) S.tr.step(dt * 1.5);
  requestAnimationFrame(anim);
};
requestAnimationFrame(anim);

function clearResult() {
  $('summary').innerHTML = '';
  $('tables').innerHTML = '';
  $('plots').innerHTML = '';
  $('resultbar').hidden = true;
  $('legend').hidden = true;
  if (S.water) S.water.update(new Float32Array(S.G.nx * S.G.ny), new Float32Array(S.G.nx * S.G.ny), [0, 1]);
}

$('file').onchange = async (e) => {
  const fs = [...e.target.files].map((file) => ({ name: file.name, file }));
  if (!fs.length) return;
  try {
    await loadFiles(fs);
    S.sources = [];
    S.drains = [];
    S.probes = [];
    S.P.dx = autoDx(S.model, S.roles);
    syncForm();
    showModel(true);
    makeGrid();
  } catch (err) {
    note('형상 읽기 실패: ' + err.message, true);
  }
};

async function loadPreset(id, withCase) {
  const p = S.presets.find((q) => q.id === id);
  if (!p) return;
  note('예제 불러오는 중…');
  const text = await (await fetch('examples/' + p.file)).text();
  $('fileUnit').value = p.unit;
  await loadFiles([{ name: p.file, text }]);
  if (p.roles) S.model.groups.forEach((g, i) => p.roles[g] && (S.roles[i] = p.roles[g]));
  S.undo = [];
  S.lakes = [];
  S.zones = [];
  S.sources = [];
  S.drains = [];
  S.probes = [];
  if (withCase) {
    const allBc = p.open ? 'open' : 'wall';
    S.P = { ...DEF, dx: p.dx, overlap: p.overlap, open: p.open, n: p.n, tEnd: p.tEnd, hWet: p.hWet ?? DEF.hWet, order: p.order ?? 2, spin: p.spin ?? 0, bc: { W: allBc, E: allBc, S: allBc, N: allBc, ...(p.bc || {}) }, bcz: p.bcz || {} };
    S.tint = p.tint || 'mud';
    S.sources = p.sources.map((s) => ({ id: 's' + S.seq++, T: 60, V: 50, Q: 20, dur: 600, ...s }));
    S.drains = (p.drains || []).map((d) => ({ id: 'd' + S.seq++, ...d }));
    S.probes = (p.probes || []).map(([x, y]) => ({ id: 'p' + S.seq++, x, y, t: [], h: [] }));
    S.lakes = p.lakes || [];
    S.zones = (p.floodZones || []).map((z) => ({ id: 'z' + S.seq++, pts: z.poly, rise: z.rise, tRise: z.tRise }));
  } else S.P.dx = p.dx;
  syncForm();
  showModel(true);
  makeGrid();
  chat.add('bot', p.name + '\n' + (p.note || ''));
  note(withCase ? '예제를 불러왔습니다. 빠른 판정 또는 시간 전개 실행을 눌러 주세요.' : '형상만 불러왔습니다.');
}
$('loadPreset').onclick = () => loadPreset($('example').value || S.presets[0]?.id, true);
$('loadGeo').onclick = () => loadPreset($('example').value || S.presets[0]?.id, false);

function setMode(m) {
  S.mode = m;
  $('modeOut').classList.toggle('on', m === 'out');
  $('modeIn').classList.toggle('on', m === 'in');
  $('outdoorPanel').hidden = m !== 'out';
  $('indoorPanel').hidden = m !== 'in';
  $('runQuick').disabled = m !== 'out';
  $('runTime').disabled = m !== 'out' || !!S.run;
  if (S.paintWet) S.paintWet();
  $('subtitle').textContent = m === 'out' ? '천수 방정식 · 지형 침수 (Outdoor)' : 'SPH · 실내 침수 (Indoor) — 준비 중';
  for (const g of ['water', 'voxels', 'crests', 'bed', 'tracers']) V.group(g).visible = m === 'out' && $({ water: 'vWater', voxels: 'vVox', crests: 'vCrest', bed: 'vBed', tracers: 'vTr' }[g]).checked;
}
$('modeOut').onclick = () => setMode('out');
$('modeIn').onclick = () => setMode('in');

const chat = {
  add(role, text, extra = {}) {
    const m = el('div', 'msg ' + (role === 'user' ? 'user' : 'bot'));
    if (role !== 'user') m.append(el('span', 'tag', extra.tag || '규칙 기반'));
    const body = el('span', '', text);
    m.append(body);
    if (extra.ops && extra.ops.length) m.append(el('div', 'ops', extra.ops.map((o) => JSON.stringify(o)).join('\n')));
    if (extra.note) m.append(el('div', 'notetxt', extra.note));
    $('chatLog').append(m);
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
    return { m, body };
  },
};
S.hist = [];
{
  const c = cfgLoad();
  $('llmUrl').value = c.url || '';
  $('llmModel').value = c.model || '';
  $('llmKey').value = c.key || '';
  $('llmMode').value = c.mode || 'rule_first';
  $('llmKeep').checked = !!c.key;
}
function llmCfg() {
  return { url: $('llmUrl').value.trim(), model: $('llmModel').value.trim(), key: $('llmKey').value.trim(), mode: $('llmMode').value };
}
function llmBadge() {
  const c = llmCfg();
  $('chatMode').textContent = configured(c) && c.mode !== 'rule' ? (c.mode === 'llm' ? 'LLM' : '규칙 + LLM') : '규칙 기반';
}
for (const id of ['llmUrl', 'llmModel', 'llmMode']) $(id).addEventListener('change', llmBadge);
$('llmSave').onclick = () => {
  cfgSave(llmCfg(), $('llmKeep').checked);
  llmBadge();
  $('llmInfo').textContent = '저장했습니다' + ($('llmKeep').checked ? ' (키 포함)' : ' (키는 저장하지 않음)');
};
$('llmTest').onclick = async () => {
  const c = llmCfg();
  if (!configured(c)) return void ($('llmInfo').textContent = '주소와 모델을 넣어 주세요');
  $('llmInfo').textContent = '시험 중…';
  const t0 = performance.now();
  try {
    const r = await llmAsk(c, 'MODEL: null\nCASE: {}', '연결 시험입니다. ops 는 빈 배열, reply 에는 "연결되었습니다" 라고만 답하세요.');
    $('llmInfo').textContent = `응답 ${((performance.now() - t0) / 1000).toFixed(1)} s: ${r.reply}`;
  } catch (e) {
    $('llmInfo').textContent = '실패: ' + e.message;
  }
  llmBadge();
};
llmBadge();

function opsCtx() {
  const ids = ['*last', '*lastsrc', '*zones', '*drains', ...S.sources.map((x) => x.id), ...S.drains.map((x) => x.id), ...S.zones.map((x) => x.id), ...S.probes.map((x) => x.id)];
  return { ids, groups: S.model ? S.model.groups : [], boxes: S.boxes || {} };
}

function applyOps(ops) {
  const said = [];
  const runs = [];
  let regrid = false;
  if (ops.some((o) => !['run', 'view'].includes(o.op))) pushUndo();
  const NAME = { dx: (v) => `격자 ${v} m`, overlap: (v) => `겹침 기준 ${Math.round(v * 100)}%`, n: (v) => `Manning n ${v}`, tEnd: (v) => `해석 시간 ${fmt(v / 60)}분`, hWet: (v) => `침수 판정 수심 ${fmt(v * 1000)} mm`, cfl: (v) => `CFL ${v}`, spin: (v) => (v ? `초기 흐름 ${fmt(v / 60)}분` : '초기 흐름 없음'), order: (v) => `${v}차 정확도`, device: (v) => `계산 장치 ${v.toUpperCase()}`, thin: (v) => `얇은 벽 처리 ${v ? '켬' : '끔'}`, open: (v) => (v ? '바깥 경계 열림' : '바깥 경계 막힘') };
  const SD = { W: '서', E: '동', S: '남', N: '북' };
  const lists = { sources: S.sources, drains: S.drains, zones: S.zones, probes: S.probes };
  const byId = (id) => {
    for (const [k, L] of Object.entries(lists)) {
      const i = L.findIndex((x) => x.id === id);
      if (i >= 0) return [k, L, i];
    }
    return null;
  };
  const upd = (x, f) => {
    const q = { ...f };
    if (q.scale != null) {
      const k = q.scale;
      delete q.scale;
      if (x.pts) x.rise = +(x.rise * k).toFixed(3);
      else if (x.mode === 'flow') x.Q = +(x.Q * k).toFixed(3);
      else if (x.mode === 'volume') x.V = +(x.V * k).toFixed(3);
      else if (x.Q != null) x.Q = +(x.Q * k).toFixed(3);
    }
    Object.assign(x, q);
  };
  const desc = (x) => (x.pts ? `${x.id}: +${fmt(x.rise)} m / ${fmt(x.tRise / 60)}분` : x.mode === 'flow' ? `${x.id}: ${fmt(x.Q)} L/s × ${fmt(x.dur)} s${x.t0 ? `, ${fmt(x.t0 / 60)}분 뒤 시작` : ''}` : x.mode === 'volume' ? `${x.id}: 총량 ${fmt(x.V)} m³, ${x.T === 0 ? '순간 방출' : `${x.T ?? 60} s 동안`}${x.t0 ? `, ${fmt(x.t0 / 60)}분 뒤 시작` : ''}` : `${x.id}: ${fmt(x.Q)} L/s`);
  for (const o of ops) {
    if (o.op === 'set') {
      if (o.key === 'bc') {
        S.P.bc = { ...S.P.bc, [o.side]: o.value };
        if (o.z != null) S.P.bcz = { ...(S.P.bcz || {}), [o.side]: o.z };
        S.P.open = Object.values(S.P.bc).some((v) => v !== 'wall');
        said.push(`${SD[o.side]}쪽 경계 ${BCN[o.value]}`);
      } else {
        S.P[o.key] = o.value;
        if (['dx', 'overlap', 'thin'].includes(o.key)) regrid = true;
        said.push(NAME[o.key] ? NAME[o.key](o.value) : `${o.key} = ${o.value}`);
      }
    } else if (o.op === 'add') {
      const L = { source: S.sources, drain: S.drains, probe: S.probes }[o.what];
      const f = {};
      for (const k of ['mode', 'V', 'T', 'Q', 'dur', 'r', 't0']) if (o[k] != null) f[k] = o[k];
      if (o.pos) {
        addAt(o.what, o.pos[0], o.pos[1], f);
        said.push(`${L[L.length - 1].id} 추가 (${fmt(o.pos[0] / 1000)}, ${fmt(o.pos[1] / 1000)}) m` + (o.what !== 'probe' ? ' · ' + desc(L[L.length - 1]) : ''));
      } else if (L.length && o.what !== 'probe') {
        upd(L[L.length - 1], f);
        said.push(desc(L[L.length - 1]));
      } else said.push('위치가 없어 적용하지 못했습니다. 화면에서 찍거나, 그룹 이름과 방향(예: "building_A 남쪽 5 m")이나 (x, y) m 로 알려 주세요.');
    } else if (o.op === 'zone') {
      S.zones.push({ id: 'z' + S.seq++, pts: o.pts, rise: o.rise, tRise: o.tRise });
      said.push(`범람 영역 ${S.zones[S.zones.length - 1].id} 추가 · +${fmt(o.rise)} m / ${fmt(o.tRise / 60)}분`);
    } else if (o.op === 'update') {
      let tg = [];
      if (o.id === '*drains') tg = S.drains;
      else if (o.id === '*zones') tg = S.zones;
      else if (o.id === '*lastsrc') tg = S.sources.slice(-1);
      else if (o.id === '*last') tg = S.sources.length ? S.sources.slice(-1) : S.zones.slice(-1);
      else {
        const f = byId(o.id);
        if (f) tg = [f[1][f[2]]];
      }
      if (!tg.length) { said.push(o.id === '*zones' ? '범람 영역이 없습니다. 먼저 영역을 그려 주세요.' : o.id === '*drains' ? '배수구가 없습니다.' : '바꿀 대상이 없습니다.'); continue; }
      for (const x of tg) { upd(x, o.fields); said.push(desc(x)); }
    } else if (o.op === 'remove') {
      const f = byId(o.id);
      if (f) { f[1].splice(f[2], 1); said.push(`${o.id} 삭제`); }
    } else if (o.op === 'clear') {
      for (const k of o.what === 'all' ? ['sources', 'drains', 'zones', 'probes'] : [o.what]) S[k] = [];
      said.push({ sources: '유입 모두 삭제', drains: '배수구 모두 삭제', zones: '범람 영역 모두 삭제', probes: '프로브 모두 삭제', all: '유입·배수구·범람 영역·프로브 모두 삭제' }[o.what]);
    } else if (o.op === 'role') {
      const i = S.model.groups.indexOf(o.group);
      S.roles[i] = o.role;
      regrid = true;
      said.push(`${o.group} 역할: ${{ terrain: '지형·바닥', structure: '구조물', ignore: '계산 제외' }[o.role]}`);
    } else if (o.op === 'run') runs.push(o.mode);
    else if (o.op === 'view') {
      if (o.field) { $('field').value = o.field; if (S.res) R.show(S, V, o.field); said.push(`보기: ${$('field').selectedOptions[0].textContent}`); }
      if (o.zScale) { $('zScale').value = String(o.zScale); V.scene.scale.z = o.zScale; said.push(`높이 배율 ×${o.zScale}`); }
    }
  }
  syncForm();
  if (regrid && S.model) { showModel(false); makeGrid(); }
  else refresh();
  return { said, runs };
}

function doRuns(runs, said) {
  for (const r of runs) {
    if (r === 'quick') { runQuick(); said.push('빠른 판정을 실행했습니다.'); }
    else if (r === 'time') { runTime(); said.push('시간 전개를 시작합니다.'); }
    else if (r === 'grid') { makeGrid(); said.push('격자를 다시 만들었습니다.'); }
  }
}

async function viaLLM(text, factsOnly) {
  const c = llmCfg();
  const ph = chat.add('bot', 'LLM 에 묻는 중…', { tag: 'LLM' });
  try {
    const facts = resultFacts(S);
    const ctx = llmContext(S, facts);
    let r = await llmAsk(c, ctx, text, S.hist);
    let v = validateOps(r.ops, opsCtx());
    if (v.errors.length && !factsOnly) {
      r = await llmAsk(c, ctx, text, S.hist, v.errors.join('; '));
      v = validateOps(r.ops, opsCtx());
    }
    const res = factsOnly ? { said: [], runs: [] } : applyOps(v.ops.filter((o) => o.op !== 'run'));
    if (!factsOnly) res.runs.push(...v.ops.filter((o) => o.op === 'run').map((o) => o.mode));
    doRuns(res.runs, res.said);
    const reply = [r.reply, ...res.said].filter(Boolean).join('\n');
    ph.body.textContent = reply || '적용할 내용이 없습니다.';
    if (v.ops.length) ph.m.append(el('div', 'ops', v.ops.map((o) => JSON.stringify(o)).join('\n')));
    if (v.errors.length) ph.m.append(el('div', 'notetxt', '적용하지 않은 지시: ' + v.errors.join('; ')));
    S.hist.push({ role: 'user', content: text }, { role: 'assistant', content: JSON.stringify({ ops: v.ops, reply: r.reply }) });
    S.hist = S.hist.slice(-12);
  } catch (e) {
    ph.body.textContent = 'LLM 오류: ' + e.message;
  }
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
}

function send(text) {
  if (!text.trim()) return;
  chat.add('user', text);
  $('chatInput').value = '';
  const c = llmCfg();
  const useLLM = configured(c) && c.mode !== 'rule';
  const r = parseRule(text, { groups: S.model ? S.model.groups : [] });
  if (r.undo) {
    $('undo').onclick();
    chat.add('bot', '되돌렸습니다.');
    return;
  }
  if (r.question) {
    const ans = answer(text, S);
    if (ans && !(useLLM && c.mode === 'llm')) return void chat.add('bot', ans);
    if (useLLM) return void viaLLM(text, true);
    return void chat.add('bot', ans || '이 질문은 규칙으로 답하지 못했습니다. LLM 을 연결하면 결과 표를 근거로 답할 수 있습니다.');
  }
  const ruleHit = r.ops.length || r.run;
  if (useLLM && (c.mode === 'llm' || !ruleHit)) return void viaLLM(text, false);
  const v = validateOps(r.ops, opsCtx());
  const res = applyOps(v.ops);
  if (r.run) res.runs.push(r.run);
  doRuns(res.runs, res.said);
  chat.add('bot', res.said.join('\n') || r.notes.join('\n') || '적용할 내용이 없습니다.', { ops: v.ops, note: v.errors.length ? '적용하지 않은 지시: ' + v.errors.join('; ') : '' });
}
$('chatForm').onsubmit = (e) => { e.preventDefault(); send($('chatInput').value); };
$('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send($('chatInput').value); }
});
for (const c of CHIPS) {
  const b = el('button', '', c);
  b.type = 'button';
  b.onclick = () => send(c);
  $('chips').append(b);
}

syncForm();
refresh();
setLegend($('legend'), '', 0, 1, fmt);
$('legend').hidden = true;
(async () => {
  const a = await gpuAvailable();
  const sw = a && isSoftware(a);
  $('tools').innerHTML = `계산 <b class="${a && !sw ? 'on' : 'off'}">${!a ? 'CPU 만' : sw ? 'WebGPU (소프트웨어) → CPU' : 'WebGPU'}</b>`;
  try {
    S.presets = await (await fetch('examples/presets.json')).json();
    for (const p of S.presets) $('example').append(new Option(p.name, p.id));
  } catch (e) {
    note('예제 목록을 읽지 못했습니다', true);
  }
  chat.add('bot', '형상을 올리거나 예제를 고른 뒤, 화면에서 유입 위치를 찍고 "50 m³ 넘쳐", "20 L/s 로 10분 동안" 처럼 말씀해 주세요. 원본 형상은 반투명으로, 계산에 쓰는 복셀은 주황색으로 보입니다.');
  const q = new URLSearchParams(location.search);
  if (q.get('example')) {
    $('example').value = q.get('example');
    await loadPreset(q.get('example'), true);
    if (q.get('tEnd')) { S.P.tEnd = +q.get('tEnd'); syncForm(); }
    if (q.get('device')) { S.P.device = q.get('device'); syncForm(); }
    if (q.get('spin')) { S.P.spin = +q.get('spin'); syncForm(); }
    if (q.get('live') === '0') $('vLive').checked = false;
    if (q.get('dx')) { S.P.dx = +q.get('dx'); syncForm(); makeGrid(); }
    if (q.get('run') === 'quick') runQuick();
    if (q.get('run') === 'time') runTime();
  }
})();
