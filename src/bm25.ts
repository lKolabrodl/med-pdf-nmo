import {tokenize} from "./normalize.js";

/**
 * Документ, сохраненный в поисковом BM25-индексе.
 *
 * Чанки predictor добавляют дополнительные метаданные: страницу, тип, текст и id.
 */
export type BM25Document = {
  tokens?: string[];
  [key: string]: unknown;
};

/** Одно ранжированное совпадение BM25. */
export type BM25SearchResult<TDocument extends BM25Document = BM25Document> = {
  chunk: TDocument;
  score: number;
};

/**
 * Небольшая реализация BM25 для локального поиска по чанкам PDF.
 */
export class BM25Index<TDocument extends BM25Document = BM25Document> {
  public readonly documents: TDocument[];
  public k1: number;
  public b: number;
  public readonly lengths: number[] = [];
  public readonly avgdl: number;
  // Токен → индекс чанка → число вхождений в чанк.
  private readonly postings = new Map<string, Map<number, number>>();

  /**
   * Создает индекс для уже токенизированных документов.
   *
   * @param documents Документы с необязательными массивами `tokens`.
   * @param options Параметры настройки BM25.
   */
  public constructor(documents: TDocument[], {k1 = 1.35, b = 0.72} = {}) {
    this.documents = documents;
    this.k1 = k1;
    this.b = b;
    let totalLength = 0;
    for (const [docIndex, document] of documents.entries()) {
      const tokens = document.tokens ?? [];
      this.lengths.push(tokens.length);
      totalLength += tokens.length;
      for (const token of tokens) {
        let hits = this.postings.get(token);
        if (!hits) {
          hits = new Map();
          this.postings.set(token, hits);
        }
        hits.set(docIndex, (hits.get(docIndex) ?? 0) + 1);
      }
    }
    this.avgdl = documents.length ? totalLength / documents.length : 0;
  }

  /**
   * Считает inverse document frequency для одного нормализованного токена.
   */
  public idf(token: string): number {
    const n = this.documents.length;
    const df = this.postings.get(token)?.size ?? 0;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  /**
   * Считает score токенизированного запроса для одного документа в индексе.
   */
  public scoreTokens(queryTokens: string[], docIndex: number): number {
    let score = 0;
    for (const token of queryTokens) {
      const tf = this.postings.get(token)?.get(docIndex);
      if (tf) score += this._termScore(docIndex, tf, this.idf(token));
    }
    return score;
  }

  private _termScore(docIndex: number, tf: number, idf: number): number {
    const dl = this.lengths[docIndex];
    const denom = tf + this.k1 * (1 - this.b + this.b * (dl / this.avgdl));
    return idf * ((tf * (this.k1 + 1)) / denom);
  }

  /**
   * Ищет по индексу сырой текст или заранее токенизированный запрос.
   *
   * @returns Лучшие совпадающие чанки с положительным BM25 score.
   */
  public search(query: string | string[], {limit = 10} = {}): BM25SearchResult<TDocument>[] {
    const queryTokens = Array.isArray(query) ? query : tokenize(query);
    if (!queryTokens.length) return [];
    const totals = new Float64Array(this.documents.length);
    // Сохраняем повторы и порядок сложения, включая округление отдельных слагаемых.
    for (const token of queryTokens) {
      const hits = this.postings.get(token);
      if (!hits) continue;
      const idf = this.idf(token);
      for (const [docIndex, tf] of hits) {
        totals[docIndex] += this._termScore(docIndex, tf, idf);
      }
    }

    // Стабильная сортировка оставит равные оценки в исходном порядке чанков.
    const scores: BM25SearchResult<TDocument>[] = [];
    for (let i = 0; i < totals.length; i += 1) {
      if (totals[i] > 0) scores.push({chunk: this.documents[i], score: totals[i]});
    }
    scores.sort((a, b) => b.score - a.score);
    return scores.slice(0, limit);
  }
}
