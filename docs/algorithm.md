# Algorithm

> Карта слоев, управляющих классов, зависимостей и extension points:
> [`architecture.md`](./architecture.md).

## Input

PDF extraction caches successful runtime data and shares in-flight requests.
Failed requests are evicted so the next call can retry. Cache clearing invalidates
both explicit/URL keys and object identity entries, without cancelling callers
already in flight. An older failure cannot evict a newer cached request.

Extraction awaits PDF.js loading-task destruction in `finally`, falling back to
document destruction for custom adapters. Adapters without either hook remain
supported. Cleanup failures propagate after successful extraction; if extraction
also failed, its original error is preserved. The cache retains plain extracted
text/layout and search indexes, not the PDF.js document or worker.

`npm run predict` accepts either a JSON request file or CLI flags.

JSON shape:

```json
{
  "pdfPath": "doc.pdf",
  "question": "Question text",
  "answers": [
    { "id": "A", "text": "Option 1" },
    { "id": "B", "text": "Option 2" }
  ],
  "mode": "single"
}
```

CLI examples:

```bash
npm run predict -- --input request.json
npm run predict -- --pdf __test__/35-cron/doc.pdf --question "..." --mode single --answer A="..." --answer B="..."
```

## Output

The predictor returns machine-readable JSON:

- `selected`: selected answer ids;
- `mode`: `single` or `multi`;
- `confidence`: calibrated confidence for the selected answer/set;
- `scores`: calibrated score per answer id;
- `rawScores`: uncalibrated evidence score per answer id;
- `evidence`: PDF snippets with page, answer id, evidence kind, and score;
- `sources`: display-ready question context, paragraph-sized excerpts for every answer variant, and deduplicated full extracted text for every referenced page;
- `meta`: PDF page/chunk count and detected question intent.

## Runtime Pipeline

1. Extract PDF text page-by-page with `pdfjs-dist`, stripping generic running boilerplate (`страница N из M` footers, standalone page-number lines, and URL/source lines) so it does not pollute chunks or numeric matching. The running guideline header is intentionally kept because it carries the disease name. The "Список литературы" (bibliography) section is also removed — it is ~22% of the text, is pure citation noise that can never be an answer, and is cleanly bounded from its heading to the next "Приложение ..." section so all clinical appendices are kept; removing it sharpens term IDF and cuts false Latin/gene matches from author/journal names. More pure-metadata blocks are removed for the same reason: the table of contents (detected by its dotted/ellipsis leaders, since most TOCs have no "Содержание"/"Оглавление" heading), the front-matter appendix list, and appendix А1 "Состав рабочей группы" (working-group names). Methodology (А2), related-documents (А3), and the quality-criteria checklist were tested and NOT removed — they regressed held-out accuracy because their text is close to clinical vocabulary; clinical appendices Б/В/Г are always kept, and "рабочая группа" glossary definitions are kept as content.
   The extractor also detects real `Список сокращений` / abbreviation-list blocks when the heading is followed by multiple abbreviation entries. It strips parenthetical tails inside those entries, including service fragments such as `(Код АТХ: A02BC01)` and generic metadata-like notes such as `(хв 1223)`, then exposes document-specific `{ abbr, expansion, page }` aliases in `pdfText.abbreviations`. The abbreviation block is bounded by common next-section headings (`Термины и определения`, numbered sections, bibliography, appendices), using whitespace/end-of-line boundaries instead of JavaScript `\b` for Cyrillic text. These aliases are metadata, not answer-key data.
2. Detect low-text PDFs and expose `meta.ocrNeeded`; no OCR is run.
3. Normalize text:
   - Unicode NFKC;
   - lowercase;
   - `ё/е`;
   - dash, punctuation, decimal, range, and whitespace cleanup;
   - safe Cyrillic/Latin lookalike folding for mixed medical/PDF text;
   - Greek-letter aliases: `α/β/γ` and Russian `альфа/бета/гамма` are folded to the same `alpha/beta/gamma` search forms;
   - bracketed numeric reference marks such as `[151].` are removed before search tokenization when they appear before sentence punctuation or end-of-text;
   - light Russian suffix stemming;
   - preservation of numbers, percentages, dosages, and common medical abbreviations.
   - one-character numeric tokens such as `1` and `2` are kept, because they distinguish dosage/frequency patterns like `500 мг x 1` vs `500 мг x 2`.
4. Build chunks:
   - page-level text;
   - paragraph/sentence sliding windows;
   - line and line-pair chunks;
   - heading/list context chunks.
