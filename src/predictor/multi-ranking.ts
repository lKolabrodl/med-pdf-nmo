import {normalizeForSearch} from "../normalize.js";
import type {PdfPage} from "../pdf.js";
import {buildPassageIndex, passageSignals, type PassageIndex} from "./multi-passages.js";
import {allowRevision, contextSets, structuralSupport, type Candidate, type ContextSets} from "./multi-context/index.js";
import {CONTEXT_WEIGHTS} from "./multi-context/weights.js";
import {SET_WEIGHTS} from "./multi-weights.js";
import type {EnumerationMatch} from "./parallel-enumerations.js";
import type {AnswerScore} from "./types.js";

type Option = ReturnType<typeof passageSignals>["items"][number] & {
  raw: number; chosen: number; best: number; sources: number; shared: number;
};
export type SetInput = {items: Option[]; pairs: number[][]; base: number[]};
const pageIndexes = new WeakMap<PdfPage[], PassageIndex>();
const MAX_OPTIONS = 10;

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
export const same = (a: number[], b: number[]) => a.length === b.length && a.every(i => b.includes(i));
const total = (a: number[]) => a.reduce((s, v) => s + v, 0);

/** Keep feature order in sync with the frozen coefficients and the offline trainer. */
export function features({items}: SetInput) {
  const raw = items.map(v => v.raw);
  const top = Math.max(...raw, 0.001);
  const bottom = Math.min(...raw);
  const sorted = [...raw].sort((a, b) => b - a);
  const n = items.length;
  return items.map(v => {
    const ahead = sorted.filter(s => s > v.raw);
    const behind = sorted.filter(s => s < v.raw);
    const smaller = behind[0] ?? v.raw;
    const larger = ahead[ahead.length - 1] ?? v.raw;
    const f = [1, Math.log(n), v.chosen, Math.log1p(Math.max(0, v.raw)), v.raw / top,
      (v.raw - bottom) / Math.max(top - bottom, 0.001), ahead.length / n, Number(ahead.length < 2),
      (v.raw - smaller) / top, (larger - v.raw) / top, v.best / 20, v.sources / 5, v.shared];
    for (const key of ["literal", "occurrences", "complete", "frequency", "vocabulary", "coverage", "local",
      "near", "nearLiteral", "nearLocal", "neighbor", "cluster", "specificity", "length"] as const) {
      f.push(v[key], v[key] - mean(items.map(other => other[key])));
    }
    return f;
  });
}

export function dot(a: number[], b: number[]) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Compare support within the candidate with the strongest links across its boundary. */
export function subsets(row: SetInput) {
  const {items, pairs, base} = row;
  const n = items.length;
  if (n > MAX_OPTIONS) return [];
  const f = features(row);
  const sets: {members: number[]; x: number[]}[] = [];
  for (let mask = 1; mask < 2 ** n; mask++) {
    const members = items.flatMap((_, i) => mask & (1 << i) ? [i] : []);
    const k = members.length;
    if (k < 2) continue;
    const rest = items.flatMap((_, i) => mask & (1 << i) ? [] : [i]);
    const internal = members.map(i => Math.max(...members.filter(j => i !== j).map(j => pairs[i][j])));
    const external = rest.map(i => Math.max(...members.map(j => pairs[i][j])));
    const inside = members.map(i => items[i].raw);
    const outside = rest.map(i => items[i].raw);
    const top = Math.max(...inside, ...outside, 0.001);
    const min = Math.min(...inside) / top;
    const max = Math.max(0, ...outside) / top;
    const edits = rest.filter(i => base.includes(i)).length + members.filter(i => !base.includes(i)).length;
    const x = f[0].map((_, j) => total(members.map(i => f[i][j])));
    x.push(k * k / n, Number(k === n), Number(k === 2), Number(k === n - 1), Number(edits === 0),
      edits, min, max, Number(min > max), Math.min(...internal), mean(internal), mean(external),
      Math.max(0, ...external), mean(members.map(i => items[i].near)), mean(rest.map(i => items[i].near)),
      Math.min(...members.map(i => items[i].near)), Math.max(0, ...rest.map(i => items[i].near)));
    sets.push({members, x});
  }
  return sets;
}

function rankSets(candidates: Candidate[], weights: number[]) {
  return candidates.map(s => ({members: s.members, value: dot(s.x, weights)}))
    .sort((a, b) => b.value - a.value);
}

function choose(base: number[], ranked: ReturnType<typeof rankSets>) {
  const baseline = ranked.find(s => same(s.members, base));
  if (!baseline || ranked.length < 2 || ranked[0].value - ranked[1].value < 1e-9) return base;
  return ranked[0].value - baseline.value > Math.log(3) ? ranked[0].members : base;
}

export function preferredSet(row: SetInput, weights = SET_WEIGHTS): number[] {
  return choose(row.base, rankSets(subsets(row), weights));
}

