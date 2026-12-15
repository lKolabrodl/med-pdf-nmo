import {describe, expect, it} from "vitest";
import {fitSetLikelihood, sample} from "./set-likelihood.js";

const candidates = [
  {members: [0, 1], x: [1, 0, 7]},
  {members: [1, 2], x: [0, 1, 7]},
  {members: [0, 2], x: [0, 0, 7]},
];

describe("conditional set likelihood", () => {
  it("uses only within-question differences and reproduces the same fit", () => {
    const input = sample(candidates, [1, 0]);
    const w = fitSetLikelihood([input]);
    expect(w[0]).toBeGreaterThan(0);
    expect(w[1]).toBeLessThan(0);
    expect(w[2]).toBe(0);
    expect(fitSetLikelihood([input])).toEqual(w);
    const shifted = candidates.map(({members, x}) => ({members, x: x.map(v => v + 1000)}));
    expect(fitSetLikelihood([sample(shifted, [0, 1])])).toEqual(w);
  });

  it("returns no preference for symmetric training cases", () => {
    const samples = candidates.map(c => sample(candidates, c.members));
    expect(fitSetLikelihood(samples)).toEqual([0, 0, 0]);
  });

  it("rejects absent labels, inconsistent shapes and non-finite inputs", () => {
    expect(() => fitSetLikelihood([])).toThrow(/non-empty/);
    expect(() => sample(candidates, [0, 1, 2])).toThrow(/Missing/);
    expect(() => sample([...candidates, {members: [0, 1, 2], x: []}], [0, 1])).toThrow(/dimensions/);
    expect(() => sample([{members: [0, 1], x: [NaN]}], [0, 1])).toThrow(/Non-finite/);
    expect(() => fitSetLikelihood([sample(candidates, [1, 2]), sample([{members: [1, 2], x: [0]}], [1, 2])]))
      .toThrow(/dimension/);
  });
});
