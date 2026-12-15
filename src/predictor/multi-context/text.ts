import {foldLookalikes, stemToken} from "../../normalize.js";
import {passageWords} from "../multi-passages.js";

export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const mean = (values: number[]) => sum(values) / Math.max(1, values.length);
export const peak = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);

/** Ignore broken spacing, but keep separators between numbers, including decimal points. */
export function compact(text: string): string {
  return foldLookalikes(text).replace(/[^\p{L}\d%+<>=]+/gu, (gap, i, s) => {
    if (/\d/u.test(s[i - 1]) && /\d/u.test(s[i + gap.length])) return gap.trim() || " ";
    return "";
  });
}

/** Only windows of at least five characters and whole short answers need an exact length. */
function matchLengths(doc: string, answer: string) {
  const lengths: number[] = [];
  for (let i = 0; i < answer.length; i++) {
    const remaining = answer.length - i;
    const prefix = answer.slice(i, i + 4);
    let best = Math.max(0, (lengths[i - 1] ?? 0) - 1);
    if (best < remaining) {
      for (let p = doc.indexOf(prefix); p !== -1; p = doc.indexOf(prefix, p + 1)) {
        if (best >= 4 && doc[p + best] !== answer[i + best]) continue;
        let length = prefix.length;
        while (length < remaining && doc[p + length] === answer[i + length]) length++;
        best = Math.max(best, length);
        if (best === remaining) break;
      }
    }
    lengths.push(best);
  }
  return lengths;
}

export function phraseFeatures(doc: string, question: string, answers: string[]) {
  const variants = answers.map(compact);
  const q = compact(question);
  return variants.map((answer, i) => {
    if (!answer) return Array<number>(10).fill(0);
    const lengths = matchLengths(doc, answer);
    const longest = peak(lengths);
    const result = [Math.log1p(answer.length), Number(longest === answer.length), longest / answer.length, Math.log1p(longest)];
    for (const size of [5, 9, 15]) {
      const total = Math.max(1, answer.length - size + 1);
      let matched = 0, distinct = 0, matchedDistinct = 0;
      for (let j = 0; j < total; j++) {
        const part = answer.slice(j, j + size);
        const hit = Number(lengths[j] >= part.length);
        matched += hit;
        if (q.includes(part) || variants.some((v, k) => k !== i && v.includes(part))) continue;
        distinct++;
        matchedDistinct += hit;
      }
      result.push(matched / total, distinct ? matchedDistinct / distinct : matched / total);
    }
    return result;
  });
}

function dice(a: Set<string>, b: Set<string>) {
  let matches = 0;
  for (const key of a) if (b.has(key)) matches++;
  return 2 * matches / Math.max(1, a.size + b.size);
}

function commonSubsequence(a: string[], b: string[]) {
  const lengths = new Uint32Array(a.length + 1);
  for (const term of b) {
    let previous = 0;
    for (let i = 1; i <= a.length; i++) {
      const saved = lengths[i];
      lengths[i] = a[i - 1] === term ? previous + 1 : Math.max(lengths[i - 1], saved);
      previous = saved;
    }
  }
  return lengths[a.length];
}

function trigrams(words: string[]) {
  const grams = new Set<string>();
  for (const word of words) {
    for (let i = 0; i < Math.max(1, word.length - 2); i++) grams.add(word.slice(i, i + 3));
  }
  return grams;
}

/** Measure overlap on each side of the decision and across it, without using option order. */
export function similarityFeatures(answers: string[]) {
  const words = answers.map(a => passageWords(a).map(stemToken));
  const terms = words.map(w => new Set(w));
  const grams = words.map(trigrams);
  const slots = words.map(row => row.map(w => /\d/u.test(w) ? "#" : w));
  const pairs = words.map((a, i) => words.map((b, j) => {
    if (i === j) return [0, 0, 0, 0, 0];
    const length = Math.max(a.length, b.length);
    const scale = 2 / Math.max(1, a.length + b.length);
    const shared = commonSubsequence(a, b);
    const numeric = slots[i].includes("#") && slots[j].includes("#");
    return [dice(terms[i], terms[j]), scale * shared, dice(grams[i], grams[j]),
      numeric ? scale * commonSubsequence(slots[i], slots[j]) : 0, Number(length >= 2 && shared === length - 1)];
  }));
  return (members: number[], rest: number[]) => {
    const values: number[] = [];
    for (let t = 0; t < 5; t++) {
      const links = (i: number, group: number[]) => peak(group.map(j => pairs[i][j][t]));
      const inside = members.map(i => links(i, members));
      values.push(peak(inside), sum(inside) / 2, sum(rest.map(i => links(i, rest))) / 2,
        sum(rest.map(i => links(i, members))));
    }
    return values;
  };
}
