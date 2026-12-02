import { writeFileSync, mkdirSync } from 'node:fs';
import { Obj } from './objkit.mjs';

const dir = new URL('../examples/', import.meta.url);
mkdirSync(dir, { recursive: true });

function shifted(o, off) {
  const out = new Obj();
  out.out = o.out.map((l) => {
    if (!l.startsWith('v ')) return l;
    const p = l.slice(2).split(' ').map(Number);
    return `v ${+(p[0] + off[0]).toFixed(2)} ${+(p[1] + off[1]).toFixed(2)} ${+(p[2] + off[2]).toFixed(2)}`;
  });
  return out.out.join('\n') + '\n';
}

const presets = [];

{
  const o = new Obj();
  const z = (x, y) => 4 + 0.018 * x + 0.00012 * (y - 150) ** 2 - 1.6 * Math.exp(-((x - 120) ** 2 + (y - 95) ** 2) / 900) + 0.7 * Math.exp(-((x - 200) ** 2) / 300) * (y > 60 && y < 240 ? 1 : 0.2);
  o.group('terrain');
  o.heightfield(0, 0, 400, 300, 80, 60, z);
  const blds = [[60, 150, 22, 16, 12], [95, 190, 18, 14, 9], [150, 120, 25, 18, 15], [70, 60, 16, 16, 9], [250, 210, 20, 15, 12]];
  blds.forEach(([x, y, w, d, h], k) => {
    o.group('building_' + String.fromCharCode(65 + k));
    const b = z(x, y) - 1;
    o.box(x - w / 2, y - d / 2, b, x + w / 2, y + d / 2, b + 1 + h);
  });
  o.group('piloti_P');
  const pz = z(160, 200);
  o.box(148, 190, pz + 4, 172, 210, pz + 16);
  for (const [x, y] of [[149, 191], [170, 191], [149, 208], [170, 208]]) o.box(x, y, pz - 1, x + 1.2, y + 1.2, pz + 4);
  o.group('levee');
  for (let k = 0; k < 20; k++) {
    const y0 = 60 + k * 9;
    if (k === 9 || k === 10) continue;
    o.box(206, y0, z(206, y0) - 0.5, 206.6, y0 + 9, z(206, y0) + 1.6);
  }
  const off = [352000, 118000, 21500];
  writeFileSync(new URL('outdoor_valley.obj', dir), shifted(o, off));
  presets.push({
    id: 'outdoor_valley', name: '① 실외 지형 — 하천 범람 (400 × 300 m)', file: 'outdoor_valley.obj', unit: 'mm',
    dx: 2, overlap: 0.5, open: true, n: 0.035, tEnd: 2400, hWet: 0.02,
    sources: [{ x: off[0] + 330000, y: off[1] + 150000, r: 6, mode: 'flow', Q: 3000, dur: 1200 }],
    drains: [], probes: [[off[0] + 120000, off[1] + 95000], [off[0] + 60000, off[1] + 175000]],
    note: '상류에서 3 m³/s 로 20분간 넘침. 둑(levee, 높이 1.6 m) 가운데 18 m 가 터져 있어, 그 틈으로 저지대 웅덩이와 건물 사이로 퍼지는지 봅니다. 필로티 건물 아래로는 물이 지나갑니다.',
  });
}

{
  const o = new Obj();
  const rooms = [['floor_room_A', 0, 0, 10, 10], ['floor_room_B', 10, 0, 20, 10], ['floor_room_C', 20, 0, 30, 10], ['floor_corridor', 0, 10, 30, 16]];
  for (const [n, x0, y0, x1, y1] of rooms) {
    o.group(n);
    o.heightfield(x0, y0, x1, y1, 1, 1, () => 0);
  }
  o.group('walls');
  const t = 0.2, H = 3;
  o.box(-t, -t, 0, 30 + t, 0, H);
  o.box(-t, 16, 0, 30 + t, 16 + t, H);
  o.box(-t, 0, 0, 0, 16, H);
  o.box(30, 0, 0, 30 + t, 16, H);
  o.box(9.9, 0, 0, 10.1, 10, H);
  o.box(19.9, 0, 0, 20.1, 10, H);
  const doors = [[4, 5], [14, 15], [24, 25]];
  let xa = 0;
  for (const [a, b] of doors) {
    o.box(xa, 9.9, 0, a, 10.1, H);
    o.box(a, 9.9, 2.1, b, 10.1, H);
    xa = b;
  }
  o.box(xa, 9.9, 0, 30, 10.1, H);
  o.group('door_sill_C');
  o.box(24, 9.9, 0, 25, 10.1, 0.03);
  o.group('cabinet');
  o.box(26, 2, 0, 29, 3, 2);
  const off = [118000, 45000, 8400];
  writeFileSync(new URL('indoor_floor.obj', dir), shifted(o, off));
  presets.push({
    id: 'indoor_floor', name: '② 실내 한 층 — 천장 배관 파열 (30 × 16 m)', file: 'indoor_floor.obj', unit: 'mm',
    dx: 0.1, overlap: 0.5, open: false, n: 0.012, tEnd: 2400, hWet: 0.005,
    sources: [{ x: off[0] + 3000, y: off[1] + 3000, r: 0.3, mode: 'flow', Q: 5, dur: 1200 }],
    drains: [{ x: off[0] + 28000, y: off[1] + 13000, Q: 0.5 }], probes: [[off[0] + 15000, off[1] + 5000], [off[0] + 25000, off[1] + 5000]],
    note: '실 A 천장 배관에서 5 L/s 로 20분 누수 (6 m³). 문 세 곳과 C 실 문턱(3 cm), 복도 배수구(0.5 L/s)를 거쳐 어느 실부터 차는지 봅니다. 벽 두께 0.2 m, 격자 0.1 m.',
  });
}

