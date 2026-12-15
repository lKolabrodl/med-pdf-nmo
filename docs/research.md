# Research

## Constraints

Runtime inference is JavaScript/Node.js only. It does not use LLMs, transformer inference, remote AI services, generated embeddings, HuggingFace inference, or answer keys. Correct labels are read only by eval scripts.

## Data found

The current deduplicated local corpus has 46 PDF groups under
`__test__/NN-name/`. Each group contains `doc.pdf` and `cases.test.ts`. The
TypeScript case files contain the question, variants, mode, and expected labels.
The predictor never imports these files; `scripts/eval.ts`, `scripts/cases.ts`,
and offline diagnostic scripts read them only for scoring or feature-label
export.

Current parsed cases: 2,771, including 17 unkeyed cases that are skipped by exact eval.

- answer-keyed cases: 2,754
- single-answer answer-keyed cases: 1,893
- multi-answer answer-keyed cases: 861

Reproducibility caveat: only five group case files are tracked by Git; most corpus groups are local/ignored. The current metrics therefore require the local workspace dataset and its manifest fingerprints.

## Approaches considered

| Approach | Pros | Cons | Decision |
| --- | --- | --- | --- |
| Exact string matching | Strong when a question is a literal PDF prefix | Brittle to line breaks, OCR noise, inflection, and tables | Kept as one high-confidence signal |
| TF-IDF/BM25 retrieval | Fast, transparent, no model serving | Needs careful normalization and chunking | Implemented in repo |
| Question+answer phrase scoring | Good for cloze-style NMO questions | Can over-score distractors when all options are nearby | Implemented with proximity signals |
| Contrastive answer scoring | Compares options against the same retrieved context | Still confused by flattened tables | Implemented through per-answer raw scores and calibrated relative scores |
| List/anchor scoring | Improves "относятся/являются/следующие" multi questions | Requires robust anchor extraction | Implemented and kept |
| Line/table chunks | Can recover some table rows | `pdfjs-dist` often flattens table order into one paragraph | Tried; partially kept line chunks, not sufficient |
| Compact numeric windows | Intended to fix numeric table rows | Over-scored neighboring values in flattened text | Tried and reverted |
| Russian number-word aliases | Helps digits vs words like "six" | Folded Cyrillic/Latin extraction produced false numeric matches in nearby context | Tried and reverted |
| OCR fallback | Needed for scanned PDFs | Full JS OCR is heavy and unnecessary for the current text-extractable corpus | Full OCR remains rejected; a bounded Cyrillic edit-distance scorer is retained only for local extraction distortions |
| Small non-LLM feature calibrator | Could improve near-ties and multi pruning without medical text memorization | Dangerous if trained on question/answer text, PDF ids, or labels leaking into features | Exporter and experiment script exist; learned weights are still rejected because dev/holdout stability is worse than fixed structural rules |
| Parenthetical category binding | Separates adjacent answer groups flattened into one paragraph | Unsafe if applied to incidental parentheses or factor-risk example lists | Kept narrowly for explicit category headings |
| Stable medical abbreviation aliases | Recovers common RU abbreviations such as `СПЯ` and `РЭ` | Broad aliases can leak semantics into unrelated endometrium/cancer contexts | Kept as a small guarded dictionary and low-weight evidence |
| PDF comparator artifact normalization | Distinguishes `<=4` from unrelated numeric thresholds | `£` can mean currency in general text | Kept only when `£` appears before a number |
| Type-label ordinal binding | Recovers classification rows like `2 тип: ...` when answer options are `N тип` | Unsafe if treated as a broad numeric boost | Kept through the existing ordinal-row scorer with focus-token and row-boundary guards |

## Iterations 96-100: Three Focused Theories

| theory | isolated validation | decision |
| --- | --- | --- |
| Atomic recommendation binding for single answers | Dev stayed `395/503`; guarded variants reduced holdout to `493/580` and then `492/580` | Rejected. Item boundaries alone do not reliably bind target, condition, and role. |
| Relation-aware numeric tuple resolution | Hardened version reached dev `396/503`; holdout remained `494/580` with zero selected-set changes | Retained. It requires one bounded `(subject, role, conditions, comparator, value, exact unit)` proof and otherwise abstains. |
| Source-coherent multi set decoding | Hardened isolated version reached dev `400/503`; holdout remained `494/580` with zero selected-set changes | Retained only for pure ordinal answer families and an explicit range/list in one atomic recommendation clause. |

The two retained rules are orthogonal: the tuple resolver handles single-answer numeric families, while the set decoder handles multi-answer ordinal families. Combined they reach dev `401/503 = 0.7972`, six cases above baseline, with no holdout selection changes.

Broad variants were intentionally rejected. Global number proximity crossed units and sibling rows; generic set completion treated ordinary list membership as correctness; recommendation-item boosts confused adjacent targets.

## Evaluation Integrity Finding

