# Receipt photos (Part B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Photos attached to any transaction are kept as Magpie-made JPEGs, follow their transaction through delete, undo and join, and sync to the user's private data repo under `receipts/`.

**Architecture:** A new synced row table `photos` (schema 3) holds each photo's metadata; its bytes live in a device-only Dexie table and in the data repo at `receipts/<id>.jpg`. Every undoable write goes through `commitEdits`, so one pure rule there makes photos follow a deleted transaction. The sync engine gains a photo phase after its JSON phase: list `receipts/` through the Git Trees API, upload what the repo lacks, delete what was removed. Bytes another device attached download on first view.

**Tech Stack:** Svelte 5, TypeScript, Dexie, Vitest with fake-indexeddb, Playwright; the existing libheif build and canvas for conversion. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-receipts-and-expense-report-design.md` (Part B, and "Schema 3 carries all of it").

## Global Constraints

- No new dependencies; no new network destination (api.github.com only).
- Conversion: long side at most 2400px, JPEG quality 0.85 through a canvas; HEIC through the existing libheif import; orientation applied; pixels only (no metadata survives).
- Photo row: `{ id, transactionId?, kind: 'receipt' | 'signature', width, height, bytes, updatedAt, deleted }`, synced in `active.json`. `bytes` is the JPEG's size in bytes.
- Repo path `receipts/<id>.jpg`; ids are random (`nanoid`), so a file is written once and never rewritten.
- Uploads run after the cycle's JSON push, one at a time.
- `SCHEMA_VERSION` 2 → 3, with every schema-3 field typed now: `photos`, `Line.tax`, `Transaction.reportedOn`, `Category.keepPhotos`, `Settings.report`.
- Quick add's "Keep this photo with the transaction" is off by default; on when the chosen category has `keepPhotos`.
- Nothing personal in the repo: fixtures and e2e images are synthetic. No em dashes in user-facing copy.
- Gates before each commit: `npm run check`, `npx vitest run`, `npm run build` then `CI=1 npx playwright test`; judged by exit codes. Stage files by name.

## Review Focus

1. A transaction deleted while one of its photos is open in the editor or viewer: the viewer must not throw, and undo brings both back (Task 2 test: delete then undo restores the photo row).
2. Sync with photos when the network drops between the JSON push and the uploads: the next cycle uploads them; the sync status is not left at `error` for a conflict on a photo upload (Task 4 tests: conflict on upload leaves status `idle` and the next cycle uploads).
3. A device that has the photo row but not the file (another device has not uploaded yet): the editor says "Not synced yet", never a broken image (Task 4 store test: `photoData` gives `not-synced` on a 404; Task 5 e2e checks the label).
4. Attaching a non-image or a corrupt file: one failure is named and the other files still attach (Task 5 e2e with one bad file among two).
5. An undo of "remove photo" after the next sync deleted its file: the photo comes back and re-uploads from this device's bytes (Task 4 engine test: a revived row whose file is gone is uploaded again).

---

### Task 1: Schema 3

**Files:**
- Modify: `src/lib/domain/types.ts`, `src/lib/storage/db.ts`, `src/lib/storage/repo.ts`, `src/lib/sync/files.ts`, `src/lib/sync/fixtures.ts`, `src/lib/state/app.svelte.ts` (state init, `mirrorOf`, `TABLES`)
- Test: `src/lib/sync/files.test.ts`, `src/lib/storage/repo.test.ts`

**Interfaces:**
- Produces, in `types.ts`:
  ```ts
  export interface Photo extends Row { transactionId?: string; kind: 'receipt' | 'signature'; width: number; height: number; bytes: number }
  // Line gains: tax?: { gst: Cents; pst: Cents }   (Part C writes it)
  // Transaction gains: reportedOn?: IsoDate         (Part C writes it)
  // Category gains: keepPhotos?: boolean
  // Settings gains: report?: { heading: string; subheading: string; name: string; signaturePhotoId?: string }  (Part C writes it)
  ```
- Produces: `TableName`, `ROW_TABLES`, `AppState`, `Snapshot` all include `photos`; `SCHEMA_VERSION = 3`; `active.json` carries `photos`.
- Produces, in `repo.ts`: `putPhotoData(id: string, data: Uint8Array): Promise<void>`, `getPhotoData(id: string): Promise<Uint8Array | undefined>`, `photoDataIds(): Promise<Set<string>>`. Device-local Dexie table `photoData: 'id'` storing `{ id, data: Uint8Array }` (a Uint8Array, not a Blob: fake-indexeddb clones it everywhere).
- Dexie `version(3).stores({ photos: 'id, transactionId, updatedAt', photoData: 'id' })`; adding stores needs no upgrade body.

- [ ] **Step 1: Write the failing tests.** In `files.test.ts`: `fullSnapshot()` gains one photo row with every optional field (`transactionId: 't1'`); the existing round-trip test then covers it; add `test('a schema 4 remote stops a schema 3 build')` expecting `SchemaTooNewError` from `fromFiles({ 'meta.json': { schema: 4 } })`, and `expect(SCHEMA_VERSION).toBe(3)`. In `repo.test.ts`: `test('photo data is stored per id and listed')`: put two, get one back byte-equal, `photoDataIds()` has both; and `loadState()` returns living photos only.
- [ ] **Step 2: Run** `npx vitest run src/lib/sync/files.test.ts src/lib/storage/repo.test.ts`. Expected: FAIL (photos missing from the round trip, `putPhotoData` not a function).
- [ ] **Step 3: Implement** the types, the Dexie version, repo additions (`loadState`, `loadSnapshot`, `replaceAll` via `ROW_TABLES`), `files.ts` (active file, `fromFiles` reads `active.photos ?? []`, header comment lists photos and says schema 3 added them), and the store's `state.photos`, `mirrorOf('photos')`, `TABLES`. Update the `SCHEMA_VERSION` doc comment: 3 added `photos`; a schema 2 build would rewrite `active.json` without them.
- [ ] **Step 4: Run** `npm run check` and `npx vitest run`. Expected: both exit 0 (fix every engine or merge test the new table touches).
- [ ] **Step 5: Commit** `Schema 3: a photos table, and the fields Parts B and C write`.

### Task 2: Photos follow their transaction (store)

**Files:**
- Create: `src/lib/domain/photos.ts`, `src/lib/domain/photos.test.ts`
- Modify: `src/lib/state/app.svelte.ts`
- Test: `src/lib/state/app.test.ts`

**Interfaces:**
- Consumes: Task 1's `Photo`, `state.photos`, repo photo data methods.
- Produces, in `domain/photos.ts`:
  ```ts
  export interface KeptPhoto { data: Uint8Array; width: number; height: number }
  type PhotoEdit = { table: 'photos'; id: string; patch: Partial<Photo> };
  /** Tombstones for live photos of every transaction the edits tombstone, except photos the edits already touch. */
  export function photosFollow(edits: readonly { table: string; id: string; patch?: Partial<Row> }[], photos: readonly Photo[]): PhotoEdit[]
  /** Moves every live photo of `fromTx` to `toTx`. */
  export function photosMove(fromTx: string, toTx: string, photos: readonly Photo[]): PhotoEdit[]
  ```
- Produces, on `AppStore`:
  - `attachPhotos(transactionId: string, kept: KeptPhoto[]): Promise<void>`: stores each photo's data first, then one undo entry "attach a photo" / "attach N photos" creating the rows (`kind: 'receipt'`, `bytes: data.length`).
  - `removePhoto(id: string): Promise<void>`: tombstone, undo entry "remove a photo". Data stays on the device so undo can re-upload it.
  - `setKeepPhotos(categoryId: string, on: boolean): Promise<void>`.
  - `addTransaction(draft, payeeName?, shared?, receiptLines?, photos?: KeptPhoto[])` and `mergeReceipt(id, draft, payeeName, receipt, opts: { …, photos?: KeptPhoto[] })`: the photo rows are created in the same undo entry as the row (`transactionId` = the new row, or `id` for a merge).
  - `photosOf(transactionId: string): Photo[]` (live, oldest first).
- `commitEdits` appends `photosFollow(edits, this.state.photos)` to its edits before computing priors, so every flow that tombstones a transaction (`deleteTransaction`, `deleteTransactions`, `resolvePartnerDeleted`, the price sweep's replaced rows, the join's twin) takes its photos in the same undo entry. The join (`makeTransfer`, `app.svelte.ts:992`) adds `photosMove(twin.id, keep.id, …)` so the twin's photos move instead. The sheet engine's direct `writeBatch` path tombstones only `sheetRows` (checked: `sheetLink.ts` has no transaction tombstone); a comment at the hook says so.

- [ ] **Step 1: Write the failing domain tests** in `photos.test.ts`: `photosFollow` tombstones both photos of a deleted transaction; leaves a photo the batch already moves; ignores a transaction patch without `deleted: true`; ignores photos of other transactions and already-deleted photos. `photosMove` patches `transactionId` only for live photos of `fromTx`.
- [ ] **Step 2: Run** `npx vitest run src/lib/domain/photos.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement** `photos.ts`.
- [ ] **Step 4: Write the failing store tests** in `app.test.ts` (`describe('AppStore: photos')`, synthetic `Uint8Array` data): attach two photos creates two rows with sizes and stored data, one undo removes both rows; `deleteTransaction` tombstones its photo and one undo brings both back (Review Focus 1); `deleteTransactions` does the same for two rows; `makeTransfer` leaves the twin's photo on the kept row; `addTransaction(..., [kept])` and `mergeReceipt(..., { photos: [kept] })` attach in the same undo entry (one undo removes row or merge and photo together); `removePhoto` then undo revives it; `setKeepPhotos` round trip. Pair each "does not" with a "does".
- [ ] **Step 5: Run** `npx vitest run src/lib/state/app.test.ts -t photos`. Expected: FAIL.
- [ ] **Step 6: Implement** the store methods and the `commitEdits` hook.
- [ ] **Step 7: Run** `npm run check` and `npx vitest run`. Expected: exit 0.
- [ ] **Step 8: Commit** `Photos: rows that follow their transaction`.

