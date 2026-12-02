const NUM = '([-+]?\\d+(?:\\.\\d+)?)';
const TUNIT = { 초: 1, s: 1, sec: 1, 분: 60, min: 60, 시간: 3600, h: 3600 };
const LUNIT = { mm: 0.001, cm: 0.01, m: 1 };
const KNUM = { 두: 2, 세: 3, 네: 4, 다섯: 5, 열: 10, 반: 0.5 };
const SIDEW = { 북: 'N', 남: 'S', 동: 'E', 서: 'W', 뒤: 'N', 앞: 'S' };

function durAfter(text, after) {
  const re = new RegExp(NUM + '\\s*(초|분|시간|sec|min|s|h)(?![a-zA-Z])', 'g');
  let m;
  while ((m = re.exec(text))) if (m.index > after) return { v: +m[1] * TUNIT[m[2]], i: m.index, raw: m[0] };
  return null;
}

function toLps(v, u) {
  const k = u.toLowerCase();
  if (k === 'm³/s') return v * 1000;
  if (k === 'm³/h') return (v * 1000) / 3600;
  if (k === 'l/min' || k === 'lpm') return v / 60;
  return v;
}

function findGroup(t, groups) {
  let best = null;
  for (const g of groups || []) if (g && t.includes(g) && (!best || g.length > best.length)) best = g;
  return best;
}

export function isQuestion(t) {
  return /[?？]|어디|몇\s*(동|개|분|m|미터|곳)|언제|얼마|최대\s*수심은|잠기나|잠겼|넘쳤|나갔|알려\s*줘|뭐야|인가요/.test(t) && !/(해\s*줘|올려|넣어|추가|만들어|실행|돌려|바꿔|설정|열어|막아)/.test(t);
}

