import {normalizeText, RUSSIAN_STOPWORDS, stemToken} from "../src/normalize.js";
import type {PdfTextLine} from "../src/pdf.js";

export type LayoutPage = {page: number; lineItems: PdfTextLine[]; text: string; edges: number[][]};
export type Branch = {label: string; body: string};
type Family = Branch[];

function clusters(numbers: number[]) {
  const groups: number[][] = [];
  for (const n of numbers.sort((a, b) => a - b)) {
    const last = groups[groups.length - 1];
    if (last && n - last[0] <= 2) last.push(n);
    else groups.push([n]);
  }
  return groups.map(g => (g[0] + g[g.length - 1]) / 2);
}

// Intersect horizontal separators with vertical strokes. Ignore shaded full-width prose.
export function ruledFamilies(page: LayoutPage): Family[] {
  const h = page.edges.filter(([axis]) => axis === 0);
  const v = page.edges.filter(([axis]) => axis === 1);
  if (v.length < 3 || h.length < 3) return [];
  const ys = clusters(h.map(e => e[1])).reverse();
  const result: Family[] = [];
  let previous: number[] = [];
  let rows: string[][] = [];
  function flush() {
    if (rows.length >= 2) {
      result.push(rows.map(cells => ({label: cells[0], body: cells.slice(1).join(" ")})));
      if (rows[0].length >= 3 && rows.length >= 3) {
        result.push(rows[0].slice(1).map((label, j) => ({label, body: rows.slice(1).map(row => row[j + 1]).join(" ")})));
      }
    }
    rows = [];
  }
  for (let i = 1; i < ys.length; i++) {
    const [top, bottom] = [ys[i - 1], ys[i]];
    const xs = clusters(v.filter(([, , start, end]) => start <= bottom + 2 && end >= top - 2).map(edge => edge[1]));
    if (top - bottom < 8 || xs.length < 3 || xs.length > 14) {
      flush();
      continue;
    }
    const cells = xs.slice(1).map((right, j) => {
      const left = xs[j];
      return page.lineItems.flatMap(line => line.items)
        .filter(t => t.y > bottom && t.y <= top && t.x + t.width / 2 >= left && t.x + t.width / 2 < right)
        .map(t => t.text).join(" ");
    });
    if (xs.length !== previous.length || xs.some((x, j) => Math.abs(x - previous[j]) > 3)) flush();
    previous = xs;
    if (cells[0] && cells.slice(1).some(Boolean)) rows.push(cells);
    else flush();
  }
  flush();
  return result;
}

// Resolve numbered sibling headings at any depth and retain their nested content.
export function sectionFamilies(pages: LayoutPage[]): Family[] {
  const families: Family[] = [];
  const stack: {path: string; family: Family; current?: Branch}[] = [{path: "", family: []}];
  const close = () => {
    const node = stack.pop();
    if (node.family.length > 1) families.push(node.family);
  };
  for (const page of pages) {
    for (const line of page.lineItems) {
      const m = line.text.match(/^(\d{1,2}(?:\.\d{1,2}){0,5})\.?\s+([А-ЯЁA-Z][^;]{3,110})$/u);
      if (m && !/[.!?]$/u.test(m[2])) {
        const path = m[1];
        const parent = path.split(".").slice(0, -1).join(".");
        while (stack.length > 1 && stack[stack.length - 1].path !== parent) close();
        const top = stack[stack.length - 1];
        if (top.path === parent) {
          const branch = {label: m[2], body: ""};
          top.family.push(branch);
          stack.push({path, family: [], current: branch});
          continue;
        }
      }
      for (const node of stack) {
        if (node.current) node.current.body += " " + line.text;
      }
    }
  }
  while (stack.length) close();
  return families;
}

// Colon headings introduce parallel item lists. Stop on a new heading or the end of the list.
export function listFamilies(pages: LayoutPage[]): Family[] {
  const result: Family[] = [];
  let group: Family = [];
  let current: Branch | null = null;
  let gap = 0;
  let count = 0;
  for (const page of pages) {
    for (const {text} of page.lineItems) {
      if (text.endsWith(":") && text.length >= 6) {
        if (gap > 3) {
          if (group.length > 1) result.push(group);
          group = [];
        }
        current = {label: text, body: ""};
        count = 0;
        gap = 0;
      } else if (current && /^(?:[-–—•▪●◦]|\d+[.)]|[а-я][.)])\s*/iu.test(text)) {
        if (++count === 1) group.push(current);
        current.body += " " + text;
        gap = 0;
      } else if (current && count && !/[.!?]$/u.test(current.body) && gap < 2) {
        current.body += " " + text;
        gap++;
      } else {
        current = null;
        gap++;
      }
    }
  }
  if (group.length > 1) result.push(group);
  return result;
}

// Alternative for unruled pages. Group lines by repeated wide horizontal whitespace.
export function gutterFamilies(page: LayoutPage): Family[] {
  const families: Family[] = [];
  let family: Family = [];
  let left = 0, right = 0;
  for (const {items} of page.lineItems) {
    const split = items.findIndex((t, i) => i > 0 && t.x - items[i - 1].x - items[i - 1].width >= Math.max(12, t.height));
    if (split < 1 || Math.abs(items[0].x - left) > 8 || Math.abs(items[split].x - right) > 8) {
      if (family.length >= 3) families.push(family);
      family = [];
    }
    if (split < 1) continue;
    left = items[0].x;
    right = items[split].x;
    family.push({label: items.slice(0, split).map(t => t.text).join(" "), body: items.slice(split).map(t => t.text).join(" ")});
  }
  if (family.length >= 3) families.push(family);
  return families;
}

