import {readFile, writeFile} from "node:fs/promises";
import {groupSplit, loadDataset} from "./cases.js";
import {buildPassageIndex, passageSignals} from "../src/predictor/multi-passages.js";
import {dot, features, preferredSet, same, subsets, type SetInput} from "../src/predictor/multi-ranking.js";
import {SET_WEIGHTS} from "../src/predictor/multi-weights.js";
import type {AnswerEvidenceDiagnostics} from "../src/predictor/types.js";

type Row = SetInput & {group: string; gold: number[]};
type Snapshot = {
  texts: string[];
  results: {
    id: string;
    rawScores: Record<string, number>;
    selected: string[];
    evidence: Record<string, AnswerEvidenceDiagnostics>;
  }[];
};

async function data() {
  const {cases, groups} = await loadDataset();
  const {train, dev} = groupSplit(groups);
  const rows: Row[] = [];
  for (const group of process.argv.includes("--train-only") ? train : [...train, ...dev]) {
    const relevant = cases.filter(r => r.pdfGroup === group && r.mode === "multi" && r.expectedIds.length);
    if (!relevant.length) continue;
    const {texts, results}: Snapshot = JSON.parse(await readFile(`.cache/multi-184/${group}.json`, "utf8"));
    const index = buildPassageIndex(texts);
    for (const r of relevant) {
      const rec = results.find(item => item.id === r.id);
      if (!rec) throw new Error(`Incomplete snapshot for ${group}`);
      const {selected, rawScores, evidence} = rec;
      const {items, pairs} = passageSignals(index, r.question, r.variants);
      const ids = r.answers.map(a => a.id);
      const inputs = items.map((item, i) => {
        const id = ids[i];
        const e = evidence[id];
        return {...item, raw: rawScores[id], chosen: Number(selected.includes(id)), best: e.bestEvidenceScore,
          sources: e.evidenceCount, shared: Number(Boolean(e.kindCounts.shared_multi_segment))};
      });
      const indexes = (set: string[]) => ids.flatMap((id, i) => set.includes(id) ? [i] : []);
      rows.push({group, items: inputs, pairs, base: indexes(selected), gold: indexes(r.expectedIds)});
    }
  }
  return {train: rows.filter(r => train.has(r.group)), dev: rows.filter(r => dev.has(r.group))};
}

function report(name: string, rows: Row[], predictions: number[][]) {
  const counts = {baseline: 0, correct: 0, changed: 0, fixed: 0, broken: 0, short: 0, extra: 0, members: 0};
  const byGroup = new Map<string, number>();
  for (const [i, {group, base, gold}] of rows.entries()) {
    const p = predictions[i];
    const before = same(base, gold);
    const after = same(p, gold);
    counts.baseline += +before;
    counts.correct += +after;
    counts.changed += +!same(p, base);
    counts.fixed += +(!before && after);
    counts.broken += +(before && !after);
    if (!after) counts[p.length < gold.length ? "short" : p.length > gold.length ? "extra" : "members"]++;
    byGroup.set(group, (byGroup.get(group) ?? 0) + +after - +before);
  }
  const deltas = [...byGroup.values()];
  console.log(name, rows.length, JSON.stringify(counts), "PDF +/-", deltas.filter(d => d > 0).length, deltas.filter(d => d < 0).length);
}

function local(row: Row) {
  const {items, base} = row;
  const near = items.map(v => v.nearLiteral + v.nearLocal + v.cluster);
  const chosen = base.filter(i => !items[i].complete);
  const other = items.map((_, i) => i).filter(i => !base.includes(i) && items[i].literal && items[i].neighbor > 0);
  if (chosen.length !== 1 || other.length !== 1 || near[other[0]] <= near[chosen[0]]) return base;
  return base.map(i => i === chosen[0] ? other[0] : i);
}

