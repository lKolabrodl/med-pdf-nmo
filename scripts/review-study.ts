import {readFile} from "node:fs/promises";
import {groupSplit, loadDataset} from "./cases.js";
import {buildPassageIndex, passageSignals} from "../src/predictor/multi-passages.js";
import {dot, same, subsets} from "../src/predictor/multi-ranking.js";
import {SET_WEIGHTS} from "../src/predictor/multi-weights.js";

const {groups, cases} = await loadDataset();
const splits = groupSplit(groups);
for (const name of ["train", "dev"] as const) {
  const file = name === "dev" ? "dev-i196-results" : "loo-train-i197";
  const {records} = JSON.parse(await readFile(".cache/eval/" + file + ".json", "utf8"));
  const rows = [];
  for (const group of splits[name]) {
    const relevant = cases.filter(r => r.pdfGroup === group && r.mode === "multi" && r.expectedIds.length);
    if (!relevant.length) continue;
    const {texts, results} = JSON.parse(await readFile(".cache/multi-184/" + group + ".json", "utf8"));
    const index = buildPassageIndex(texts);
    for (const r of relevant) {
      const current = records.find(o => o.id === r.id);
      const old = results.find(o => o.id === r.id);
      const ids = r.answers.map(a => a.id);
      const base = ids.flatMap((id, i) => old.selected.includes(id) ? [i] : []);
      const selected = ids.flatMap((id, i) => current.selected.includes(id) ? [i] : []);
      const {items, pairs} = passageSignals(index, r.question, r.variants);
      const options = items.map((item, i) => {
        const id = ids[i];
        const e = old.evidence[id];
        return {...item, raw: old.rawScores[id], chosen: Number(base.includes(i)), best: e.bestEvidenceScore,
          sources: e.evidenceCount, shared: Number(Boolean(e.kindCounts.shared_multi_segment))};
      });
      const ranked = subsets({items: options, pairs, base}).map(s => ({members: s.members, value: dot(s.x, SET_WEIGHTS)}));
      const chosen = ranked.find(s => same(s.members, selected));
      const alternative = ranked.filter(s => !same(s.members, selected));
      const margin = chosen.value - Math.max(...alternative.map(s => s.value));
      const mass = 1 / (1 + alternative.reduce((sum, s) => sum + Math.exp(s.value - chosen.value), 0));
      const raw = options.map(o => o.raw);
      const low = Math.min(...selected.map(i => raw[i]));
      const high = Math.max(0, ...raw.filter((_, i) => !selected.includes(i)));
      const gap = (low - high) / Math.max(1, ...raw);
      rows.push({confidence: current.confidence, gap, margin, mass, correct: current.correct});
    }
  }
  for (const key of ["confidence", "gap", "margin", "mass"] as const) {
    const sorted = [...rows].sort((a, b) => a[key] - b[key]);
    const good = rows.filter(r => r.correct);
    const bad = rows.filter(r => !r.correct);
    let wins = 0;
    for (const a of good) for (const b of bad) wins += a[key] > b[key] ? 1 : a[key] === b[key] ? 0.5 : 0;
    const flagged = sorted.slice(0, Math.ceil(rows.length / 4));
    console.log(name, key, "AUC", (wins / (good.length * bad.length)).toFixed(4),
      "errors in lowest quartile", flagged.filter(r => !r.correct).length, "/", flagged.length);
  }
  const check = rows.filter(r => r.mass < 0.25);
  console.log(name, "support under 1/4", check.length, "errors", check.filter(r => !r.correct).length);
}
