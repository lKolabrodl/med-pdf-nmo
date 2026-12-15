import {stemToken} from "../../normalize.js";
import {content, passageWords, root, type PassageIndex, type Span} from "../multi-passages.js";
import {compact, mean, peak, sum} from "./text.js";

const prefix = (word: string) => /^[а-я]{4}/u.test(word) ? word.slice(0, 4) : word;
type Hit = {pos: number; score: number};
type Term = {offset: number; stem: string; idf: number; hits: Hit[]};

function spanMap(length: number, spans: Span[]) {
  const values = new Int32Array(length).fill(-1);
  spans.forEach(({start, end}, i) => values.fill(i, start, end));
  return values;
}

/** All positions refer to the same padded word stream as the first passage ranker. */
function buildContext(index: PassageIndex) {
  const {words, pages, sentences, clauses, pageRanges} = index;
  const byPrefix = new Map<string, number[]>();
  const terms = words.map(root);
  const frequency = new Map<string, number>();
  let count = 0;
  words.forEach((word, pos) => {
    if (!word) return;
    count++;
    const key = prefix(word);
    const hits = byPrefix.get(key);
    if (hits) hits.push(pos);
    else byPrefix.set(key, [pos]);
  });
  for (const {start, end} of sentences) {
    for (const term of new Set(terms.slice(start, end))) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  return {
    ...index, byPrefix, count, terms, frequency, document: pages.map(compact).join("|"),
    sentenceAt: spanMap(words.length, sentences),
    clauseAt: spanMap(words.length, clauses),
    pageAt: spanMap(words.length, pageRanges),
  };
}

export type ContextIndex = ReturnType<typeof buildContext>;
const indexes = new WeakMap<PassageIndex, ContextIndex>();

export function contextIndex(index: PassageIndex) {
  let context = indexes.get(index);
  if (!context) {
    context = buildContext(index);
    indexes.set(index, context);
  }
  return context;
}

function similarity(a: string, b: string) {
  if (a === b) return 1;
  if (stemToken(a) === stemToken(b)) return 0.94;
  const length = Math.min(a.length, b.length);
  let i = 0;
  while (i < length && a[i] === b[i]) i++;
  if (i < 4 || i < length - 2) return 0;
  return Math.min(0.88, 2 * i / (a.length + b.length));
}

function lookup(index: ContextIndex) {
  // Cache only within this question, even when the caller reuses the same PDF indefinitely.
  const cache = new Map<string, Hit[]>();
  return (words: string[]) => {
    const terms: Term[] = [];
    words.forEach((word, offset) => {
      if (!content(word) && word !== "более") return;
      let hits = cache.get(word);
      if (!hits) {
        hits = [];
        for (const pos of index.byPrefix.get(prefix(word)) ?? []) {
          const score = similarity(word, index.words[pos]);
          if (score >= 0.6) hits.push({pos, score});
        }
        cache.set(word, hits);
      }
      const idf = Math.log(1 + index.count / (1 + hits.length));
      terms.push({offset, stem: stemToken(word), idf, hits});
    });
    return terms;
  };
}

/** Discount each hit by its distance from the projected position in the phrase. */
function matchAt(hits: Hit[], pos: number, scale: number, radius: number, page: Span) {
  let lo = 0, hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hits[mid].pos < pos) lo = mid + 1;
    else hi = mid;
  }
  let best = 0;
  for (const direction of [-1, 1]) {
    const start = direction < 0 ? lo - 1 : lo;
    for (let i = start; i >= 0 && i < hits.length; i += direction) {
      const hit = hits[i];
      const distance = Math.abs(hit.pos - pos);
      if (distance > radius) break;
      if (hit.pos < page.start || hit.pos >= page.end) continue;
      const penalty = 1 + distance / scale;
      best = Math.max(best, hit.score / penalty);
      if (best >= 1 / penalty) break;
    }
  }
  return best;
}

function normalized(values: number[]) {
  const total = sum(values) || 1;
  return values.map(v => v / total);
}

const weighted = (values: number[], weights: number[]) => sum(values.map((v, j) => v * weights[j]));

