import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {BM25Index} from "../src/bm25.js";
import {buildChunks} from "../src/chunk.js";
import {tokenize, uniqueTokens} from "../src/normalize.js";
import {extractPdfText} from "../src/pdf.js";
import {DEFAULT_CONFIG} from "../src/predictor/config.js";
import {groupSplit, loadDataset} from "./cases.js";

// Replay the query mix from context-builder and bestChunkSupport without timing PDF extraction or tokenization.
const {groups, cases} = await loadDataset();
const {dev} = groupSplit(groups);
const digest = createHash("sha256");
const timings = [0, 0, 0, 0, 0];
let buildMs = 0;
let searches = 0;
let documents = 0;
for (const group of dev) {
  const rows = cases.filter(row => row.pdfGroup === group);
  const pdf = await extractPdfText(await readFile(rows[0].pdfPath), DEFAULT_CONFIG);
  const chunks = buildChunks(pdf);
  const queries: {tokens: string[]; limit: number}[] = [];
  for (const {question, answers} of rows) {
    const tokens = uniqueTokens(question);
    queries.push({tokens, limit: 6});
    for (const answer of answers) {
      queries.push({tokens, limit: DEFAULT_CONFIG.topQuestionChunks});
      queries.push({tokens: tokenize(`${question} ${answer.text}`), limit: 8});
      queries.push({tokens: tokenize(answer.text), limit: 8});
    }
  }
  searches += queries.length;
  documents += chunks.length;
  const start = performance.now();
  const index = new BM25Index(chunks);
  buildMs += performance.now() - start;
  // Warm up and fingerprint every ordered result, including unrounded scores.
  for (const {tokens, limit} of queries) {
    const hits = index.search(tokens, {limit});
    digest.update(JSON.stringify(hits.map(({chunk, score}) => [chunk.id, score])));
  }
  for (let i = 0; i < timings.length; i++) {
    const before = performance.now();
    for (const {tokens, limit} of queries) index.search(tokens, {limit});
    timings[i] += performance.now() - before;
  }
}
const medianMs = [...timings].sort((a, b) => a - b)[Math.floor(timings.length / 2)];
console.log({pdfs: dev.size, documents, searches, buildMs, timings, medianMs, digest: digest.digest("hex")});
