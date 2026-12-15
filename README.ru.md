# med-pdf-nmo

[English README](./README.md)

`med-pdf-nmo` - browser-first JavaScript/Node.js пакет, который выбирает наиболее вероятный ответ или набор ответов на НМО-вопрос по PDF-файлу с медицинскими или клиническими рекомендациями.

Runtime работает локально и не использует LLM. В inference нет ChatGPT, OpenAI API, Anthropic, Gemini, HuggingFace inference, transformer-моделей или внешних интеллектуальных сервисов. Алгоритм основан на извлечении текста PDF, нормализации, поиске, структурных эвристиках, скоринге и evidence-фрагментах из PDF.

## Что делает пакет

- Принимает PDF медицинских рекомендаций, вопрос и варианты ответа.
- Извлекает текст из PDF через `pdfjs-dist`.
- Нормализует русский медицинский текст, PDF-артефакты, греческие буквы, числовые ссылки, дозировки и частые OCR-искажения.
- Считает score для каждого варианта ответа.
- Поддерживает `single` и `multi` вопросы.
- Возвращает выбранные ответы, confidence, score по вариантам, raw score, evidence из PDF и метаданные.
- Работает в Node.js, browser bundle и Chrome-extension окружениях.

## Текущие метрики

В декабре 2026 года проверили 2 936 вопросов с известными ответами из
48 разных PDF (версия корпуса 8). В одиночном вопросе нужно точно выбрать
один ответ. В вопросе с несколькими ответами даже один лишний или
пропущенный вариант делает весь набор неверным.

| Выборка | Все вопросы | Один ответ | Точный набор ответов |
| --- | ---: | ---: | ---: |
| Контрольная (holdout) | 86,11% (465/540) | 90,41% (349/386) | 75,32% (116/154) |
| Внешняя (external) | 72,59% (241/332) | 85,34% (163/191) | 55,32% (78/141) |
| Для выбора алгоритма (dev) | 82,03% (429/523) | 84,20% (309/367) | 76,92% (120/156) |
| Обучающая (train) | 77,16% (1 189/1 541) | 79,62% (797/1 001) | 72,59% (392/540) |
| Весь корпус с учётом обучения | 79,16% (2 324/2 936) | 83,19% (1 618/1 945) | 71,24% (706/991) |

PDF между выборками не пересекаются. Коэффициенты обеих моделей выбора
набора рассчитаны только на train. При выборе алгоритма учитывались
результаты на dev. Для holdout и external уже были известны результаты
прошлых версий. Новую версию зафиксировали до сравнения. Она дала два
дополнительных точных набора на holdout и 19 на external. Из них 15
пришлись на один внешний PDF. На новых документах прирост может отличаться.

## Установка

Из npm, когда пакет опубликован:

```bash
npm install med-pdf-nmo
```

Напрямую из Git HTTPS URL:

```bash
npm install git+https://github.com/lKolabrodl/med-pdf-nmo.git#main
```

Или в `package.json`:

```json
{
  "dependencies": {
    "med-pdf-nmo": "git+https://github.com/lKolabrodl/med-pdf-nmo.git#main"
  }
}
```

При установке из Git npm выполнит `prepare`, поэтому пакет сам соберет `dist`.

## Browser / React / Chrome Extension

Для браузерного окружения используй browser entrypoint:

```ts
import { answerQuestion } from "med-pdf-nmo/browser";

const result = await answerQuestion(new Uint8Array(pdfData.slice(0)), {
  question,
  variants,
  type: isSingle ? "single" : "multi",
});
```

Браузерная версия использует современную сборку PDF.js. В расширении добавьте `pdfjs-dist/build/pdf.worker.mjs` той же версии (5.7.284) в пакет и перед чтением PDF укажите локальный URL файла в `globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc`. В Node.js по-прежнему используется сборка legacy.

Для старых браузеров используйте отдельный модуль `med-pdf-nmo/browser-legacy` с `pdfjs-dist/legacy/build/pdf.worker.mjs`.

## Подключение через script tag

Для прямого подключения в браузере:

```html
<script src="./dist/med-pdf-nmo.browser.js"></script>
```

Глобальный объект:

```html
<input id="pdf" type="file" accept="application/pdf" />

<script>
  document.querySelector("#pdf").addEventListener("change", async (event) => {
    const file = event.target.files[0];

    const result = await MedPdfNmo.answerQuestion(file, {
      question: "Текст вопроса",
      variants: ["Ответ A", "Ответ B", "Ответ C"],
      type: "single"
    });

    console.log(result.selectedIds, result.selected, result.confidence);
  });
</script>
```

Для публичного GitHub-репозитория можно использовать CDN:

```html
<script src="https://cdn.jsdelivr.net/gh/lKolabrodl/med-pdf-nmo@main/dist/med-pdf-nmo.browser.js"></script>
```

## Node.js

