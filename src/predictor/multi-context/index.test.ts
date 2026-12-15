import {describe, expect, it} from "vitest";
import {scorerTestContext, scorerTestPage} from "../../../__test__/scorer-test-support.js";
import {DEFAULT_CONFIG} from "../config.js";
import {buildPassageIndex, passageSignals, passageWords} from "../multi-passages.js";
import {compareSets, multiDecision, subsets, type SetComparison} from "../multi-ranking.js";
import {AnswerSelector} from "../selection.js";
import {alignedMentions, contextIndex} from "./alignment.js";
import {allowRevision, contextSets, structuralSupport, type ContextSets} from "./index.js";
import {compact, phraseFeatures} from "./text.js";
import {CONTEXT_WEIGHTS} from "./weights.js";

const question = "На полке стоят";
const variants = ["чашка", "банка", "ваза", "лампа"];
const pages = [scorerTestPage(1, ["На полке стоят чашка, банка и ваза. Лампа стоит на столе."])];
const scores = variants.map((text, i) => ({answer: {id: String(i), text}, raw: [15, 14, 9, 5][i], evidence: []}));
const base = ["0", "1"];

describe("contextual set ranking", () => {
  it("uses a shared phrase to complete a set without mutating the inputs", () => {
    const snapshot = structuredClone(scores);
    const old = multiDecision(scores, base, question, pages, undefined, false);
    const next = multiDecision(scores, base, question, pages);
    expect(old.selected).toEqual(base);
    expect(next.selected).toEqual(["0", "1", "2"]);
    expect(next.multiReview?.support).toBeGreaterThan(0);
    expect(scores).toEqual(snapshot);
    expect(base).toEqual(["0", "1"]);
  });

  it("can turn off only context ranking while retaining the previous review score", () => {
    const context = scorerTestContext({question, pages, mode: "multi"});
    const selector = new AnswerSelector();
    const current = selector.resolve(scores, "multi", DEFAULT_CONFIG, context);
    const prior = selector.resolve(scores, "multi", {...DEFAULT_CONFIG, multiContextRanker: false}, context);
    const bypass = selector.resolve(scores, "multi", {...DEFAULT_CONFIG, multiPassageRanker: false}, context);
    expect(current.selected).toEqual(["0", "1", "2"]);
    expect(prior.selected).toEqual(base);
    expect(prior.multiReview).toEqual(multiDecision(scores, base, question, pages, null, false).multiReview);
    expect(prior.multiReview).toBeDefined();
    expect(bypass.multiReview).toBeUndefined();
    expect(current.calibrated).toEqual(prior.calibrated);
    expect(current.calibrated).toEqual(bypass.calibrated);
  });

  it("uses the same custom minimum path regardless of the context flag", () => {
    const context = scorerTestContext({question, pages, mode: "multi"});
    const selector = new AnswerSelector();
    const custom = {...DEFAULT_CONFIG, multiMinAnswers: 3};
    const result = selector.resolve(scores, "multi", custom, context);
    expect(result).toEqual(selector.resolve(scores, "multi", {...custom, multiContextRanker: false}, context));
    expect(result.multiReview).toBeUndefined();
  });

  it("is invariant to presentation order and opaque IDs", () => {
    const permutation = [3, 1, 0, 2];
    const renamed = ["x", "0", "new", "unused"];
    const ordered = permutation.map(i => ({...scores[i], answer: {id: renamed[i], text: variants[i]}}));
    const a = multiDecision(scores, base, question, pages);
    const b = multiDecision(ordered, ["0", "x"], question, pages);
    expect(b.selected).toEqual(["0", "x", "new"]);
    expect(b.multiReview?.support).toBeCloseTo(a.multiReview!.support, 10);
  });

  it("does not promote every option by merging neighboring sentences", () => {
    const separate = [scorerTestPage(1, ["На полке стоят чашка и банка. Ваза и лампа находятся в коробке."])];
    const close = scores.map((s, i) => ({...s, raw: [15, 11, 10, 5][i]}));
    expect(multiDecision(close, base, question, separate).selected).toEqual(base);
    expect(multiDecision(scores, base, question, separate).selected).toEqual(base);
  });

  it("falls back on missing terms and duplicate IDs, and separates cached documents", () => {
    const other = [scorerTestPage(1, ["Другая тема."])];
    expect(multiDecision(scores, base, question, other)).toEqual({selected: base});
    const repeated = scores.map((s, i) => ({...s, answer: {...s.answer, id: i === 3 ? "0" : String(i)}}));
    expect(multiDecision(repeated, base, question, pages)).toEqual({selected: base});
    expect(multiDecision(scores, base, question, pages).selected).toHaveLength(3);
  });

  it("compares partially aligned alternatives even without a complete phrase", () => {
    const extended = scores.map(s => ({...s, answer: {...s.answer, text: "прозрачная " + s.answer.text}}));
    expect(multiDecision(extended, base, question, pages, undefined, false).multiReview).toBeUndefined();
    const next = multiDecision(extended, base, question, pages);
    expect(next.multiReview?.support).toBeGreaterThan(0);
    expect(next.multiReview?.support).toBeLessThanOrEqual(1);
  });

  it("checks structural support, evidence gaps, full sets and asymmetric size changes", () => {
    const context: ContextSets = {candidates: [], supported: [true, true, true, false], sharedSentence: false};
    const protectedMember = [false, true, false, false];
    expect(structuralSupport([{kind: "coordinate_table_row", score: 2}])).toBe(true);
    expect(structuralSupport([{kind: "coordinate_table_row", score: -2}])).toBe(false);
    expect(allowRevision([0, 1], [0, 2], 5, context, protectedMember)).toBe(false);
    expect(allowRevision([0, 1], [0, 1, 3], 5, context, [])).toBe(false);
    expect(allowRevision([0, 1], [0, 1, 2], 0.1, context, [])).toBe(true);
    expect(allowRevision([0, 1, 2], [0, 1], Math.log(3), context, [])).toBe(false);
    expect(allowRevision([0, 1, 2], [0, 1], Math.log(4), context, [])).toBe(true);
    const full = {...context, supported: [true, true, true, true]};
    expect(allowRevision([0, 1], [0, 1, 2, 3], 5, full, [])).toBe(false);
    expect(allowRevision([0, 1], [0, 1, 2, 3], 5, {...full, sharedSentence: true}, [])).toBe(true);
  });

  it("preserves the prior set on ties and measures support for the returned set after a veto", () => {
    const candidates = [{members: [0, 1], x: [1]}, {members: [1, 2], x: [2]}];
    const row: SetComparison = {
      base: [0, 1], candidates, ids: ["a", "b", "c"], complete: true, structural: [true, false, false],
      context: {candidates, supported: [true, true, true], sharedSentence: false},
    };
    expect(compareSets(row, [0], [1]).members).toEqual([0, 1]);
    expect(compareSets(row, [0], [1]).support).toBeCloseTo((0.5 + 1 / (1 + Math.E)) / 2);
    row.structural = [];
    expect(compareSets(row, [0], [0]).members).toEqual([0, 1]);
    expect(compareSets(row, [0], [1]).members).toEqual([1, 2]);
  });

  it("keeps a structural addition when the previous ranker expanded to all options", () => {
    const candidates = [{members: [0, 1], x: [0]}, {members: [0, 1, 2], x: [2]}];
    const row: SetComparison = {
      base: [0, 1], candidates, ids: ["a", "b", "c"], complete: true, structural: [false, false, false],
      context: {candidates, supported: [true, true, true], sharedSentence: false},
    };
    expect(compareSets(row, [1], [1]).members).toEqual([0, 1]);
    row.structural[2] = true;
    expect(compareSets(row, [1], [1]).members).toEqual([0, 1, 2]);
    row.structural[2] = false;
    row.context!.sharedSentence = true;
    expect(compareSets(row, [1], [1]).members).toEqual([0, 1, 2]);
  });
});