5. Index chunks with an in-repo BM25 implementation.
6. Score each answer with non-LLM evidence signals:
   - `question_answer_phrase`;
   - `answer_after_question`;
   - `answer_window` / `answer_directional_window`;
   - `question_anchor_segment`;
   - `question_prefix_continuation`;
   - `preceding_question_label` for long description questions where the PDF writes the answer label before the quoted question text, for example `label: description...`;
   - `question_continuation_list` for multi questions continued in the PDF as `основано/основаны на данных...`, using a longer local line window so the whole list can be seen;
   - `focused_answer_window` for answer hits inside narrow windows that also contain distinctive question-condition tokens;
   - `section_list_segment` for `по <section>` list questions, binding answers to the matching section until the next `По ...` heading;
   - `row_label_segment` for explicit row/list labels in the question, including `МКБ-10 ... кодируется`, stage labels, localized/generalized/rare forms, and age-form labels;
   - `classification_code_segment` for code/MKB questions: an answer code is matched to its own PDF row/window, with OCR normalization for extracted `J` codes such as `.140` and `Л41`;
   - `mkb_class_exclusion_absent` for narrow MKB class exclusion questions: options found in member rows such as `C44.0`/`C44.1` are treated as included in the class, while absent options answer `not included` wording;
   - `polarity_match` / `polarity_mismatch` for increase/decrease and more/less direction near the answer term;
   - `latin_fuzzy_ocr` for multi-answer Latin tokens degraded by PDF OCR/extraction noise;
   - `label_number_proximity` for category/range questions such as severity labels followed by numeric ranges;
   - `short_label_visual_row` and `short_label_exact_row` for compact TNM/roman labels such as `T4`, `T0`, `N0`, and `III/IV`, using nearby coordinate-extracted PDF lines, adjacent pages, and exact label-row continuation when available;
   - `cloze_gap_local` for single-answer blank count questions where the right side of the blank contains `раз/сутки/прием` cues; this uses local line windows, small Russian number aliases, question-number proximity, and contrast penalties to avoid neighboring dose alternatives;
   - `visual_table_column` for multi-answer severity/classification tables: the scorer finds the question's column label in PDF `lineItems` by x-coordinate, then accepts an answer only when its metric token and fully covered numeric/range value appear in that same column;
   - `coordinate_table_row` for single-answer table/classification questions: the scorer groups PDF `lineItems` into x-separated cells, merges nearby row continuations, rejects recommendation/comment metadata rows, and scores the answer only when its cell has enough table context and distinctive question-focus support;
   - `gene_sentence_segment` for mutation/polymorphism gene questions: short Latin gene-symbol answers are matched inside the single sentence that contains the question focus, including OCR variants such as Cyrillic lookalike genes and spaced digit forms;
   - `clinical_feature_segment` for narrow `has following clinical signs` multi questions: positive feature sentences near the form/disease focus are boosted, while same-sentence `not typical/not characteristic/absent` cues become `clinical_feature_negated` penalties;
   - `bounded_list_segment` for local list evidence tied to syndrome names, age clauses, and `triad` cues;
   - `ordinal_list_segment` for numbered stages, therapy-line questions, and numeric `N-я ступень` step lists, including page-break continuation; heading-like `терапия N-й линии` windows are narrowed so previous-line drugs do not leak into the current line;
   - `answer_ordinal_row` for answer options that are themselves stage/degree/type labels (`1/2/3`, `I/II/III`, `N тип`) and must be bound back to the matching classification row or definition-list item; Roman labels require token boundaries so `I` does not match the start of `II`/`III`;
   - `label_definition_segment` for questions like `считается <label> при ...`;
   - `recommendation_polarity_match` for narrow negative-recommendation questions;
   - `exact_numeric_option_segment` for single-answer recommendation/dose/frequency prompts where a full numeric option phrase appears in a relevant local line;
   - `explicit_recommendation_target_segment` / `explicit_recommendation_target_mismatch` for multi questions about `назначение`, `проведение`, `проводить`, or `выполнение` a specific target; the answer must be supported by the recommendation block for that target, and confident hits in neighboring recommendation blocks get a mild penalty;
   - `recommendation_block_segment` for multi-answer recommendation questions where one recommendation item itself contains both enough question context and an answer option; this is disabled for multi `назначение X` prompts, because those often need a target line plus dose/course comments rather than one-line item matching;
   - `frequency_recommendation_line` with stricter unit matching for `дни` vs `сутки`;
   - `conditioned_number_segment` and `numeric_condition_*` for tightly scoped condition/value rows such as `2-я неделя -> 0,05`, `20-30 кг -> 60 мг`, and phase abbreviations like `ХФ/ФА/БК -> 400/600 мг`;
   - `count_relation_segment` for single-answer count questions whose variants are short numeric answers, binding the number to local count/relation cues and question focus while ignoring long biomedical answers that only contain incidental numeric tokens;
   - `contrast_cue_mismatch` for multi-answer variants whose strongest evidence contains the opposite cue, such as upper vs lower/basal, increased vs decreased, or distal-proximal vs proximal-distal order;
   - `modifier_target_mismatch` for modifier/noun oppositions such as early vs late menopause, where the opposite modifier is bound to the same target noun in the evidence;
   - `coordinate_table_group` for multi-answer rows in explicit PDF tables: coordinate-extracted left labels are bound to right-side value cells, row continuations are merged, compound labels such as `X/Y` must match all question-focus parts, and numeric-only matches are rejected unless there is lexical or synonym support;
   - `coordinate_table_group_inverse` for the opposite table shape, when the question describes the right-side value cell and the answer option is the left-side label;
   - `coordinate_table_multicell_row` for explicit table rows where one row contains several answerable values across multiple cells/continuation lines; it checks row category cues such as severity, rejects generic header rows, and verifies numeric direction compatibility for expressions like `до 120` vs `более 120`;
   - `parenthetical_group_segment` for explicit category headings followed by one parenthetical answer group, with conservative gating so adjacent parenthetical groups are not merged into one answer set;
   - `roman_stage_segment` for table-style roman stage rows under a `Стадия` heading, including questions written as `II стадия`;
   - `temporal_cue_match` / `temporal_cue_mismatch` for single-answer day/night cues;
   - `bm25_question_answer`;
   - `question_chunk_answer`;
   - `answer_chunk_question`.
   - `abbreviation_alias_window` for multi-answer questions where an answer matches a cleaned document-specific abbreviation expansion, and the abbreviation itself occurs outside the glossary page in a local window with question-context support. The scorer ignores single-answer questions, two-character abbreviations, glossary-page hits, reverse generic matches such as `с-м = синдром` for `синдром X`, and strong literal hits where the answer is already directly found.
   Recent retained row-level signals also include `type_ordinal_segment`, `term_definition_segment`, `recommendation_item_segment`, `drug_dose_segment`, and `fibrosis_stage_row` for tightly scoped type/order, definition, recommendation-row, dose-frequency, and fibrosis-stage row binding. Ordinal line windows use soft focus-token coverage for Russian inflection differences, keep only a short pre-ordinal context, and reject windows where a specific focus token is locally negated by cues such as `без`, `отсутствие`, or `нет`. `term_definition_segment` now also handles `X называют...` definition-style multi questions and requires exact in-window abbreviation evidence when an answer option contains an uppercase abbreviation. The fibrosis scorer now also handles METAVIR `F0-F4` descriptor rows such as absent fibrosis, septa-based F2/F3 descriptions, and cirrhosis. Phrase generation also includes safe variants for answers split around hyphens in PDFs, for `ингибиторы <ABBR>` options that may appear as compact `и<ABBR>` text in guidelines, for a small high-confidence Russian therapy synonym dictionary such as `гормонотерапия` / `гормональная терапия` / `МГТ`, and for stable medical abbreviations such as `СПЯ` and `РЭ`.
   Normalization preserves comparator expressions and folds common PDF extraction artifacts: `≤`/`≦` become `<=`, `≥`/`≧` become `>=`, and `£` before a number is treated as a likely `<=`. Numeric PDF references are removed when they have reference-like punctuation; spaced reference artifacts such as `[ 8 10 ].` are removed only before a sentence-ending dot. Numeric coverage also adds a guarded OCR variant for short split digit groups such as `9 00 мг`, so a source line can still match an answer containing `900 мг`. Values immediately bound to a comparator are canonicalized with grouped thousands, so PDF text `> 9 500` and answer text `>9500` refer to the same value without relaxing comparator direction.
   `exact_answer_phrase` is deliberately narrow: it only boosts single-answer oral-dose prompts such as `назначение ... внутрь по`, requires a full multi-number answer phrase in the PDF, and still checks local question-focus tokens.
   A small route synonym dictionary maps high-confidence administration-route forms inside table evidence: `per os`/`внутрь` to peroral, `в/в` to intravenous, `в/м` to intramuscular, and `п/к` to subcutaneous.
   Frequency/duration recommendation evidence is guarded by the subject of the answer: matching only `3 суток` or `7 дней` is not enough when the answer names a different drug or medical agent. Frequency-polarity evidence handles general language cues such as `наиболее част...`, `редк...`, and `ведущ...`: the answer phrase must occur in the same sentence-like fragment as the cue and outside parenthetical examples, or in a bullet item immediately under a matching heading such as `Редкие формы:`. Dose evidence treats ranges such as `10-15 мг` as ranges; a range answer is not considered confirmed by a separate maximum-dose statement such as `до 25 мг`. Slash-dose pairs such as `90/400 мг` are bound by component order near compact combinations (`A+B`, `A/B`), and the right side of the slash is not re-read as a standalone dose for the first component. Hour duration aliases are handled narrowly: answer phrases such as `6 часов` can match a bounded source phrase `6 ч` / `6 ч.`, but this is isolated in `exact_hour_alias_segment` so dense month/dose numeric families are not broadly reweighted. Count-relation evidence binds `количество/число` questions to local count forms such as `различают N серотипов` and requires the target word near the counted number. Parenthetical-group evidence handles both category headings and tightly guarded inline lists such as `ряд ферментов (A, B, C), повреждающих...`, requiring question-focus support around the parentheses and at least two answer options inside the same group. Type-label ordinal evidence handles classification definition rows such as `2 тип: ...` with the same focus-token and next-row boundary checks used for stages/degrees. Simple dense comparator families are guarded: if an answer says `>N` but its evidence only supports `<N` for the same number, the answer is penalized. Compact treatment abbreviations such as `A/B` are treated as combinations only when the parts look like short non-unit abbreviations; units such as `мл/кг` and `МЕ/мл` are not treated as treatment combinations. For questions that explicitly exclude a clinical subgroup (`без X`), local evidence under `при X` / `наличие X` is penalized; procedural phrases such as `без проведения` are skipped.
   Definition-exact evidence handles `X это ...`, `Под X понимают ...`, and dash-definition rows. The answer phrase must be in the same definition fragment and the fragment label must match the question term, allowing a one-edit OCR typo in the label. For nested definition options, a conservative completion adjustment prefers a longer option only when it contains shorter alternatives and already has strong definition evidence.
   Additional conservative structural passes run only when their complete contracts are satisfied:
   - `relation_tuple_segment` handles single-answer dense numeric families. It first verifies that all options share one lexical skeleton and exact unit signature, then requires one bounded source fragment to jointly support the question subject, an explicit semantic role, mandatory conditions, comparator direction, value, and unit. It abstains on negative/ambiguous questions, cross-unit evidence, missing roles, or conflicting trusted structural evidence.
   - `interval_relation_tuple_segment` extends that contract to whole ranges. It canonicalizes hyphenated and `from X to Y` forms, decimal commas, inherited units/percent signs, and nested lower-bound ranges, but never treats two unrelated endpoint mentions as proof of one interval.
   - `sibling_list_multi_segment` and `sibling_list_single_segment` reconstruct bounded physical bullets of the form `short label. body`. The forward resolver selects members only from the uniquely named sibling body; the inverse resolver maps one uniquely matching body back to its short answer label. Both require sibling contrast and abstain on isolated or ambiguous bullets.
   - The sibling parser also accepts short stage/type/degree/class rows, reads
     them label-to-body or body-to-label, treats ordinal zero as a real label,
     and rejects long non-bullet rows that probably contain flattened columns.
   - The hierarchical-list resolver binds numbered children to the nearest
     Roman-labelled parent and requires contrast with sibling parents before it
     changes a multi set.
   - The recommendation-proposition resolver first retrieves one target item,
     then compares positive/negative and universal/plain propositions. It
     abstains for restricted `only X` propositions. A wrapped item is trusted
     only when `page.blocks` proves one physical bullet boundary; raw lines are
     never broadly glued across a new recommendation.
   - `clause_count_tuple_segment` handles short pure-integer answer families only when one sentence or tight line pair contains a count predicate, the counted object, and exactly one candidate value. Percentages, ranges, doses, comparators, missing objects, and conflicting count fragments are excluded.
   - `explicit_ordinal_range_set` is a set-level decoder for multi-answer questions whose options are only ordinal labels of one kind (for example, several stages or degrees). It may override ordinary thresholds only when one atomic positive recommendation clause contains the question focus, intervention target, mandatory conditions, and one unambiguous explicit range/list. Citations, evidence-grade annotations, sibling bullets, adversative clauses, negated recommendations, and conflicting coordinate-table evidence are excluded.
   - An exact-negation-pair clause resolver is implemented as an isolated prototype, but disabled by default: the full corpus contains too few eligible pairs and aggregate evaluation found no exact-selection gain.
   - These passes use fresh bounded fragments rather than global BM25 windows. Atomic recommendation segments stop at grade/comment lines, new bullets, numbered headings, and unconnected line continuations.