The earlier deterministic split was group-wise by directory but not content-deduplicated. The audit found two byte-identical pairs and one near-identical COVID pair. All three duplicates are now removed, the split is frozen in a manifest, and validation reports zero repeated normalized records between groups or splits. Historical holdout labels still informed more than 100 iterations, so the current holdout remains a regression/acceptance result rather than a blind generalization estimate.

## Display Source / Provenance Research

The old public `evidence` array is a global top-N scorer trace. It is intentionally compact, may contain penalties or broad lookup hits, and does not guarantee one item per answer. Enlarging `EvidenceItem.text` in place was rejected because selection and structural grouping read that text internally.

The retained architecture adds a post-selection presentation layer instead:

- preserve scorer evidence unchanged;
- retain logical PDF blocks and physical line ranges beside the historical scoring text;
- localize the best evidence for each variant back into original page blocks;
- prefer selected-answer evidence as the primary question paragraph;
- expose explicit `stance`, `localizationMatch`, `contentMatch`, and `truncated` metadata so UI code does not mistake a broad mention for exact proof;
- expose a singular `source: { page, text } | null` projection for clients that need only the primary citation; long excerpts prefer sentence boundaries and nearby paragraph edges;
- expose full extracted page text once per referenced page in `sources.pages`, rather than duplicating it inside every excerpt;
- return empty excerpts rather than a guessed citation when localization or numeric semantics are unsafe.

Real-PDF review found and fixed several visual-provenance traps before retention: `800` inside `8000`, `<5%` vs `>5%`, `3.5` vs `3-5`, slash-dose vs range, unrelated top question pages, mojibake bullet markers, numeric dose lines misread as list numbering, paragraph over-expansion, and eager all-page preparation. The final layer is selection-neutral and uses lazy cached page windows.

## Selected best architecture

The best retained version extracts PDF text with `pdfjs-dist`, normalizes Russian/medical text, builds sentence/list/line chunks, indexes them with BM25, and scores each answer using an ensemble of non-LLM evidence signals:

- direct normalized `question + answer` phrase support;
- answer occurrence near or after question-like text on the same page;
- list-like question anchor segments;
- prefix continuation matching;
- BM25 for `question`, `answer`, and `question + answer`;
- answer coverage and token proximity inside top question chunks;
- calibrated relative scoring and dev-tuned multi thresholds;
- minimum multi-answer cardinality and a narrow third-answer near-tie rule;
- single-character numeric token preservation for dosage/frequency variants.
- narrow line-level binding for dose frequency, conditional-only recommendations, first-line therapy rows, biological/mechanical valve prosthesis recommendation rows, and fibrosis stage rows extracted from the PDF.
- explicit recommendation target binding for multi questions about `назначение/проведение/выполнение X`, so an answer must be supported by the recommendation block for target `X`;
- conservative multi contrast-cue pruning for opposite option cues such as upper/lower, increased/decreased, and distal-proximal/proximal-distal.
- conservative coordinate table-group reconstruction for explicit `Таблица` layouts, binding left row labels to right-side values in multi questions and using a small high-confidence RU route dictionary (`per os`/`внутрь`, `в/в`, `в/м`, `п/к`) for administration-route rows.
- inverse coordinate table binding when the question matches the right-side value and answer options are left-side labels, plus multi-cell row reconstruction with numeric direction checks and structural completion for answers from the same table row.
- narrow full-answer exact matching for single oral-dose questions where the answer is a multi-number phrase and the PDF contains it near the question focus.
- preceding-label binding for long single-answer description prompts that quote text after a label.
- explicit parenthetical category binding and guarded short medical abbreviations for stable Russian forms such as `СПЯ` and `РЭ`.
- comparator normalization for `≤`/`≥` and numeric `£` extraction artifacts.
- narrow continuation-list binding for `основано/основаны на данных...` multi prompts and full-phrase numeric option binding for recommendation/dose/frequency single prompts.
- diagnostics-driven confidence calibration that lowers confidence for flat evidence, close raw-score boundaries, and broad shared chunks without changing answer selection.
- narrow hour-duration alias binding for stable Russian forms such as `6 часов` / `6 ч`, isolated from the broader numeric scorer after a general alias expansion regressed holdout.
- narrow cleanup of spaced numeric reference artifacts such as `[ 8 10 ].`, gated to sentence-final references, plus count-relation binding for `различают N серотипов`-style prompts.
- guarded inline parenthetical-group binding for same-sentence lists such as `ряд ферментов (A, B, C), ...`, requiring focus support around the group and multiple answer options inside it.
- ordinal-row binding for answer labels of the form `N тип`, so classification definition lists like `2 тип: ...` can be used without relying on broad neighboring chunks.
- rejected broad recommendation-block paragraph grouping: it improved dev but regressed holdout, so future work should focus on stronger row/item target binding rather than larger recommendation windows.

