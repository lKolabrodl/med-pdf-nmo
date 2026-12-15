import {mkdir, readFile, writeFile} from "node:fs/promises";
import {loadStudyCases} from "./cases.js";
import {createPredictorEngine} from "../src/predictor.js";
import {DEFAULT_CONFIG} from "../src/predictor/config.js";
import {extractPdfText} from "../src/pdf.js";
import {parallelEnumeration} from "../src/predictor/parallel-enumerations.js";

// Offline only. Keep keys out of both the model input and the snapshot.
const {train, dev, cases} = await loadStudyCases({trainOnly: process.argv.includes("--train-only")});
const args = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const part = Number(args[0] ?? 0);
const workers = Number(args[1] ?? 1);
if (!Number.isInteger(part) || !Number.isInteger(workers) || part < 0 || part >= workers) {
  throw new Error("Specify a zero-based worker index and positive worker count");
}
const context = process.argv.includes("--context");
const dir = context ? ".cache/multi-context" : ".cache/multi-184";
await mkdir(dir, {recursive: true});
const engine = createPredictorEngine();
for (const [i, group] of [...train, ...dev].entries()) {
  if (i % workers !== part) continue;
  const rows = cases.filter(row => row.pdfGroup === group && row.mode === "multi");
  if (!rows.length) continue;
  const pdfData = await readFile(rows[0].pdfPath);
  const {pages} = await extractPdfText(pdfData, DEFAULT_CONFIG);
  const results = [];
  for (const {id, question, answers, mode} of rows) {
    const result = await engine.predict({pdfData, question, answers, mode}, {
      includeSources: false, diagnostics: true, multiPassageRanker: false,
    });
    const {rawScores, selected, diagnostics} = result;
    if (!diagnostics) throw new Error("Missing baseline diagnostics");
    const match = context ? parallelEnumeration(pages, question, answers) : undefined;
    results.push({id, rawScores, selected, evidence: diagnostics.answerEvidence, match});
  }
  await writeFile(`${dir}/${group}.json`, JSON.stringify({texts: pages.map(page => page.text), results}));
  console.log(group, results.length);
  engine.clearCache();
}
