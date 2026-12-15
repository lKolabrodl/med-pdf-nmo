import {readFile} from "node:fs/promises";
import {loadStudyCases} from "./cases.js";
import {buildPassageIndex, passageSignals} from "../src/predictor/multi-passages.js";
import {subsets, type SetComparison, type SetInput} from "../src/predictor/multi-ranking.js";
import {contextSets, structuralSupport} from "../src/predictor/multi-context/index.js";
import type {EnumerationMatch} from "../src/predictor/parallel-enumerations.js";
import type {AnswerEvidenceDiagnostics} from "../src/predictor/types.js";

export type Row = SetInput & {group: string; gold: number[]; comparison?: SetComparison};
type Snapshot = {
  texts: string[];
  results: {
    id: string;
    rawScores: Record<string, number>;
    selected: string[];
    evidence: Record<string, AnswerEvidenceDiagnostics>;
    match?: EnumerationMatch | null;
  }[];
};

export async function readMultiRows({trainOnly = false, context = false} = {}) {
  const {cases, train, dev} = await loadStudyCases({trainOnly});
  const rows: Row[] = [];
  const dir = context ? ".cache/multi-context" : ".cache/multi-184";
  for (const group of [...train, ...dev]) {
    const relevant = cases.filter(r => r.pdfGroup === group && r.mode === "multi" && r.expectedIds.length);
    if (!relevant.length) continue;
    const {texts, results}: Snapshot = JSON.parse(await readFile(`${dir}/${group}.json`, "utf8"));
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
      const base = indexes(selected);
      const input = {items: inputs, pairs, base};
      let comparison: SetComparison | undefined;
      if (context) {
        const candidates = subsets(input);
        comparison = {
          base, candidates, ids, match: rec.match, complete: items.some(item => item.complete),
          structural: ids.map(id => structuralSupport(evidence[id].refs)),
          context: contextSets(index, r.question, r.variants, candidates),
        };
      }
      rows.push({...input, comparison, group, gold: indexes(r.expectedIds)});
    }
  }
  return {train: rows.filter(r => train.has(r.group)), dev: rows.filter(r => dev.has(r.group))};
}
