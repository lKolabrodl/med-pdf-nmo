import {normalizeText, RUSSIAN_STOPWORDS, stemToken} from "../normalize.js";
import type {PdfPage} from "../pdf.js";
import type {AnswerOption} from "./types.js";

type Page = Pick<PdfPage, "page" | "lineItems">;
type Series = {page: number; entries: {heading: string; words: string[]; items: string[]}[]};
const cached = new WeakMap<Page[], Series[]>();
const numberPrefix = /^(\d{1,2})[.)]\s+(.+)$/u;
const negative = /(?:^|\s)(?:не|кроме|исключая|за исключением)(?:\s|$)/u;

function words(text: string) {
  return (normalizeText(text).match(/[\p{L}]+|\d+(?:\.\d+)?|[<>]=?|[%+]/gu) ?? [])
    .filter(w => !RUSSIAN_STOPWORDS.has(w) || w === "не" || w === "без" || w === "до").map(stemToken);
}

function phrase(text: string) {
  return " " + words(text).join(" ") + " ";
}

/** Read one numbered sequence, keeping continuation lines inside the preceding item. */
function readSequence(lines: string[], start: number) {
  const values: string[] = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(numberPrefix);
    if (!m || Number(m[1]) !== values.length + 1) break;
    let value = m[2];
    i++;
    while (i < lines.length && !/[.!?;]$/u.test(value) && !lines[i].endsWith(":") && !numberPrefix.test(lines[i])) {
      if (/^(?:[•▪–—-]\s+|\d+(?:\.\d+)+\s)/u.test(lines[i])) break;
      value += " " + lines[i++];
    }
    values.push(value);
  }
  return {values, end: i};
}

function entry(heading: string, values: string[]) {
  return {heading, words: words(heading), items: values.map(phrase)};
}

/** Support parallel numbered label–value clauses and headings with separate child sequences. */
function findSeries(pages: Page[]) {
  const result: Series[] = [];
  for (const {page, lineItems} of pages) {
    const lines = (lineItems ?? []).map(l => l.text.trim());
    let children: Series["entries"] = [];
    let last = -1;
    for (let i = 0; i < lines.length; i++) {
      if (!/^1[.)]\s/u.test(lines[i])) continue;
      const {values, end} = readSequence(lines, i);
      if (values.length < 2) continue;
      const pairs = values.map(v => v.match(/^(.{3,90}?)(?:\s+[–—-]\s+|:\s+)(.{3,})$/u));
      if (pairs.every(Boolean)) {
        result.push({page, entries: pairs.map(m => entry(m[1], [m[2]]))});
      }
      if (i > 0 && lines[i - 1].endsWith(":")) {
        if (last !== i - 1) {
          if (children.length >= 2) result.push({page, entries: children});
          children = [];
        }
        children.push(entry(lines[i - 1], values));
        last = end;
      }
    }
    if (children.length >= 2) result.push({page, entries: children});
  }
  return result;
}

export type EnumerationMatch = {include: string[]; exclude: string[]; page: number; heading: string};

export function parallelEnumeration(pages: Page[], question: string, answers: AnswerOption[]): EnumerationMatch | null {
  if (negative.test(normalizeText(question))) return null;
  let series = cached.get(pages);
  if (!series) {
    series = findSeries(pages);
    cached.set(pages, series);
  }
  const q = new Set(words(question));
  const options = answers.map(a => phrase(a.text));
  if (new Set(options).size !== answers.length || new Set(answers.map(a => a.id)).size !== answers.length) return null;
  let match: EnumerationMatch | null = null;
  for (const {page, entries} of series) {
    const targets = entries.filter(e => e.words.length && e.words.every(w => q.has(w)));
    if (targets.length !== 1) continue;
    const target = targets[0];
    if (negative.test(normalizeText(target.heading)) || (target.words.length === 1 && target.words[0].length < 5)) continue;
    const include: string[] = [];
    const exclude: string[] = [];
    for (const [i, option] of options.entries()) {
      if (option.trim().length < 3) continue;
      const owners = entries.filter(e => e.items.some(item => item.includes(option)));
      if (owners.length !== 1) continue;
      if (owners[0].items.some(item => item.includes(option) && negative.test(item))) continue;
      (owners[0] === target ? include : exclude).push(answers[i].id);
    }
    if (include.length < 2 || !exclude.length) continue;
    if (match && (JSON.stringify(match.include) !== JSON.stringify(include) ||
      JSON.stringify(match.exclude) !== JSON.stringify(exclude))) return null;
    match = {include, exclude, page, heading: target.heading};
  }
  return match;
}
