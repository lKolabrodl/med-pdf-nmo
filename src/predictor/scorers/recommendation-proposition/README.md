# recommendation-proposition

Модуль представляет рекомендацию как атомарную пропозицию: действие, адресат,
полярность, ограничение и универсальный квантор.

## Как работает

1. Выделяет из вопроса целевые токены действия.
2. Разбирает строки рекомендаций и варианты ответа в одинаковые признаки.
3. Сравнивает положительную/отрицательную полярность и ограничения вроде
   `только` или `всем`.
4. Возвращает структурное разрешение только при уникальном совместимом
   варианте.

Модуль работает для `single` и воздерживается, если различие между вариантами
нельзя надёжно связать с одной пропозицией. Evidence-kind:
`recommendation_proposition`.

## Публичный API

- `recommendationTargetTokens(question)`;
- `recommendationPropositionFeatures(text, contraindicationQuestion, isAnswer)`;
- `resolveRecommendationProposition(...)`.


## Scoped multi recommendations

The optional scopedMultiRecommendationResolver flag enables multi.ts. It parses
requests with an explicit audience/condition before a recommendation cue and an
empty target slot (optionally introduced by an action such as назначение).
Source audience/condition may precede or follow the target. The whole ordered
scope must match after inflection normalization; no stopword, conjunction or
negation is removed. It does not inherit context from an unrelated paragraph.

At least two complete answer phrases must occur inside one target slot.
Matching permits Russian case endings but not arbitrary prefix/fuzzy matches.
Commas and sentence boundaries cannot manufacture a phrase. Numeric targets,
extra target conditions, purposes and exclusions abstain. Scope punctuation
and grouping operators also abstain rather than being erased. Conflicting matched
sets or negative recommendations with the same scope also abstain. Absence of
an option is never treated as a negative proof or a reason to suppress it.

The resolver emits scoped_multi_recommendation evidence with the fixed existing
structural evidence scale (29); it does not override the global selected set.
Enabled by default after iteration 182: dev gains one exact answer; train,
holdout and external retain every selection, score and confidence. Full results
and the narrow coverage limit are recorded in docs/iteration-log.md.
