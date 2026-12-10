# med-pdf-nmo

[![npm version](https://img.shields.io/npm/v/med-pdf-nmo.svg)](https://www.npmjs.com/package/med-pdf-nmo)
[![total downloads](https://img.shields.io/npm/dt/med-pdf-nmo.svg?label=%D0%B2%D1%81%D0%B5%D0%B3%D0%BE%20%D1%81%D0%BA%D0%B0%D1%87%D0%B8%D0%B2%D0%B0%D0%BD%D0%B8%D0%B9)](https://www.npmjs.com/package/med-pdf-nmo)


[Русская версия](./README.ru.md)

`med-pdf-nmo` is a browser-first JavaScript/Node.js package that selects the most likely answer, or answer set, for NMO-style medical questions using a source PDF with clinical recommendations.

The runtime is fully local and non-LLM. It does not use ChatGPT, OpenAI, Anthropic, Gemini, HuggingFace inference, transformer models, or any external AI service. The predictor is based on PDF text extraction, normalization, lexical search, structural heuristics, scoring, and evidence snippets from the PDF.

## What It Does

- Accepts a medical recommendations PDF, a question, and answer variants.
- Extracts PDF text with `pdfjs-dist`.
- Normalizes Russian medical text, PDF artifacts, Greek letters, numeric references, dosage forms, and common OCR quirks.
- Scores every answer using local evidence from the PDF.
- Supports both `single` and `multi` questions.
- Returns selected answers, confidence, per-answer scores, raw scores, evidence snippets, and PDF metadata.
- Works in Node.js, browser bundles, and Chrome-extension style environments.

## Current Accuracy

These numbers come from the deduplicated local corpus: 45 PDF groups and 2,684 keyed cases. They are not a guarantee for a new PDF, but they are the current reference quality after the final full run.

| Dataset | Exact accuracy | Single-answer | Multi-answer exact set |
| --- | ---: | ---: | ---: |
| All keyed cases | `74.78%` (`2007/2684`) | `82.61%` (`1506/1823`) | `58.19%` (`501/861`) |
| Train split | `69.37%` (`1069/1541`) | `78.92%` | `51.67%` |
| Dev split | `79.35%` (`415/523`) | `83.92%` | `68.59%` |
| Frozen holdout regression | `85.00%` (`459/540`) | `89.90%` | `72.73%` |
| External transfer baseline | `80.00%` (`64/80`) | `88.41%` | `27.27%` |

For `single`, only one exact selected answer is counted as correct. For `multi`, the selected set must exactly match the full expected set, so the metric is naturally stricter.

The predictor was frozen before the two current external PDFs were added. Their first recorded result is `64/80`: `43/50` and `21/30` by PDF. No runtime rule was changed after reading these labels. The historical holdout remains a regression suite because its labels informed earlier development.

## Installation

From npm, once published:

```bash
npm install med-pdf-nmo
```

Directly from a Git HTTPS URL:

```bash
npm install git+https://github.com/lKolabrodl/med-pdf-nmo.git#main
```

Or in `package.json`:

```json
{
  "dependencies": {
    "med-pdf-nmo": "git+https://github.com/lKolabrodl/med-pdf-nmo.git#main"
  }
}
```

When installed from Git, npm runs `prepare`, so the package builds `dist` during installation.

## Browser / React / Chrome Extension

Use the browser entrypoint when your app runs in a browser-like environment:

```ts
import { answerQuestion } from "med-pdf-nmo/browser";

const result = await answerQuestion(new Uint8Array(pdfData.slice(0)), {
  question,
  variants,
  type: isSingle ? "single" : "multi",
});
```

The browser entrypoint uses the modern PDF.js build. For extensions, package `pdfjs-dist/build/pdf.worker.mjs` from the same version (5.7.284) and set `globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc` to its local URL before reading a PDF. Node.js keeps the legacy build.

For older browsers, use the separate `med-pdf-nmo/browser-legacy` entry with `pdfjs-dist/legacy/build/pdf.worker.mjs`.

## Browser Script Tag

For direct browser usage, load the IIFE bundle:

```html
<script src="./dist/med-pdf-nmo.browser.js"></script>
```

Then call the global object:

```html
<input id="pdf" type="file" accept="application/pdf" />

<script>
  document.querySelector("#pdf").addEventListener("change", async (event) => {
    const file = event.target.files[0];

    const result = await MedPdfNmo.answerQuestion(file, {
      question: "Question text",
      variants: ["Answer A", "Answer B", "Answer C"],
      type: "single"
    });

    console.log(result.selectedIds, result.selected, result.confidence);
  });
</script>
```

For public GitHub repositories, CDN usage is also possible:

```html
<script src="https://cdn.jsdelivr.net/gh/lKolabrodl/med-pdf-nmo@main/dist/med-pdf-nmo.browser.js"></script>
```

## Node.js

```js
import fs from "node:fs/promises";
import { answerQuestion } from "med-pdf-nmo";

const pdfBuffer = await fs.readFile("./doc.pdf");

const result = await answerQuestion(pdfBuffer, {
  question: "Which drug is recommended?",
  variants: ["Answer A", "Answer B", "Answer C", "Answer D"],
  type: "single"
});

console.log(result.selectedIds);
console.log(result.selected);
console.log(result.confidence);
console.log(result.evidence);
console.log(result.source);
```

In Node.js, the PDF input can be a `Buffer`, `Uint8Array`, `ArrayBuffer`, or URL string.

## API

### `answerQuestion(pdf, options)`

```ts
const result = await answerQuestion(pdf, {
  question: "Question text",
  variants: ["Answer A", "Answer B", "Answer C"],
  type: "single"
});
```

`pdf` can be:

- `File`
- `Blob`
- `Buffer`
- `ArrayBuffer`
- `Uint8Array`
- URL string
- any object with `arrayBuffer()`

`options`:

- `question`: question text.
- `variants`: answer variants.
- `answers`: alias for `variants`.
- `type`: `"single"` or `"multi"`.
- `mode`: alias for `type`.
- `cacheKey`: optional PDF text cache key.
- `pdfjsLib`: optional explicit PDF.js module override.
- `pdfVerbosity`: optional PDF.js logging level. By default only PDF.js errors are shown, so non-fatal font warnings such as `TT: undefined function` are suppressed.
- `includeSources`: include display-ready source paragraphs; defaults to `true`.
- `sourcePassageMaxChars`: maximum length of one source paragraph; defaults to `1400`.
- `sourcePassagesPerAnswer`: paragraphs kept for each variant, from `1` to `3`; defaults to `1`.

Variants can be plain strings:

```js
variants: ["Answer A", "Answer B", "Answer C"]
```

Or objects with stable IDs:

```js
variants: [
  { id: "A", text: "Answer A" },
  { id: "B", text: "Answer B" },
  { id: "C", text: "Answer C" }
]
```

### Result Shape

```js
const result = {
  selected: ["Answer B"],
  selectedIds: ["B"],
  mode: "single",
  confidence: 0.73,
  scores: [
    { id: "A", variant: "Answer A", score: 0.12, raw: 0.41 },
    { id: "B", variant: "Answer B", score: 0.73, raw: 1.92 }
  ],
  evidence: [],
  source: {
    page: 12,
    text: "A complete source sentence or nearby paragraph from the PDF."
  },
  sources: {
    question: null,
    answers: [
      { id: "A", variant: "Answer A", selected: false, excerpts: [] },
      { id: "B", variant: "Answer B", selected: true, excerpts: [] }
    ],
    pages: [
      { page: 12, text: "The complete extracted text of PDF page 12..." }
    ]
  },
  meta: {},
  raw: {}
};
```

Important fields:

- `selected`: selected answer texts.
- `selectedIds`: selected answer IDs.
- `confidence`: relative confidence for the selected answer or set.
- `scores`: calibrated and raw score per variant.
- `evidence`: PDF snippets used by the scorer.
- `source`: one primary `{ page, text }` citation associated with the selected answer, or `null`.
- `sources`: paragraph excerpts plus full extracted text for every referenced PDF page.
- `raw`: low-level predictor output.

### Display-ready sources

`evidence` remains a compact scoring/debug trace. `source` is the simplest UI field: it contains only the page and the primary localized text. Its text is clipped at sentence boundaries when possible and expands to a nearby paragraph edge. The detailed `sources` field is intended for richer UI display. Neither field affects answer selection:

```js
const sources = {
  question: {
    page: 12,
    text: "A larger paragraph from the original PDF...",
    lineStart: 18,
    lineEnd: 23,
    blockKind: "recommendation",
    stance: "context",
    highlights: [{ start: 34, end: 59, role: "question" }],
    origin: "search_fallback",
    localizationMatch: "normalized",
    contentMatch: "partial",
    evidenceKinds: ["question_search"],
    score: 12.48,
    truncated: false
  },
  answers: [
    {
      id: "B",
      variant: "Answer B",
      selected: true,
      excerpts: [
        {
          page: 12,
          text: "The full recommendation paragraph with nearby context...",
          lineStart: 20,
          lineEnd: 23,
          blockKind: "recommendation",
          stance: "support",
          highlights: [{ start: 110, end: 148, role: "answer" }],
          origin: "scoring_evidence",
          localizationMatch: "exact",
          contentMatch: "exact",
          evidenceKinds: ["recommendation_item_segment"],
          score: 14.2,
          truncated: false
        }
      ]
    }
  ],
  pages: [
    {
      page: 12,
      text: "The complete extracted text of PDF page 12 with physical lines preserved..."
    }
  ]
};
```

`sources.pages` contains each referenced page once, sorted by page number. Its `text` is the complete extracted page text with physical line breaks; it is not clipped to the excerpt. Line indexes are zero-based within that text. `highlights` point into excerpt `text`, so a UI can emphasize the matching words without re-running normalization. When `truncated` is true, `lineStart`/`lineEnd` identify the parent source block for navigation, while highlight offsets remain exact for the displayed excerpt. `stance: "context"` means the paragraph is a broad lookup hit, not strong proof; `contradiction` marks negative evidence and `mixed` marks conflicting signals.

## Multi-Answer Questions

```js
const result = await answerQuestion(pdfBuffer, {
  question: "Which statements are correct?",
  variants: [
    { id: "A", text: "Statement A" },
    { id: "B", text: "Statement B" },
    { id: "C", text: "Statement C" },
    { id: "D", text: "Statement D" }
  ],
  type: "multi"
});
```

`selectedIds` will contain all selected answer IDs.

In `multi` mode the selector intentionally returns at least two distinct answers
when at least two variants are available. This lower-bound prior is part of the
task contract: a multi-answer question normally requires more than one choice,
all keyed multi cases in the validated local corpus contain at least two correct
answers, and keeping the guard improves exact pass rate. The predictor still
estimates whether additional answers should be included from PDF evidence; it
does not read the expected cardinality or an answer key during inference.

## Low-Level Exports

```js
import {
  PredictorEngine,
  predict,
  answerQuestion,
  createPredictorEngine,
  setPdfJsLib,
  clearPredictorCache
} from "med-pdf-nmo";
```

- `answerQuestion`: convenient high-level API.
- `predict`: low-level predictor API.
- `createPredictorEngine`: creates an independent predictor with its own PDF cache.
- `PredictorEngine`: predictor controller class; normally created through `createPredictorEngine`.
- `setPdfJsLib`: explicit PDF.js configuration hook.
- `clearPredictorCache`: clears the runtime predictor cache.

```js
const engine = createPredictorEngine();
const result = await engine.predict(input);
engine.clearCache();
```

## CLI

After installation, the package provides:

```bash
med-pdf-nmo --help
```

Example:

```bash
med-pdf-nmo --pdf doc.pdf --question "Question text" --mode single --answer A="Answer A" --answer B="Answer B"
```

Local development:

```bash
npm run predict -- --pdf doc.pdf --question "Question text" --mode single --answer A="Answer A" --answer B="Answer B"
```

## Build

```bash
npm install
npm run build
```

Build outputs:

- `dist/index.js`: main ESM entrypoint.
- `dist/index.d.ts`: TypeScript declarations.
- `dist/med-pdf-nmo.browser.js`: browser global bundle with `MedPdfNmo`.
- `dist/med-pdf-nmo.browser.mjs`: browser ESM bundle with PDF.js included.
- `dist/browser-shims/*`: browser alias targets for Node built-ins.
- `dist/cli.js`: CLI entrypoint.

## Development Checks

```bash
npm run dataset:validate
npm test
npm run typecheck
npm run build
npm pack --dry-run
npm run eval:train
npm run eval
npm run eval:holdout
```

`npm run dataset:validate` verifies the frozen corpus fingerprint, duplicate PDFs/case groups, split isolation, label integrity, and the multi-answer lower bound. The eval commands are development-only quality checks; they read local PDFs and answer keys to calculate accuracy. `npm run eval:holdout` exits non-zero below `0.80` exact accuracy.

The runtime package API does not read eval files, split files, answer keys, or test fixtures during inference.

## Limitations

- This package is not medical advice and does not replace expert review.
- Quality depends on how well PDF.js extracts text from a specific PDF.
- Scanned PDFs without a text layer may require OCR before being passed to the package.
- The algorithm selects likely answers from PDF evidence, but it cannot guarantee absolute correctness.
- Runtime inference is non-LLM and does not call external intelligent services.

## License

MIT. See [LICENSE](./LICENSE).
