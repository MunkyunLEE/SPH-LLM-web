export class Obj {
  constructor() {
    this.v = [];
    this.out = [];
  }
  group(name) {
    this.out.push(`g ${name}`);
  }
  vert(x, y, z) {
    this.v.push([x, y, z]);
    this.out.push(`v ${+(x * 1000).toFixed(2)} ${+(y * 1000).toFixed(2)} ${+(z * 1000).toFixed(2)}`);
    return this.v.length;
  }
  face(...ids) {
    this.out.push('f ' + ids.join(' '));
  }
  box(x0, y0, z0, x1, y1, z1) {
    const p = [];
    for (let k = 0; k < 8; k++) p.push(this.vert(k & 1 ? x1 : x0, k & 2 ? y1 : y0, k & 4 ? z1 : z0));
    const q = (a, b, c, d) => this.face(p[a], p[b], p[c], p[d]);
    q(0, 2, 3, 1); q(4, 5, 7, 6); q(0, 1, 5, 4); q(2, 6, 7, 3); q(0, 4, 6, 2); q(1, 3, 7, 5);
  }
  heightfield(x0, y0, x1, y1, n, m, f) {
    const id = [];
    for (let j = 0; j <= m; j++) for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = y0 + ((y1 - y0) * j) / m;
      id.push(this.vert(x, y, f(x, y)));
    }
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
      const a = id[j * (n + 1) + i], b = a + 1, c = id[(j + 1) * (n + 1) + i], d = c + 1;
      this.face(a, b, d);
      this.face(a, d, c);
    }
  }
  text() {
    return this.out.join('\n') + '\n';
  }
}
