import {defineScorerFunctionContract} from "../../../../__test__/scorer-test-support.js";

defineScorerFunctionContract(import.meta.url, {
  "multi.ts": [
    "cleanRecommendation",
    "recommendationWords",
    "sameRecommendationWord",
    "parseRecommendationRequest",
    "parseRecommendationSlots",
    "recommendationTargetContains",
    "resolveScopedMultiRecommendation",
  ],
  "index.ts": [
    "propositionQuestion",
    "recommendationTargetTokens",
    "hasAny",
    "recommendationPropositionFeatures",
    "featureKey",
    "optionCompatibility",
    "physicalRecommendationBlockSegments",
    "resolveRecommendationProposition",
  ],
});
