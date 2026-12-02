import { WALL } from './grid.js';

export function polyCells(G, poly) {
  const P = poly.map(([X, Y]) => [(X - G.org[0]) / 1000, (Y - G.org[1]) / 1000]);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const out = [];
  const i0 = Math.max(0, Math.floor(x0 / G.dx)), i1 = Math.min(G.nx - 1, Math.floor(x1 / G.dx));
  const j0 = Math.max(0, Math.floor(y0 / G.dx)), j1 = Math.min(G.ny - 1, Math.floor(y1 / G.dx));
  for (let j = j0; j <= j1; j++) {
    const py = (j + 0.5) * G.dx;
    for (let i = i0; i <= i1; i++) {
      const px = (i + 0.5) * G.dx;
      let inside = false;
      for (let a = 0, b = P.length - 1; a < P.length; b = a++) {
        const [xa, ya] = P[a], [xb, yb] = P[b];
        if ((ya > py) !== (yb > py) && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) inside = !inside;
      }
      const c = j * G.nx + i;
      if (inside && G.bed[c] < WALL * 0.5) out.push(c);
    }
  }
  return out;
}

export function baseLevel(G, cells) {
  const set = new Uint8Array(G.nx * G.ny);
  for (const c of cells) set[c] = 1;
  let L = Infinity;
  for (const c of cells) {
    const i = c % G.nx, j = (c - i) / G.nx;
    const edge = i === 0 || j === 0 || i === G.nx - 1 || j === G.ny - 1 || !set[c - 1] || !set[c + 1] || !set[c - G.nx] || !set[c + G.nx];
    if (edge) L = Math.min(L, G.bed[c]);
  }
  return L;
}

export function zoneSetup(G, zones) {
  const N = G.nx * G.ny;
  let h0 = null;
  const out = [];
  for (const z of zones) {
    const cells = polyCells(G, z.poly);
    if (!cells.length) continue;
    const L0 = baseLevel(G, cells);
    h0 = h0 || new Float64Array(N);
    let v0 = 0;
    for (const c of cells) {
      const d = Math.max(0, L0 - G.bed[c]);
      h0[c] = Math.max(h0[c], d);
      v0 += d * G.dx * G.dx;
    }
    const tr = Math.max(1, z.tRise ?? 600);
    out.push({ cells, L0, v0, stage: { cells, level: [[0, L0], [tr, L0 + (z.rise ?? 0)], [1e9, L0 + (z.rise ?? 0)]] } });
  }
  return { h0, zones: out };
}
