import {describe, expect, it} from "vitest";
import {scorerTestContext, scorerTestPage as makePage} from "../../__test__/scorer-test-support.js";
import {DEFAULT_CONFIG} from "./config.js";
import {setSupport} from "./multi-ranking.js";
import {parallelEnumeration} from "./parallel-enumerations.js";
import {AnswerSelector} from "./selection.js";

const answers = ["ветер", "дождь", "песок", "листья"].map((text, i) => ({id: String(i), text}));
const inline = ["1. Погода — ветер, дождь.", "2. Материалы — песок, листья."];
const question = "Погода";
function scorerTestPage(page: number, lines: string[]) {
  const lineItems = lines.map((text, i) => ({text, y: 800 - 16 * i, items: []}));
  return {...makePage(page, lines), lineItems};
}
const resolve = (lines: string[]) => parallelEnumeration([scorerTestPage(1, lines)], question, answers);

describe("Parallel numbered series", () => {
  it("binds only exclusive members, retaining heading and page", () => {
    expect(resolve(inline)).toEqual({page: 1, heading: question, include: ["0", "1"], exclude: ["2", "3"]});
    const result = parallelEnumeration([scorerTestPage(3, inline)], question, [...answers].reverse());
    expect(result).toEqual({page: 3, heading: question, include: ["1", "0"], exclude: ["3", "2"]});
  });

  it("keeps wrapped lines in one item and respects restarted numbering", () => {
    const lines = ["Погода:", "1. сильный", "ветер;", "2. дождь.", "Материалы:", "1. песок;", "2. листья."];
    expect(resolve(lines)?.include).toEqual(["0", "1"]);
    expect(resolve(lines)?.exclude).toEqual(["2", "3"]);
    expect(resolve([...lines.slice(0, 4), "Новый раздел.", ...lines.slice(4)])).toBeNull();
  });

  it("does not promote shared words, negated mentions or incomplete numbering", () => {
    expect(resolve([inline[0], "2. Материалы — песок, дождь."])).toBeNull();
    expect(resolve(["1. Погода — не ветер, дождь.", inline[1]])).toBeNull();
    expect(resolve([inline[0], "3. Материалы — песок, листья."])).toBeNull();
    expect(resolve(["Погода — ветер, дождь.", "Материалы — песок, листья."])).toBeNull();
  });

  it("abstains for conflicts, ambiguous questions, duplicate labels and IDs", () => {
    const pages = [scorerTestPage(1, inline)];
    const conflicting = scorerTestPage(2, ["1. Погода — ветер, листья.", "2. Материалы — песок, дождь."]);
    expect(parallelEnumeration([...pages, conflicting], question, answers)).toBeNull();
    expect(parallelEnumeration(pages, "Погода и материалы", answers)).toBeNull();
    expect(parallelEnumeration(pages, "Что не включает погода", answers)).toBeNull();
    expect(parallelEnumeration(pages, question, [...answers, {id: "4", text: "Дождь"}])).toBeNull();
    expect(parallelEnumeration(pages, question, [...answers, {id: "0", text: "снег"}])).toBeNull();
  });

  it("keeps suggestions separate from the decision and skips single questions", () => {
    const selector = new AnswerSelector();
    const context = scorerTestContext({question, pages: [scorerTestPage(1, inline)], mode: "multi"});
    const scored = answers.map((answer, i) => ({answer, raw: i >= 2 ? 40 : 2, evidence: []}));
    const multi = selector.resolve(scored, "multi", DEFAULT_CONFIG, context);
    expect(multi.selected).toEqual(["0", "1"]);
    expect(multi.enumeration?.heading).toBe(question);
    expect(multi.multiReview?.suggested).toBe(true);
    expect(multi.multiReview?.support).toBeLessThan(0.25);
    const single = selector.resolve(scored, "single", DEFAULT_CONFIG, context);
    expect(single.multiReview).toBeUndefined();
    expect(single.enumeration).toBeUndefined();
    expect(selector.resolve(scored, "multi", {...DEFAULT_CONFIG, parallelEnumeration: false}, context).enumeration).toBeUndefined();
  });
});

describe("Set support", () => {
  it("compares the returned set to all alternatives without overflow", () => {
    const ranked = [
      {members: [0, 1], value: 1000},
      {members: [1, 2], value: 1000},
      {members: [0, 2], value: 1000 + Math.log(2)},
    ];
    expect(setSupport(ranked, [1, 0])).toBeCloseTo(0.25);
    expect(setSupport(ranked, [0, 2])).toBeCloseTo(0.5);
    expect(setSupport(ranked, [0, 3])).toBeUndefined();
  });
});
