# Receipt reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quick add reads a folder of receipt photos one at a time, prefilling card ending, date and outflow with ⚠ on unsure fields.

**Architecture:** Pure rules in `src/lib/domain/` (text to fields, paper crop, photo queue, date from bank rows); a browser layer in `src/lib/receipts/` (decode, canvas, Tesseract) loaded by dynamic import; Tesseract's worker, core and data plus the HEIC decoder served from Magpie's own build.

**Tech Stack:** Svelte 5, TypeScript, Vite 6, vite-plugin-pwa, tesseract.js 7 with `@tesseract.js-data/eng` (`4.0.0_best_int`), libheif-js 1.23.7 (`libheif-wasm/libheif-bundle.mjs`), Vitest, Playwright 1.62 (chromium).

**Spec:** `docs/superpowers/specs/2026-12-13-receipt-reader-design.md`

## Global Constraints

- No new network destination: nothing loads from cdn.jsdelivr.net or anywhere but Magpie's own origin.
- Photos are never stored or synced; finished photos are remembered as `name|size|lastModified` in the `device` table only.
- Nothing personal in the repo: synthetic merchants, cards (e.g. 4321) and amounts in every test.
- No em dashes in user-facing copy.
- Gates before every commit, by exit code: `npm run check`, `npx vitest run`, `npx playwright test`.
- Dexie only through `repo.ts`; screens call the store.

## Review Focus

1. A folder with non-image files and subfolders: only `.heic/.heif/.jpg/.jpeg/.png` (any case) are queued.
2. A photo that fails to decode or read: it shows with empty fields and a "Could not read this photo" note; the queue goes on.
3. Leaving quick add mid-queue: the Tesseract worker is ended and object URLs revoked.
4. A read card ending that is stored on a closed account: not sure (cardAccount ignores closed accounts).
5. Typing in a ⚠ field clears that field's ⚠ only.

---

### Task 1: Text rules (`receiptText.ts`)

**Files:** Create `src/lib/domain/receiptText.ts`, `src/lib/domain/receiptText.test.ts`.

**Interfaces — Produces:**
```ts
export interface OcrLine { text: string; confidence: number }
export interface Field<T> { value: T | null; sure: boolean; why: string; alternatives: T[] }
export interface ReceiptRead { card: Field<string>; date: Field<IsoDate>; amount: Field<Cents>; twoTotals: boolean }
export function readReceipt(lines: OcrLine[], cards: string[], today: IsoDate): ReceiptRead
export function mergeReads(reads: ReceiptRead[]): ReceiptRead
```
`why` is user-facing copy: "one of your cards", "not one of your cards", "close to your card 4321", "two cards printed", "no card number found", "could be 7 Nov 2026 or 11 Jul 2026", "two dates printed", "a date on it was misread", "no date found", "seen once", "totals disagree", "two subtotals", "no total found", "the two readings disagree", "read".