```js
import fs from "node:fs/promises";
import { answerQuestion } from "med-pdf-nmo";

const pdfBuffer = await fs.readFile("./doc.pdf");

const result = await answerQuestion(pdfBuffer, {
  question: "Какой препарат показан пациенту?",
  variants: ["Ответ A", "Ответ B", "Ответ C", "Ответ D"],
  type: "single"
});

console.log(result.selectedIds);
console.log(result.selected);
console.log(result.confidence);
console.log(result.evidence);
console.log(result.source);
```

В Node.js PDF можно передавать как `Buffer`, `Uint8Array`, `ArrayBuffer` или URL-строку.

## API

### `answerQuestion(pdf, options)`

```ts
const result = await answerQuestion(pdf, {
  question: "Текст вопроса",
  variants: ["Ответ A", "Ответ B", "Ответ C"],
  type: "single"
});
```

`pdf` может быть:

- `File`
- `Blob`
- `Buffer`
- `ArrayBuffer`
- `Uint8Array`
- URL-строка
- объект с методом `arrayBuffer()`

`options`:

- `question`: текст вопроса.
- `variants`: варианты ответа.
- `answers`: алиас для `variants`.
- `type`: `"single"` или `"multi"`.
- `mode`: алиас для `type`.
- `cacheKey`: необязательный ключ кеша для текста PDF.
- `pdfjsLib`: необязательная явная передача PDF.js модуля.
- `pdfVerbosity`: необязательный уровень логирования PDF.js. По умолчанию показываются только ошибки PDF.js, поэтому нефатальные font warnings вроде `TT: undefined function` подавляются.
- `includeSources`: добавлять крупные фрагменты источника для интерфейса; по умолчанию `true`.
- `sourcePassageMaxChars`: максимальная длина одного фрагмента; по умолчанию `1400` символов.
- `sourcePassagesPerAnswer`: число фрагментов на вариант от `1` до `3`; по умолчанию `1`.

Варианты можно передавать строками:

```js
variants: ["Ответ A", "Ответ B", "Ответ C"]
```

Или объектами со стабильными ID:

```js
variants: [
  { id: "A", text: "Ответ A" },
  { id: "B", text: "Ответ B" },
  { id: "C", text: "Ответ C" }
]
```

### Результат

```js
const result = {
  selected: ["Ответ B"],
  selectedIds: ["B"],
  mode: "single",
  confidence: 0.73,
  scores: [
    { id: "A", variant: "Ответ A", score: 0.12, raw: 0.41 },
    { id: "B", variant: "Ответ B", score: 0.73, raw: 1.92 }
  ],
  evidence: [],
  source: {
    page: 12,
    text: "Законченное предложение или ближайший абзац из исходного PDF."
  },
  sources: {
    question: null,
    answers: [],
    pages: [
      {
        page: 12,
        text: "Полный извлечённый текст страницы 12 с сохранёнными переносами строк."
      }
    ]
  },
  meta: {},
  raw: {}
};
```

Главные поля:

- `selected`: выбранные тексты ответов.
- `selectedIds`: ID выбранных ответов.
- `confidence`: относительная уверенность.
- `scores`: score по всем вариантам.
- `evidence`: найденные фрагменты PDF.
- `source`: один основной источник `{ page, text }`, связанный с выбранным ответом, либо `null`.
- `sources`: подробный контекст вопроса, вариантов ответа и полный текст упомянутых страниц.
- `raw`: низкоуровневый результат predictor.

`source.text` по возможности начинается и заканчивается на границе предложения. Если граница абзаца находится рядом, фрагмент расширяется до начала или конца абзаца. Поле строится после выбора ответа и не участвует в скоринге. При `includeSources: false` оно равно `null`.

`sources.pages` содержит полный извлечённый текст каждой страницы, на которую ссылаются `sources.question` или `sources.answers[].excerpts`. Одна страница добавляется только один раз, страницы сортируются по номеру, физические переносы строк сохраняются. При `includeSources: false` массив пуст.

## Multi-answer вопросы

```js
const result = await answerQuestion(pdfBuffer, {
  question: "Какие утверждения верны?",
  variants: [
    { id: "A", text: "Утверждение A" },
    { id: "B", text: "Утверждение B" },
    { id: "C", text: "Утверждение C" },
    { id: "D", text: "Утверждение D" }
  ],
  type: "multi"
});
```

В `selectedIds` будет массив выбранных ID.

В режиме `multi` алгоритм выбирает как минимум два разных ответа, если
они есть. При 3–10 разных вариантах он сравнивает целые наборы по тексту
вопроса, формулировкам ответов и их общему контексту в PDF. Поэтому
выбор может отличаться от простого списка вариантов с самыми высокими
баллами. При поиске алгоритму недоступны правильные ответы и их число.

Если у выбранного набора относительная поддержка ниже 0,25, поле
`result.meta.multiReview.suggested` подсказывает, что ответ стоит проверить.
Поддержка показывает вес набора среди остальных комбинаций. По ней нельзя
судить о вероятности правильного ответа. Поле может отсутствовать, если
данных недостаточно. Для сравнения с прежним алгоритмом можно вызвать
`predict(input, {multiContextRanker: false})`.

