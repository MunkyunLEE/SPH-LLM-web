import { NOCREST } from '../js/grid.js';

export function synthGrid(nx, ny, dx, bedFn) {
  const N = nx * ny;
  const bed = new Float32Array(N);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) bed[j * nx + i] = bedFn((i + 0.5) * dx, (j + 0.5) * dx, i, j);
  return {
    nx, ny, dx, org: [0, 0, 0], bed, ground: bed.slice(), zone: new Int16Array(N), solid: new Uint8Array(N),
    crestX: new Float32Array((nx - 1) * ny).fill(NOCREST), crestY: new Float32Array(nx * (ny - 1)).fill(NOCREST),
  };
}

export function ritter(x, t, x0, h0, g = 9.81) {
  const c0 = Math.sqrt(g * h0);
  const xa = x0 - c0 * t;
  const xb = x0 + 2 * c0 * t;
  if (x <= xa) return h0;
  if (x >= xb) return 0;
  const r = 2 * c0 - (x - x0) / t;
  return (r * r) / (9 * g);
}

export function stoker(x, t, x0, hl, hr, g = 9.81) {
  const cl = Math.sqrt(g * hl);
  const cr = Math.sqrt(g * hr);
  let cm = 0.5 * (cl + cr);
  const f = (c) => {
    const s = (c * c) / cr;
    return -8 * cr * cr * c * c * (cl - c) ** 2 + (c * c - cr * cr) ** 2 * (c * c + cr * cr);
  };
  let a = cr + 1e-9, b = cl - 1e-9;
  for (let k = 0; k < 200; k++) {
    cm = 0.5 * (a + b);
    if (f(a) * f(cm) <= 0) b = cm; else a = cm;
  }
  const hm = (cm * cm) / g;
  const um = 2 * (cl - cm);
  const S = (2 * cm * cm * (cl - cm)) / (cm * cm - cr * cr);
  const xa = x0 - cl * t;
  const xb = x0 + (2 * cl - 3 * cm) * t;
  const xs = x0 + S * t;
  if (x <= xa) return hl;
  if (x <= xb) {
    const r = 2 * cl - (x - x0) / t;
    return (r * r) / (9 * g);
  }
  if (x <= xs) return hm;
  return hr;
}

export const results = [];
export function check(name, ok, detail) {
  results.push({ name, ok, ...detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
}
