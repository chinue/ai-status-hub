// DESIGN: v2-test-design.md#cost-curve-vertical-grid
import { expect } from 'chai';

import { buildCostCurveGridLines as buildGrid } from '../src/calc';

describe('Cost curve grid positions', () => {
  const hour = 3600000;
  it('anchors half-hour lines to the selected window, including non-round start times', () => {
    const start = Date.parse('2026-12-01T08:07:13+08:00');
    const lines = buildGrid(start, start + 5 * hour, '5h');
    expect(lines).to.have.length(11);
    expect(lines.map((line: any) => line.timeMs)).to.deep.equal(Array.from({ length: 11 }, (_, i) => start + i * hour / 2));
    expect(lines.map((line: any) => line.dashed)).to.deep.equal(Array.from({ length: 11 }, (_, i) => i % 2 === 1));
  });
  it('uses hourly alternation for DeepSeek daily charts and solid daily lines for weekly charts', () => {
    const daily = buildGrid(0, 24 * hour, '5h', true);
    expect(daily).to.have.length(25);
    expect(daily[1]).to.deep.equal({ timeMs: hour, dashed: true });
    expect(daily[24]).to.deep.equal({ timeMs: 24 * hour, dashed: false });
    for (const deepseek of [false, true]) {
      const weekly = buildGrid(0, 168 * hour, '7d', deepseek);
      expect(weekly).to.deep.equal(Array.from({ length: 8 }, (_, i) => ({ timeMs: i * 24 * hour, dashed: false })));
    }
  });
  it('rejects invalid ranges and never draws past a partial interval', () => {
    for (const [start, end] of [[NaN, hour], [0, Infinity], [hour, 0], [0, 0]]) {
      expect(buildGrid(start, end, '5h')).to.deep.equal([]);
    }
    expect(buildGrid(0, 0.75 * hour, '5h')).to.deep.equal([
      { timeMs: 0, dashed: false }, { timeMs: hour / 2, dashed: true },
    ]);
  });
});