7. Combine evidence into raw answer scores.
8. Apply a frozen non-LLM feature layer over the evidence kinds:
   - evidence-kind contracts, structural/broad groups, and selection/confidence evidence lists are centralized in `src/predictor/scorer-registry.ts`;
   - small structural evidence bonuses for reliable row/table/code/list scorers;
   - pairwise single-answer contrast when the top two raw scores are near-tied and one candidate has much stronger structural support;
   - conservative multi-answer cardinality adjustments;
   - an all-options guard for 3- and 4-option multi questions, because selecting every option is almost always an over-selection in this corpus;
   - a crowded-tail guard for 4-option multi questions where 3 answers were selected but the third and fourth raw scores are nearly tied; this trims the ambiguous tail to top-2 rather than treating a weak 3-of-4 set as reliable;
   - structural group completion for explicit multi-cell table rows: if two selected answers are supported by the same reconstructed row, a weaker candidate from that same row can be added when it has strong structural evidence;
   - generic structural-cluster pruning for recommendation-like multi questions, gated away from broad list/source/dose-regimen patterns;
   - generic-population adjustment for multi recommendations, applied only when a broad population answer has a more specific same-population alternative among the options.
9. Calibrate scores with relative spread and a softmax-like transform.
10. Select:
   - `single`: highest raw score, except for a conservative near-tie specificity tie-break when top-1/top-2 raw scores are almost equal;
   - `multi`: answers passing absolute, relative, or score-gap thresholds, followed by a hard lower bound of two distinct answers whenever two variants exist.
