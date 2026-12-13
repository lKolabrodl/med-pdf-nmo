import {describe, expect, it} from "vitest";
import {BM25Index} from "./bm25.js";
import {tokenize} from "./normalize.js";

describe("BM25Index", () => {
  it("counts occurrences per chunk, but counts each chunk only once for IDF", () => {
    const docs = [{tokens: ["a", "a", "b"]}, {tokens: ["b"]}, {}];
    const index = new BM25Index(docs, {k1: 1, b: 0.5});
    const idf = Math.log(1 + 2.5 / 1.5);
    const term = idf * (4 / (2 + 0.5 + 0.5 * (3 / (4 / 3))));
    expect(index.idf("a")).toBe(idf);
    expect(index.idf("b")).toBe(Math.log(1 + 1.5 / 2.5));
    expect(index.search(["a", "absent", "a"])).toEqual([{chunk: docs[0], score: term + term}]);
    expect(index.scoreTokens(["a"], 0)).toBe(term);
    expect(index.scoreTokens(["a"], 9)).toBe(0);
  });

  it("breaks ties in document order even when the last chunk matches the first query term", () => {
    const docs = [{tokens: ["a"]}, {tokens: ["b"]}];
    const index = new BM25Index(docs);
    expect(index.search(["b", "a"], {limit: 1})[0].chunk).toBe(docs[0]);
    expect(index.search(["a"], {limit: 0})).toEqual([]);
  });

  it("matches exhaustive scoring for raw and tokenized queries without accumulating stale scores", () => {
    const docs = ["раздел первый", "новый раздел", "раздел раздел первый", "второй"].map(text => ({tokens: tokenize(text)}));
    const index = new BM25Index(docs);
    for (const query of ["первый раздел первый", "новый", "второй", "", "раздел первый"]) {
      const tokens = tokenize(query);
      const ranked = docs.map((chunk, i) => ({chunk, score: index.scoreTokens(tokens, i)}))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);
      expect(index.search(query)).toEqual(ranked);
      expect(index.search(tokens)).toEqual(ranked);
    }
  });

  it("handles empty indexes and tokenless chunks", () => {
    expect(new BM25Index([]).search(["a"])).toEqual([]);
    expect(new BM25Index([{}, {tokens: []}]).search(["a"])).toEqual([]);
  });
});