## Низкоуровневые exports

```js
import {
  PredictorEngine,
  predict,
  answerQuestion,
  createPredictorEngine,
  setPdfJsLib,
  clearPredictorCache
} from "med-pdf-nmo";
```

- `answerQuestion`: удобный высокоуровневый API.
- `predict`: низкоуровневый predictor API.
- `createPredictorEngine`: создание независимого predictor с собственным PDF-кешем.
- `PredictorEngine`: управляющий класс predictor; обычно создается через `createPredictorEngine`.
- `setPdfJsLib`: ручная настройка PDF.js.
- `clearPredictorCache`: очистка runtime-кеша predictor.

```js
const engine = createPredictorEngine();
const result = await engine.predict(input);
engine.clearCache();
```

## CLI

После установки пакет добавляет команду:

```bash
med-pdf-nmo --help
```

Пример:

```bash
med-pdf-nmo --pdf doc.pdf --question "Текст вопроса" --mode single --answer A="Ответ A" --answer B="Ответ B"
```

Локально в репозитории:

```bash
npm run predict -- --pdf doc.pdf --question "Текст вопроса" --mode single --answer A="Ответ A" --answer B="Ответ B"
```

## Сборка

```bash
npm install
npm run build
```

Сборка создает:

- `dist/index.js`: основной ESM entrypoint.
- `dist/index.d.ts`: TypeScript-типы.
- `dist/med-pdf-nmo.browser.js`: браузерный global bundle `MedPdfNmo`.
- `dist/med-pdf-nmo.browser.mjs`: браузерный ESM bundle с PDF.js внутри.
- `dist/browser-shims/*`: browser alias targets для Node built-ins.
- `dist/cli.js`: CLI entrypoint.

## Проверки разработки

```bash
npm run dataset:validate
npm test
npm run typecheck
npm run build
npm pack --dry-run
npm run eval:train
npm run eval
npm run eval:holdout
```

`npm run dataset:validate` проверяет fingerprint замороженного корпуса, дубли PDF/групп, изоляцию split, целостность разметки и нижнюю границу multi. Eval-команды относятся только к разработке: они читают локальные PDF и answer key, чтобы посчитать accuracy. `npm run eval:holdout` возвращает non-zero exit code при exact accuracy ниже `0.80`.

Runtime API пакета во время inference не читает eval-файлы, split-файлы, правильные ответы или тестовые fixtures.

## Ограничения

- Пакет не является медицинским советником и не заменяет эксперта.
- Качество зависит от того, насколько хорошо PDF.js извлек текст из конкретного PDF.
- Сканированные PDF без текстового слоя могут потребовать OCR до передачи в пакет.
- Алгоритм выбирает вероятные ответы по PDF evidence, но не гарантирует абсолютную правильность.
- Runtime inference не использует LLM и не обращается к внешним интеллектуальным сервисам.

## Расширенные фрагменты источника

Короткий `evidence` остаётся техническим следом scoring. Для отображения пользователю результат дополнительно содержит отдельный ключ `sources`, который не влияет на выбор ответа:

```js
const sources = {
  question: {
    page: 12,
    text: "Расширенный абзац из исходного PDF...",
    lineStart: 18,
    lineEnd: 23,
    blockKind: "recommendation",
    stance: "context",
    highlights: [{ start: 34, end: 59, role: "question" }],
    origin: "search_fallback",
    localizationMatch: "normalized",
    contentMatch: "partial",
    evidenceKinds: ["question_search"],
    score: 12.48,
    truncated: false
  },
  answers: [
    {
      id: "B",
      variant: "Ответ B",
      selected: true,
      excerpts: [
        {
          page: 12,
          text: "Полный пункт рекомендации с соседним контекстом...",
          lineStart: 20,
          lineEnd: 23,
          blockKind: "recommendation",
          stance: "support",
          highlights: [{ start: 110, end: 148, role: "answer" }],
          origin: "scoring_evidence",
          localizationMatch: "exact",
          contentMatch: "exact",
          evidenceKinds: ["recommendation_item_segment"],
          score: 14.2,
          truncated: false
        }
      ]
    }
  ]
};
```

Индексы строк отсчитываются с нуля внутри извлечённой страницы. Диапазоны `highlights` относятся прямо к возвращённому `text`, поэтому интерфейс может подсветить совпавшие слова без повторной нормализации. При `truncated: true` поля `lineStart`/`lineEnd` указывают на родительский блок для навигации, а offsets подсветки остаются точными для показанного текста. `stance: "context"` означает широкий поисковый контекст, `contradiction` — противоречащий фрагмент, а `mixed` — конфликтующие сигналы.

## Лицензия

MIT. Подробнее см. [LICENSE](./LICENSE).