11. In `multi` mode, apply a filtered shared-segment boost: if strong selected candidates point to the same high-quality segment, another candidate can be lifted only when it also matches that segment and already has enough prior raw support. This reduces under-selection while avoiding the broad extra-answer regression seen in earlier experiments.
12. Compute output `confidence` separately from selection. This confidence layer does not change selected answers; it discounts predictions supported only by flat search evidence, close selected/unselected raw boundaries, or broad shared chunks without structural evidence.
13. Build UI provenance after selection. `source-context.ts` localizes the unchanged short scorer evidence inside the original PDF page blocks, expands it to a bounded paragraph/recommendation/table-row context, preserves source line ranges and newlines, and adds highlight offsets. The result also exposes a simplified singular `source: { page, text } | null`; long text is clipped at sentence boundaries when possible and includes nearby paragraph edges. This post-selection layer cannot change raw scores, selected ids, or confidence.

## Code Layout

- `src/cli.ts`: predict CLI and JSON/flag input parsing.
- `src/predictor.ts`: 65-line composition root, backward-compatible functional API, and factory for isolated `PredictorEngine` instances.
- `src/predictor/engine.ts`: class-based orchestration of the complete prediction lifecycle.
- `src/predictor/context-builder.ts`: shared question/runtime context and document-level structure preparation.
- `src/predictor/contracts.ts`: contracts shared by the controller and pipeline classes.
- `src/predictor/config.ts`: shared predictor thresholds.
- `src/predictor/constants.ts`: shared stopword/label constants.
- `src/predictor/runtime.ts`: `PdfRuntimeStore`, PDF extraction cache, and input answer normalization.
- `src/predictor/pipelines/structural-resolver-pipeline.ts`: ordered document-level list/recommendation resolver execution.
- `src/predictor/pipelines/answer-scoring-pipeline.ts`: stable per-answer scoring order and context propagation.
- `src/predictor/pipelines/score-adjustment-pipeline.ts`: generic sequential runner for set-level and post-scoring processors.
- `src/predictor/pipelines/score-adjustment-processors.ts`: nine individually named processors, assembled in an explicit behavior-significant order by the composition root.
- `src/predictor/confidence-calculator.ts`: confidence-only policy, separated from answer selection.
- `src/predictor/result-builder.ts`: stable public result, diagnostics, evidence, and provenance assembly.
- `src/predictor/scorer-registry.ts`: scorer/evidence-kind registry plus shared structural, broad, noisy, confidence, diagnostics, and feature-export evidence contracts.
- `src/predictor/text-utils.ts`: shared phrase, token, evidence, proximity, and number helpers.
- Every scorer is a feature folder under `src/predictor/scorers/`; its
  `index.ts` is the only public module boundary. Larger scorer families keep
  implementation files inside that folder.
