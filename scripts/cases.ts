import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import {DATASET_ALIASES, DATASET_GROUPS, FROZEN_SPLIT_GROUPS} from "./dataset-manifest.js";

type CaseInput = {question: string; variants: string[]; expected: string[]; type: "single" | "multi"};
type DatasetCase = Omit<CaseInput, "type"> & {
  id: string;
  pdfGroup: string;
  pdfPath: string;
  caseFile: string;
  mode: CaseInput["type"];
  answers: {id: string; text: string}[];
  expectedIds: string[];
};

export async function loadDataset(rootDir = process.cwd()) {
  const testDir = path.join(rootDir, "__test__");
  const entries = await fs.readdir(testDir, { withFileTypes: true });
  const discoveredGroups = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en"));

  const aliases: Record<string, string> = {};
  for (const [alias, canonical] of Object.entries(DATASET_ALIASES)) {
    if (!discoveredGroups.includes(alias)) continue;
    const aliasDir = path.join(testDir, alias);
    const canonicalDir = path.join(testDir, canonical);
    const [aliasPdf, canonicalPdf, aliasCases, canonicalCases] = await Promise.all([
      fs.readFile(path.join(aliasDir, "doc.pdf")),
      fs.readFile(path.join(canonicalDir, "doc.pdf")),
      fs.readFile(path.join(aliasDir, "cases.test.ts"), "utf8"),
      fs.readFile(path.join(canonicalDir, "cases.test.ts"), "utf8"),
    ]);
    if (!aliasPdf.equals(canonicalPdf) ||
        JSON.stringify(parseCasesSource(aliasCases)) !== JSON.stringify(parseCasesSource(canonicalCases))) {
      throw new Error(`Dataset alias ${alias} differs from ${canonical}; reconcile it before evaluation.`);
    }
    aliases[alias] = canonical;
  }
  const groups = discoveredGroups.filter((group) => !aliases[group]);
  return {groups, cases: await readGroupCases(testDir, groups), aliases};
}

/** An offline fit may read only train case files. Development replay also needs dev. */
export async function loadStudyCases({trainOnly = true, rootDir = process.cwd()} = {}) {
  const train = new Set<string>(FROZEN_SPLIT_GROUPS.train);
  const dev = new Set<string>(trainOnly ? [] : FROZEN_SPLIT_GROUPS.dev);
  const excluded = [...FROZEN_SPLIT_GROUPS.holdout, ...FROZEN_SPLIT_GROUPS.external];
  if (FROZEN_SPLIT_GROUPS.dev.some(group => train.has(group)) || excluded.some(group => train.has(group) || dev.has(group))) {
    throw new Error("Overlapping study and evaluation groups");
  }
  const cases = await readGroupCases(path.join(rootDir, "__test__"), [...train, ...dev]);
  return {train, dev, cases};
}

async function readGroupCases(testDir: string, groups: string[]) {
  const cases: DatasetCase[] = [];
  for (const group of groups) {
    const groupDir = path.join(testDir, group);
    const filePath = path.join(groupDir, "cases.test.ts");
    const pdfPath = path.join(groupDir, "doc.pdf");
    const source = await fs.readFile(filePath, "utf8");
    const parsed = parseCasesSource(source, filePath);
    parsed.forEach((item, index) => {
      cases.push({
        id: `${group}#${index + 1}`,
        pdfGroup: group,
        pdfPath,
        caseFile: filePath,
        question: item.question,
        answers: item.variants.map((text, answerIndex) => ({
          id: String.fromCharCode(65 + answerIndex),
          text,
        })),
        variants: item.variants,
        mode: item.type === "multi" ? "multi" : "single",
        expected: item.expected,
        expectedIds: item.expected
          .map((text) => item.variants.findIndex((variant) => variant === text))
          .filter((indexValue) => indexValue >= 0)
          .map((indexValue) => String.fromCharCode(65 + indexValue)),
      });
    });
  }
  return cases;
}

export function parseCasesSource(source: string, fileName = "cases.test.ts") {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cases: CaseInput[] = [];

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "runCase" && node.arguments.length === 1) {
      cases.push(evaluateExpression(node.arguments[0], file) as CaseInput);
    }
    ts.forEachChild(node, visit);
  }

  visit(file);
  return cases;
}

function evaluateExpression(node: ts.Expression, file: ts.SourceFile): unknown {
  if (ts.isObjectLiteralExpression(node)) {
    const value: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = property.name.getText(file).replace(/^['"]|['"]$/g, "");
      value[key] = evaluateExpression(property.initializer, file);
    }
    return value;
  }

  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((element) => evaluateExpression(element, file));
  }

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }

  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isNumericLiteral(node)) return Number(node.text);

  throw new Error(`Unsupported literal in ${file.fileName}: ${node.getText(file).slice(0, 120)}`);
}

export function groupSplit(groups: readonly string[], {seed = 20260509, holdoutRatio = 0.2, devRatio = 0.2, frozen = true} = {}) {
  if (frozen) {
    const actual = [...groups].sort((a, b) => a.localeCompare(b, "en"));
    const missing = DATASET_GROUPS.filter((group) => !actual.includes(group));
    const known = new Set<string>(DATASET_GROUPS);
    const unexpected = actual.filter((group) => !known.has(group));
    if (missing.length || unexpected.length) {
      throw new Error(
        `Dataset groups differ from the frozen split manifest. Missing: ${missing.join(", ") || "none"}; ` +
          `unexpected: ${unexpected.join(", ") || "none"}. Run npm run dataset:validate before updating the manifest intentionally.`,
      );
    }
    return {
      train: new Set<string>(FROZEN_SPLIT_GROUPS.train),
      dev: new Set<string>(FROZEN_SPLIT_GROUPS.dev),
      holdout: new Set<string>(FROZEN_SPLIT_GROUPS.holdout),
      external: new Set<string>(FROZEN_SPLIT_GROUPS.external),
      orderedGroups: [
        ...FROZEN_SPLIT_GROUPS.external,
        ...FROZEN_SPLIT_GROUPS.holdout,
        ...FROZEN_SPLIT_GROUPS.dev,
        ...FROZEN_SPLIT_GROUPS.train,
      ],
    };
  }

  const shuffled = [...groups].sort((a, b) => seededScore(a, seed) - seededScore(b, seed));
  const holdoutCount = Math.max(1, Math.round(shuffled.length * holdoutRatio));
  const devCount = Math.max(1, Math.round(shuffled.length * devRatio));
  const holdout = new Set(shuffled.slice(0, holdoutCount));
  const dev = new Set(shuffled.slice(holdoutCount, holdoutCount + devCount));
  const train = new Set(shuffled.slice(holdoutCount + devCount));
  return {train, dev, holdout, external: new Set<string>(), orderedGroups: shuffled};
}

function seededScore(value: string, seed: number) {
  let hash = seed >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  hash ^= hash << 13;
  hash ^= hash >>> 17;
  hash ^= hash << 5;
  return hash >>> 0;
}