### Task 3: Conversion to a clean JPEG

**Files:**
- Create: `src/lib/receipts/keepPhoto.ts`, `src/lib/receipts/canvas.ts`
- Modify: `src/lib/receipts/readPhoto.ts` (move `canvasOf`, `scaled`, `turned`, `decode` into `canvas.ts` and import them; `PhotoRead` gains `quarters: number`, the turns the reading took)

**Interfaces:**
- Produces: `convertPhoto(file: File, quarters?: number): Promise<KeptPhoto>` (`KEEP_SIDE = 2400`, quality `0.85`); throws `Error('Could not read this image')` for a file that will not decode.
- Browser-only (canvas, libheif), so its tests are Task 5's e2e: dimensions at most 2400, output starts with the JPEG SOI and has no `Exif` APP1 segment though the input had one.

- [ ] **Step 1: Move** the canvas helpers without changing behaviour; add `quarters` to both return paths of `read` (0 on error).
- [ ] **Step 2: Implement** `convertPhoto`: decode, turn by `quarters`, scale to `KEEP_SIDE`, `toBlob('image/jpeg', 0.85)`, return bytes and size.
- [ ] **Step 3: Run** `npm run check` and `npx vitest run`. Expected: exit 0 (the receipt reader's unit tests unchanged).
- [ ] **Step 4: Commit** with Task 5 (no test of its own yet; the e2e there is its test). Ledger this as the task's ruling.

### Task 4: Photo sync

**Files:**
- Create: `src/lib/sync/photos.ts`, `src/lib/sync/photos.test.ts`
- Modify: `src/lib/sync/githubClient.ts`, `src/lib/sync/engine.ts`, `src/lib/sync/engine.test.ts`, `src/lib/state/app.svelte.ts`, `e2e/sync.spec.ts` (fake gains the new endpoints)
- Test: `src/lib/sync/githubClient.test.ts` (new; `fetch` stubbed with `vi.stubGlobal`), `src/lib/state/app.test.ts`

**Interfaces:**
- Produces, in `sync/photos.ts`:
  ```ts
  export const PHOTO_DIR = 'receipts';
  export const photoPath = (id: string) => `${PHOTO_DIR}/${id}.jpg`;
  /** upload: live rows whose data is on this device and whose file the repo lacks. remove: tombstoned rows whose file the repo has. */
  export function planPhotoSync(rows: readonly Photo[], here: ReadonlySet<string>, remote: ReadonlyMap<string, string /* sha */>): { upload: string[]; remove: { id: string; sha: string }[] }
  ```
- Produces, on `GithubClient` and `ClientLike`:
  - `listFiles()` also returns directories: `RemoteFileEntry` gains `type?: 'file' | 'dir'`; the engine's JSON phase keeps reading `*.json` files only.
  - `listTree(sha: string): Promise<RemoteFileEntry[]>`: `GET /repos/o/r/git/trees/<sha>`, blob entries as `{ path: name, sha }`; `truncated: true` throws. The Trees API is used always, not only past 1,000 entries: one code path, no 1,000-entry ceiling.
  - `putBytes(path: string, data: Uint8Array): Promise<void>`: create-only PUT, base64 content, no sha; a 422 means the file is already there and counts as done; a 409 throws `ConflictError`.
  - `getBytes(path: string): Promise<Uint8Array | null>`: contents GET with `Accept: application/vnd.github.raw+json`; 404 gives null.
  - `deleteFile(path: string, sha: string): Promise<void>`: DELETE with `{ message, sha }`; 404 counts as done; 409/422 throw `ConflictError`.
- Engine: `EngineDeps` gains `photoData?: { ids(): Promise<Set<string>>; read(id: string): Promise<Uint8Array | undefined> }`. After a cycle without a conflict, when the merged snapshot has any photo row, the engine finds the `receipts` dir entry in the cycle's root listing (none means the repo has no photos), lists it, and runs the plan one request at a time. A `ConflictError` in the photo phase ends the phase quietly; the next cycle retries (Review Focus 2). Other errors fail the sync as today. No photo rows: no extra request.
- Store: wires `photoData` to the repo; `photoData(id: string): Promise<{ ok: true; data: Uint8Array } | { ok: false; reason: 'not-synced' | 'unavailable' }>` reads the device copy, else downloads through the connected client and keeps it; `not-synced` on a 404, `unavailable` with no sync connection or on a network error.

- [ ] **Step 1: Check the two API facts the client relies on** against GitHub's current REST docs (web-fetch agent on docs.github.com: "Get repository content" custom media types, "Delete a file", "Get a tree") and one unauthenticated CORS preflight: `curl -si -X OPTIONS https://api.github.com/repos/octocat/Hello-World/contents/x -H "Origin: https://coolblueflame.github.io" -H "Access-Control-Request-Method: DELETE" -H "Access-Control-Request-Headers: authorization"`. Expected: the raw media type returns file bytes; DELETE is listed in `Access-Control-Allow-Methods`. Record both in the ledger; if either fails, stop and rule.
- [ ] **Step 2: Write the failing tests.** `photos.test.ts`: uploads only live rows with data here and no remote file; removes only tombstoned rows with a remote file; a revived row whose file is gone uploads again (Review Focus 5). `githubClient.test.ts`: `putBytes` sends base64 of the bytes and no sha, 422 resolves; `getBytes` sends the raw Accept and returns the body bytes, 404 gives null; `deleteFile` sends the sha; `listTree` maps blobs and throws on `truncated`. `engine.test.ts` (FakeClient gains a `bytes` map and the four methods): a cycle with a new photo puts the JSON then `receipts/<id>.jpg`; a second cycle uploads nothing; a tombstoned photo's file is deleted; no photo rows means no `listTree` call; a one-shot conflict on `putBytes` leaves status `idle` and the next cycle uploads. `app.test.ts`: `photoData` returns device data; downloads through the fake client and keeps it (second call makes no request); `not-synced` on a missing file; `unavailable` without sync.
- [ ] **Step 3: Run** `npx vitest run src/lib/sync src/lib/state/app.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement** the planner, client methods, engine phase and store wiring.
- [ ] **Step 5: Run** `npm run check` and `npx vitest run`. Expected: exit 0.
- [ ] **Step 6: Commit** `Photos sync to the data repo under receipts/`.

### Task 5: The screens, and end to end

**Files:**
- Create: `src/lib/ui/TransactionPhotos.svelte`, `e2e/photos.spec.ts`
- Modify: `src/lib/ui/TransactionEditor.svelte`, `src/lib/ui/QuickAddView.svelte`, `src/lib/ui/CategoryView.svelte`, `src/lib/ui/BudgetView.svelte`, `e2e/sync.spec.ts`
- Docs: `CLAUDE.md` (receipt rule: attached photos are kept and synced), `README.md` (what syncs), `docs/HANDOFF.md`

**Interfaces:**
- Consumes: `convertPhoto`, `app.attachPhotos`, `removePhoto`, `photosOf`, `photoData`, `setKeepPhotos`, `PhotoRead.quarters`.
- `TransactionPhotos` (props `transactionId`) sits in `TransactionEditor` whenever `txId` is set (ledger, category view, Review): thumbnails (`photo-thumb-<id>`), "Attach photo" (`photo-attach`, `accept="image/*,.heic,.heif"`, multiple), a remove button per photo (`photo-remove-<id>`), a click opens a full-size viewer (`photo-viewer`, closes on Esc or its Close button). A photo whose data is missing shows "Not synced yet" or "Can't load this photo" (`photo-missing-<id>`). A file that will not convert is named in an error (`photo-error`) and the rest still attach. Attach and remove take effect at once as their own undo entries, not on the editor's Save. A new row (no `txId`) shows no photo section; quick add covers new rows.
- Quick add: the editor gets `offerKeepPhoto` and a bindable `keepPhoto`; a checkbox "Keep this photo with the transaction" (`qa-keep-photo`) shows while a photo is current; it starts off, and follows the chosen category's `keepPhotos` (any line's category, for a split) until the user ticks or unticks it. Save and Merge pass the converted photo when ticked; Already entered never attaches it (decided with the owner).
- Category view: a row with photos shows a mark (`cv-photos-<key>`, title "N photos").
- Budget: the category menu gets `menu-<id>-keep` labelled "Keep receipt photos" or "Stop keeping receipt photos".

- [ ] **Step 1: Write the failing e2e** in `photos.spec.ts` (images drawn on a canvas in the page, as `receipt-reader.spec.ts` does; one JPEG with a synthetic `Exif` APP1 segment spliced after SOI, 3000×1500): attach it in a ledger row's editor, then read the stored data from IndexedDB: starts `FF D8`, no `Exif\0\0`, width 2400. View opens and Esc closes; remove then Ctrl+Z brings it back; deleting the transaction then undo brings back the row and its thumbnail; two files where one is not an image attach one and name the other (Review Focus 4). Quick add: the checkbox is off for Groceries; after "Keep receipt photos" on the Groceries menu it starts ticked; a saved entry shows its thumbnail in the category view's editor and the row's `cv-photos-` mark. In `sync.spec.ts`: an attached photo lands in the fake repo at `receipts/<id>.jpg`; a second browser shows "Not synced yet" before the upload and the image after; removing it deletes the file.
- [ ] **Step 2: Run** `npm run build` then `npx playwright test e2e/photos.spec.ts e2e/sync.spec.ts --project=chromium`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the component, editor, quick add, category view and budget menu changes, and the docs.
- [ ] **Step 4: Measure** on three of the owner's photos in `private/receipts` through the dev server: the converted size of each, sizes only, nothing copied. Expected near 300 to 600 KB; record the numbers in the ledger and HANDOFF without file names.
- [ ] **Step 5: Run the gates** from the top: `npm run check`, `npx vitest run`, `npm run build`, `CI=1 npx playwright test`. Expected: all exit 0.
- [ ] **Step 6: Commit** `Photos: attach, view and keep receipts on any transaction`.
