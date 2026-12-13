import {describe, expect, it} from "vitest";
import {scorerTestContext, scorerTestPage} from "../../__test__/scorer-test-support.js";
import {DEFAULT_CONFIG} from "./config.js";
import {buildPassageIndex, passageSignals} from "./multi-passages.js";
import {preferredSet, rankMultiAnswers, subsets} from "./multi-ranking.js";
import {SET_WEIGHTS} from "./multi-weights.js";
import {AnswerSelector} from "./selection.js";

const question = "Направления движения включают";
const answers = ["север", "стекло", "запад", "юг"];
const scores = answers.map((text, i) => ({answer: {id: String(i), text}, raw: 12 - i, evidence: []}));
const base = ["0", "1"];
const pages = [scorerTestPage(1, ["Направления движения включают север и запад."])];

describe("multi-answer passage ranking", () => {
  it("finds a joint answer while preserving the original per-option scores", () => {
    const before = structuredClone(scores);
    expect(rankMultiAnswers(scores, base, question, pages)).toEqual(["0", "2"]);
    expect(scores).toEqual(before);
    expect(base).toEqual(["0", "1"]);
  });

  it("allows additional supported members and isolates the cached page index", () => {
    const other = [scorerTestPage(1, ["Направления движения включают север и запад, а также юг."])];
    expect(rankMultiAnswers(scores, base, question, other)).toEqual(["0", "2", "3"]);
    expect(rankMultiAnswers(scores, base, question, pages)).toEqual(["0", "2"]);
  });

  it("uses neither ID values nor position to score a set", () => {
    const reversed = scores.map(s => ({...s, answer: {...s.answer, id: "option-" + s.answer.id}})).reverse();
    expect(rankMultiAnswers(reversed, ["option-1", "option-0"], question, pages)).toEqual(["option-2", "option-0"]);
  });

  it("does not join question or answer terms across page boundaries", () => {
    const {items, pairs} = passageSignals(buildPassageIndex(["маршрут север", "запад"]), "маршрут",
      ["север", "запад", "север запад"]);
    expect(items[2].literal).toBe(0);
    expect(items[2].complete).toBe(0);
    expect(items[1].near).toBe(0);
    expect(pairs[0][1]).toBe(0);
  });

  it("abstains for missing evidence, duplicate labels, and large option sets", () => {
    expect(rankMultiAnswers(scores, base, question, [scorerTestPage(1, ["Другая тема."])])).toBe(base);
    expect(rankMultiAnswers([...scores, scores[0]], base, question, pages)).toBe(base);
    const large = Array.from({length: 11}, (_, i) => ({...scores[0], answer: {text: String(i), id: String(i)}}));
    expect(rankMultiAnswers(large, base, question, pages)).toBe(base);
  });

  it("keeps the original set on a tie and checks the coefficient layout", () => {
    const {items, pairs} = passageSignals(buildPassageIndex(pages.map(page => page.text)), question, answers);
    const row = {base: [0, 1], pairs, items: items.map((item, i) =>
      ({...item, raw: 1, chosen: Number(i < 2), best: 1, sources: 1, shared: 0}))};
    const candidates = subsets(row);
    expect(candidates).toHaveLength(11);
    for (const {x} of candidates) {
      expect(x).toHaveLength(SET_WEIGHTS.length);
      expect(x.every(Number.isFinite)).toBe(true);
    }
    expect(preferredSet(row, SET_WEIGHTS.map(() => 0))).toBe(row.base);
  });

  it("preserves single answers and the disabled selector", () => {
    const selector = new AnswerSelector();
    const context = scorerTestContext({question, pages, mode: "multi"});
    const disabled = {...DEFAULT_CONFIG, multiPassageRanker: false};
    expect(selector.resolve(scores, "single", DEFAULT_CONFIG, context)).toEqual(selector.resolve(scores, "single", disabled));
    expect(selector.resolve(scores, "multi", disabled, context)).toEqual(selector.resolve(scores, "multi", disabled));
    expect(selector.resolve(scores, "multi", {...DEFAULT_CONFIG, multiPassageRanker: true}, context).selected).toEqual(["0", "2"]);
  });
});
