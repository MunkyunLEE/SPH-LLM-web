export const SYSTEM = `You control a 2D shallow-water flood simulator (Outdoor mode) through JSON operations.
Reply with ONE JSON object only: {"ops": [...], "reply": "<short Korean sentence: what you did, or the answer, or what is unclear>"}.
Coordinates are Rhino world coordinates in mm (x east, y north). Lengths in the ops below are in meters unless noted. Never invent group names; use only MODEL.groups.
OPS:
 {"op":"set","key":"dx"|"overlap"|"n"|"tEnd"|"hWet"|"cfl"|"spin","value":number}   dx grid m, overlap 0~1, n Manning, tEnd s, hWet m, spin = initial-flow seconds
 {"op":"set","key":"order","value":1|2}  {"op":"set","key":"device","value":"auto"|"gpu"|"cpu"}  {"op":"set","key":"thin","value":true|false}
 {"op":"set","key":"bc","side":"W"|"E"|"S"|"N","value":"wall"|"open"|"level","z":mm(only for level)}
 {"op":"add","what":"source","pos":[x_mm,y_mm] or "at":{"group":G,"side":"N"|"S"|"E"|"W"|"C","dist":m},"mode":"volume","V":m3,"T":s(0=instant)}
 {"op":"add","what":"source", ...position..., "mode":"flow","Q":L/s,"dur":s,"t0":start delay s}
 {"op":"add","what":"drain", ...position..., "Q":L/s}   {"op":"add","what":"probe", ...position...}
 {"op":"zone", ...center position..., "radius":m or "size":[w_m,h_m] or "pts":[[x_mm,y_mm],...], "rise":m, "tRise":s}   flood zone: fill flat to its lowest rim, then raise the level by rise over tRise
 {"op":"update","id":ID,"V"|"T"|"Q"|"dur"|"r"|"rise"|"tRise"|"t0":number,"scale":factor}   IDs from CASE, or "*last", "*zones", "*drains"
 {"op":"remove","id":ID}  {"op":"clear","what":"sources"|"drains"|"zones"|"probes"|"all"}
 {"op":"role","group":G,"role":"terrain"|"structure"|"ignore"}
 {"op":"run","mode":"quick"|"time"|"grid"}  {"op":"view","field":"water"|"h"|"hmax"|"arr"|"vmax"|"v","zScale":1~5}
Rules: change only what was asked. If the user asks a question about results, answer from RESULT in "reply" with "ops": []. If position, amount or duration is missing, return "ops": [] and ask in "reply". Keep replies in polite Korean (존댓말).
Example: "building_A 남쪽 5 m 에서 30 L/s 로 10분 새" -> {"ops":[{"op":"add","what":"source","at":{"group":"building_A","side":"S","dist":5},"mode":"flow","Q":30,"dur":600}],"reply":"building_A 남쪽 5 m 지점에 30 L/s, 10분 유입을 추가했습니다."}
Example: "저수지 수위 2 m 만 올리고 20분에 걸쳐" -> {"ops":[{"op":"update","id":"*zones","rise":2,"tRise":1200}],"reply":"범람 영역 상승을 2 m, 20분으로 바꿨습니다."}`;

export function cfgLoad() {
  try {
    return JSON.parse(localStorage.getItem('swe_llm') || '{}');
  } catch (e) {
    return {};
  }
}

export function cfgSave(c, keepKey) {
  try {
    localStorage.setItem('swe_llm', JSON.stringify({ ...c, key: keepKey ? c.key : '' }));
  } catch (e) {}
}

export function configured(c) {
  return !!(c && c.url && c.model);
}

function extract(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  try {
    return JSON.parse(s);
  } catch (e) {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('LLM 응답에서 JSON 을 찾지 못했습니다');
}

export async function ask(c, ctx, text, history = [], error = null, signal) {
  const msgs = [{ role: 'system', content: SYSTEM }, { role: 'user', content: ctx }];
  for (const h of history.slice(-6)) msgs.push(h);
  msgs.push({ role: 'user', content: text });
  if (error) msgs.push({ role: 'user', content: `The previous ops failed validation: ${error}\nReturn corrected JSON.` });
  const headers = { 'Content-Type': 'application/json' };
  if (c.key) headers.Authorization = 'Bearer ' + c.key;
  const url = c.url.replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + '/chat/completions';
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify({ model: c.model, messages: msgs, temperature: 0, stream: false, response_format: { type: 'json_object' } }) });
  } catch (e) {
    throw new Error(`연결 실패 (${e.message}). 주소, 네트워크, CORS 허용 여부를 확인해 주세요`);
  }
  if (!r.ok) throw new Error(`LLM 오류 ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const content = j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : '';
  const d = extract(content);
  if (d.ops != null && !Array.isArray(d.ops)) throw new Error('ops 가 배열이 아닙니다');
  return { ops: d.ops || [], reply: String(d.reply || '') };
}

export function context(S, facts) {
  const m = S.model;
  const groups = m ? m.groups.map((g, i) => {
    const b = S.boxes && S.boxes[g];
    return { name: g, role: S.roles[i], center_mm: b ? [Math.round((b[0] + b[3]) / 2), Math.round((b[1] + b[4]) / 2)] : null, size_m: b ? [+((b[3] - b[0]) / 1000).toFixed(1), +((b[4] - b[1]) / 1000).toFixed(1), +((b[5] - b[2]) / 1000).toFixed(1)] : null };
  }) : [];
  const model = m ? { groups, bbox_mm: [m.lo.map(Math.round), m.hi.map(Math.round)] } : null;
  const P = S.P;
  const cs = {
    params: { dx: P.dx, overlap: P.overlap, n: P.n, tEnd: P.tEnd, hWet: P.hWet, order: P.order, spin: P.spin, bc: P.bc, device: P.device },
    grid: S.G ? { nx: S.G.nx, ny: S.G.ny, dx: S.G.dx } : null,
    sources: S.sources.map((s) => ({ id: s.id, mode: s.mode, pos_mm: s.line ? null : [Math.round(s.x), Math.round(s.y)], V: s.V, T: s.T, Q: s.Q, dur: s.dur, r: s.r, t0: s.t0 || 0 })),
    drains: S.drains.map((d) => ({ id: d.id, pos_mm: [Math.round(d.x), Math.round(d.y)], Q: d.Q })),
    zones: S.zones.map((z) => ({ id: z.id, vertices: z.pts.length, rise: z.rise, tRise: z.tRise })),
    probes: S.probes.map((p) => ({ id: p.id, pos_mm: [Math.round(p.x), Math.round(p.y)] })),
  };
  let s = 'MODEL: ' + JSON.stringify(model) + '\nCASE: ' + JSON.stringify(cs);
  if (facts) s += '\nRESULT: ' + JSON.stringify(facts).slice(0, 6000);
  return s;
}