// Inline parallel clauses use a colon or dash between the local label and its value.
export function inlineFamilies(pages: LayoutPage[]): Family[] {
  const families: Family[] = [];
  for (const page of pages) {
    let family: Family = [];
    for (const line of page.lineItems) {
      const m = line.text.match(/^(?:[•▪–—-]\s*|\d+[.)]\s+)?(.{3,90}?)(?:\s+[–—-]\s+|:\s+)(.{3,})$/u);
      if (m) family.push({label: m[1], body: m[2]});
      else if (family.length && !/[.!?;]$/u.test(family[family.length - 1].body)) {
        family[family.length - 1].body += " " + line.text;
      } else {
        if (family.length >= 2) families.push(family);
        family = [];
      }
    }
    if (family.length >= 2) families.push(family);
  }
  return families;
}

export function terms(text: string): string[] {
  return (normalizeText(text).match(/[\p{L}]+|\d+(?:\.\d+)?|[<>]=?|[%+]/gu) ?? [])
    .filter(w => !RUSSIAN_STOPWORDS.has(w) || w === "не" || w === "без" || w === "до").map(stemToken);
}

function phrase(text: string) {
  return " " + terms(text).join(" ") + " ";
}

export function indexFamilies(families: Family[]) {
  return families.map(family => family.map(({label, body}) => ({label: new Set(terms(label)), body: phrase(body)})));
}

export type Proposal = {include: number[]; exclude: number[]};

// Compare affirmative and negative directives in the same question context.
export function recommendations(pages: LayoutPage[]) {
  const clauses = [];
  for (const page of pages) {
    for (const sentence of page.text.split(/(?<=[.!?;])\s+|(?=[•▪])/u)) {
      const text = normalizeText(sentence);
      const markers = [...text.matchAll(/(?:^|\s)(не\s+)?(?:рекоменду[а-я]+|показан[а-я]*|противопоказан[а-я]*|запрещ[а-я]+)(?=\s|$)/gu)];
      if (markers.length !== 1) continue;
      const [m] = markers;
      if (m[1] && /противопоказ|запрещ/u.test(m[0])) continue;
      const negative = Boolean(m[1]) || /противопоказ|запрещ/u.test(m[0]);
      const body = text.slice(m.index + m[0].length).split(/,\s*(?:но|однако|кроме|за исключением)\s/u)[0];
      if (body.length > 700) continue;
      clauses.push({negative, scope: new Set(terms(text)), body: phrase(body)});
    }
  }
  return clauses;
}

export function polarity(clauses: ReturnType<typeof recommendations>, question: string, variants: string[]): Proposal[] {
  const clean = normalizeText(question);
  if (!/(?:рекоменду|показан|противопоказ|назнач|применя)/u.test(clean) || /кроме|исключен/u.test(clean)) return [];
  const inverse = /не\s+(?:рекоменду|показан|назнач|применя)|противопоказ/u.test(clean);
  const focus = [...new Set(terms(clean))].filter(t => t.length >= 3 && !/^(?:рекоменд|пациент|больн|показан|противопоказ|назнач|примен)/u.test(t));
  if (focus.length < 2) return [];
  const relevant = clauses.filter(c => focus.filter(w => c.scope.has(w)).length >= Math.max(2, focus.length * 0.6));
  const include: number[] = [];
  const exclude: number[] = [];
  variants.forEach((v, i) => {
    const form = phrase(v);
    if (form.trim().length < 4) return;
    const evidence = new Set(relevant.filter(c => c.body.includes(form)).map(c => c.negative));
    if (evidence.size === 1) (evidence.has(inverse) ? include : exclude).push(i);
  });
  return include.length && exclude.length ? [{include, exclude}] : [];
}

export function ownership(families: ReturnType<typeof indexFamilies>, question: string, variants: string[]): Proposal[] {
  if (/(?:^|\s)(?:не|кроме|исключая)(?:\s|$)/u.test(normalizeText(question))) return [];
  const q = new Set(terms(question));
  const options = variants.map(phrase);
  const proposals: Proposal[] = [];
  for (const family of families) {
    const hits = family.map(({label}) => [...label].filter(w => q.has(w)));
    const strong = hits.map((words, i) => words.filter(w => !family.some((other, j) => j !== i && other.label.has(w))));
    const matches = family.flatMap(({label}, i) => {
      if (!strong[i].length || hits[i].length < label.size * 0.6) return [];
      if (hits[i].length === 1 && strong[i][0].length < 5) return [];
      return [i];
    });
    if (matches.length !== 1) continue;
    const target = matches[0];
    const include: number[] = [];
    const exclude: number[] = [];
    options.forEach((text, i) => {
      if (text.trim().length < 3) return;
      const here = family[target].body.includes(text);
      const elsewhere = family.some((other, j) => j !== target && other.body.includes(text));
      if (here && !elsewhere) include.push(i);
      if (!here && elsewhere) exclude.push(i);
    });
    if (include.length && exclude.length) proposals.push({include, exclude});
  }
  return proposals;
}
