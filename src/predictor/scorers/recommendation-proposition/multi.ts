import {normalizeText, stemToken} from "../../../normalize.js";
import type {PdfLinePage} from "../../../pdf.js";
import type {AnswerOption} from "../../types.js";
import {buildAtomicRecommendationSegments} from "../recommendation-item/index.js";
import type {RecommendationPropositionResolution} from "./index.js";

type RecommendationSlots = {scope: string; target: string; negative: boolean};
type RecommendationRequest = {scope: string; action: string};

const RECOMMENDATION = /(?:^|\s)(не\s+)?(?:рекомендуется|рекомендуются|рекомендовано|рекомендованы)\s+/gu;
const ACTION = /^(назначение|применение|использование|проведение|выполнение|назначать|применять|использовать|проводить|выполнять)(?:\s|$)/u;
const AUDIENCE = /(?:^|\s)(?:пациентам|пациентов|пациенты|пациенту|участникам|участников|работникам|пользователям|детям|взрослым)(?:\s|$)/u;
const UNSUPPORTED_SCOPE = /\d|[;,.:!?()/<>≤≥=+\[\]{}]/u;
const UNSUPPORTED_TARGET = /\d|[;:/()<>≤≥=]|(?:^|\s)(?:не|без|кроме|исключая|вместо|только|если|при|для|после|до|одновременно|но|однако)(?:\s|$)|с\s+целью|в\s+целях|в\s+сочетании|противопоказ|запрещ|нежелатель/u;

/**
 * Remove formatting and terminal citations without dropping logical words.
 * @param text Source or question text.
 * @returns Clean text with logical words preserved.
 * @internal
 */
function cleanRecommendation(text: string): string {
  return normalizeText(text)
    .replace(/^\s*[•\uF0B7*\-]\s*/u, "")
    .replace(/\s*\[[\d\s,;–—-]+\]\s*[.!?]*\s*$/u, "")
    .replace(/[.!?:]+\s*$/u, "")
    .replace(/[#*]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Keep word order, repetition, conjunctions and negation when stemming.
 * @param text Clean lower-case phrase.
 * @returns Ordered word stems without token expansion.
 * @internal
 */
function recommendationWords(text: string): string[] {
  return (text.match(/[a-zа-яё]+/gu) ?? []).map((word) => stemToken(word));
}

/**
 * Compare complete words, allowing a case ending on an otherwise intact word.
 * @param left Word from the source target.
 * @param right Word from the answer phrase.
 * @returns Whether the words have compatible complete forms or stems.
 * @internal
 */
function sameRecommendationWord(left: string, right: string): boolean {
  if (left === right || stemToken(left) === stemToken(right)) return true;
  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;
  return shorter.length >= 5 && longer.startsWith(shorter) && /^(?:а|у|ом|е|ы|и|ов|ам|ами|ах|я|ю|ем|ей|ям|ями|ях)$/u.test(longer.slice(shorter.length));
}

/**
 * Parse only a question with explicit scope followed by a target request.
 * @param question Complete multi-answer question.
 * @returns Scope and requested action, or null for unsupported syntax.
 * @internal
 */
function parseRecommendationRequest(question: string): RecommendationRequest | null {
  const clean = cleanRecommendation(question);
  const cues = [...clean.matchAll(RECOMMENDATION)];
  if (cues.length !== 1 || cues[0][1]) return null;
  const cue = cues[0];
  const scope = clean.slice(0, cue.index).trim();
  const action = clean.slice(cue.index + cue[0].length).trim();
  if (!AUDIENCE.test(scope) || UNSUPPORTED_SCOPE.test(scope)) return null;
  if (recommendationWords(scope).length < 4) return null;
  if (action && !ACTION.test(action)) return null;
  if (action && action.match(ACTION)?.[0].trim() !== action) return null;
  return {scope: recommendationWords(scope).join(" "), action};
}

/**
 * Bind an audience/condition span separately from the recommendation target.
 * @param text One bounded recommendation.
 * @param action Requested action word, if present.
 * @returns Separate source scope, target and polarity, or null.
 * @internal
 */
function parseRecommendationSlots(text: string, action: string): RecommendationSlots | null {
  const clean = cleanRecommendation(text);
  const cues = [...clean.matchAll(RECOMMENDATION)];
  if (cues.length !== 1) return null;
  const cue = cues[0];
  const before = clean.slice(0, cue.index).trim();
  const tail = clean.slice(cue.index + cue[0].length).trim();
  const audience = tail.match(AUDIENCE);
  // An audience may precede or follow the target, but never be split between both.
  if (before && audience) return null;
  const scope = before || (audience ? tail.slice(audience.index).trim() : "");
  let target = audience ? tail.slice(0, audience.index).trim() : tail;
  if (!AUDIENCE.test(scope) || UNSUPPORTED_SCOPE.test(scope)) return null;
  if (action) {
    if (!target.startsWith(`${action} `)) return null;
    target = target.slice(action.length).trim();
  }
  if (!target || UNSUPPORTED_TARGET.test(target) || /[.!?]/u.test(target)) return null;
  return {scope: recommendationWords(scope).join(" "), target, negative: Boolean(cue[1])};
}

/**
 * Require an entire inflected answer phrase within the target slot.
 * @param target Recommendation target, excluding its audience.
 * @param answer Complete answer option.
 * @returns Whether the full phrase is supported without changing conjunctions.
 * @internal
 */
function recommendationTargetContains(target: string, answer: string): boolean {
  const clean = cleanRecommendation(answer);
  if (UNSUPPORTED_TARGET.test(clean) || /[,.!?]/u.test(clean)) return false;
  const words = clean.match(/[a-zа-яё]+/gu) ?? [];
  if (!words.length || !words.some((word) => word.length >= 4)) return false;
  return target.split(",").some((part) => {
    const targetWords = part.match(/[a-zа-яё]+/gu) ?? [];
    return targetWords.some((_, start) => words.every((word, index) => {
      const sourceWord = targetWords[start + index];
      return sourceWord !== undefined && sameRecommendationWord(sourceWord, word);
    }));
  });
}

/**
 * Support multi options only when one explicit target list shares the complete question scope.
 * @param context Mode, source pages, question and available answer options.
 * @returns Supported options or an empty map when proof is incomplete.
 */
export function resolveScopedMultiRecommendation({mode, pages, question, answers}: {
  mode: string; pages: PdfLinePage[]; question: string; answers: AnswerOption[];
}): RecommendationPropositionResolution {
  if (mode !== "multi") return new Map();
  const request = parseRecommendationRequest(question);
  if (!request) return new Map();
  const candidates: Array<{ids: string[]; page: number; text: string}> = [];
  for (const segment of buildAtomicRecommendationSegments(pages)) {
    const slots = parseRecommendationSlots(segment.text, request.action);
    if (!slots || slots.scope !== request.scope) continue;
    if (slots.negative) return new Map();
    const ids = answers.filter((answer) => recommendationTargetContains(slots.target, answer.text)).map((answer) => answer.id);
    if (ids.length) candidates.push({ids, page: segment.page, text: segment.text});
  }
  const best = candidates[0];
  if (!best || best.ids.length < 2) return new Map();
  if (candidates.some((item) => item.ids.length !== best.ids.length || item.ids.some((id) => !best.ids.includes(id)))) {
    return new Map();
  }
  return new Map(best.ids.map((id) => [id, {
    adjustment: 0,
    evidence: {answerId: id, page: best.page, text: best.text, score: 29, kind: "scoped_multi_recommendation"},
  }]));
}
