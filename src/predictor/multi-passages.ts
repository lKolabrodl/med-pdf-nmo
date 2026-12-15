import {normalizeText, RUSSIAN_STOPWORDS, stemToken} from "../normalize.js";

const tokenPattern = /[\p{L}]+|\d+(?:\.\d+)?|[<>]=?|[%+]/gu;

export function passageWords(text: string): string[] {
  return normalizeText(text).match(tokenPattern) ?? [];
}

export function content(word: string) {
  return !RUSSIAN_STOPWORDS.has(word) || word === "не" || word === "без" || word === "до";
}

export function root(word: string): string {
  return stemToken(word).slice(0, 7);
}

export function buildPassageIndex(pages: string[]) {
  const words: string[] = [];
  const positions = new Map<string, number[]>();
  const pageRanges: Span[] = [];
  const sentences: Span[] = [];
  const clauses: Span[] = [];
  for (const page of pages) {
    const start = words.length;
    const text = normalizeText(page);
    let end = 0;
    for (const match of text.matchAll(tokenPattern)) {
      const word = match[0];
      const gap = text.slice(end, match.index);
      const sentence = !end || /[.!?]/u.test(gap);
      if (sentence) sentences.push({start: words.length, end: words.length});
      if (sentence || /[,;:•–—]/u.test(gap)) clauses.push({start: words.length, end: words.length});
      sentences[sentences.length - 1].end++;
      clauses[clauses.length - 1].end++;
      end = match.index + word.length;
      const key = root(word);
      let hits = positions.get(key);
      if (!hits) {
        hits = [];
        positions.set(key, hits);
      }
      hits.push(words.length);
      words.push(word);
    }
    pageRanges.push({start, end: words.length});
    // A window cannot combine two PDF pages.
    for (let i = 0; i < 128; i++) words.push("");
  }
  return {words, positions, sentences, clauses, pages, pageRanges};
}

export type Span = {start: number; end: number};
export type PassageIndex = ReturnType<typeof buildPassageIndex>;

function nearest(hits: number[], pos: number) {
  let lo = 0;
  let hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hits[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  return Math.min((hits[lo] ?? Infinity) - pos, pos - (hits[lo - 1] ?? -Infinity));
}

const mean = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0) / Math.max(1, xs.length);

export function passageSignals(index: PassageIndex, question: string, answers: string[]) {
  const {words, positions} = index;
  const variants = answers.map(passageWords);
  const keys = variants.map(v => [...new Set(v.filter(content).map(root))]);
  const q = [...new Set(passageWords(question).filter(content).map(root))];
  const hits = (key: string) => positions.get(key) ?? [];
  const weight = (key: string) => Math.log(1 + words.length / (1 + hits(key).length));
  const terms = q.filter(k => hits(k).length && !keys.every(v => v.includes(k)));
  const total = terms.reduce((sum, key) => sum + weight(key), 0) || 1;
  const anchors = keys.map(row => {
    const distinct = row.filter(k => !q.includes(k) && !keys.every(v => v.includes(k)));
    const candidates = distinct.length ? distinct : row;
    return candidates.filter(k => hits(k).length).sort((a, b) => hits(a).length - hits(b).length)[0];
  });
  const result = variants.map((variant, i) => {
    const row = keys[i];
    const lookup = hits(anchors[i]);
    const exact = hits(root(variant[0] ?? "")).filter(start => variant.every((w, j) => words[start + j] === w));
    const radius = Math.min(96, Math.max(3, variant.length + 1));
    const mentions = lookup.map(pos => {
      const ds = row.map(k => nearest(hits(k), pos));
      const coverage = mean(ds.map(d => Number(d <= radius)));
      const local = mean(ds.map(d => Number(d <= 28)));
      const literal = Number(nearest(exact, pos) <= Math.min(96, variant.length));
      const questionScore = terms.reduce((sum, k) => {
        const d = nearest(hits(k), pos);
        return sum + (d <= 96 ? weight(k) / (1 + d / 32) : 0);
      }, 0) / total;
      return {pos, coverage, local, literal, questionScore};
    });
    const strong = mentions.filter(m => m.coverage === 1);
    return {mentions, strong, exact};
  });
  const pairs = result.map(({strong}, i) => result.map((other, j) => {
    if (i === j || !strong.length || !other.strong.length || anchors[i] === anchors[j]) return 0;
    const refs = other.strong.map(m => m.pos);
    let best = 0;
    for (const m of strong) {
      const d = nearest(refs, m.pos);
      if (d <= 96) best = Math.max(best, (0.25 + m.questionScore) / (1 + d / 16));
    }
    return best;
  }));
  const items = result.map(({mentions, strong, exact}, i) => {
    const row = keys[i];
    const others = pairs[i].filter((_, j) => j !== i);
    const best = (fn: (m: typeof mentions[number]) => number) => mentions.reduce((v, m) => Math.max(v, fn(m)), 0);
    const f = {
      literal: Number(exact.length > 0),
      occurrences: Math.log1p(exact.length),
      complete: Number(strong.length > 0),
      frequency: Math.log1p(strong.length),
      vocabulary: mean(row.map(k => Number(hits(k).length > 0))),
      coverage: best(m => m.coverage),
      local: best(m => m.local),
      near: best(m => m.questionScore * m.coverage),
      nearLiteral: best(m => m.questionScore * m.literal),
      nearLocal: best(m => m.questionScore * m.local),
      neighbor: Math.max(0, ...others),
      cluster: mean(others),
      specificity: mean(row.map(k => Number(!q.includes(k) && !keys.some((v, j) => j !== i && v.includes(k))))),
      length: Math.log1p(variants[i].length),
    };
    return f;
  });
  return {items, pairs};
}