{
  const o = new Obj();
  const z = (x, y) => 2 + 0.012 * y + 0.004 * x - 1.8 * Math.exp(-((((x - 112) / 14) ** 2 + ((y - 80) / 10) ** 2) ** 2));
  o.group('ground');
  o.heightfield(0, 0, 240, 180, 48, 36, z);
  const towers = [['tower_101', 40, 40, 15, 45, 40], ['tower_102', 90, 40, 15, 45, 40], ['tower_103', 180, 50, 45, 15, 35]];
  for (const [n, x, y, w, d, h] of towers) {
    o.group(n);
    o.box(x - w / 2, y - d / 2, z(x, y) - 1.5, x + w / 2, y + d / 2, z(x, y) + h);
  }
  o.group('tower_104_piloti');
  const pz = z(140, 105);
  o.box(125, 98, pz + 5, 155, 112, pz + 30);
  for (let x = 126; x < 155; x += 9.5) for (const y of [99, 110]) o.box(x, y, pz - 1, x + 1, y + 1, pz + 5);
  o.group('retaining_wall');
  o.box(20, 125, z(20, 125) - 0.5, 96, 125.3, z(96, 125) + 1.2);
  o.group('tank');
  o.box(95, 160, z(100, 165), 105, 170, z(100, 165) + 8);
  const off = [205000, 330000, 14000];
  writeFileSync(new URL('site_tank.obj', dir), shifted(o, off));
  presets.push({
    id: 'site_tank', name: '③ 단지 + 건물 — 저수조 붕괴 (240 × 180 m)', file: 'site_tank.obj', unit: 'mm',
    dx: 1, overlap: 0.5, open: true, n: 0.016, tEnd: 900, hWet: 0.01, roles: { tank: 'ignore' },
    sources: [{ x: off[0] + 100000, y: off[1] + 165000, r: 8, mode: 'volume', V: 2000, T: 0 }],
    drains: [], probes: [[off[0] + 140000, off[1] + 105000], [off[0] + 112000, off[1] + 80000]],
    note: '언덕 위 저수조(2,000 m³)가 한꺼번에 터지는 경우. 밀려오는 흐름이 옹벽(1.2 m)과 동 사이, 필로티 동 아래를 지나 102·103동 사이 성큰 광장(깊이 약 1.8 m)에 고이는지 봅니다. 저수조 형상은 계산에서 뺐습니다 (역할: 무시).',
  });
}

{
  const o = new Obj();
  const yc = (x) => 180 + 28 * Math.sin(x / 75);
  const z = (x, y) => {
    const valley = 2 + 0.008 * x;
    const side = 36 * (1 - Math.exp(-(((y - 180) / 105) ** 2))) + 6 * Math.sin(x / 47) * Math.sin(y / 39) * (1 - Math.exp(-(((y - 180) / 80) ** 2)));
    const ch = 3 * Math.exp(-(((y - yc(x)) / 10) ** 4));
    const u = Math.min(1, Math.max(0, (x - 462) / 38));
    return valley + side - ch * (1 - u) + 24 * u * u * (3 - 2 * u);
  };
  o.group('terrain');
  o.heightfield(0, 0, 500, 360, 125, 90, z);
  const bank = z(400, 140);
  const lake = 2 + 0.008 * 400 + 7;
  o.group('dam');
  const g0 = yc(400) - 9, g1 = yc(400) + 9;
  o.box(396, 40, 0, 404, g0, lake + 5);
  o.box(396, g1, 0, 404, 320, lake + 5);
  o.group('spillway');
  o.box(396, g0, 0, 404, g1, lake);
  const houses = [[70, 150], [95, 128], [120, 160], [150, 135], [175, 168], [205, 140], [235, 122], [110, 205], [160, 215], [260, 210]];
  houses.forEach(([x, y], k) => {
    o.group('house_' + String(k + 1).padStart(2, '0'));
    const b = z(x, y);
    o.box(x - 6, y - 5, b - 1, x + 6, y + 5, b + 7);
  });
  o.group('levee_left');
  for (let x = 140; x < 300; x += 8) {
    const y = yc(x + 4) - 16;
    o.box(x, y - 0.5, z(x + 4, y) - 0.5, x + 8, y + 0.5, z(x + 4, y) + 1.2);
  }
  const off = [418000, 205000, 31000];
  writeFileSync(new URL('river_reservoir.obj', dir), shifted(o, off));
  presets.push({
    id: 'river_reservoir', name: '④ 산지 하천 + 저수지 — 홍수 범람 (500 × 360 m)', file: 'river_reservoir.obj', unit: 'mm',
    dx: 2, overlap: 0.5, open: true, n: 0.035, tEnd: 2100, hWet: 0.03, order: 2, spin: 600, tint: 'mud',
    bc: { W: 'open', E: 'wall', S: 'wall', N: 'wall' },
    lakes: [{ x0: off[0] + 404000, y0: off[1], x1: off[0] + 500000, y1: off[1] + 360000, z: off[2] + lake * 1000 }],
    sources: [{ line: [[off[0] + 455000, off[1] + (yc(455) - 45) * 1000], [off[0] + 455000, off[1] + (yc(455) + 45) * 1000]], depthRef: 4, mode: 'table', table: [[0, 40], [300, 40], [900, 700], [1500, 700], [2100, 150]] }],
    drains: [], probes: [[off[0] + 120000, off[1] + 160000], [off[0] + 380000, off[1] + yc(380) * 1000]],
    note: '양쪽 산 높이 약 35 m 인 계곡. 평상시 유량(40 m³/s)으로 10분간 강을 먼저 흐르게 한 뒤, 상류 단면으로 홍수(최대 700 m³/s)가 들어와 저수지 여수로를 넘치고, 사행 하도를 넘어 범람원 마을(집 10채)과 낮은 제방 쪽으로 퍼지는 과정을 봅니다. 하류(서쪽) 경계만 열림입니다.',
  });
}