- `src/predictor/scorers/answer-score/index.ts`: behavior-frozen per-answer scoring sequence and evidence aggregation.
- `clinical-feature/index.ts`, `classification/index.ts`, `search-support/index.ts`, `list-evidence/index.ts`, `definition/index.ts`, `multi-support/index.ts`, `age-stage/index.ts`, and `ordinal-utils/index.ts`: thematic modules extracted from the former legacy scorer collection without changing score arithmetic or evidence order.
- `search/index.ts`: anchor, section, phrase, and row-label retrieval scorers.
- `abbreviation-alias/index.ts`: document-specific abbreviation-list alias scorer for multi-answer questions.
- `focused/index.ts`: question focus extraction plus local focused-window and line/pair evidence scorers.
- `biomedical-symbols/index.ts`: Latin biomedical token, gene-symbol, and OCR-lookalike normalization scorers.
- `coordinate-table/index.ts`: stable facade for the
  coordinate-table scorer family.
- `coordinate-table/shared.ts`: base physical-cell and
  row reconstruction plus common answer/cell matching.
- `coordinate-table/relational.ts`: relational
  multi-column rows, continued headers, bounded table regions, and
  document-local inline aliases.
- `coordinate-table/groups.ts`: multi groups,
  inverse-binding, and multi-cell row reconstruction.
- `coordinate-table/membership.ts`: whole-table
  membership support.
- `coordinate-table/types.ts`: strict cell, row, map,
  cache, and support contracts shared only inside this scorer family.
- `drug-dose/index.ts`: drug/dose/frequency row scorer, including slash-dose order and component-assigned `N mg component` binding.
- `exact-answer/index.ts`: narrow exact full-answer scorer for oral dose prompts.
- `frequency/index.ts`: frequency/duration recommendation scorer.
- `frequency_polarity_segment` / `frequency_polarity_list_item` in `clinical-feature/index.ts`: narrow sentence/list-heading scorers for common/rare/leading frequency wording.
- `definition_exact_answer_segment` in `definition/index.ts`: narrow exact-answer scorer for definition fragments with term-label binding and one-edit OCR tolerance.
- `recommendation-item/index.ts`: narrow recommendation item, explicit target, and multi recommendation-block scorers, plus the atomic recommendation-segment builder shared by the ordinal set decoder.
- `fibrosis-stage/index.ts`: fibrosis/METAVIR stage row scorer.
- `direction/index.ts`: polarity, temporal day/night, clinical course manifestation, contrast-cue, modifier-target, and excluded-condition mismatch scorers.
- `numeric/index.ts`: stable facade for cloze-gap, condition-pair,
  exact-numeric/hour option, numeric-condition, count-relation, and
  subject-bound percentage-clause scorers. The implementations live in
  `numeric/cloze.ts`, `condition-pair.ts`, `exact-option.ts`,
  `subject-bound.ts`, `numeric-condition.ts`, and `count-relation.ts`;
  `numeric/dependencies.ts` is a typed adapter boundary around shared
  legacy helpers and does not change their runtime behavior.
- `ocr-fuzzy/index.ts`: bounded Cyrillic edit-distance and
  fragmented-token repair. It requires the answer distortion and question
  focus in the same sentence and abstains on colliding option terms.
- `option-family/index.ts`: dense option-family guards for comparator direction and compact abbreviation combinations.
- `relation-tuple/index.ts`: bounded subject/role/condition/value/unit resolver for single-answer numeric and whole-interval option families.
- `sibling-list/index.ts`: forward multi membership and inverse single-label binding for bounded sibling bullets.
- `ordinal-row-gate/index.ts`: rejects row-ordinal evidence when the option does not itself begin with the matching stage/type/degree/class label.
- `hierarchical-list/index.ts`: reconstructs bounded
  Roman-parent / numbered-child list membership, including compact `I.` labels,
  decimal children, and parent negation polarity.
- `recommendation-proposition/index.ts`: separates recommendation target lookup from polarity/quantifier comparison and uses extractor-proven physical blocks for wrapped bullets.
- `recommendation-set/index.ts`: reconstructs repeated atomic
  recommendation targets that share one patient context, with an explicit
  abstention gate for incomplete analyte prompts.
- `risk-factor-list/index.ts`: binds a risk-factor heading to
  its child bullets in the stated direction and expands only PDF-local
  abbreviations.
- `count-tuple/index.ts`: clause-local counted-object/value resolver for short integer option families.
- `negation-pair/index.ts`: exact paired-option polarity prototype; present for focused testing but disabled in the default config.
- `multi-set/index.ts`: explicit ordinal range/list decoder for source-coherent multi-answer sets.
- `src/predictor/source-context.ts`: post-selection, display-only question/answer source paragraph builder.
- `src/predictor/types.ts`: answer/evidence score contracts.
- `src/predictor/selection.ts`: score calibration and single/multi selection.
- `src/pdf.ts`, `src/chunk.ts`, `src/bm25.ts`, `src/normalize.ts`: extraction, chunking, retrieval, and normalization utilities.
- `scripts/export-features.ts`: offline feature exporter for future non-LLM calibration experiments. It calls predictor with diagnostics enabled, but writes only abstract numeric/categorical evidence features, never question text, answer text, or PDF text.
- `scripts/calibrator-experiment.ts`: offline logistic-calibrator experiment over exported features. It is not used by runtime predictor and currently does not produce frozen weights.
- `scripts/dataset-manifest.ts`: frozen deduplicated PDF-group composition, split membership, and aggregate PDF fingerprint.
- `scripts/validate-dataset.ts`: corpus-integrity, duplicate-group, split-leakage, and label/cardinality checks; this script is development-only and is never imported by runtime.

Current selection thresholds:

