import {describe, expect, it} from "vitest";
import {
  gutterFamilies, indexFamilies, ownership, polarity, recommendations, ruledFamilies, sectionFamilies, type LayoutPage,
} from "./structure-branches.js";

function page(rows: string[][]): LayoutPage {
  const lineItems = rows.map((row, i) => {
    const y = 110 - i * 20;
    const items = row.map((text, j) => ({x: 10 + j * 100, y, text, width: 65, height: 10}));
    return {text: row.join(" "), items, y};
  });
  const edges = [
    ...[60, 80, 100, 120].map(y => [0, y, 0, 200]),
    ...[0, 100, 200].map(x => [1, x, 60, 120]),
  ];
  return {page: 1, lineItems, edges, text: lineItems.map(l => l.text).join("\n")};
}

describe("Structural experiments on invented pages", () => {
  const table = page([["Группа", "Состав"], ["Восточная", "липа, берёза"], ["Западная", "клён"]]);
  const answers = ["липа", "берёза", "клён"];

  it("binds two exclusive items to one row using drawn edges or a repeated gutter", () => {
    for (const families of [ruledFamilies(table), gutterFamilies(table)]) {
      const index = indexFamilies(families);
      expect(ownership(index, "Восточная", answers)).toEqual([{include: [0, 1], exclude: [2]}]);
      expect(ownership(index, "Восточная и западная", answers)).toEqual([]);
    }
    expect(ruledFamilies({...table, edges: []})).toEqual([]);
  });

  it("propagates child content to a section and closes it at the next sibling", () => {
    const doc = page([["1 Раздел"], ["1.1 Восточная"], ["1.1.1 Посадки"], ["липа и берёза."], ["1.2 Западная"], ["клён."]]);
    const sections = indexFamilies(sectionFamilies([doc]));
    expect(ownership(sections, "Восточная", answers)).toEqual([{include: [0, 1], exclude: [2]}]);
  });

  it("requires matching scope and rejects conflicting or unrelated directives", () => {
    const lines = [
      ["Для северного склада рекомендуется фургон."],
      ["Для северного склада не рекомендуется тележка."],
      ["Для южного участка не рекомендуется фургон."],
    ];
    const q = "Для северного склада рекомендуется";
    const choices = ["фургон", "тележка"];
    expect(polarity(recommendations([page(lines)]), q, choices)).toEqual([{include: [0], exclude: [1]}]);
    const conflict = page([...lines, ["Для северного склада рекомендуется тележка."]]);
    expect(polarity(recommendations([conflict]), q, choices)).toEqual([]);
  });
});
