import { SWECPU } from './swe_cpu.js';

let s = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    s = new SWECPU(m.G, m.cfg);
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'advance') {
    const t0 = performance.now();
    let n = 0;
    while (s.t < s.cfg.tEnd - 1e-9 && performance.now() - t0 < m.ms) {
      s.step();
      n++;
    }
    const out = { type: 'state', t: s.t, dt: s.dt, steps: s.steps, vin: s.vin, n };
    if (m.read) {
      out.h = Float32Array.from(s.h);
      out.hu = Float32Array.from(s.hu);
      out.hv = Float32Array.from(s.hv);
      out.hmax = s.hmax.slice();
      out.arr = s.arr.slice();
      out.vmax = s.vmax.slice();
      out.balance = s.balance();
    }
    self.postMessage(out);
  }
};
