const NUM = '([-+]?\\d+(?:\\.\\d+)?)';
const TUNIT = { 초: 1, s: 1, sec: 1, 분: 60, min: 60, 시간: 3600, h: 3600 };
const LUNIT = { mm: 0.001, cm: 0.01, m: 1 };

function dur(text, after) {
  const re = new RegExp(NUM + '\\s*(초|분|시간|sec|min|s|h)(?![a-zA-Z])', 'g');
  let m;
  const out = [];
  while ((m = re.exec(text))) out.push({ v: +m[1] * TUNIT[m[2]], i: m.index });
  if (after !== undefined) return out.find((d) => d.i > after);
  return out;
}

export function parse(text, ctx = {}) {
  const t = text.replace(/㎥|m\^?3|세제곱\s*미터|입방\s*미터/g, 'm³').replace(/ℓ|리터/g, 'L').replace(/\s+/g, ' ').trim();
  const ops = [];
  const notes = [];
  let run = null;
  let undo = false;
  let pos = null;
  const pm = t.match(new RegExp('\\(\\s*' + NUM + '\\s*,\\s*' + NUM + '(?:\\s*,\\s*' + NUM + ')?\\s*\\)\\s*(mm|cm|m)?'));
  if (pm) {
    const k = LUNIT[pm[4] || 'mm'] * 1000;
    pos = [+pm[1] * k, +pm[2] * k];
  }
  if (/되돌려|되돌리|취소해|undo/i.test(t)) undo = true;
  let m;
  if ((m = t.match(new RegExp('격자\\s*(?:크기|간격)?\\s*(?:를|을)?\\s*' + NUM + '\\s*(mm|cm|m)\\b')))) ops.push({ op: 'set', key: 'dx', value: +m[1] * LUNIT[m[2]] });
  if ((m = t.match(new RegExp('겹침\\s*(?:기준|비율)?\\s*(?:을|를)?\\s*' + NUM + '\\s*%')))) ops.push({ op: 'set', key: 'overlap', value: +m[1] / 100 });
  if ((m = t.match(new RegExp('(?:manning|매닝|조도)\\s*(?:계수)?\\s*(?:n)?\\s*(?:=|을|를)?\\s*' + NUM, 'i')))) ops.push({ op: 'set', key: 'n', value: +m[1] });
  if ((m = t.match(new RegExp('(?:해석|계산)\\s*시간\\s*(?:을|를)?\\s*' + NUM + '\\s*(초|분|시간)')))) ops.push({ op: 'set', key: 'tEnd', value: +m[1] * TUNIT[m[2]] });
  if ((m = t.match(new RegExp('(?:침수\\s*)?(?:판정|기준)\\s*수심\\s*(?:을|를)?\\s*' + NUM + '\\s*(mm|cm|m)')))) ops.push({ op: 'set', key: 'hWet', value: +m[1] * LUNIT[m[2]] });
  if (/경계\s*(?:를|을)?\s*(?:열어|열림|열기|open)/i.test(t)) ops.push({ op: 'set', key: 'open', value: true });
  if (/경계\s*(?:를|을)?\s*(?:닫아|닫힘|닫기|막아|close)/i.test(t)) ops.push({ op: 'set', key: 'open', value: false });
  if (/얇은\s*벽\s*(?:처리)?\s*(?:꺼|끄|없이|off)/i.test(t)) ops.push({ op: 'set', key: 'thin', value: false });
  if (/얇은\s*벽\s*(?:처리)?\s*(?:켜|on)/i.test(t)) ops.push({ op: 'set', key: 'thin', value: true });
  if (/(?:gpu|지피유)\s*로/i.test(t)) ops.push({ op: 'set', key: 'device', value: 'gpu' });
  if (/(?:cpu|씨피유)\s*로/i.test(t)) ops.push({ op: 'set', key: 'device', value: 'cpu' });
  if (/(?:유입|유출원|누수|물)\s*(?:을|를)?\s*(?:전부|모두)\s*(?:삭제|지워)/.test(t)) ops.push({ op: 'clear', what: 'sources' });
  if (/배수구\s*(?:를|을)?\s*(?:전부|모두)\s*(?:삭제|지워)/.test(t)) ops.push({ op: 'clear', what: 'drains' });
  const vm = t.match(new RegExp(NUM + '\\s*(m³|톤|t\\b|L)(?!\\s*/)'));
  const qm = t.match(new RegExp(NUM + '\\s*(L/s|l/s|L/min|l/min|m³/s|m³/h|리터/초|LPM)', 'i'));
  const isDrain = /배수구|배수\s*구|드레인|drain/i.test(t) && !/유입/.test(t);
  if (isDrain && qm) {
    ops.push({ op: 'add', what: 'drain', pos, Q: toLps(+qm[1], qm[2]) });
  } else if (qm) {
    const d = dur(t, qm.index);
    ops.push({ op: 'add', what: 'source', pos, mode: 'flow', Q: toLps(+qm[1], qm[2]), dur: d ? d.v : null });
  } else if (vm) {
    let V = +vm[1];
    if (vm[2] === 'L') V /= 1000;
    const instant = /순간|한꺼번에|한번에|즉시|터져|붕괴/.test(t);
    const d = dur(t, vm.index);
    ops.push({ op: 'add', what: 'source', pos, mode: 'volume', V, T: instant ? 0 : d ? d.v : null });
  }
  if (/빠른\s*판정|최종\s*침수|어디까지\s*(?:잠기|차)/.test(t)) run = 'quick';
  else if (/(?:해석|시간\s*전개|시뮬레이션|계산)\s*(?:을|를)?\s*(?:실행|시작|돌려|해\s*줘|해줘|진행)/.test(t) || /^실행$|^돌려$/.test(t)) run = 'time';
  if (/격자\s*(?:를|을)?\s*(?:다시\s*)?(?:만들|생성)/.test(t)) run = run || 'grid';
  if (!ops.length && !run && !undo) notes.push('이해하지 못했습니다. 예: "50 m³ 넘쳐", "20 L/s 로 10분 동안", "격자 1 m", "해석 실행"');
  return { ops, run, undo, notes };
}

function toLps(v, u) {
  const k = u.toLowerCase();
  if (k === 'm³/s') return v * 1000;
  if (k === 'm³/h') return (v * 1000) / 3600;
  if (k === 'l/min' || k === 'lpm') return v / 60;
  return v;
}

export const CHIPS = ['이 위치에서 50 m³ 넘쳐', '20 L/s 로 10분 동안 새', '500 m³ 가 순간 붕괴', '격자 1 m', '겹침 기준 40%', '해석 시간 30분', '빠른 판정', '해석 실행'];
