import {mkdir, readFile, writeFile} from "node:fs/promises";
import {getDocument, OPS, Util} from "pdfjs-dist/legacy/build/pdf.mjs";
import {extractPdfText, type PdfJsModule} from "../src/pdf.js";
import {DEFAULT_CONFIG} from "../src/predictor/config.js";
import {groupSplit, loadDataset} from "./cases.js";

// PDF.js 5 encodes an optimized path as a sequence of move, line, curve and close commands.
function segments(fn: number[], args: any[][]) {
  const edges: number[][] = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  for (let i = 0; i < fn.length; i++) {
    if (fn[i] === OPS.save) stack.push(matrix);
    if (fn[i] === OPS.restore) matrix = stack.pop() ?? matrix;
    if (fn[i] === OPS.transform) matrix = Util.transform(matrix, args[i]);
    if (fn[i] !== OPS.constructPath) continue;
    const [paint, paths] = args[i];
    if (paint !== OPS.fill && paint !== OPS.eoFill && paint !== OPS.stroke && paint !== OPS.fillStroke) continue;
    for (const path of paths) {
      let x = 0, y = 0;
      for (let k = 0; k < path.length;) {
        const op = path[k++];
        if (op === 4) continue;
        if (op !== 0 && op !== 1) break;
        const u = path[k++], v = path[k++];
        const a = u * matrix[0] + v * matrix[2] + matrix[4];
        const b = u * matrix[1] + v * matrix[3] + matrix[5];
        if (op === 1) {
          if (Math.abs(b - y) < 0.3 && Math.abs(a - x) >= 8) edges.push([0, b, Math.min(x, a), Math.max(x, a)]);
          if (Math.abs(a - x) < 0.3 && Math.abs(b - y) >= 8) edges.push([1, a, Math.min(y, b), Math.max(y, b)]);
        }
        x = a;
        y = b;
      }
    }
  }
  return edges;
}

const {groups, cases} = await loadDataset();
const {train, dev} = groupSplit(groups);
const dir = ".cache/structure-197";
await mkdir(dir, {recursive: true});
for (const group of [...dev, ...train]) {
  const data = new Uint8Array(await readFile(cases.find(c => c.pdfGroup === group).pdfPath));
  const options = {data, verbosity: 0, isEvalSupported: false, useSystemFonts: true};
  const task = getDocument(options);
  const borders: number[][][] = [];
  const pdfjsLib: PdfJsModule = {
    getDocument: () => ({
      promise: task.promise.then(doc => ({
        numPages: doc.numPages,
        async getPage(n: number) {
          const page = await doc.getPage(n);
          const ops = await page.getOperatorList();
          borders.push(segments(ops.fnArray, ops.argsArray));
          return page;
        },
      })) as ReturnType<PdfJsModule["getDocument"]>["promise"],
      destroy: () => task.destroy(),
    }),
  };
  const pdf = await extractPdfText(new Uint8Array([0]), {...DEFAULT_CONFIG, pdfjsLib});
  const result = pdf.pages.map(({page, lineItems, text}, i) => ({page, lineItems, text, edges: borders[i]}));
  await writeFile(dir + "/" + group + ".json", JSON.stringify(result));
  console.log(group, pdf.pageCount, borders.filter(b => b.length >= 6).length);
}
