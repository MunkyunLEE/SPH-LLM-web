import { SWEGPU, gpuAvailable, isSoftware } from './swe_gpu.js';

export async function createRunner(G, cfg, device = 'auto') {
  if (device !== 'cpu') {
    const a = await gpuAvailable();
    if (a && (device === 'gpu' || !isSoftware(a))) {
      const s = await SWEGPU.create(G, cfg, a);
      return new GPURunner(s);
    }
    if (device === 'gpu') throw new Error('이 브라우저에서 WebGPU 를 쓸 수 없습니다. 계산 장치를 CPU 로 바꿔 주세요.');
  }
  const r = new CPURunner();
  await r.init(G, cfg);
  return r;
}

class GPURunner {
  constructor(s) {
    this.s = s;
    this.kind = 'GPU';
    this.label = 'WebGPU ' + (s.adapterInfo || '');
    this.k = 32;
  }
  get t() { return this.s.t; }
  async advance(ms, read) {
    const t0 = performance.now();
    let n = 0;
    while (performance.now() - t0 < ms) {
      const a = performance.now();
      const s0 = this.s.steps;
      await this.s.advance(this.k);
      n += this.s.steps - s0;
      const el = performance.now() - a;
      if (el < ms * 0.3 && this.k < 4096) this.k *= 2;
      else if (el > ms && this.k > 4) this.k = Math.max(4, this.k >> 1);
      if (this.s.dt <= 0) break;
    }
    const out = { t: this.s.t, dt: this.s.dt, steps: this.s.steps, vin: this.s.vin, n };
    if (read) Object.assign(out, await this.s.read(true));
    return out;
  }
  destroy() { this.s.destroy(); }
}

class CPURunner {
  constructor() {
    this.kind = 'CPU';
    this.label = 'CPU (Worker)';
    this._t = 0;
  }
  get t() { return this._t; }
  init(G, cfg) {
    this.w = new Worker(new URL('./swe_worker.js', import.meta.url), { type: 'module' });
    const g = { nx: G.nx, ny: G.ny, dx: G.dx, bed: G.bed, crestX: G.crestX, crestY: G.crestY };
    return new Promise((res, rej) => {
      this.w.onmessage = (e) => (e.data.type === 'ready' ? res() : null);
      this.w.onerror = (e) => rej(new Error(e.message));
      this.w.postMessage({ type: 'init', G: g, cfg });
    });
  }
  advance(ms, read) {
    return new Promise((res) => {
      this.w.onmessage = (e) => {
        this._t = e.data.t;
        res(e.data);
      };
      this.w.postMessage({ type: 'advance', ms, read });
    });
  }
  destroy() { this.w.terminate(); }
}
