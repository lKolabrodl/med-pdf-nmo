import {dot, same, subsets, type SetInput} from "../src/predictor/multi-ranking.js";

export type Sample = {x: number[]; y: number; weight: number};

export function fit(samples: Sample[]) {
  const d = samples[0].x.length;
  const w = Array(d).fill(0);
  const momentum = Array(d).fill(0);
  const variance = Array(d).fill(0);
  // Fixed training schedule. All features have bounded ranges or logarithmic scaling.
  for (let t = 1; t <= 160; t++) {
    const gradient = w.map(v => 2 * v);
    for (const {x, y, weight} of samples) {
      const error = (1 / (1 + Math.exp(-dot(w, x))) - y) * weight;
      for (let k = 0; k < d; k++) gradient[k] += error * x[k];
    }
    for (let k = 0; k < d; k++) {
      const g = gradient[k];
      momentum[k] = 0.9 * momentum[k] + 0.1 * g;
      variance[k] = 0.999 * variance[k] + 0.001 * g * g;
      w[k] -= 0.06 * (momentum[k] / (1 - 0.9 ** t)) / (Math.sqrt(variance[k] / (1 - 0.999 ** t)) + 1e-8);
    }
  }
  return w;
}

export function contrasts(row: SetInput & {gold: number[]}) {
  const sets = subsets(row);
  const gold = sets.find(s => same(s.members, row.gold));
  if (!gold) return [];
  const others = sets.filter(s => {
    const edits = row.gold.filter(i => !s.members.includes(i)).length + s.members.filter(i => !row.gold.includes(i)).length;
    return edits === 1 || (edits === 2 && s.members.length === row.gold.length);
  });
  return others.map(s => ({x: gold.x.map((v, i) => v - s.x[i]), y: 1, weight: row.items.length / others.length}));
}
