import type {Candidate} from "../src/predictor/multi-context/index.js";
import {same} from "../src/predictor/multi-ranking.js";

type Sample = {features: Float64Array; scores: Float64Array; dimension: number};

/** Subtract the keyed vector once. Its logit stays at zero throughout the fit. */
export function sample(candidates: Candidate[], gold: number[]): Sample {
  const target = candidates.find(c => same(c.members, gold))?.x;
  if (!target?.length) throw new Error("Missing keyed set among candidates");
  const dimension = target.length;
  const features = new Float64Array(candidates.length * dimension);
  let offset = 0;
  for (const {x} of candidates) {
    if (x.length !== dimension) throw new Error("Feature dimensions differ within a question");
    for (let k = 0; k < dimension; k++) features[offset++] = x[k] - target[k];
  }
  if (!features.every(Number.isFinite)) throw new Error("Non-finite set feature");
  return {features, scores: new Float64Array(candidates.length), dimension};
}

function dot(a: Float64Array, b: Float64Array) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

function addScaled(dst: Float64Array, src: Float64Array, scale: number) {
  for (let i = 0; i < dst.length; i++) dst[i] += scale * src[i];
}

function objective(samples: Sample[], weights: Float64Array) {
  const penalty = 2;
  const gradient = weights.map(v => v * penalty);
  let loss = 0.5 * penalty * dot(weights, weights);
  for (const {features, scores, dimension} of samples) {
    let largest = -Infinity, offset = 0;
    for (let j = 0; j < scores.length; j++) {
      let value = 0;
      for (let k = 0; k < dimension; k++) value += features[offset++] * weights[k];
      scores[j] = value;
      largest = Math.max(largest, value);
    }
    let mass = 0;
    for (let j = 0; j < scores.length; j++) {
      scores[j] = Math.exp(scores[j] - largest);
      mass += scores[j];
    }
    loss += Math.log(mass) + largest;
    offset = 0;
    for (const score of scores) {
      const probability = score / mass;
      for (let k = 0; k < dimension; k++) gradient[k] += features[offset++] * probability;
    }
  }
  return {loss, gradient};
}

type Step = {delta: Float64Array; slope: Float64Array; curvature: number};

function direction(gradient: Float64Array, history: Step[]) {
  const v = gradient.map(x => -x);
  const alpha: number[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const {delta, slope, curvature} = history[i];
    alpha[i] = dot(v, delta) / curvature;
    addScaled(v, slope, -alpha[i]);
  }
  if (history.length) {
    const {slope, curvature} = history[history.length - 1];
    const scale = curvature / dot(slope, slope);
    for (let j = 0; j < v.length; j++) v[j] *= scale;
  }
  history.forEach(({delta, slope, curvature}, i) => addScaled(v, delta, alpha[i] - dot(v, slope) / curvature));
  return v;
}

/** Deterministic full-batch L-BFGS with backtracking and bounded history. */
export function fitSetLikelihood(samples: Sample[]) {
  const n = samples[0]?.dimension;
  if (!n || samples.some(s => s.dimension !== n)) throw new Error("Need non-empty samples of equal dimension");
  let weights = new Float64Array(n);
  let current = objective(samples, weights);
  const history: Step[] = [];
  for (let step = 0; step < 80; step++) {
    const v = direction(current.gradient, history);
    const derivative = dot(v, current.gradient);
    if (derivative >= -1e-10) break;
    let length = step === 0 ? 1 / Math.sqrt(-derivative) : 1;
    let candidate: typeof weights, next: typeof current;
    do {
      candidate = weights.slice();
      addScaled(candidate, v, length);
      next = objective(samples, candidate);
      if (next.loss <= current.loss + 0.0001 * length * derivative) break;
      length *= 0.5;
    } while (length > 1e-12);
    if (!Number.isFinite(next.loss)) throw new Error("Non-finite objective");
    if (current.loss - next.loss < 1e-9) break;
    const delta = candidate.map((v, j) => v - weights[j]);
    const slope = next.gradient.map((v, j) => v - current.gradient[j]);
    const curvature = dot(delta, slope);
    if (curvature > 1e-12) {
      history.push({delta, slope, curvature});
      if (history.length > 10) history.shift();
    }
    weights = candidate;
    current = next;
  }
  return [...weights];
}