- single specificity tie-break: top-2 can replace top-1 only when raw gap is `<= 0.2`, top-2 is at least `0.94 * topRaw`, and its generic specificity score is higher by `>= 0.5`
- multi relative threshold: `0.84 * maxRaw`
- multi absolute threshold: `12`
- multi gap threshold: `0.72`
- minimum selected answers in `multi` mode: `2`. This is an intentional task prior, not inferred answer-key information: every validated keyed multi case has at least two correct answers, and a real multi-choice interaction requires more than one choice. Additional cardinality is still derived from PDF evidence.
- third-answer near-tie inclusion: add the third answer when it is within `0.45` raw score of the second and at least `0.55 * maxRaw`
- all-options guard: when `multi` selects every option and there are exactly 3 or 4 options, reduce to the top-2 raw candidates; 5+ option all-selected cases are left unchanged
- crowded-tail guard: when a 4-option multi question selects 3 answers, reduce to top-2 only if the third selected answer is separated from the unselected fourth by less than `0.3` raw score and the top answer is not tied with the second
- shared segment boost: enabled, with a raw prior ratio floor before any candidate can be lifted.
- frozen feature ranker, multi-cardinality model, pairwise contrast, and structural-cluster adjustments are enabled; all use fixed local coefficients and evidence kinds only.

An offline train-only logistic cardinality experiment was not frozen into runtime. It improved the training split but regressed both PDF-grouped dev and holdout, demonstrating that score-shape priors alone do not transfer reliably between document families. Runtime therefore keeps the explicit minimum-two rule plus source/evidence-based conservative adjustments.

The current structural runtime reaches dev `415/523 = 0.7935`, frozen holdout
`460/540 = 0.8519`, and external transfer `129/150 = 0.8600`. Across all keyed
cases it reaches `2078/2754 = 0.7545`, versus `2055/2754 = 0.7462` before this
round. The strongest change is external exact accuracy (`+20` cases); holdout
also gains one case and remains above the `0.80` gate.

## Codebase assessment

The scorer registry now contains every new evidence kind, structural weight,
confidence classification, diagnostics category, and feature-export contract in
one place. New semantics live in separate scorer modules instead of adding more
dataset-specific branches to selection.

Prediction lifecycle orchestration is now class-based. `PredictorEngine`
coordinates dedicated runtime, context, structural-resolution, per-answer
scoring, post-processing, selection, confidence, and result-building
controllers. The functional `predict()` and `clearPredictorCache()` exports
delegate to one default engine, while `createPredictorEngine()` creates an
independent instance with its own PDF cache.

The previous 4,522-line `src/predictor.ts` is now a small composition root.
The former 4,137-line legacy scorer collection has been split into thematic
feature folders, while `answer-score/index.ts` retains only the behavior-significant
per-answer sequence. Set-level adjustments are separate ordered processor
classes. Runtime boundaries now have explicit contracts, and `src/**` contains
no explicit `any`.

TypeScript strictness is now enforced incrementally for the complete
`coordinate-table/` and `numeric/` scopes. Both scopes have zero strict errors,
reducing the repository-wide strict backlog from 1,347 to 971 errors. The
remaining maintenance debt is led by `classification/index.ts` and
`list-evidence/index.ts`; the latter also needs internal thematic decomposition.
Each extraction must remain a zero-delta change proven on all four splits. OCR
fallback remains a separate functional iteration because it changes PDF
runtime behavior. No runtime dependency was added by this refactor.

## Diagnostic Feature Export

`predict()` supports an optional `diagnostics: true` development flag. This flag does not change scoring or selection. It only returns per-answer evidence summaries:

- evidence count;
- unique evidence page count;
- best evidence score;
- evidence-kind counts;
- best score by evidence kind.

The public default output remains unchanged. The exporter uses these summaries to create offline rows for safe calibrator research. The generated `features` object intentionally excludes raw texts, PDF identifiers, case identifiers, and answer identifiers; those values are metadata only.

## Non-LLM Guarantee

Runtime files under `src/` use only Node.js, local TypeScript modules, and `pdfjs-dist`. They do not import eval files, answer keys, split files, network clients, LLM APIs, transformer inference, or external AI services.

`npm test` includes leakage checks for `src/predictor.ts`, `src/predictor/**/*.ts`, and `src/cli.ts`.

## Known Limitation

The main remaining limitation is layout semantics. Many NMO PDFs contain tables
and compact recommendation lists; after `pdfjs-dist` extraction, mutually
exclusive rows and answer values can become one flat paragraph. The predictor
now uses coordinates, continued headers, list hierarchy, atomic recommendations,
and bounded OCR repair, but it still cannot always reconstruct which value
belongs to which row, condition, heading, or list item.

## Accepted extraction change after iteration 161

Before chunking and indexing, the extractor can repair a Cyrillic token split by
an internal space. The default repair is deliberately document-local and
structural:

1. The joined token must already occur intact at least twice in the same PDF.
2. Neither fragment may be a stop-word, number, or independently occurring word
   elsewhere in that PDF.
3. Overlapping or ambiguous joins abstain.
4. The split occurrence must be on a numbered/Roman row, bullet, heading, or
   short label line ending in a colon.

The default values are:

```text
documentTokenRepair=true
documentTokenRepairMinFrequency=2
documentTokenRepairStructuralOnly=true
```

This stage changes extracted text only; it does not read questions, options,
case ids, split membership, or labels. Runtime caching includes the repair
configuration so repaired and unrepaired PDF representations cannot collide.

## Production scope after iteration 165

Rejected T1–T4 runtime implementations, disabled flags, experiment-only
provenance, tests, and the table-grid audit were removed after validation. The
production predictor keeps only the accepted T5 document-internal split-token
repair from this theory round.

T6/T7 remain development-only measurement commands. They can run group
stability and ablation audits, but are not imported by runtime inference and do
not change selected answers.

The accepted default reaches `2125/2867 = 0.7412` exact accuracy across all
current keyed cases: single `1578/1905 = 0.8283`, multi exact-set
`547/962 = 0.5686`. The frozen holdout remains `460/540 = 0.8519`.

## September implementation: contrastive option constraints