On the deduplicated frozen split, the current algorithm reaches dev exact
accuracy `415/523 = 0.7935` and holdout-regression exact accuracy
`460/540 = 0.8519`, passing the command-level `0.80` acceptance target.
External transfer reaches `129/150 = 0.8600`; because those labels informed this
round, this is a regression/transfer score rather than a blind estimate. Across
all keyed questions, exact accuracy is `2078/2754 = 0.7545`.

## Iteration 125-147 research: ten improvement theories

The starting point for this round was train `1072/1541`, dev `415/523`,
holdout `459/540`, and external `109/150`. The newly supplied
`50-dr-gepatit` group scored `45/70` before any new rule was selected.

| # | theory | implementation/experiment | decision |
| ---: | --- | --- | --- |
| 1 | Rebuild relational table rows from X coordinates | Clustered physical items into cells, required question focus and answer in different cells of one row | Kept |
| 2 | Repair local Cyrillic extraction distortions | Tested broad edit matching, then added option-collision, single-token, same-sentence, focus-hit, and coverage gates | Broad version rejected; bounded version kept |
| 3 | Bind percentages to the named subject | Tested generic numeric clauses, then restricted to multiple percentage clauses with no standalone numeric subgroup in the question | Broad version rejected; percentage-only version kept |
| 4 | Normalize comparator direction | Canonicalized verbal and symbolic greater/less forms before value binding | Kept as a safety/equivalence improvement |
| 5 | Recover continued comparison tables | Propagated nearby headers across pages and expanded only inline PDF-local aliases | Kept |
| 6 | Bound table regions | Stopped coordinate capture at new headings/prose/footnotes and rejected implausibly long rows | Kept as a safety improvement |
| 7 | Separate sibling indication scopes | A generic extended indication window regressed holdout; final rule extends and contrasts only discharge-indication sections | Generic version rejected; discharge-only version kept |
| 8 | Parse compact hierarchy | Added `I.` without whitespace, decimal children such as `1.2`, child containment, and parent negation polarity | Kept |
| 9 | Decode repeated recommendations | Collected independent atomic targets sharing one patient context; added an end-of-question gate to avoid incomplete analyte-list prompts | Kept after safety rewrite |
| 10 | Preserve risk-factor direction | Bound a risk heading to its following bullets and expanded abbreviations only from the current PDF | Kept |

The historical iteration log shows the same pattern. Successful changes prove
row, item, parent, target, condition, or direction inside a bounded source
structure. Failed changes increase context width or global score influence:
broad recommendation windows, generic OCR similarity, global numeric
proximity, lower multi thresholds, and a train-only learned cardinality
calibrator all produced plausible but non-transferable gains.

The implementation consequence is deliberate abstention. A rule is retained
only when it has a reusable structural trigger and survives aggregate dev,
holdout, and transfer checks; a medical fact, question id, file name, page
number, expected count, or fixture answer is never part of runtime.

## Feature Calibrator Research Guardrails

The next non-LLM research direction is a small frozen feature calibrator. To avoid fitting the current 40+ PDFs instead of the task, the first step is diagnostic export only:

- `npm run features:export -- --split dev` writes `.cache/features/dev-features.json`.
- Feature rows include labels for offline analysis, but labels are outside `features`.
- Feature rows do not contain question text, answer text, PDF text, PDF names, case ids, or PDF group ids.
- `pdfGroup`, `caseId`, and `answerId` are metadata only and must not be used as model inputs.
- Candidate features are abstract: raw score, calibrated score, rank/gap metrics, answer/question token counts, numeric flags, intent flags, selected-count ratios, and evidence-kind counters.
- Any learned coefficients must be validated by group split by PDF and a leave-PDF-out sanity check before being frozen into runtime.
- Holdout labels are for final reporting only, not for coefficient selection.

Historical pre-dedup dev diagnostic export (must be regenerated before reuse):

- baseline exact: `363/473 = 0.7674`
- single exact: `0.8328`
- multi exact: `0.6181`
- oracle top-k with known cardinality: `0.8076` overall and `0.7500` for multi
- selected false-positive answer rows: `103`
- missed positive answer rows: `99`

The oracle result means cardinality calibration is useful but not sufficient; the remaining gap also needs better structural evidence for tables, lists, and recommendation rows.

Historical train/dev/holdout feature files remain under `.cache/features/`. They are generated local artifacts, not runtime assets, and their old split composition means they must be regenerated before another calibrator experiment.

## First Calibrator Experiment

`npm run calibrator:experiment` trains a small logistic model on train feature rows only. It then tries two offline selection families:

- replacing the selector with model probabilities;
- keeping baseline selections and using the model only as a conservative multi-answer post-corrector.

Historical result on the old pre-dedup feature artifacts:

- full selector replacement remains worse than baseline on dev and holdout;
- after enabling the current fixed structural rules, the best dev-selected post-corrector no longer improves dev (`363/473 = 0.7674`);
- the same dev-selected strategy is slightly better on train (`1108/1597`) but weaker on holdout report-only (`454/550`), so it is still not stable enough to freeze into runtime.

Decision: keep the experiment script, reject the learned selector for now. The next calibrator attempt needs either richer structural features or leave-PDF-out stability checks before any runtime integration.

