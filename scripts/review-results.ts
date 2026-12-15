import {readFile} from "node:fs/promises";
import type {PredictorMeta} from "../src/predictor/types.js";

type RecordRow = {
  id: string;
  pdfGroup: string;
  mode: string;
  expected: string[];
  selected: string[];
  correct: boolean;
  confidence: number;
  scores: Record<string, number>;
  rawScores: Record<string, number>;
  multiReview?: PredictorMeta["multiReview"];
  enumeration?: PredictorMeta["enumeration"];
};

async function read(paths: string[]) {
  const rows: RecordRow[] = [];
  const groups = new Set<string>();
  const splits: string[] = [];
  let fingerprint: string | undefined;
  for (const path of paths) {
    const {records, summary} = JSON.parse(await readFile(path, "utf8"));
    const {datasetPdfFingerprint, datasetCaseFingerprint} = summary.provenance;
    const current = JSON.stringify([datasetPdfFingerprint, datasetCaseFingerprint]);
    if (fingerprint && fingerprint !== current) throw new Error("Cannot pool different datasets");
    fingerprint = current;
    for (const group of new Set((records as RecordRow[]).map(r => r.pdfGroup))) {
      if (groups.has(group)) throw new Error("Repeated PDF in pooled comparison");
      groups.add(group);
    }
    splits.push(summary.split);
    rows.push(...records);
  }
  return {rows, fingerprint, split: splits.join("+")};
}

function summarize<T extends RecordRow>(rows: T[], value: (row: T) => number) {
  const good = rows.filter(r => r.correct);
  const bad = rows.filter(r => !r.correct);
  let wins = 0;
  for (const a of good) for (const b of bad) wins += value(a) > value(b) ? 1 : value(a) === value(b) ? 0.5 : 0;
  const budget = Math.ceil(rows.length / 4);
  const sorted = rows.slice().sort((a, b) => value(a) - value(b));
  const auc = good.length && bad.length ? wins / (good.length * bad.length) : null;
  return {auc, budget, caught: sorted.slice(0, budget).filter(r => !r.correct).length};
}

const paths = process.argv.slice(2);
if (!paths.length || paths.length % 2) throw new Error("Specify one control and candidate report per split");
const baseline = await read(paths.filter((_, i) => i % 2 === 0));
const candidate = await read(paths.filter((_, i) => i % 2 === 1));
const before = new Map(baseline.rows.map(r => [r.id, r]));
if (before.size !== baseline.rows.length || before.size !== candidate.rows.length ||
    new Set(candidate.rows.map(r => r.id)).size !== before.size || baseline.fingerprint !== candidate.fingerprint) {
  throw new Error("Comparison requires identical PDF and question sets");
}
let changedScores = 0;
for (const row of candidate.rows) {
  const old = before.get(row.id);
  if (!old || old.pdfGroup !== row.pdfGroup || old.mode !== row.mode ||
      JSON.stringify(old.expected) !== JSON.stringify(row.expected)) {
    throw new Error("Question key or mode changed");
  }
  if (JSON.stringify(old.scores) !== JSON.stringify(row.scores) ||
      JSON.stringify(old.rawScores) !== JSON.stringify(row.rawScores)) changedScores++;
  if (row.mode === "single" && JSON.stringify(old) !== JSON.stringify(row)) throw new Error("Single-answer change");
}
const multi = candidate.rows.filter(r => r.mode === "multi");
const pdfs = new Map<string, {count: number; delta: number}>();
for (const row of multi) {
  const group = pdfs.get(row.pdfGroup) ?? {count: 0, delta: 0};
  group.count++;
  group.delta += Number(row.correct) - Number(before.get(row.id)!.correct);
  pdfs.set(row.pdfGroup, group);
}
const groups = [...pdfs.values()];
const net = groups.reduce((s, g) => s + g.delta, 0);
const withoutOne = groups.length < 2 ? [] : groups.map(g => (net - g.delta) / (multi.length - g.count));
const covered = multi.filter((r): r is RecordRow & {multiReview: NonNullable<RecordRow["multiReview"]>} =>
  r.multiReview !== undefined);
const review = covered.filter(r => r.multiReview.suggested);
const key = (ids: string[]) => JSON.stringify([...ids].sort());
const changed = multi.filter(r => key(r.selected) !== key(before.get(r.id)!.selected));
console.log(JSON.stringify({
  split: candidate.split,
  total: candidate.rows.length,
  correct: candidate.rows.filter(r => r.correct).length,
  changedScores,
  multi: multi.length,
  prior: multi.filter(r => before.get(r.id)!.correct).length,
  exact: multi.filter(r => r.correct).length,
  pdfDeltas: groups.map(g => g.delta).sort((a, b) => a - b),
  dropOnePdfGain: withoutOne.length ? [Math.min(...withoutOne), Math.max(...withoutOne)] : null,
  changed: changed.length,
  fixes: changed.filter(r => !before.get(r.id)!.correct && r.correct).length,
  losses: changed.filter(r => before.get(r.id)!.correct && !r.correct).length,
  enumeration: multi.filter(r => r.enumeration).length,
  covered: covered.length,
  errors: covered.filter(r => !r.correct).length,
  flagged: review.length,
  caught: review.filter(r => !r.correct).length,
  confidence: summarize(covered, r => r.confidence),
  setSupport: summarize(covered, r => r.multiReview.support),
}));
