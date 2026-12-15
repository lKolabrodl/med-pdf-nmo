import {passageWords, type PassageIndex} from "../multi-passages.js";
import {CONFIDENCE_STRUCTURAL_EVIDENCE_KINDS} from "../scorer-registry.js";
import {alignedMentions, alignmentFeatures, contextIndex} from "./alignment.js";
import {sentenceFeatures, windowFeatures} from "./blocks.js";
import {mean, phraseFeatures, similarityFeatures, sum} from "./text.js";

export type Candidate = {members: number[]; x: number[]};
export type ContextSets = {candidates: Candidate[]; supported: boolean[]; sharedSentence: boolean};

export function structuralSupport(evidence: {kind: string; score: number}[]) {
  return evidence.some(e => e.score > 0 && CONFIDENCE_STRUCTURAL_EVIDENCE_KINDS.has(e.kind));
}

function aggregate(features: number[][]) {
  const means = features[0].map((_, j) => mean(features.map(row => row[j])));
  return (members: number[]) => means.flatMap((avg, j) => {
    const value = sum(members.map(i => features[i][j]));
    return [value, value - avg * members.length];
  });
}

/** Numeric layout shared by the offline fit and the runtime scorer. */
export function contextSets(index: PassageIndex, question: string, answers: string[], sets: Candidate[]): ContextSets {
  const doc = contextIndex(index);
  const variants = answers.map(passageWords);
  const lists = alignedMentions(doc, question, variants);
  const alignment = alignmentFeatures(lists);
  const phrases = phraseFeatures(doc.document, question, answers);
  const options = aggregate(alignment.map((features, i) => features.concat(phrases[i])));
  const similar = similarityFeatures(answers);
  const close = windowFeatures(lists, 12);
  const wide = windowFeatures(lists, 48);
  const sentences = aggregate(sentenceFeatures(doc, question, variants, lists));
  const candidates = sets.map(({members, x}) => {
    const rest = answers.flatMap((_, i) => members.includes(i) ? [] : [i]);
    return {members, x: x.concat(options(members), similar(members, rest), close(members, rest),
      wide(members, rest), sentences(members))};
  });
  // Two nearby sentences may describe disjoint lists. A new full set needs one common sentence.
  const sentencesByOption = lists.map(list => new Set(list
    .filter(m => m.weakest > 0 && m.strict >= 0.8)
    .map(m => doc.sentenceAt[m.pos])));
  const sharedSentence = [...sentencesByOption[0]].some(id => sentencesByOption.every(ids => ids.has(id)));
  return {candidates, supported: lists.map(list => list.some(m => m.strict > 0)), sharedSentence};
}

/** Preserve a bound list or table entry. Pure extensions must ground every new option. */
export function allowRevision(current: number[], proposed: number[], gain: number, context: ContextSets, structural: boolean[]) {
  const {supported, sharedSentence} = context;
  if (!(gain > 1e-9) || !supported.some(Boolean)) return false;
  if (proposed.length === supported.length && !sharedSentence) return false;
  const removed = current.filter(i => !proposed.includes(i));
  if (removed.some(i => structural[i])) return false;
  if (proposed.some(i => !current.includes(i) && !supported[i])) return false;
  return !removed.length || current.length === proposed.length || gain > Math.log(3);
}
