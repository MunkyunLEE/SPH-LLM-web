const f2 = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const tmin = (s) => (s == null ? '잠기지 않음' : `${f2(s / 60)}분`);

export function resultFacts(S) {
  const res = S.res;
  if (!res || res.live || !res.hmax) return null;
  const G = S.G;
  const A = G.dx * G.dx;
  let area = 0, hm = 0, at = -1, stored = 0;
  const h = res.frames.length ? res.frames[res.frames.length - 1].h : res.h;
  for (let c = 0; c < G.nx * G.ny; c++) {
    if (res.hmax[c] > S.P.hWet) area += A;
    if (res.hmax[c] > hm) { hm = res.hmax[c]; at = c; }
    stored += h[c] * A;
  }
  const out = res.kind === 'quick' ? res.quick.lost : Math.max(0, (res.vin || 0) + (res.v0 || 0) - stored);
  const loc = at >= 0 ? [G.org[0] + ((at % G.nx) + 0.5) * G.dx * 1000, G.org[1] + (Math.floor(at / G.nx) + 0.5) * G.dx * 1000] : null;
  return {
    kind: res.kind, t: res.t, area, hmax: hm, hmaxAt: loc, outflow: out,
    zones: (res.zoneRows || []).map((z) => ({ name: z.name, area: +z.area.toFixed(1), hmax: +z.hmax.toFixed(3), arrival_min: z.arr == null ? null : +(z.arr / 60).toFixed(2) })),
    structures: (res.aroundRows || []).map((z) => ({ name: z.name, wet: z.hmax > S.P.hWet, hmax: +z.hmax.toFixed(3), arrival_min: z.arr == null ? null : +(z.arr / 60).toFixed(2) })),
  };
}

export function answer(text, S) {
  const F = resultFacts(S);
  if (!F) return S.res && S.res.live ? '계산이 아직 진행 중입니다. 끝난 뒤 다시 물어봐 주세요.' : '아직 결과가 없습니다. 빠른 판정이나 시간 전개를 먼저 실행해 주세요.';
  const t = text.replace(/\s+/g, ' ');
  const wet = F.structures.filter((s) => s.wet);
  const g = [...F.structures, ...F.zones].map((x) => x.name).filter((n) => t.includes(n)).sort((a, b) => b.length - a.length)[0];
  if (g) {
    const s = F.structures.find((x) => x.name === g);
    if (s) return s.wet ? `${g} 주변은 최대 ${f2(s.hmax)} m 까지 잠겼고, ${F.kind === 'quick' ? '빠른 판정이라 시각은 없습니다' : `물이 처음 닿은 시각은 ${tmin(s.arrival_min == null ? null : s.arrival_min * 60)} 입니다`}.` : `${g} 주변에는 물이 닿지 않았습니다 (판정 수심 ${f2(S.P.hWet * 1000)} mm 기준).`;
    const z = F.zones.find((x) => x.name === g);
    return `${g} 구역은 ${f2(z.area)} m² 가 잠겼고 최대 수심은 ${f2(z.hmax)} m 입니다${z.arrival_min != null ? `, 침수 시작 ${f2(z.arrival_min)}분` : ''}.`;
  }
  if (/몇\s*(동|개|채)|건물.*(잠|침수|물)|구조물.*(잠|침수)/.test(t)) {
    if (!F.structures.length) return '구조물로 지정된 그룹이 없습니다.';
    const list = wet.sort((a, b) => b.hmax - a.hmax).slice(0, 8).map((s) => `${s.name} ${f2(s.hmax)} m`).join(', ');
    return wet.length ? `구조물 ${F.structures.length}개 중 ${wet.length}개 주변에 물이 닿았습니다. 깊은 순: ${list}${wet.length > 8 ? ' 외' : ''}.` : `구조물 ${F.structures.length}개 모두 물이 닿지 않았습니다.`;
  }
  if (/먼저|순서|처음|빨리/.test(t)) {
    if (F.kind === 'quick') return '빠른 판정은 최종 상태만 계산해서 잠기는 순서는 알 수 없습니다. 시간 전개를 실행해 주세요.';
    const all = [...F.structures.filter((s) => s.arrival_min != null), ...F.zones.filter((z) => z.arrival_min != null)].sort((a, b) => a.arrival_min - b.arrival_min).slice(0, 6);
    if (!all.length) return '물이 닿은 구역이나 구조물이 없습니다.';
    return '먼저 잠기는 순서: ' + all.map((x) => `${x.name} ${f2(x.arrival_min)}분`).join(' → ') + '.';
  }
  if (/나갔|빠져|유출|넘쳤|얼마나/.test(t)) return F.kind === 'quick' ? `빠른 판정 기준 영역 밖으로 ${f2(F.outflow)} m³ 가 나갔습니다.` : `계산 영역 밖(열린 경계)과 배수구로 나간 물은 약 ${f2(F.outflow)} m³ 입니다.`;
  if (/면적|넓이|범위/.test(t)) return `침수 면적은 ${f2(F.area)} m² 입니다 (최대 수심 ${f2(S.P.hWet * 1000)} mm 초과 기준).`;
  if (/수심|깊/.test(t)) return `최대 수심은 ${f2(F.hmax)} m 이고, 위치는 (${f2(F.hmaxAt[0] / 1000)}, ${f2(F.hmaxAt[1] / 1000)}) m 입니다.`;
  return null;
}