This experiment is **disabled by default**. Its final candidate improved dev and
train but reduced holdout from `460/540` to `458/540`, so it was rejected under
the retention criterion fixed before transfer review. The accepted production
answer behavior remains iteration 165; the implementation is retained for
reproducible research, not presented as a successful accuracy change.

`contrastiveOptionFamily` gates the recovered and corrected option-family
resolver. It is single-answer only. It separates common option text from
changing lexical or numeric slots, then searches bounded physical-line and
clause fragments of the current PDF. It checks explicit question qualifiers
before comparing candidates and abstains when competing source fragments have
insufficient separation. Mixed-case questions preserve uppercase abbreviations
as explicit source anchors; units, Roman ordinals, and fully uppercase questions
are handled separately. This is a syntax rule, not a clinical abbreviation list.

The corrected proof is conjunctive. Every option number, including a number
shared by all options, must be supported. Explicit units stay attached to their
values; a unit may extend backward only through a numeric coordination such as
`20 or 30 degrees`. Every changing lexical attribute must match. A numeric
mismatch cannot be repaired by lexical similarity, and an absent adjective
cannot be excused by a high average token overlap.

Source negation causes abstention. Numeric bounds are parsed separately before
lookalike folding: strict `<`/`>` and inclusive `≤`/`≥` retain distinct meanings.
The resolver applies a fixed `3.6` adjustment only to a uniquely supported option
and emits `option_family_contrastive_clause` evidence from that source. It does
not alter multi-answer selection or estimate the expected answer count.

Local co-occurrence is still insufficient to prove full relation ownership:
one fragment can contain different values for different conditions, or describe
a combined subtype when the question asks for one component. Additive support
from that fragment can also displace an existing, more exact row-label match.
These transfer failures require a different proof model, not a weight tuned
against the observed holdout cases.

The separate `nativePdfStructure` experiment reads PDF.js marked-content ids and
native table tags. Its strict row-and-column consumer produced zero score or
answer changes on dev and remains disabled. The experiment must not be described
as an accuracy improvement.

After rejection, both experimental flags are false. A fresh full-corpus run
matches the accepted baseline on all 2,936 keyed cases, including every selected
answer, raw/calibrated score, and confidence value. The restored default reaches
`2171/2936 = 0.7394` overall and `460/540 = 0.8519` on the historical holdout.
The larger corpus now includes an additional external PDF, so this overall
fraction should not be compared directly with the earlier 2,867-case denominator.

## October complete numeric-token guard

The focused iteration-180 correction changes only source lookup inside
`optionFamilyComparatorAdjustment`. The lookup consumes complete decimal,
signed, percent, grouped-integer and range tokens before checking existing local
comparison cues. It cannot retrieve an answer's digits from a different decimal,
range endpoint, identifier or fraction component. Numeric power/product
boundaries are preserved before search normalization, which otherwise deletes
some mathematical symbols.

Matching uses strings; it neither rounds bounds through JavaScript `Number` nor
infers arbitrary numerical entailment. In particular, `>50` and `<50.5` overlap,
so the latter must not be treated as `<50`. Unsupported spelling/grammar forms
abstain. Answer parsing, the `-4.2` adjustment, evidence thresholds, retrieval,
and selection logic keep their original contracts.

The broader shared grammar and dense-family rewrites are rejected in iterations
178/179 because they reduce exact counts on dev/train. Their final source and
tests are archived as text under `docs/experiments/2026-10-01-family-candidate*`.
They are not imported by prediction. This source-lookup correction still does
not establish condition ownership in a long fragment or complete multi-answer
membership; those remain independent architecture limitations.

The complete-token correction is accepted after fresh validation of all 2,936
keyed records: predictions, scores and confidence are identical to baseline.
Holdout remains `460/540`; corpus-wide exact remains `2171/2936`. The gain is
limited to the demonstrated parser counterexamples, with no measured accuracy
gain claimed on this corpus.


## Scoped multi recommendation resolver (iteration 182)

The scopedMultiRecommendationResolver switch adds a document-level multi
resolver alongside the existing single recommendation-proposition resolver.
A supported question ends with an explicit recommendation cue and optionally
one action word. Its preceding audience/conditions must match the complete
ordered source scope after conservative inflection normalization. The source
can put that scope before the cue or after the target; mixed placement abstains.

The parser retains conjunctions and negation. It rejects numeric or grouped
scope expressions and target clauses with restrictions, purposes, exclusions,
or unsupported punctuation. Whole answer phrases must be contained within a
single target span without crossing comma or sentence boundaries. Two or more
supported options are required. Differing matched sets from separate source
recommendations, or a negative recommendation with that scope, cause abstention.

Supported options receive scoped_multi_recommendation evidence at score 29,
using the established structural evidence scale. Other scores and the global
selector are unchanged. A missing option is not a contradiction. The module
uses no labels, expected count, PDF identity, question id, or clinical dictionary.
The resolver is enabled by default after passing the iteration-182 retention
gates: one dev exact gain and no train/holdout/external loss. Coverage remains
narrow; see iteration-log.md for full provenance and limits.

## BM25 retrieval (iteration 183)

The index stores a map from each token to its matching chunk positions and
the term frequency at each position. The size of that map gives the document
frequency. Each search visits the query terms in order, including repeated
terms, and adds their BM25 contributions only to matching chunks. An empty
index or a collection of tokenless chunks has no postings to score.

The accumulator uses double precision. Reading positive totals in chunk order
before a stable descending sort preserves ties, including ties at the result
limit. Tokenization, BM25 parameters, retrieval limits and answer selection
are unchanged by the index rewrite.

## Multi-answer passage ranking (iteration 196)

The candidate reranks whole sets after ordinary multi selection. The original
selection remains a candidate. Single questions bypass the reranker. The
reported per-option scores describe the underlying evidence and can disagree
with the final set, since a joint decision also uses relationships between
options.

