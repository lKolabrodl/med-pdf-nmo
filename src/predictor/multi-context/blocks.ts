import {content, passageWords, root, type Span} from "../multi-passages.js";
import type {ContextIndex, Mention} from "./alignment.js";
import {mean, peak, sum} from "./text.js";

function questionRelevance(index: ContextIndex, question: string) {
  const {terms, frequency, sentences} = index;
  const keys = passageWords(question).filter(content).map(root).filter(t => frequency.has(t));
  const weights = keys.map(k => Math.log((1 + sentences.length) / frequency.get(k)!));
  const total = sum(weights) || 1;
  const cache = new Map<Span, number>();
  return (span: Span) => {
    const cached = cache.get(span);
    if (cached !== undefined) return cached;
    const words = terms.slice(span.start, span.end);
    const present = new Set(words);
    const hits = keys.map((k, i) => present.has(k) ? weights[i] : 0);
    let pairs = 0;
    for (let i = 1; i < keys.length; i++) {
      if (!hits[i] || !hits[i - 1]) continue;
      if (words.some((w, j) => w === keys[i] && words[j - 1] === keys[i - 1])) pairs++;
    }
    const value = 0.75 * sum(hits) / total + 0.25 * pairs / Math.max(1, keys.length - 1);
    cache.set(span, value);
    return value;
  };
}

type Sentence = {support: number[]; relevance: number; preceding: number};

export function sentenceFeatures(index: ContextIndex, question: string, variants: string[][], lists: Mention[][]) {
  const relevance = questionRelevance(index, question);
  const blocks = new Map<number, Sentence>();
  const raw = lists.map((list, i) => {
    const values = Array<number>(8).fill(0);
    const length = variants[i].length;
    for (const {pos, strict, distinct, strength} of list) {
      const k = index.sentenceAt[pos];
      const sentence = index.sentences[k];
      const clause = index.clauses[index.clauseAt[pos]];
      let block = blocks.get(k);
      if (!block) {
        const previous = index.sentences[k - 1];
        const preceding = previous?.end === sentence.start ? relevance(previous) : 0;
        block = {support: lists.map(() => 0), relevance: relevance(sentence), preceding};
        blocks.set(k, block);
      }
      const match = 0.5 * (distinct + strict);
      block.support[i] = Math.max(block.support[i], match);
      const start = pos - Math.floor((length - 1) / 2);
      const left = 1 / (1 + Math.abs(start - clause.start));
      const right = 1 / (1 + Math.abs(start + length - clause.end));
      const q = block.relevance;
      const scores = [strength * q, distinct * q, block.preceding * strength, match * left, match * right,
        match * (left + right) * q / 2, match / (1 + Math.abs(start - sentence.start)), match * relevance(clause)];
      scores.forEach((v, j) => values[j] = Math.max(values[j], v));
    }
    return values;
  });
  const shared = [...blocks.values()].filter(b => b.support.filter(v => v > 0).length >= 2);
  return raw.map((values, i) => {
    const links = shared.map(b => b.support[i] * peak(b.support.filter((_, j) => j !== i)));
    return values.concat(peak(links), peak(links.map((v, j) => v * shared[j].relevance)),
      peak(links.map((v, j) => v * shared[j].preceding)));
  });
}

function windows(lists: Mention[][], radius: number) {
  const centers = new Map<number, number>();
  for (const list of lists) for (const m of list) {
    if (m.strength >= 0.2) centers.set(m.pos, m.relevance);
  }
  const blocks = [];
  for (const [pos, relevance] of centers) {
    const values = lists.map(list => {
      let best = 0;
      for (const m of list) {
        const distance = Math.abs(m.pos - pos);
        if (distance > Math.min(96, 4 * radius)) continue;
        best = Math.max(best, (m.distinct + m.strict) * 0.5 / (1 + distance / radius));
      }
      return best;
    });
    const utility = sum(values.map(v => v * v)) * (0.25 + relevance);
    blocks.push({pos, values, utility, relevance});
  }
  // Resolve equally strong windows by document position, independent of the order of options.
  return blocks.sort((a, b) => b.utility - a.utility || a.pos - b.pos).slice(0, 40);
}

/** All members and their competitors must be measured around the same anchor. */
export function windowFeatures(lists: Mention[][], radius: number) {
  const blocks = windows(lists, radius);
  const strongest = lists.map((_, i) => peak(blocks.map(b => b.values[i] * b.relevance)));
  return (members: number[], rest: number[]) => {
    const result = Array<number>(9).fill(0);
    let best = -1;
    for (const {values, relevance: q} of blocks) {
      const inside = members.map(i => values[i]);
      const outside = rest.map(i => values[i]);
      const low = Math.min(...inside), avg = mean(inside);
      const high = peak(outside), other = mean(outside);
      const fit = (0.25 + q) * avg;
      const contrast = (low + avg - high - other) / 2;
      const scores = [low, avg, low * q, fit, contrast, contrast * q, Number(low > high) * low * q];
      scores.forEach((v, j) => result[j] = Math.max(result[j], v));
      if (fit > best + 1e-12) {
        best = fit;
        result[7] = high;
        result[8] = other;
      }
    }
    return result.concat(Math.min(...members.map(i => strongest[i])), peak(rest.map(i => strongest[i])));
  };
}