{
  const o = new Obj();
  const C = [300, 330];
  const canyons = [[-Math.PI / 2, 0.96], [-0.5, 0.95], [2.8, 0.85]];
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const z = (x, y) => {
    const r = Math.hypot(x - C[0], y - C[1]);
    const th = Math.atan2(y - C[1], x - C[0]);
    const basin = 6 + 0.0003 * r * r;
    const low = 1 + 0.012 * y + 0.6 * Math.sin(x / 40) * Math.cos(y / 55);
    const base = basin + (low - basin) * sm(130, 230, r);
    let cf = 1;
    for (const [a, d] of canyons) {
      let dth = Math.atan2(Math.sin(th - a), Math.cos(th - a));
      cf -= d * Math.exp(-((dth / 0.11) ** 2)) * (r > 120 ? 1 : 0.4);
    }
    const ring = 30 * Math.exp(-(((r - 150) / 20) ** 2)) * Math.max(0.03, cf);
    const hills = 6 * Math.exp(-(((r - 150) / 60) ** 2)) * (0.5 + 0.5 * Math.sin(3 * th + 1)) * Math.max(0.1, cf);
    return base + ring + hills;
  };
  o.group('terrain');
  o.heightfield(0, 0, 600, 520, 150, 130, z);
  const blds = [];
  for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) blds.push([200 + i * 45, 40 + j * 38, 16, 12, 9 + ((i + j) % 3) * 4]);
  for (const [x, y] of [[505, 165], [540, 205], [500, 240], [560, 150]]) blds.push([x, y, 14, 12, 8]);
  for (const [x, y] of [[90, 380], [60, 420], [120, 430]]) blds.push([x, y, 14, 12, 8]);
  blds.forEach(([x, y, w, d, h], k) => {
    o.group('bld_' + String(k + 1).padStart(2, '0'));
    const b = z(x, y);
    o.box(x - w / 2, y - d / 2, b - 1, x + w / 2, y + d / 2, b + h);
  });
  const off = [512000, 274000, 42000];
  writeFileSync(new URL('basin_overflow.obj', dir), shifted(o, off));
  const poly = [];
  for (let k = 0; k < 28; k++) {
    const a = (2 * Math.PI * k) / 28;
    poly.push([off[0] + (C[0] + 112 * Math.cos(a)) * 1000, off[1] + (C[1] + 112 * Math.sin(a)) * 1000]);
  }
  presets.push({
    id: 'basin_overflow', name: '⑤ 산으로 둘러싸인 저수지 — 수위 상승 범람 (600 × 520 m)', file: 'basin_overflow.obj', unit: 'mm',
    dx: 2.5, overlap: 0.5, open: true, n: 0.035, tEnd: 2400, hWet: 0.03, order: 1, tint: 'mud',
    bc: { W: 'open', E: 'open', S: 'open', N: 'wall' },
    floodZones: [{ poly, rise: 5, tRise: 900 }],
    sources: [], drains: [], probes: [[off[0] + 300000, off[1] + 160000], [off[0] + 520000, off[1] + 200000]],
    note: '가운데 움푹한 저수지를 산이 둘러싸고, 사이사이 협곡 세 곳(안장 높이가 서로 다름)이 있습니다. 범람 영역(폴리라인) 안을 먼저 평평하게 채운 수면을 0 m 로 두고, 15분 동안 5 m 까지 올립니다. 낮은 협곡부터 넘쳐 아래 마을로 흐르는지 봅니다.',
  });
}

writeFileSync(new URL('presets.json', dir), JSON.stringify(presets, null, 1));
console.log(presets.map((p) => p.id).join(', '));