## July 2026 corpus and cardinality audit

The local corpus was deduplicated before new predictor work. Two duplicate PDFs
were byte-identical; a third COVID pair used different PDF binaries but had the
same 171-page content (`0.9937` normalized token-set Jaccard) and equivalent case
fixtures. The canonical corpus now has 43 PDF groups and no repeated normalized
case records between groups. A tracked manifest freezes the PDF-group split and
both PDF/case fingerprints; validation also rejects likely near-duplicate
groups when at least ten normalized cases recur between the pair.

Fresh exact-set baselines on the frozen split showed the same cardinality shape
on dev and holdout: both under- and over-selection are common. An oracle that
supplies only the true `K` while preserving raw-score rank reaches multi exact
`0.7692` on dev and `0.8247` on holdout, versus baseline `0.6603` and `0.7273`.
There is therefore real cardinality headroom, but it cannot be recovered by a
single global threshold.

A train-only logistic boundary model over abstract score-shape features confirmed
the transfer risk. Its best train result improved multi exact from `0.5185` to
`0.5407`, but dev fell to `0.6218` and holdout to `0.6883`. The model learned the
train document mix (more under-selection than over-selection), not a stable PDF
relation. No weights were added to runtime. The hard `multiMinAnswers = 2` prior
remains because it matches the task semantics and every validated keyed multi
case, while any answer beyond two still requires runtime evidence.

The retained predictor change instead fixes a source-representation mismatch:
comparator-bound grouped thousands such as `> 9 500` are canonicalized to the
same value as `>9500`. It changes exactly one dev selected set, wrong-to-right,
and changes zero holdout sets. This supports the current research direction:
prefer narrow source-structure corrections with abstention over broad statistical
cardinality priors.

## July 2026 follow-up hypotheses after the full iteration audit

All 108 earlier iterations were reviewed before selecting the next experiments.
The new work deliberately avoids the approaches that already failed to transfer:
global multi thresholds, score-distribution cardinality models, broad
recommendation windows, page-section routing, and unconstrained list completion.

Five remaining representation gaps are testable without medical hardcode:

1. A sequence of bullet items with short labels preserves sibling-category
   boundaries even when paragraph extraction is flat. Multi answers found under
   the target label should not be mixed with members under adjacent labels.
2. The same structure can be read in reverse for single questions: a description
   in a bullet body can identify the corresponding short option label, provided
   competing labels occur in sibling bullets and the match is unique.
3. Numeric relation code currently treats some written intervals as two unrelated
   endpoints. A canonical interval object can unify hyphenated and `from ... to`
   spellings while retaining units and subject/role binding.
4. Count questions still use a relatively broad local window. A source clause
   that explicitly binds one number to the counted object is a safer proof than
   proximity to any count cue on the page.
5. Dense option families sometimes differ only by negation. Comparing the
   positive/negative members against the polarity of one bounded source clause
   can resolve the pair without adding domain facts.

Each hypothesis is designed to abstain when its structural proof is ambiguous.
Dev remains the iteration signal; the historically observed frozen holdout is a
compatibility report and acceptance gate, not a blind model-selection set.

### Results of the five-hypothesis round

| hypothesis | decision | exact effect |
| --- | --- | ---: |
| H1 source-coherent multi sibling bullets | kept | dev `+3`, holdout `0` |
| H2 inverse sibling-label binding | kept | dev `+2`, holdout `0` |
| H3 canonical whole-interval tuples | kept | dev `+3`, holdout `0` |
| H4 clause-local counted-object tuples | kept | dev `+2`, holdout `0` |
| H5 exact negation-pair polarity | disabled | dev `0`, holdout `0` |

The retained rules change ten of 523 dev selected sets, all wrong-to-right, and
none of 540 holdout sets. They contain no fixture ids, PDF names, page numbers,
answer text, or medical facts. The result supports the earlier conclusion that
bounded source relations transfer more safely than global score-shape or broad
proximity rules.

## Current corpus and PDF-structure audit

### Lessons from the earlier 115 iterations

The successful iterations share one property: they reconstruct a bounded source
relation before changing an answer score. Examples are comparator-preserving
number normalization, coordinate rows, sibling bullets, whole-interval tuples,
and clause-local count tuples. The rejected experiments also form a consistent
group: wide list completion, page/section routing, broad recommendation windows,
global multi thresholds, a train-only score-shape cardinality model, and broad
exact-answer boosts all mixed neighboring facts or learned the current PDF mix.

The practical rule for the new round is therefore: improve representation first,
require sibling/row contrast, and abstain when a physical line appears to contain
several flattened columns. A higher retrieval weight without a relation parser is
not a plausible fix for the dominant errors.

### Comparable non-LLM document parsing approaches