/** Relative support among competing complete sets. This is not a calibrated probability. */
export function setSupport(ranked: {members: number[]; value: number}[], chosen: number[]) {
  const winner = ranked.find(s => same(s.members, chosen));
  if (!winner) return undefined;
  const max = Math.max(...ranked.map(s => s.value));
  const denominator = total(ranked.map(s => Math.exp(s.value - max)));
  return Math.exp(winner.value - max) / denominator;
}

export type MultiDecision = {
  selected: string[];
  enumeration?: EnumerationMatch;
  multiReview?: {support: number; suggested: boolean};
};

export type SetComparison = {
  base: number[];
  candidates: Candidate[];
  complete: boolean;
  context?: ContextSets;
  structural: boolean[];
  ids: string[];
  match?: EnumerationMatch | null;
};

/** Apply an explicit enumeration before comparing the two possible final selections. */
export function compareSets(input: SetComparison, passageWeights = SET_WEIGHTS, contextWeights = CONTEXT_WEIGHTS) {
  const {base, candidates, complete, context, structural, ids, match} = input;
  const legacy = complete ? rankSets(candidates, passageWeights) : [];
  function constrained(members: number[]) {
    if (!match) return {members, enumeration: undefined};
    const revised = ids.flatMap((id, i) =>
      match.include.includes(id) || (members.includes(i) && !match.exclude.includes(id)) ? [i] : []);
    return same(members, revised) ? {members, enumeration: undefined} : {members: revised, enumeration: match};
  }
  const current = constrained(choose(base, legacy));
  if (!context?.supported.some(Boolean)) return {...current, support: setSupport(legacy, current.members)};

  const ranked = rankSets(context.candidates, contextWeights);
  let choice = current;
  if (ranked.length > 1 && ranked[0].value - ranked[1].value > 1e-9) {
    const proposed = constrained(ranked[0].members);
    const before = ranked.find(s => same(s.members, current.members));
    const after = ranked.find(s => same(s.members, proposed.members));
    if (before && after && allowRevision(current.members, proposed.members, after.value - before.value, context, structural)) {
      choice = proposed;
    }
  }
  // The earlier scorer can also extend a proper subset to every option.
  if (choice.members.length === ids.length && base.length < ids.length && !context.sharedSentence &&
    !choice.members.some(i => !base.includes(i) && structural[i])) {
    choice = constrained(base);
  }
  // Assess the set actually returned, even when either ranking preferred a different set.
  const first = setSupport(legacy, choice.members);
  const second = setSupport(ranked, choice.members);
  const support = first === undefined || second === undefined ? first ?? second : (first + second) / 2;
  return {...choice, support};
}

/** Preserve individual evidence scores. Measure support for the set actually returned. */
export function multiDecision(
  scores: AnswerScore[], selected: string[], question: string, pages: PdfPage[], match?: EnumerationMatch | null,
  useContext = true,
): MultiDecision {
  if (scores.length < 3 || scores.length > MAX_OPTIONS || selected.length < 2 || !pages.length) return {selected};
  const answers = scores.map(s => s.answer.text);
  const ids = scores.map(s => s.answer.id);
  const labels = answers.map(normalizeForSearch);
  if (labels.includes("") || new Set(labels).size !== scores.length || new Set(ids).size !== ids.length) return {selected};
  let index = pageIndexes.get(pages);
  if (!index) {
    index = buildPassageIndex(pages.map(page => page.text));
    pageIndexes.set(pages, index);
  }
  if (!index.positions.size) return {selected};
  const signals = passageSignals(index, question, answers);
  const base = scores.flatMap((s, i) => selected.includes(s.answer.id) ? [i] : []);
  const rounded = (v: number) => Math.round(v * 10000) / 10000;
  const items = scores.map(({raw, evidence}, i) => ({
    ...signals.items[i],
    raw: rounded(raw),
    chosen: Number(base.includes(i)),
    best: rounded(Math.max(0, ...evidence.map(e => e.score))),
    sources: evidence.length,
    shared: Number(evidence.some(e => e.kind === "shared_multi_segment")),
  }));
  const complete = items.some(item => item.complete);
  if (!complete && !useContext) return {selected};
  const candidates = subsets({items, pairs: signals.pairs, base});
  const context = useContext ? contextSets(index, question, answers, candidates) : undefined;
  if (!complete && !context?.supported.some(Boolean)) return {selected};
  const structural = scores.map(s => structuralSupport(s.evidence));
  const {members: chosen, enumeration, support} = compareSets({base, candidates, complete, context, structural, ids, match});
  return {
    selected: chosen === base ? selected : chosen.map(i => scores[i].answer.id),
    ...(enumeration && {enumeration}),
    ...(support !== undefined && {multiReview: {support, suggested: support < 0.25}}),
  };
}

export function rankMultiAnswers(scores: AnswerScore[], selected: string[], question: string, pages: PdfPage[]): string[] {
  return multiDecision(scores, selected, question, pages).selected;
}
