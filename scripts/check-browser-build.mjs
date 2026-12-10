import {readFileSync} from "node:fs";

// Check both outputs: the dynamic Node fallback in pdf.ts must also resolve
// to the modern PDF.js module when bundling for browsers.
for (const file of ["dist/med-pdf-nmo.browser.js", "dist/med-pdf-nmo.browser.mjs"]) {
  const bundle = readFileSync(file, "utf8");
  const legacy = bundle.match(/pdfjs-dist\/legacy\/build|IE_PROTO|ActiveXObject|document\.F=Object/);
  if (legacy) throw new Error(`${file} includes a legacy PDF.js fallback: ${legacy[0]}`);
}