1. Index word positions by a short stem, retaining the normalized surface
   forms separately. Separate pages by more than the largest proximity
   window. Cache this index weakly by the PDF page array.
2. Locate an option using a rare distinguishing stem. Measure nearby token
   coverage, literal occurrences, distance to document-weighted question
   terms and links to complete mentions of other options. Nearby stem
   matches are approximate evidence. They do not prove a clinical relation.
3. Enumerate sets of at least two members for three to ten options. Each
   vector sums 41 option features and adds 17 set features, including
   internal and external links, boundary scores and edits to the baseline.
   The coefficients were fitted offline with regularized pairwise logistic
   regression. Inference uses only arithmetic on these numeric vectors.
4. Keep the baseline on ties or if the winning set fails to beat it by
   more than ln(3). Abstain on duplicate or empty normalized options, missing
   pages, no complete option mention, an unsupported option count or a
   customized minimum answer count. Keep the input order for returned IDs.

The default is `multiPassageRanker: true`. For a paired comparison, pass
`multiPassageRanker: false` in the options of the low-level `predict` API.

## Numbered enumerations and review metadata (iteration 208)

For multi questions within the set ranker's scope, the parallel enumeration
resolver checks two patterns on a single page. One is a consecutive numbered
sequence of label–value clauses. The other is adjacent headings ending in a
colon with numbering restarted under each heading. It requires a unique
matching heading, at least two exclusive option phrases within it and one
exclusive phrase under a competing heading. Shared and unlocated options
retain their previous membership. Conflicting matches cause abstention.
When the rule changes the selection, `meta.enumeration` gives the page,
heading and included and excluded IDs. Raw option scores are preserved.

When the set ranker has sufficient evidence, `meta.multiReview.support`
is the exponential weight of the returned set divided by the total over all
eligible sets. Subtract the maximum score before exponentiation for numeric
stability. If the alternatives have more than three times the weight of the
returned set, `meta.multiReview.suggested` is true. This signal never changes
selection or hides the answer. It is not a probability of correctness.
Missing metadata means the signal was unavailable. The original
`confidence` remains available for callers that use it.

## Context ranking for multi-answer questions (iteration 282)

The default multi path now compares the earlier decision with a second
ranking of complete sets. It applies to 3–10 distinct options with a
minimum of two selected answers. Empty text, duplicate IDs, duplicate
normalized labels, missing evidence and custom minimums have conservative
fallbacks. A single-answer request never enters this path. Use the options
of the low-level `predict` API to compare versions.

- `multiContextRanker: false` keeps the passage model and enumeration
  resolver from 208.
- `multiPassageRanker: false` skips the whole set-ranking stage, including
  the enumeration resolver.

### Evidence for a set

The two rankings share one page index, weakly cached by the page array.
The index records word positions and ranges for pages, sentences and
clauses. Page padding separates proximity windows. A second weak cache
holds the prefix index, compact text and span lookups. Question-specific
hit lists live for one request.

Each candidate starts with the 58 passage features from 196. The new
linear score uses 166 numeric inputs in total.

| Additional inputs | Count | Information used |
| --- | ---: | --- |
| Aligned words | 24 | Phrase order, proximity to the question, distinctive words, weakest match and nearby options |
| Character overlap | 20 | Compact exact matches, longest matched fragment and coverage at lengths 5, 9 and 15 |
| Similarity between options | 20 | Stem and trigram overlap, shared subsequences, numeric slots and near-duplicates inside and across the set |
| Common windows | 22 | Weakest and average member, competing options and question relevance at two distance scales |
| Sentences and clauses | 22 | Shared mentions, question relevance in the current or previous sentence and clause boundaries |

Start from uncommon words and project the center of the phrase. Compare
exact words, shared stems and close Cyrillic prefixes at their expected
positions on the same page. Discount displaced hits and terms repeated
across the alternatives. Keep up to 128 mentions per option. Compare
members and competitors at the same anchor using the best 40 windows at
each of two distance scales, 12 and 48 tokens. The compact text view
allows broken word spacing and preserves separators between digits.
For per-option features, aggregate both the sum and the deviation from
the question's option mean.

### Choosing and reviewing the answer

1. Keep the earlier decision as the incumbent. Its passage model runs
   when at least one complete mention is present. Partial mentions can
   also support the new ranking. Score each set of at least two options
   by the dot product with the fixed context weights.
2. Apply any explicit enumeration to both choices. Require a unique
   winner and compare the scores of the resulting sets. Keep the incumbent
   if a new member lacks a word match or a removed member has positive
   structural evidence. A size change that removes members requires a
   gain above ln(3). A swap or a pure addition needs a positive gain
   above the numerical tie tolerance.
3. Expanding a subset to every option requires a shared sentence with
   strong aligned mentions of all options. Their centers must fall in
   that sentence, each with a strict score of at least 0.8 and nonzero
   local evidence for every retained term. Revert an earlier unsupported
   full expansion to the initial subset unless that would discard a
   structurally supported member. Reapply explicit enumeration constraints.
4. Compute the normalized weight of the **returned** set in each available
   ranking. Report their mean, or the sole available value, as
   `meta.multiReview.support`. Values below 0.25 suggest review. This is
   a relative score among competing sets. Flags do not change selection.
   Per-option scores and the source evidence pipeline remain intact.

The runtime imports only the frozen coefficients and numerical feature
code. It requires no files from the training scripts, snapshots, question
keys or split manifests. Training and validation are described in
[evaluation.md](./evaluation.md).

With fixed evidence and the same preliminary set, the ranking is designed
to be independent of IDs and presentation order. The earlier heuristic
can break an equal-score tie by input order. For this reason reversing
all options before the entire pipeline can still change a decision.