describe("page and text boundaries", () => {
  it("preserves numeric distinctions when folding broken words", () => {
    expect(compact("те ле фон")).toBe(compact("телефон"));
    expect(compact("1,5")).not.toBe(compact("15"));
    expect(compact("1 – 5")).not.toBe(compact("15"));
    expect(compact("1 5")).not.toBe(compact("15"));
    expect(compact("1,5")).toBe(compact("1.5"));
  });

  it("never forms a phrase, answer or question link from two pages", () => {
    const index = buildPassageIndex(["Запасные коробки", "зелёные ленты"]);
    const context = contextIndex(index);
    const labels = ["коробки зелёные", "ленты", "коробки"];
    const matches = alignedMentions(context, "Запасные", labels.map(passageWords));
    expect(matches[0].every(m => m.weakest === 0)).toBe(true);
    expect(matches[1].every(m => m.near === 0)).toBe(true);
    expect(phraseFeatures(context.document, "Запасные", labels)[0][1]).toBe(0);
    expect(contextSets(index, "Запасные", labels, []).sharedSentence).toBe(false);
  });

  it("keeps every candidate finite and in the trained feature order", () => {
    const index = buildPassageIndex(pages.map(page => page.text));
    const {items, pairs} = passageSignals(index, question, variants);
    const candidates = subsets({base: [0, 1], pairs, items: items.map((item, i) =>
      ({...item, raw: scores[i].raw, chosen: Number(i < 2), best: 0, sources: 0, shared: 0}))});
    const result = contextSets(index, question, variants, candidates);
    expect(result.candidates.map(c => c.members)).toEqual(candidates.map(c => c.members));
    for (const {x} of result.candidates) {
      expect(x).toHaveLength(CONTEXT_WEIGHTS.length);
      expect(x.every(Number.isFinite)).toBe(true);
    }
  });
});
