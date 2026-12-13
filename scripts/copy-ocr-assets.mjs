// Copies the files Tesseract.js loads at run time from node_modules into public/ocr/, so the
// receipt reader serves them from Magpie's own site. Left to its defaults Tesseract fetches them
// from a CDN, which would add a network destination. Runs before `npm run dev` and `npm run build`;
// a missing file (a package upgrade that renamed one) stops the build here.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'ocr');

// The worker loads one core, picked by what the browser's WebAssembly supports; the reader runs
// the LSTM engine only, so only the LSTM builds are needed. The English data is the
// integer-quantised "best" model (3 MB against the default's 11 MB); the receipt rules were tuned
// on its output.
const ASSETS = [
  'tesseract.js/dist/worker.min.js',
  'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-lstm.wasm.js',
  '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
];

mkdirSync(out, { recursive: true });
for (const from of ASSETS) copyFileSync(join(root, 'node_modules', from), join(out, from.split('/').pop()));
console.log(`copied ${ASSETS.length} OCR files to public/ocr/`);
