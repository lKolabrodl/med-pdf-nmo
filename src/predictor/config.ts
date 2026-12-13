/**
 * Зафиксированная конфигурация predictor, выбранная по результатам
 * измеримых валидационных прогонов.
 */
export const DEFAULT_CONFIG = {
  nativePdfStructure: false,
  contrastiveOptionFamily: false,
  multiRelativeThreshold: 0.84,
  multiAbsoluteThreshold: 12,
  multiGapThreshold: 0.72,
  multiMinAnswers: 2,
  multiThirdGapThreshold: 0.45,
  multiThirdRelativeThreshold: 0.55,
  frozenFeatureRanker: true,
  multiCardinalityModel: true,
  multiPassageRanker: true,
  multiAllOptionsGuard: true,
  multiCrowdedTailGuard: true,
  pairwiseContrastRanker: true,
  structuralClusterAdjustments: true,
  singleSpecificityTieBreak: true,
  singleTieMaxRawGap: 0.2,
  singleTieMinRawRatio: 0.94,
  singleTieSpecificityGap: 0.5,
  sharedMultiSegmentBoost: true,
  countRelationBoost: true,
  optionFamilyComparatorGuard: true,
  optionFamilyCompactComboGuard: true,
  relationTupleResolver: true,
  intervalRelationTupleResolver: true,
  clauseLocalCountTupleResolver: true,
  negationPairClauseResolver: false,
  numericTieConditionBreak: true,
  quotedContinuation: true,
  documentTokenRepair: true,
  documentTokenRepairMinFrequency: 2,
  documentTokenRepairStructuralOnly: true,
  explicitOrdinalRangeSetDecoder: true,
  siblingListMultiResolver: true,
  siblingListSingleResolver: true,
  hierarchicalListResolver: true,
  recommendationPropositionResolver: true,
  scopedMultiRecommendationResolver: true,
  topQuestionChunks: 28,
  evidenceLimit: 8,
};

/** Runtime-форма объекта конфигурации predictor. */
export type PredictorConfig = typeof DEFAULT_CONFIG;