export function parse(text, ctx = {}) {
  const t = text.replace(/㎥|m\^?3|세제곱\s*미터|입방\s*미터/g, 'm³').replace(/ℓ|리터/g, 'L').replace(/\s+/g, ' ').trim();
  const ops = [];
  const notes = [];
  let run = null;
  let undo = false;
  let pos = null;
  let at = null;
  const pm = t.match(new RegExp('\\(\\s*' + NUM + '\\s*,\\s*' + NUM + '(?:\\s*,\\s*' + NUM + ')?\\s*\\)\\s*(mm|cm|m)?'));
  if (pm) {
    const k = LUNIT[pm[4] || 'mm'] * 1000;
    pos = [+pm[1] * k, +pm[2] * k];
  }
  const grp = findGroup(t, ctx.groups);
  if (grp && !pos) {
    const after = t.slice(t.indexOf(grp) + grp.length);
    const sm = after.match(/^\s*(?:의|에서|쪽|건물|동)?\s*(북|남|동|서|앞|뒤)\s*(?:쪽|편)/);
    const dm = after.match(new RegExp(NUM + '\\s*(m|미터)\\s*(?:떨어진|밖|거리|앞|옆)'));
    at = { group: grp, side: sm ? SIDEW[sm[1]] : 'C', dist: dm ? +dm[1] : 3 };
  }
  if (isQuestion(t) && !/(m³|L\/s|격자|겹침|정확도|초기\s*흐름)/.test(t)) return { ops: [], run: null, undo: false, notes: [], question: true };
  if (/되돌려|되돌리|취소해|undo/i.test(t)) undo = true;
  let m;
  if ((m = t.match(new RegExp('격자\\s*(?:크기|간격)?\\s*(?:를|을)?\\s*' + NUM + '\\s*(mm|cm|m)(?![a-zA-Z])')))) ops.push({ op: 'set', key: 'dx', value: +m[1] * LUNIT[m[2]] });
  if ((m = t.match(new RegExp('겹침\\s*(?:기준|비율)?\\s*(?:을|를)?\\s*' + NUM + '\\s*%')))) ops.push({ op: 'set', key: 'overlap', value: +m[1] / 100 });
  if ((m = t.match(new RegExp('(?:manning|매닝|조도)\\s*(?:계수)?\\s*(?:n)?\\s*(?:=|을|를)?\\s*' + NUM, 'i')))) ops.push({ op: 'set', key: 'n', value: +m[1] });
  if ((m = t.match(new RegExp('(?:해석|계산)\\s*시간\\s*(?:을|를)?\\s*' + NUM + '\\s*(초|분|시간)')))) ops.push({ op: 'set', key: 'tEnd', value: +m[1] * TUNIT[m[2]] });
  if ((m = t.match(new RegExp('(?:침수\\s*)?(?:판정|기준)\\s*수심\\s*(?:을|를)?\\s*' + NUM + '\\s*(mm|cm|m)')))) ops.push({ op: 'set', key: 'hWet', value: +m[1] * LUNIT[m[2]] });
  if ((m = t.match(new RegExp('초기\\s*흐름\\s*(?:을|를)?\\s*' + NUM + '\\s*(초|분|시간)')))) ops.push({ op: 'set', key: 'spin', value: +m[1] * TUNIT[m[2]] });
  if (/초기\s*흐름\s*(?:없이|빼|끄|없애)/.test(t)) ops.push({ op: 'set', key: 'spin', value: 0 });
  if (/2\s*차(?:\s*정확도)?\s*(?:로|으로)/.test(t)) ops.push({ op: 'set', key: 'order', value: 2 });
  if (/1\s*차(?:\s*정확도)?\s*(?:로|으로)/.test(t)) ops.push({ op: 'set', key: 'order', value: 1 });
  const bcRe = /(서|동|남|북|모든|전체|전부)\s*(?:쪽)?\s*(?:바깥\s*)?경계\s*(?:를|을|는)?\s*(열어|열고|열림|열기|막아|막고|막힘|닫아|닫고|닫힘)/g;
  let bm;
  let sideBc = false;
  while ((bm = bcRe.exec(t))) {
    sideBc = true;
    const v = /열/.test(bm[2]) ? 'open' : 'wall';
    const sides = SIDEW[bm[1]] ? [SIDEW[bm[1]]] : ['W', 'E', 'S', 'N'];
    for (const sd of sides) ops.push({ op: 'set', key: 'bc', side: sd, value: v });
  }
  if (!sideBc) {
    if (/경계\s*(?:를|을)?\s*(?:열어|열림|열기|open)/i.test(t)) for (const sd of ['W', 'E', 'S', 'N']) ops.push({ op: 'set', key: 'bc', side: sd, value: 'open' });
    if (/경계\s*(?:를|을)?\s*(?:닫아|닫힘|닫기|막아|close)/i.test(t)) for (const sd of ['W', 'E', 'S', 'N']) ops.push({ op: 'set', key: 'bc', side: sd, value: 'wall' });
  }
  if (/얇은\s*벽\s*(?:처리)?\s*(?:꺼|끄|없이|off)/i.test(t)) ops.push({ op: 'set', key: 'thin', value: false });
  if (/얇은\s*벽\s*(?:처리)?\s*(?:켜|on)/i.test(t)) ops.push({ op: 'set', key: 'thin', value: true });
  if (/(?:gpu|지피유)\s*로/i.test(t)) ops.push({ op: 'set', key: 'device', value: 'gpu' });
  if (/(?:cpu|씨피유)\s*로/i.test(t)) ops.push({ op: 'set', key: 'device', value: 'cpu' });
  if (/(?:유입|유출원|누수|물)\s*(?:을|를)?\s*(?:전부|모두)\s*(?:삭제|지워)/.test(t)) ops.push({ op: 'clear', what: 'sources' });
  if (/배수구\s*(?:를|을)?\s*(?:전부|모두)\s*(?:삭제|지워)/.test(t)) ops.push({ op: 'clear', what: 'drains' });
  if (/범람\s*영역\s*(?:을|를)?\s*(?:전부|모두)\s*(?:삭제|지워)/.test(t)) ops.push({ op: 'clear', what: 'zones' });
  if (/배수구\s*(?:가|이)?\s*(?:막혔|막힌|막아|막혀)/.test(t)) ops.push({ op: 'update', id: '*drains', fields: { Q: 0 } });
  if ((m = t.match(/(두|세|네|다섯|열|반|\d+(?:\.\d+)?)\s*배(?!율)/)) && !/높이\s*(?:배율)?\s*(?:를|을)?\s*\d/.test(t)) {
    const k = KNUM[m[1]] ?? +m[1];
    ops.push({ op: 'update', id: '*last', fields: { scale: k } });
  }
  if ((m = t.match(new RegExp(NUM + '\\s*(초|분|시간)\\s*(?:뒤|후)\\s*(?:부터|에)')))) ops.push({ op: 'update', id: '*lastsrc', fields: { t0: +m[1] * TUNIT[m[2]] } });

  const zoneWord = /범람\s*영역|수위\s*(?:를|을)?\s*\+?\d|수위\s*상승/.test(t);
  if (zoneWord) {
    const rm = t.match(new RegExp('(?:수위|상승|높이)\\s*(?:를|을)?\\s*\\+?' + NUM + '\\s*(m|미터|cm)(?![a-zA-Z³])')) || t.match(new RegExp(NUM + '\\s*(m|미터|cm)(?![a-zA-Z³])\\s*(?:올려|상승|높여|까지)'));
    const rise = rm ? +rm[1] * (rm[2] === 'cm' ? 0.01 : 1) : null;
    const dm = durAfter(t, -1);
    const radm = t.match(new RegExp('반경\\s*' + NUM + '\\s*(m|미터)'));
    if ((at || pos) && radm) ops.push({ op: 'zone', ...(at ? { at } : { pos }), radius: +radm[1], rise: rise ?? 5, tRise: dm ? dm.v : 900 });
    else if (rise != null || dm) ops.push({ op: 'update', id: '*zones', fields: { ...(rise != null ? { rise } : {}), ...(dm ? { tRise: dm.v } : {}) } });
  }

  const vm = t.match(new RegExp(NUM + '\\s*(m³|톤|t\\b|L)(?!\\s*/)'));
  const qm = t.match(new RegExp(NUM + '\\s*(L/s|l/s|L/min|l/min|m³/s|m³/h|LPM)', 'i'));
  const isDrain = /배수구|배수\s*구|드레인|drain/i.test(t) && !/유입/.test(t);
  const where = at ? { at } : { pos };
  if (isDrain && qm) {
    ops.push({ op: 'add', what: 'drain', ...where, Q: toLps(+qm[1], qm[2]) });
  } else if (qm && !zoneWord) {
    const d = durAfter(t, qm.index);
    ops.push({ op: 'add', what: 'source', ...where, mode: 'flow', Q: toLps(+qm[1], qm[2]), dur: d ? d.v : null });
  } else if (vm && !zoneWord) {
    let V = +vm[1];
    if (vm[2] === 'L') V /= 1000;
    const instant = /순간|한꺼번에|한번에|즉시|터져|붕괴/.test(t);
    const d = durAfter(t, vm.index);
    ops.push({ op: 'add', what: 'source', ...where, mode: 'volume', V, T: instant ? 0 : d ? d.v : null });
  }
  if (/프로브|측정\s*점|관측\s*점/.test(t) && (at || pos) && /(추가|넣어|찍어|놔|둬)/.test(t)) ops.push({ op: 'add', what: 'probe', ...where });
  if ((m = t.match(/(최대\s*수심|도달\s*시간|최대\s*유속|유속|수심|사실적|물\s*표현)\s*(?:으로|로)?\s*(?:보여|봐|바꿔|표시)/))) {
    const f = { 최대수심: 'hmax', 도달시간: 'arr', 최대유속: 'vmax', 유속: 'v', 수심: 'h', 사실적: 'water', 물표현: 'water' }[m[1].replace(/\s/g, '')];
    ops.push({ op: 'view', field: f });
  }
  if ((m = t.match(new RegExp('높이\\s*(?:배율)?\\s*(?:를|을)?\\s*' + NUM + '\\s*배')))) ops.push({ op: 'view', zScale: +m[1] });

  if (/빠른\s*판정|최종\s*침수|어디까지\s*(?:잠기|차)/.test(t)) run = 'quick';
  else if (/(?:해석|시간\s*전개|시뮬레이션|계산)\s*(?:을|를)?\s*(?:실행|시작|돌려|해\s*줘|해줘|진행)/.test(t) || /^실행$|^돌려$/.test(t)) run = 'time';
  if (/격자\s*(?:를|을)?\s*(?:다시\s*)?(?:만들|생성)/.test(t)) run = run || 'grid';
  if (!ops.length && !run && !undo) notes.push('이해하지 못했습니다. 예: "50 m³ 넘쳐", "20 L/s 로 10분 동안", "범람 영역 수위 3 m 올려", "남쪽 경계 열어", "해석 실행"');
  return { ops, run, undo, notes, question: false };
}

export const CHIPS = ['이 위치에서 50 m³ 넘쳐', '20 L/s 로 10분 동안 새', '범람 영역 수위 3 m 올려', '남쪽 경계 열어', '2차 정확도로', '격자 1 m', '빠른 판정', '해석 실행', '어디가 먼저 잠겨?', '건물 몇 동 잠겨?'];
