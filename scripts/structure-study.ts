import {readFile} from "node:fs/promises";
import {groupSplit, loadDataset} from "./cases.js";
import {parallelEnumeration} from "../src/predictor/parallel-enumerations.js";
import {
  gutterFamilies, indexFamilies, inlineFamilies, listFamilies, ownership, polarity, recommendations, ruledFamilies, sectionFamilies,
  type LayoutPage, type Proposal,
} from "./structure-branches.js";

export function resolve(proposals: Proposal[], base: number[], multi: boolean) {
  const valid = proposals.filter(p => p.include.length === 1 ? !multi : multi);
  if (!valid.length) return base;
  const {include, exclude} = valid[0];
  if (valid.some(p => p.include.join() !== include.join() || p.exclude.join() !== exclude.join())) return base;
  if (!multi) return exclude.includes(base[0]) ? include : base;
  return [...new Set([...base.filter(i => !exclude.includes(i)), ...include])].sort((a, b) => a - b);
}

const {groups, cases} = await loadDataset();
const splits = groupSplit(groups);
const name = process.argv[2];
if (name !== "dev" && name !== "train") throw new Error("Choose train or dev");
const baseline = name === "dev" ? "dev-i196-results" : "loo-train-i197";
const {records} = JSON.parse(await readFile(".cache/eval/" + baseline + ".json", "utf8"));
const outputs = new Map<string, {selected: string[]}>(records.map(r => [r.id, r]));
const results = new Map<string, {count: number; correct: number; hits: number; changed: number; fixed: number; broken: number}>();
for (const group of splits[name]) {
  const pages: LayoutPage[] = JSON.parse(await readFile(".cache/structure-197/" + group + ".json", "utf8"));
  const tables = indexFamilies(pages.flatMap(ruledFamilies));
  const sections = indexFamilies(sectionFamilies(pages));
  const lists = indexFamilies(listFamilies(pages));
  const gutters = indexFamilies(pages.flatMap(gutterFamilies));
  const inline = indexFamilies(inlineFamilies(pages));
  const clauses = recommendations(pages);
  for (const row of cases.filter(c => c.pdfGroup === group && c.expectedIds.length)) {
    const {id, question, answers, variants, mode, expectedIds} = row;
    const {selected} = outputs.get(id);
    const before = answers.flatMap((a, i) => selected.includes(a.id) ? [i] : []);
    const key = answers.flatMap((a, i) => expectedIds.includes(a.id) ? [i] : []).join();
    const parallel = mode === "multi" ? parallelEnumeration(pages, question, answers) : null;
    const positions = (ids: string[]) => answers.flatMap((a, i) => ids.includes(a.id) ? [i] : []);
    const trials = {
      control: [],
      borders: ownership(tables, question, variants),
      sections: ownership(sections, question, variants),
      lists: ownership(lists, question, variants),
      polarity: polarity(clauses, question, variants),
      gutters: ownership(gutters, question, variants),
      inline: ownership(inline, question, variants),
      parallel: parallel ? [{include: positions(parallel.include), exclude: positions(parallel.exclude)}] : [],
    };
    for (const [trial, proposals] of Object.entries(trials)) {
      const after = resolve(proposals, before, mode === "multi");
      const summary = trial + " " + mode;
      const stats = results.get(summary) ?? {count: 0, correct: 0, hits: 0, changed: 0, fixed: 0, broken: 0};
      stats.count++;
      stats.correct += Number(after.join() === key);
      stats.hits += Number(proposals.length > 0);
      if (after.join() !== before.join()) {
        stats.changed++;
        stats.fixed += Number(after.join() === key);
        stats.broken += Number(before.join() === key);
      }
      results.set(summary, stats);
    }
  }
}
console.table(Object.fromEntries(results));