type Sample = {x: number[]; y: number; weight: number};
function fit(samples: Sample[]) {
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

function membership(row: Row) {
  return features(row).map((x, i) => ({x, y: Number(row.gold.includes(i)), weight: 1}));
}

function decode(scores: number[], base: number[]) {
  const cutoff = Math.min(0, [...scores].sort((a, b) => b - a)[1]);
  const selected = scores.flatMap((v, i) => v >= cutoff ? [i] : []);
  return selected.length === scores.length ? base : selected;
}

function evaluate(name: string, train: Row[], dev: Row[], prepare: (row: Row) => Sample[], predict: (row: SetInput, w: number[]) => number[]) {
  const samples = train.map(prepare);
  const groups = [...new Set(train.map(r => r.group))];
  const out: number[][] = Array(train.length);
  const weights: number[][] = Array(train.length);
  for (const group of groups) {
    const w = fit(samples.flatMap((s, i) => train[i].group === group ? [] : s));
    train.forEach((row, i) => {
      if (row.group !== group) return;
      out[i] = predict(row, w);
      weights[i] = w;
    });
  }
  report(name + "/CV", train, out);
  const w = fit(samples.flat());
  const validation = dev.map(row => predict(row, w));
  if (dev.length) report(name + "/dev", dev, validation);
  return {w, train: out, dev: validation, weights: {train: weights, dev: dev.map(() => w)}};
}

function contrasts(row: Row) {
  const sets = subsets(row);
  const gold = sets.find(s => same(s.members, row.gold));
  if (!gold) return [];
  const others = sets.filter(s => {
    const edits = row.gold.filter(i => !s.members.includes(i)).length + s.members.filter(i => !row.gold.includes(i)).length;
    return edits === 1 || (edits === 2 && s.members.length === row.gold.length);
  });
  return others.map(s => ({x: gold.x.map((v, i) => v - s.x[i]), y: 1, weight: row.items.length / others.length}));
}

function rankedSets(row: SetInput, w: number[]) {
  return subsets(row).map(s => ({members: s.members, value: dot(s.x, w)})).sort((a, b) => b.value - a.value);
}

function bySet(row: SetInput, w: number[]) {
  const candidates = rankedSets(row, w);
  return candidates.length && candidates[0].value !== candidates[1]?.value ? candidates[0].members : row.base;
}

const {train, dev} = await data();
for (const [split, rows] of Object.entries({train, dev})) {
  if (!rows.length) continue;
  report("control/" + split, rows, rows.map(r => r.base));
  report("local/" + split, rows, rows.map(local));
}
const byOption = (r: SetInput, w: number[]) => decode(features(r).map(x => dot(x, w)), r.base);
const option = evaluate("option", train, dev, membership, byOption);
const set = evaluate("set", train, dev, contrasts, bySet);
if (process.argv.includes("--export") && !dev.length) {
  const lines = set.w.map((v, i) => (i % 5 === 0 ? "\n  " : " ") + v + ",").join("");
  await writeFile(".cache/multi-184/weights.ts", "// Generated by scripts/multi-study.ts --train-only --export.\nexport const SET_WEIGHTS = [" + lines + "\n];\n");
}
for (const split of ["train", "dev"] as const) {
  const rows = split === "train" ? train : dev;
  if (!rows.length) continue;
  report("consensus/" + split, rows, rows.map((r, i) =>
    same(option[split][i], set[split][i]) ? option[split][i] : r.base));
  const rank = rows.map((r, i) => {
    const scores = features(r).map(x => dot(x, option.weights[split][i]));
    const k = r.base.length;
    const cutoff = [...scores].sort((a, b) => b - a)[k - 1];
    const chosen = scores.flatMap((v, j) => v >= cutoff ? [j] : []);
    return chosen.length === k ? chosen : r.base;
  });
  report("rank/" + split, rows, rank);
  const rankings = rows.map((r, i) => rankedSets(r, set.weights[split][i]));
  const fixedSize = rows.map((r, i) => {
    const candidates = rankings[i].filter(s => s.members.length === r.base.length);
    return candidates.length && candidates[0].value !== candidates[1]?.value ? candidates[0].members : r.base;
  });
  report("rank-set/" + split, rows, fixedSize);
  report("rank-agree/" + split, rows, rows.map((r, i) => same(rank[i], fixedSize[i]) ? rank[i] : r.base));
  const decisive = rows.map((r, i) => {
    const candidates = rankings[i];
    if (candidates.length < 2) return r.base;
    return candidates[0].value - candidates[1].value > Math.log(3) ? candidates[0].members : r.base;
  });
  report("decisive/" + split, rows, decisive);
  const vsBase = rows.map((r, i) => {
    const candidates = rankings[i];
    const baseline = candidates.find(s => same(s.members, r.base));
    if (!baseline || candidates.length < 2) return r.base;
    return candidates[0].value - baseline.value > Math.log(3) ? candidates[0].members : r.base;
  });
  report("vs-base/" + split, rows, vsBase);
  const guarded = rows.map((r, i) => r.items.some(v => v.complete) ? preferredSet(r, set.weights[split][i]) : r.base);
  report("guarded/" + split, rows, guarded);
}
if (process.argv.includes("--verify") && JSON.stringify(set.w) !== JSON.stringify(SET_WEIGHTS)) {
  throw new Error("Frozen set weights differ from the train-only fit");
}
