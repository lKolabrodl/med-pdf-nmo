import {describe, expect, it} from "vitest";
import {resolveScopedMultiRecommendation} from "./multi.js";

const scope = "Участникам мастерской при наличии защитного экрана";
const question = `${scope} рекомендуется использование`;
const answers = [{id: "a", text: "красной ленты"}, {id: "b", text: "синего маркера или зеленого карандаша"}, {id: "c", text: "черной кисти"}];
const target = "красной ленты и синего маркера или зеленого карандаша";

function resolve(lines: string[], q = question, variants = answers) {
  return resolveScopedMultiRecommendation({mode: "multi", pages: [{page: 1, lines}], question: q, answers: variants});
}

describe("scoped multi recommendation", () => {
  it("binds a target list to the complete preceding scope", () => {
    expect([...resolve([`• ${scope} рекомендуется использование ${target}.`]).keys()]).toEqual(["a", "b"]);
  });

  it("binds a trailing scope and preserves inflection and citation handling", () => {
    expect([...resolve([`• Рекомендуется использование ${target} участникам мастерской при наличии защитного экрана [1–3].`]).keys()]).toEqual(["a", "b"]);
  });

  it("matches a case ending without truncating the intact fictional item name", () => {
    const variants = [{id: "a", text: "флорама"}, {id: "b", text: "вектола"}, {id: "c", text: "флорамина"}];
    expect([...resolve([`• Рекомендуется использование флорам и вектол участникам мастерской при наличии защитного экрана.`], question, variants).keys()]).toEqual(["a", "b"]);
  });

  it.each([
    `${scope} не рекомендуется использование ${target}.`,
    `Участникам мастерской при отсутствии защитного экрана рекомендуется использование ${target}.`,
    `${scope} только при наличии перчаток рекомендуется использование ${target}.`,
    `${scope} рекомендуется использование ${target} при наличии перчаток.`,
    `${scope} рекомендуется использование красной ленты и синего маркера и зеленого карандаша.`,
    `${scope} рекомендуется использование красной ленты. Синего маркера или зеленого карандаша достаточно.`,
    `${scope} рекомендуется использование красной ленты, но не синего маркера или зеленого карандаша.`,
    `${scope} рекомендуется использование 2 красных лент и 3 синих маркеров.`,
    `${scope} рекомендуется использование красной ленты с целью замены синего маркера или зеленого карандаша.`,
    `${scope} рекомендуется использование красной, ленты и синего маркера или зеленого карандаша.`,
    `${scope} рекомендуется использование ${target}, которые запрещены в мастерской.`,
  ])("abstains on polarity, missing conditions or incomplete target support: %s", (line) => {
    expect(resolve([`• ${line}`]).size).toBe(0);
  });

  it("does not match words from the audience as targets", () => {
    const sameScope = "Участникам мастерской при наличии красной ленты и синего маркера или зеленого карандаша";
    expect(resolve([`• ${sameScope} рекомендуется использование черной кисти.`], `${sameScope} рекомендуется использование`).size).toBe(0);
  });

  it("does not erase grouping operators from conditions", () => {
    const q = "Участникам мастерской при наличии (синего экрана или красной ленты) и защитной маски рекомендуется использование";
    const s = `• Участникам мастерской при наличии синего экрана или (красной ленты и защитной маски) рекомендуется использование ${target}.`;
    expect(resolve([s], q).size).toBe(0);
  });

  it("does not combine separate recommendation lists", () => {
    expect(resolve([`• ${scope} рекомендуется использование красной ленты.`, `• ${scope} рекомендуется использование синего маркера или зеленого карандаша.`]).size).toBe(0);
  });

  it("abstains on a contradictory recommendation in the same scope", () => {
    expect(resolve([`• ${scope} рекомендуется использование ${target}.`, `• ${scope} не рекомендуется использование ${target}.`]).size).toBe(0);
  });

  it("does not incorporate comments following the recommendation", () => {
    expect(resolve([`• ${scope} рекомендуется использование красной ленты.`, "Комментарии: синего маркера или зеленого карандаша."]).size).toBe(0);
  });

  it("keeps answer text selection invariant under option order and ids", () => {
    const variants = [...answers].reverse().map((answer, index) => ({...answer, id: `new-${index}`}));
    const result = resolve([`• ${scope} рекомендуется использование ${target}.`], question, variants);
    expect(variants.filter((answer) => result.has(answer.id)).map((answer) => answer.text).sort()).toEqual(answers.slice(0, 2).map((answer) => answer.text).sort());
  });

  it("does not apply to single answers or unscoped requests", () => {
    expect(resolve([], "Рекомендуется использование").size).toBe(0);
    expect(resolveScopedMultiRecommendation({mode: "single", pages: [{page: 1, lines: [`• ${scope} рекомендуется использование ${target}.`]}], question, answers}).size).toBe(0);
  });
});