Port `private/receipts/read-receipt.ts` rule for rule (the spec's "Field rules"); `alternatives` always an array.

- [ ] Step 1: tests, each with synthetic lines: masked card `CARD: ************4321` sure with cards `['4321']`; `MERCHANT # xxxxxx5990` ignored; `xxxx4322` with cards `['4321']` gives 4321 unsure "close to your card 4321"; brand form `VISA 4321`; spaced mask `Account #: KKK KAKHAKKA KOT 21` with cards `['0121']`... (use `KKKKKKKKKK0T21` style reading to 0121); date `2026/08/05` sure; `08/04/2026` gives two dates unsure; `Return By: 10/03/2026` ignored; `8/17/2026 - 8/26/2026` ignored; `lug 06,2026` gives 2026-08-06 unsure; `Sept. 10 2028` beside `26/09/10` gives 2026-09-10 unsure "a date on it was misread"; amount from `AMOUNT: $42.10` + `TOTAL $42.10` sure; `Amount $398` alone gives null; tip lines `MASTERCARD $22.36`, `TIP $1.50`, `TOTAL $20.86` give 2236 sure; `SUBTOTAL` twice sets twoTotals and amount unsure; `**START OF PRE-SCANNED ITEMS**` sets twoTotals; `mergeReads` agreeing keeps sure, disagreeing gives "the two readings disagree" with the other value in alternatives.
- [ ] Step 2: `npx vitest run src/lib/domain/receiptText.test.ts` fails (module missing).
- [ ] Step 3: implement.
- [ ] Step 4: passes; then `private/receipts/score-receipts.ts` switched to import from `src/lib/domain/receiptText` and run on the cached OCR: card 9/13, date 11/13, amount 13/13 right, 0 wrong-and-sure.
- [ ] Step 5: commit.

### Task 2: Paper crop (`receiptPaper.ts`)

**Files:** Create `src/lib/domain/receiptPaper.ts`, `.test.ts`.

**Interfaces — Produces:**
```ts
export interface Pixels { width: number; height: number; data: Uint8ClampedArray } // RGBA
export interface Box { x: number; y: number; width: number; height: number }
export function paperBox(img: Pixels): Box
export function greyStretch(img: Pixels, box: Box): Pixels // RGBA grey, 1st..99th percentile stretched
```
Algorithm as `private/receipts/crop-paper.ps1`: cells of `max(1, floor(max(w,h)/600))` px; paper = max channel > 110 and saturation < 0.22; 4 dilation passes; longest run of columns with paper count ≥ half the busiest; rows with paper across a third of the run; pad half the run width each side, 2 cells top, 3 bottom; whole image when no paper.

- [ ] Step 1: tests on synthetic images: a white 40x200 strip on a brown (160,110,60) 200x300 image gives a box containing the strip and narrower than the image; an all-brown image gives the whole image; `greyStretch` of pixels 50..200 maps the darkest to 0 and lightest to 255.
- [ ] Step 2: fails. Step 3: implement. Step 4: passes. Step 5: commit.

### Task 3: Photo queue and finished photos

**Files:** Create `src/lib/domain/receiptQueue.ts`, `.test.ts`; modify `src/lib/state/app.svelte.ts`, `src/lib/state/app.test.ts`.

**Interfaces — Produces:**
```ts
export interface PhotoFile { name: string; size: number; lastModified: number }
export function photoKey(f: PhotoFile): string // `${name}|${size}|${lastModified}`
export function photoQueue<F extends PhotoFile>(files: F[], done: ReadonlySet<string>): F[]
// app store
async receiptPhotosDone(): Promise<Set<string>>   // device key 'receiptPhotosDone'
async markReceiptPhotoDone(key: string): Promise<void>
```
`photoQueue`: image extensions only (case-insensitive), not in `done`, sorted by name with numeric collation (`localeCompare(b, undefined, { numeric: true })`).

- [ ] Step 1: tests: `.txt` and `.mov` dropped; `IMG_10.HEIC` after `IMG_9.jpg`; a done key dropped; store round trip marks and reads back, and a second mark keeps both.
- [ ] Step 2: fails. Step 3: implement. Step 4: passes. Step 5: commit.

### Task 4: Date backed by a bank row

**Files:** Modify `src/lib/domain/receipts.ts`, `receipts.test.ts`.

**Interfaces — Produces:**
```ts
export function dateFromRows(dates: IsoDate[], amount: Cents, account: Account, transactions: Transaction[]): { date: IsoDate; row: Transaction } | null
```
For each candidate date, rows of `account` within `NEARBY_DAYS` whose amount equals `-amount` (outflow). Returns the candidate when exactly one candidate has such rows and that candidate has exactly one; otherwise null. Ruling: the design said "the row's date is offered"; the candidate read date is offered instead, because an imported row carries the posting date, which runs days after the purchase.

- [ ] Step 1: tests: candidates 2026-11-07 / 2026-07-11, one -17755 row on 2026-11-09 picks 2026-11-07; rows near both gives null; two fitting rows near one gives null; a row in another account is ignored.
- [ ] Step 2: fails. Step 3: implement. Step 4: passes. Step 5: commit.

### Task 5: Browser reader and self-hosted assets

> Ruling during the build: the project has no Node type definitions, so the asset list and Vite
> plugin below became `scripts/copy-ocr-assets.mjs`, run as `predev`/`prebuild` into the ignored
> `public/ocr/`. A missing file fails the build there instead of in a unit test.

**Files:** Create `src/lib/receipts/ocrAssets.ts` (+ `.test.ts`), `src/lib/receipts/readPhoto.ts`; modify `vite.config.ts`.

**Interfaces — Produces:**
```ts
// ocrAssets.ts (node-safe, used by vite.config.ts and the test)
export const OCR_ASSETS: { from: string; to: string }[] // from: path under node_modules, to: path under ocr/
// readPhoto.ts
export interface PhotoRead { read: ReceiptRead | null; previewUrl: string; error?: string }
export function createPhotoReader(cards: () => string[], today: () => IsoDate): { read(file: File): Promise<PhotoRead>; dispose(): Promise<void> }
```
- `OCR_ASSETS`: `tesseract.js/dist/worker.min.js`; `tesseract.js-core/tesseract-core-{relaxedsimd-lstm,simd-lstm,lstm}.wasm.js`; `@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz`.
- `vite.config.ts`: an inline plugin serving `/magpie/ocr/*` from node_modules in dev (`configureServer` middleware) and emitting each as an asset in `generateBundle`; workbox `globIgnores: ['ocr/**', '**/libheif-bundle-*.js']`.
- `readPhoto`: HEIC/HEIF by extension through `import('libheif-js/libheif-wasm/libheif-bundle.mjs')`, others through `createImageBitmap`; scale to ≤3000 px long side on a canvas; preview URL from `canvas.toBlob('image/jpeg', 0.85)`; `paperBox` on a ≤600 px copy, scaled up; recognise the scaled canvas and the `greyStretch` crop with `createWorker('eng', 1, { workerPath, corePath, langPath, gzip: true })` (paths under `import.meta.env.BASE_URL + 'ocr/'`), `blocks: true`, lines from blocks→paragraphs→lines; under 60 confidence also `rotateRadians: Math.PI`, keep the higher; `mergeReads`. Errors are caught into `error` with `read: null`. One worker per reader; `dispose` terminates it.

- [ ] Step 1: test: every `OCR_ASSETS.from` exists under `node_modules` (catches a package upgrade renaming a file).
- [ ] Step 2: fails. Step 3: implement plugin, assets list and reader. Step 4: test passes; `npm run build` lists `dist/ocr/*` and no workbox precache entry over 2 MiB.
- [ ] Step 5: commit.

### Task 6: Quick add works through a folder

**Files:** Create `src/lib/ui/ReceiptPhoto.svelte`, `e2e/receipt-reader.spec.ts`; modify `src/lib/ui/QuickAddView.svelte`, `src/lib/ui/TransactionEditor.svelte`.

**Interfaces — Consumes:** Tasks 1, 3, 4, 5. **Produces:** `TransactionEditor` prop `warn?: { card?: string; date?: string; outflow?: string }` (a ⚠ with the reason as its title, `data-testid="ed-warn-<field>"`, removed when that field is typed in) and `dateHint?: { date: IsoDate; label: string }` (a button `ed-date-hint` that sets the date).

- Quick add: `Read receipts` label over `<input type="file" webkitdirectory multiple data-testid="qa-folder">`; strip `qa-queue` "Receipt 3 of 17 · IMG_0447.HEIC" with Skip (`qa-photo-skip`) and Not an expense (`qa-photo-none`); `qa-reading` while a photo is read; `qa-two-totals` banner; `qa-photo-error` note. Save, Merge and Already entered mark the photo done and advance; the next photo is read while this one is shown. The editor's draft: `accountId` from `cardAccount` when the card is read, `date`, `outflow`; card from the read.
- `ReceiptPhoto.svelte`: the preview in a fixed-height pane beside the editor; zoom in/out/fit buttons and wheel, drag to pan, rotate 90°.
- Layout: with a queue, `.quick` widens and the editor and photo sit side by side.

- [ ] Step 1: e2e (seed data, add card 4321 to an on-budget account): render two receipts with `page.setContent` (synthetic merchant, `CARD: ************4321`, `2026/11/05`, `AMOUNT: $42.10`, `TOTAL $42.10`; the second for 9999 and $12.34) and `locator.screenshot` them into `testInfo.outputPath('receipts')` as `IMG_0001.png`, `IMG_0002.png`; route `**/cdn.jsdelivr.net/**` to a handler that records and aborts. Pick the folder; expect card 4321, the account, date 2026-11-05, outflow 42.10, no `ed-warn-*`; save; second shows `ed-warn-card`; Skip; queue ends. Reload, pick again: only `IMG_0002.png` queued. jsdelivr never requested.
- [ ] Step 2: `npm run build; npx playwright test e2e/receipt-reader.spec.ts` fails.
- [ ] Step 3: implement editor props, viewer, queue.
- [ ] Step 4: passes; full gates; check in the browser pane on a real photo converted to JPEG.
- [ ] Step 5: commit.

### Task 7: Docs, push, verify

- [ ] HANDOFF (feature, the Firefox check for Ben), CLAUDE.md product rule (receipt photos read in the browser, never stored), design doc measurements stay.
- [ ] Gates from the top; push `HEAD:main`; CI by full SHA; live bundle contains "Read receipts"; `git -C D:\Development\magpie pull --ff-only`.
