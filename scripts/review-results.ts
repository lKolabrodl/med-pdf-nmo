import {readFile} from "node:fs/promises";
import type {PredictorMeta} from "../src/predictor/types.js";

type RecordRow = {
  id: string;
  mode: string;
  expected: string[];
  selected: string[];
  correct: boolean;
  confidence: number;
  multiReview?: PredictorMeta["multiReview"];
  enumeration?: PredictorMeta["enumeration"];
};

async function read(path: string) {
  const {records, summary} = JSON.parse(await readFile(path, "utf8"));
  return {rows: records as RecordRow[], summary};
}

function summarize(rows: RecordRow[], value: (row: RecordRow) => number) {
  const good = rows.filter(r => r.correct);
  const bad = rows.filter(r => !r.correct);
  let wins = 0;
  for (const a of good) for (const b of bad) wins += value(a) > value(b) ? 1 : value(a) === value(b) ? 0.5 : 0;
  const budget = Math.ceil(rows.length / 4);
  const sorted = rows.slice().sort((a, b) => value(a) - value(b));
  const auc = good.length && bad.length ? wins / (good.length * bad.length) : null;
  return {auc, budget, caught: sorted.slice(0, budget).filter(r => !r.correct).length};
}

const [baseFile, currentFile] = process.argv.slice(2);
if (!baseFile || !currentFile) throw new Error("Specify a control and a candidate report from the same split");
const baseline = await read(baseFile);
const candidate = await read(currentFile);
const before = new Map(baseline.rows.map(r => [r.id, r]));
if (before.size !== candidate.rows.length || new Set(candidate.rows.map(r => r.id)).size !== before.size ||
    baseline.summary.provenance.datasetCaseFingerprint !== candidate.summary.provenance.datasetCaseFingerprint ||
    baseline.summary.provenance.datasetPdfFingerprint !== candidate.summary.provenance.datasetPdfFingerprint) {
  throw new Error("Comparison requires identical PDF and question sets");
}
for (const row of candidate.rows) {
  const old = before.get(row.id);
  if (!old || old.mode !== row.mode || JSON.stringify(old.expected) !== JSON.stringify(row.expected)) {
    throw new Error("Question key or mode changed");
  }
  if (row.mode === "single" && JSON.stringify(old) !== JSON.stringify(row)) throw new Error("Single-answer change");
}
const multi = candidate.rows.filter(r => r.mode === "multi");
const covered = multi.filter(r => r.multiReview !== undefined);
const review = covered.filter(r => r.multiReview.suggested);
const changed = multi.filter(r => JSON.stringify(r.selected) !== JSON.stringify(before.get(r.id).selected));
console.log(JSON.stringify({
  split: candidate.summary.split,
  total: candidate.rows.length,
  correct: candidate.summary.correct,
  multi: multi.length,
  prior: multi.filter(r => before.get(r.id).correct).length,
  exact: multi.filter(r => r.correct).length,
  changed: changed.length,
  fixes: changed.filter(r => !before.get(r.id).correct && r.correct).length,
  losses: changed.filter(r => before.get(r.id).correct && !r.correct).length,
  enumeration: multi.filter(r => r.enumeration).length,
  covered: covered.length,
  errors: covered.filter(r => !r.correct).length,
  flagged: review.length,
  caught: review.filter(r => !r.correct).length,
  confidence: summarize(covered, r => r.confidence),
  setSupport: summarize(covered, r => r.multiReview.support),
}));