export type Mention = {
  pos: number;
  strict: number;
  local: number;
  distinct: number;
  weakest: number;
  strength: number;
  relevance: number;
  near: number;
  tight: number;
  before: number;
  focus: number;
};

export function alignedMentions(index: ContextIndex, question: string, variants: string[][]) {
  const terms = lookup(index);
  const q = terms(passageWords(question)).filter(t => t.hits.length);
  const options = variants.map(terms);
  const labels = options.map(option => new Set(option.map(t => t.stem)));
  const shared = new Set(q.map(t => t.stem));
  const qWeights = normalized(q.map(t => t.idf / (1 + labels.filter(s => s.has(t.stem)).length)));
  const contexts = new Map<number, {near: number; tight: number; before: number}>();
  function context(pos: number, page: Span) {
    const cached = contexts.get(pos);
    if (cached) return cached;
    const near = weighted(q.map(t => matchAt(t.hits, pos, 18, 80, page)), qWeights);
    const tight = weighted(q.map(t => matchAt(t.hits, pos, 6, 24, page)), qWeights);
    const before = weighted(q.map(t => matchAt(t.hits, pos - (q[q.length - 1].offset - t.offset + 1), 8, 40, page)), qWeights);
    const result = {near, tight, before};
    contexts.set(pos, result);
    return result;
  }

  return options.map((option, i) => {
    const weights = normalized(option.map(t => Math.sqrt(t.idf)));
    const contrast = normalized(option.map(t => {
      const others = labels.filter((s, j) => j !== i && s.has(t.stem)).length;
      return t.idf / (1 + Number(shared.has(t.stem)) * 2 + others * 3);
    }));
    const last = option[option.length - 1]?.offset ?? 0;
    const middle = Math.floor(last / 2);
    const centers = new Set<number>();
    const anchors = option.filter(t => t.hits.length).sort((a, b) => b.idf - a.idf);
    for (const term of anchors) {
      if (centers.size > 2000) break;
      for (const hit of term.hits) {
        const pos = hit.pos - term.offset + middle;
        if (index.pageAt[pos] === index.pageAt[hit.pos]) centers.add(pos);
      }
    }

    const mentions: Mention[] = [];
    for (const pos of centers) {
      const page = index.pageRanges[index.pageAt[pos]];
      const score = (scale: number, radius: number) =>
        option.map(t => matchAt(t.hits, pos - middle + t.offset, scale, radius, page));
      const strict = weighted(score(1.5, Math.min(28, last + 3)), weights);
      const loose = score(16, 40);
      const local = weighted(loose, weights);
      const distinct = weighted(loose, contrast);
      const strength = (strict + local + distinct) / 3;
      const c = context(pos, page);
      mentions.push({
        pos, strict, local, distinct, strength, relevance: c.near, weakest: Math.min(...loose),
        near: c.near * strength, tight: c.tight * strength, before: c.before * strength, focus: c.near * distinct,
      });
    }
    const priority = (m: Mention) => m.near + 0.25 * m.strength;
    return mentions.sort((a, b) => priority(b) - priority(a)).slice(0, 128);
  });
}

function link(left: Mention[], right: Mention[]) {
  let best = 0;
  for (const a of left) for (const b of right) {
    const distance = Math.abs(a.pos - b.pos);
    if (distance === 0 || distance > 100) continue;
    const relevance = 0.25 + (a.near + b.near) / 2;
    best = Math.max(best, a.strength * b.strength * relevance / (1 + distance / 18));
  }
  return best;
}

export function alignmentFeatures(lists: Mention[][]) {
  const near = lists.map(list => peak(list.map(m => m.near)));
  const fields = ["strict", "local", "distinct", "weakest", "near", "tight", "before", "focus"] as const;
  return lists.map((list, i) => {
    const links = lists.map((other, j) => i === j ? 0 : link(list, other));
    const features = fields.map(field => peak(list.map(m => m[field])));
    return features.concat(peak(links), mean(links), Math.log1p(sum(list.map(m => m.strength ** 4))),
      near[i] / Math.max(0.05, ...near));
  });
}