The implementation remains JavaScript-only, but two mature document parsers
confirm the chosen architecture. Camelot's documented Stream parser groups words
into rows by vertical overlap and infers columns from horizontal text ranges;
its Network parser instead builds and prunes bounding-box alignments before
growing a table. GROBID's full-text pipeline explicitly segments headings,
paragraphs, list items/markers, and tables rather than treating a PDF as one bag
of words. These are structural lessons, not runtime dependencies: Camelot is
Python-based and GROBID is Java-based, so neither was added to this Node runtime.
See [Camelot: How It Works](https://camelot-py.readthedocs.io/en/stable/user/how-it-works.html)
and [GROBID full-text model](https://grobid.readthedocs.io/en/latest/training/fulltext/).

The local implementation uses the coordinates and physical lines already
returned by PDF.js, then reconstructs only structures that can be proved from
adjacent labels, bullets, and numbering. No transformer, LLM, embedding service,
or external inference dependency is used.

### All-PDF extraction audit

`npx tsx scripts/pdf-noise.ts` ran the real extractor over all 46 available PDFs:

- 3,476 pages, about 5.51 million extracted characters, and 91,536 retained
  physical lines;
- all 46 PDFs contain clean Cyrillic text; no mojibake and no PDF met the
  extractor's `ocrNeeded` threshold;
- 4,161 bullet lines and 3,358 numbered lines confirm that list hierarchy is a
  first-class signal, not an edge case;
- 1,831 physical lines end in a word hyphen. Search normalization already joins
  ordinary line-break hyphenation, while intra-item splits such as `Гры жа` need a
  separate conservative document-lexicon repair if pursued later;
- 5,348 retained lines (5.8%) are repeated or generic boilerplate. The largest
  residual classes are evidence-grade annotations (2,694), registry/drug-table
  boilerplate (528), appendix references (461), and running guideline headers
  (448). One document has 27% repeated registry-table fragments; most other
  high-noise PDFs are around 7-9%;
- 714 page objects are empty after intentional removal of table-of-contents,
  bibliography, and bounded metadata-appendix spans. This is not an OCR failure.

Blindly deleting all residual noise would be unsafe. Evidence-grade lines are
useful item boundaries, appendix references can route to clinical algorithms,
and registry text can be the subject of a real question. The safer cleanup work
is layout-aware: remove only headers/footers repeated at the same page edge,
preserve grade lines as metadata boundaries rather than answer evidence, and keep
physical list markers available to structural scorers. The audit also found that
the historical scoring-text joiner recognizes a mojibake bullet spelling while
the presentation block builder recognizes the real `•`; changing that broad
legacy representation was not mixed into this focused predictor round.

### Current external comparison

The pre-change baseline for the three current external PDFs was
`109/150 = 0.7267`, with per-PDF scores `43/50`, `21/30`, and `45/70`.
The final predictor scores `129/150 = 0.8600`: `46/50`, `24/30`, and `59/70`.
Single accuracy is `120/139 = 0.8633`; multi exact-set accuracy is
`9/11 = 0.8182`.

These labels informed the current work, so the final result is a
transfer-development comparison, not blind accuracy. The `+20` exact change
supports the structural direction: prove list/recommendation membership,
relation direction, and table ownership inside bounded physical blocks.

The cleanup conclusion is deliberately conservative. All PDFs already contain
usable text, so OCR or aggressive character cleanup is not the bottleneck.
Retaining both `page.lines` and `page.blocks` is more valuable than collapsing
them into one string: lines preserve exact physical boundaries, while blocks
provide proof for wrapped list items. A future cleanup pass should prioritize
coordinate-stable repeated headers/footers and conservative document-internal
repair of split words; it should not globally delete evidence grades, appendix
references, registry text, or every repeated line.

## Scorer feature-folder and strict-migration study

Three layouts were considered for the scorer layer:

1. Keep flat files and add barrel exports. This shortens imports but does not
   create an ownership boundary for tests, types, fixtures, or future helpers.
2. Put only large scorer families in folders. This reduces the immediate diff,
   but leaves two competing conventions and makes it unclear when a module
   should migrate.
3. Give every scorer one feature folder with a mandatory `index.ts`, while
   allowing simple features to keep their implementation in that file.

The third layout was selected. It provides one predictable import rule and lets
large features grow internally without changing their consumers. An architecture
test now rejects flat `.ts` files directly under `scorers/` and rejects a feature
folder without `index.ts`.

The 1,296-line numeric scorer was also examined as the next strict-migration
candidate. Splitting by arbitrary line count would reduce file size but mix
different evidence contracts. The retained decomposition follows the relation
proved by each heuristic: cloze, value/condition pair, exact option, subject-bound
number, conditioned number, and counted-object relation. `numeric/index.ts`
re-exports exactly the old public surface.

Shared `normalize.ts` and `text-utils.ts` still contain historical non-strict
signatures. Instead of widening the newly strict numeric files with `any`,
`numeric/dependencies.ts` gives those existing functions precise local call
signatures without wrapping or changing their runtime behavior. This removes all
158 numeric-scope strict errors while keeping the broader strict migration
incremental.

## Improvement-theory validation round (iterations 156–163)

The round tested every theory in `docs/improvement-theories.md` without adding a
runtime LLM, learned model, external inference service, or dataset-specific
medical fact.

The extraction experiments were structurally meaningful but had little
incremental decision headroom:

- a shared coordinate grid reconstructed 124 high-confidence dev regions, 752
  merged cells, two page continuations, and 140 rows skipped by the legacy
  numeric row gate;
- adapting those rows to the existing row/group/multicell/membership scorers
  changed no selected answer;
- strict contrastive cardinality and subset coherence reached only four dev
  questions, all already correct;
- a corrected Unicode-aware negation detector was behavior-neutral, while a
  sibling-list exclusion resolver found no fully mapped safe case.

The only accepted accuracy change is document-internal split-token repair.
Broad repair was rejected despite a dev gain because it regressed train.
Restricting repair to structural lines retained the valid
`энцефал опатии -> энцефалопатии` heading repair and removed the regression.
This confirms the earlier research conclusion: improving text normalization is
useful only when source ownership is preserved.

The ablation study also found no removable active mechanism with a transferable
gain. Disabling `optionFamilyCompactComboGuard` fixed one question in the now
development-visible `51-travma` group but broke one dev question. Four other
disabled mechanisms regressed `51-travma`; fourteen were neutral on that group.

The added `eval:loo` command is intentionally described as a fit-free PDF-group
stability audit. The predictor has no fitting phase per fold, and all labels in
the repository are accessible to development, so calling this a new blind LOO
estimate would overstate the evidence. A genuinely sealed future PDF set remains
the required next measurement asset.

## September 2026: two hypotheses and unfinished local experiments

The audit covered the 165 logged iterations, current source modules, and locally
cached experiments absent from the log. The latter include native PDF structure
trials and an unconnected contrastive option-family module. Cached dev scores
alone are insufficient to accept that module: its complete source/config
provenance was not saved, and counterexamples revealed invalid proof logic.

H1 uses the PDF producer's own table hierarchy. PDF.js exposes `getStructTree`
and `getTextContent({includeMarkedContent: true})`; content identifiers connect
the hierarchy to text. This API is documented in the
[official PDF.js reference](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html).
The installed package was also inspected rather than assuming all attributes in
the latest online documentation exist locally. Seven of nine dev PDFs have tags;
two have none. A strict row-and-column consumer changed neither raw scores nor
answers on dev. This repeats the earlier coverage limit: available geometry is
not the same thing as an unambiguous question-to-cell relation.

H2 compares the parts in which the answer options differ, then checks those
parts inside a local source fragment. It reuses the existing untracked prototype
instead of inventing a second disconnected implementation. The unchanged
prototype reproduced its cached dev result, 430/523, but failed synthetic
nonmedical examples: a negated value was treated as positive, and a matching
number could hide a conflicting color. Further checks exposed discarded shared
numeric attributes and reversed negated comparator direction. These are general
logic defects, so the earlier score is not treated as an accepted improvement.

The validation order is fixed: synthetic invariants, dev, then train PDF-group
stability. Only a frozen candidate reaches holdout and external reporting.
Question text, answer text, patient facts, PDF names, case ids, label cardinality,
and split membership are never used as runtime exceptions. All parsing, ranking,
and inference remain local JavaScript/TypeScript; no library or inference service
was added. The historical holdout and all current external groups were already
observed before this round, so their results cannot establish blind accuracy.

The final H2 candidate reached train `1080/1541`, dev `425/523`, holdout
`458/540`, and external `222/332`. It therefore fails the whole-candidate
retention criterion: holdout falls below its baseline `460/540`. Both hypotheses
are disabled in the restored default. The experiment demonstrates a remaining
gap between local attribute matching and actual condition/value ownership; a
combined-category example can also be broader than the exact category requested.
No transfer-specific exclusion or score correction was added after this result.

## October comparator parsing review, iterations 176–178

The active comparator guard uses different grammars for an answer and its source.
This is a representation defect worth testing before another broad scorer or
weight search: spacing, Cyrillic boundaries and complete numeric-token identity
should not depend on which side of the evidence comparison supplies the text.
The hypothesis and retention rule are recorded before candidate evaluation in
`iteration-log.md`.

The replacement parser reads raw Unicode text, keeping code adjacency, decimal
signs and comparison operators intact. It handles symbolic and common Russian
verbal bounds with one grammar. Negated comparators are inclusive bounds with
the reversed direction; opposing inclusive bounds share an endpoint and cannot
prove a contradiction. A percent-marked value keeps its percent notation.

The initial candidate fixed 13 independent synthetic failures but introduced a
floating-point identity defect. A second review supplied two new counterexamples
with distinct large integers and long decimals. Exact decimal-string
canonicalization fixes these without choosing a precision threshold from the
corpus. The final 29 invented scenarios include equivalent decimal spellings,
signed zero, ambiguous evidence, ranges, codes, fractions, and id/order invariance.

This remains a local contradiction guard, not a numerical entailment engine or
a proof of condition ownership. It does not infer a bound from two separated
range endpoints, parse attached letter units as scalar tokens, or compensate for
missing context by widening evidence. No library, training data, medical fact,
or external inference service is added. Aggregate results and acceptance are
recorded separately after the frozen-source evaluation finishes.

Iteration 178 is rejected before transfer reporting: dev is fully zero-delta,
but train loses one exact multi set (`1073/1541`). Correct parsing makes a
previously inactive comparison visible, while the guard itself does not verify
that the alternatives form one numeric family. A penalty can also change a
multi-answer cutoff and admit a different extra option.

Iteration 179 tests the missing precondition rather than changing a weight.
Every option must have one bound and an identical normalized non-bound
signature. Only that explicit bound is removed: units, measurement words and
other numbers remain. A heterogeneous list cannot qualify through an opposing
pair alone. Four additional invented counterexamples fail the unscoped guard;
these and an allowed shared-unit example bring the final syntax scenarios to
34. All 101 focused checks and 862 full unit/contract tests pass before final
candidate reporting. Neither transfer labels nor medical facts inform the rule.

Iteration 179 also fails retention: dev `415/523`, train `1073/1541`. Its exact
source and tests are archived as inactive text artifacts; production is restored
before the next change. This shows that a broader syntax repair and a stricter
family definition cannot simply replace a score heuristic without checking the
whole decision pipeline.

Iteration 180 therefore tests one smaller representation repair. Existing source
cue interpretation is applied only to a complete numeric token; it cannot match
the answer's digits inside another decimal, range, fraction, grouped integer or
code. Power/product boundaries are kept before search normalization. No new
answer grammar or adjustment weight is introduced. The overlapping intervals
`>50` and `<50.5` provide a direct correctness counterexample. Sixteen focused
scenarios pass, and complete dev/train are zero-delta on 2,064 keyed records.
The final transfer gate determines retention; no corpus accuracy gain is claimed
from the syntax checks alone.

The final complete-token correction passes every split and is fully zero-delta
on all 2,936 keyed records. Holdout stays `460/540` and external `221/332`; the
accepted source fingerprint is
`022fa533610332bc14cec0543d98034e198289ae2573476262e13fc52638c9fb`.
It closes demonstrated numeric-identity failures without a measured accuracy
gain. Larger gains still require evidence that the requested value belongs to
the requested condition, and complete multi membership, rather than a wider
comparator grammar alone. The failures in this round do not establish a
non-LLM algorithmic ceiling.


## 2026-10-02: PDF runtime lifecycle (iteration 181)

This change addresses operational failures rather than scorer accuracy. Three
independent synthetic reproductions showed a cached rejected promise preventing
retry, object-identity entries surviving an explicit cache clear, and missing
PDF.js resource destruction. Nineteen new lifecycle scenarios cover both cache
paths, concurrent failures, clear/settle races, all extraction failure stages,
awaited cleanup, cleanup-error precedence, and custom-adapter compatibility.
Fifteen of these scenarios fail on the previous implementation.

Keep promise sharing, but evict a rejected promise only if it is still the
current entry. Replace the WeakMap on clear instead of enumerating or retaining
its keys. Destroy the loading task in finally (document fallback for custom
adapters); this also handles failures before a document proxy exists. Cleanup
must not replace an earlier extraction error. No additional library, inference
service, medical rule, score weight, or selection threshold is introduced.

The installed PDF.js type declarations document loading-task/document destroy
methods. The implementation uses those existing methods; memory reduction is
not quantified in this round. Corpus regression results are recorded separately
in evaluation.md and iteration-log.md.


## 2026-10-02: scoped multi recommendations (iteration 182)

The next experiment separates a recommendation's audience/conditions from its
target slot. Earlier broad-window and contrastive-family candidates failed
because co-occurrence did not establish which condition owned a value. The new
parser requires the whole question scope, in order, inside one explicit source
recommendation. It permits the target before or after the audience but refuses
split scopes, extra source restrictions, numeric/grouped scope syntax and
conditional target clauses. It does not merge neighboring recommendation lists.

Whole answer phrases must occur in the target slot with conjunctions intact.
A small case-ending comparison supplements the existing stemmer when it removes
part of an intact word. Tests use invented workshop instructions and fictional
item names; no dictionary of corpus answer words is introduced. Scope stopwords
are retained, and absence from a target is not negative evidence. Supported
options receive existing-scale structural evidence rather than a forced set.

A new synthetic parenthesis counterexample invalidated the initial scope-token
implementation before aggregate review. Those jobs were canceled; scope syntax
that cannot be parsed is now rejected. This prevents A-or-(B-and-C) from being
identified with (A-or-B)-and-C. Final development reports use r182-scope-final;
the default flag remains off until the predeclared retention gates pass.


Final outcome: retain the scoped resolver enabled by default. It repairs one dev
multi case, with zero selection/score/confidence changes on all other records.
Train and both transfer splits are unchanged. Aggregate moves from 2171/2936 to
2172/2936; the narrow support gate remains intact. This provides one measured
benefit for explicit audience-to-target binding, with no measured transfer gain.
Future expansion requires a represented relation (heading ownership or parsed
condition structure), not relaxed lexical overlap. Full final diagnostics and
source/config provenance are in the iteration-182 result JSON.

## Iteration 183 — text representation and search cost

Two independent normalization experiments tested the existing lexical
signals. The first folded the stop-word dictionary once with `foldLookalikes`
before the tokenizer's multi-letter lookup. The raw dictionary stayed intact
for PDF repair. The second compared the prefix returned by `phraseTokens`
directly with normalized page text. Normalizing it twice can split a word
where folded Latin lookalikes meet the remaining Cyrillic letters.

The third experiment transposed the existing per-chunk frequency maps into
an inverted index. Native JavaScript maps support both per-document lookup
and iteration over matching chunks. A `Float64Array` preserves the precision
of JavaScript numbers. Keeping the formula and stable sort avoids a new
dependency or a change to the scoring scale.

## Iterations 184–196 — comparing complete multi-answer sets

The earlier logistic experiments mostly used aggregate scores. This study
adds within-page distances between the question and option mentions and
between different options. A set is scored partly by the links between
members and partly by the links from excluded options to selected members.
This tests whether an apparent cluster also attracts the alternatives.

The comparison included a literal swap rule, independent option regression,
pairwise set ranking, agreement rules and a conservative margin against
the production selection. The fit uses deterministic full-batch Adam with
L2 regularization in TypeScript. The only learned artifact is a vector of
58 scalar weights. No new runtime library or network service is required.

## Iterations 197–208 — sibling lists and competing answer sets

The previous table studies tested text geometry and native structure tags.
The new offline probe uses PDF.js graphics operations to find drawn row
and column separators. Another probe finds repeated whitespace gutters.
Neither improved dev. The scripts retain both for comparison. Filled
rectangles can be shading, and image-only table boundaries do not appear
as paths. The path reader is a diagnostic for this PDF.js version, with
limited support for straight segments, transformations and paint operations.

Other probes reconstructed decimal heading ancestry and matched opposite
recommendation statements sharing question terms. These had low coverage.
The most useful structure was local parallel numbering. It identifies
adjacent labels with mutually exclusive entries and needs only the physical
lines already extracted by the predictor.

For review, the same fixed set scores permit a comparison with all plausible
alternatives. A single high-scoring excluded option can make the original
score gap negative even when a set is well supported. The normalized set
weight incorporates all competing combinations. It depends on option count
and is intended for prioritizing human review. No coefficients were refitted.

## Multi-answer context study, 2026-12-15

The control missed one member in 71 training questions, included one
extra in 39 and needed one replacement in 54. This made a single score
cutoff a poor way to resolve all three patterns. We compared complete sets
with the same retrieved evidence and measured exact matches on whole PDFs
excluded from the two set-model fits.

| Experiment | Exact sets /540 in grouped training replay | Observation |
| --- | ---: | --- |
| 209, pairwise logistic loss | 309 | Reference with a complete-mention gate |
| 210, conditional log loss | 309 | Changing the objective alone made little difference |
| 214, compact character matches and similarity among alternatives | 331 | Partial mentions can supply usable evidence |
| 216, weighted positional alignment | 335 | Rare words help distinguish near-duplicate options |
| 217, common windows | 354 | Compare the weakest member with competitors in the same passage |
| 264, integrated evidence and decision rules | 374 | Same-size replacements and additions need different checks from deletions |
| 282, protect structural matches and check full-set expansions | 376 | Retained for the transfer comparison |
| 289–291, shallow boosted trees | 353–374 | Extra interactions did not improve exact selection |

The linear fit uses a softmax over all admissible sets for one question.
Subtracting the keyed feature vector from each candidate leaves the
likelihood unchanged. This gives one loss term per question regardless
of the number of options. An L2 penalty of 2 limits the coefficient norm.
The offline Node.js trainer uses full-batch L-BFGS, ten curvature pairs,
backtracking and at most 80 steps. Typed arrays suffice for the 13,128
training candidates. This required no new dependency. Inference uses only
the two exported vectors, local text operations and ordinary arithmetic.

The grouped replay measures transfer of the set-ranking stage with fixed
upstream scores. It was reused for model selection. The dev checks also
informed the design. Neither is a blind estimate of quality on future
documents. See the [iteration log](./iteration-log.md) for all variants,
including discarded hypotheses and changes to the review signal.

The post-freeze study in 292–297 also tested different training groups,
randomized target membership at fixed size and reversed option order.
The ten training partitions all favored the context ranking. Assigning
random members erased the advantage. Reversing the inputs of the full
pipeline changed eight of 540 training sets, down from twenty with the
prior selector. All eight had changed preliminary selections and tied
option scores. This leaves an upstream source of order dependence.
