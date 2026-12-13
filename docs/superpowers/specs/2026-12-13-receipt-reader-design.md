# Receipt reader (design, 2026-12-13)

## Why

Paper receipts are entered in quick add by hand: card ending, date, amount, then payee and
category. The first three are printed on every card receipt. Reading them from a photo, with
the owner checking rather than typing, saves most of the time even if it only works on four
receipts in five. The owner photographs receipts on a phone, copies the photos to the PC, and
budgets there.

## Goals

- Point Magpie at a folder of receipt photos and work through them one at a time in quick add,
  without choosing each file.
- Prefill the card ending (and so the account), the date and the amount charged. Mark each
  field Magpie is unsure of with ⚠ and the reason; the owner checks or types those.
- Show the photo beside the form, with zoom and pan, so any field can be checked against it.
- Flag a receipt with two subtotal sections: the first section was usually bought for someone
  else and should not be entered as is.
- Remember which photos are finished, so the next visit to the same folder shows only new ones.

## Non-goals and anti-goals

- **No AI service, no API, no network.** Text recognition runs in the browser. Everything it
  needs (the recognition engine, its English data, the HEIC decoder) is served from Magpie's
  own site; nothing is fetched from a CDN, so the network destinations do not change.
- Photos are never stored, synced or uploaded. Magpie keeps a fingerprint of each finished
  photo (file name, size, modified time) on this device only.
- No payee or category guessing from the receipt text. Quick add's existing payee and category
  fields stay as they are.
- No line items. The amount is the card charge, not a sum Magpie works out.
- Never a confident wrong value: a field Magpie cannot back up shows ⚠, and a field it cannot
  read stays empty. On the 13 measured photos no field was wrong without ⚠.

## Approaches considered

1. **Pick the folder each time** (chosen; the owner uses Firefox). The folder input hands
   Magpie every file in a folder once per visit; Magpie skips photos it has finished before.
   Works in every browser. It cannot move or rename the photos.
2. A remembered folder (the File System Access API): keeps access between visits and could
   move finished photos into a Done subfolder. Chrome and Edge only, so of no use here.
3. A file picker per receipt: what exists for any upload today; the owner asked to avoid it.

For reading the text: Tesseract.js in the browser (chosen, Apache-2.0). The alternatives were
an OCR web service (ruled out: no API) and Windows' built-in OCR (not reachable from a page).
For HEIC: libheif-js's WebAssembly build (chosen, LGPL-3.0, loaded on demand). heic2any was
passed over (unmaintained since 2023); switching the phone to JPEG would also have worked.

## Measurements (13 real photos, private)

Read twice (as taken, and cropped to the paper with the contrast stretched), merged, with an
upside-down retry when the first read is poor:

| Field  | right | right, ⚠ | wrong, ⚠ or blank | wrong, no ⚠ |
|--------|-------|----------|-------------------|-------------|
| amount | 6     | 7        | 0                 | 0           |
| date   | 7     | 4        | 2                 | 0           |
| card   | 9     | 0        | 4                 | 0           |

The rules were tuned on these photos, so the numbers are optimistic until re-measured on new
ones. Card endings are the weak field: a long run of asterisks makes Tesseract garble the four
digits after it, even in clean rendered print. A second pass over the card line's box with
only digits and mask characters allowed was tried (`private/receipts/card-second-look.mjs`) and
recovered nothing useful, so it is not built. Decoding a 24-megapixel HEIC takes 0.3 to 1 s; reading one photo 2 to 15 s.
`private/receipts/` holds the spike: `read-receipt.ts` (the rules), `score-receipts.ts`,
`crop-paper.ps1`, `ocr-dump.mjs`, `truth.json`.

## Design

### The visit

Quick add gets **Read receipts**: a folder input. Magpie keeps the images (HEIC, JPEG, PNG),
drops those already finished, and sorts the rest by file name (phones name photos in the order
taken). A strip above the form shows "Receipt 3 of 17" with the file name.

For each photo:

- The photo shows beside the form, fitted to its height; wheel or buttons zoom, drag pans,
  a button turns it 90°.
- The card ending, date and outflow fill in. Each unsure field shows ⚠; hovering it gives the
  reason ("could be 7 Nov or 11 Jul", "card not one of yours", "totals disagree", "not found").
  Typing in a field clears its ⚠.
- Two subtotal sections show a banner: "This receipt has two subtotals. If part of it was
  bought for someone else, enter only your part."
- The existing actions apply: Save, Merge, Already entered. Each finishes the photo and moves
  to the next. Two more: **Skip** (leave it for a later visit) and **Not an expense** (finish
  it without entering anything).
- The next photo is read in the background while the owner works on this one.

Card ending and date reuse what quick add has: the card ending picks the account through
`Account.cards`, and the nearby list shows rows of the same amount around the date. A card
ending that is not one of the owner's stored cards is never sure. When the date is unsure and
exactly one row in that account has the same amount within the matching window, its date is
offered as the fix (shown, not silently applied).

### Reading a photo

1. Decode: HEIC through libheif-js; JPEG and PNG through the browser.
2. Prepare: scale to at most about 3000 px on the long side; find the paper (bright, colourless
   cells; the widest run of paper columns, padded) and crop to it; grey and stretch the
   1st..99th percentile to full range.
3. Recognise the full photo and the cropped one. When confidence is under 60, recognise it
   turned over as well and keep the better.
4. Read fields from each result's lines and merge: readings that agree keep the surer one;
   readings that disagree leave the field unsure with both values offered.

### Field rules (from the spike, kept as a pure domain module)

- **Card:** a masked run (asterisks, x, and what OCR turns them into) followed by four digits,
  or a card brand followed by four digits. Lines naming a merchant, terminal, member number,
  phone, invoice or reference are ignored. Sure only when it is one of the owner's card
  endings; one digit off a stored ending is offered with ⚠.
- **Date:** numeric forms (YYYY/MM/DD, MM/DD/YYYY, DD/MM/YYYY, YY/MM/DD and their dash forms)
  and month-name forms, allowing one wrong letter in the month. Kept only between two years
  ago and today. Skipped: return-by, valid, expiry, offer lines, and any line with two dates (a
  range). Sure when one plain reading wins and no date on the receipt read as impossible (an
  impossible date means OCR misread a digit somewhere).
- **Amount:** the last money value on tender lines (card brand, AMOUNT, credit, debit) scores
  3, on TOTAL lines 2; subtotal, tax, items, savings, points, change and return lines are
  ignored. A TIP value is noted and taken off its line. Sure when the winner was seen twice
  (or on a tender and a total line) with no rival, or the rival is the winner minus the tip.
- **Two subtotals:** two or more subtotal lines, or a "pre-scanned items" section.

### Where it lives

- `src/lib/domain/receiptText.ts`: lines in, fields with sure/why/alternatives out, plus the
  merge. Pure, with synthetic tests (made-up merchants, cards and amounts).
- `src/lib/domain/receiptPaper.ts`: the paper crop and contrast stretch over a plain pixel
  array, so it is testable without a canvas.
- `src/lib/receipts/`: the browser side (decode, canvas, the Tesseract worker), loaded with a
  dynamic import so nothing reaches users who never open the reader.
- `src/lib/ui/ReceiptQueue.svelte` and the photo viewer, used by `QuickAddView.svelte`.
- Finished photos: one `device` table entry of fingerprints. It does not sync; photos live on
  one computer.
- Self-hosting: Tesseract's worker, core and English data (`4.0.0_best_int`, about 3 MB) and
  the libheif bundle are copied into the build. They stay out of the service worker's
  precache (several MB the rest of the app does not need) and are cached on first use.
- `private/receipts/score-receipts.ts` imports the domain module, so new photos are scored
  against the shipped rules.

## Left to the builder

- Exact layout of the photo pane and the queue strip, within quick add's existing look.
- Worker lifetime (keep one Tesseract worker for the visit; end it when leaving quick add).
- How the e2e test feeds a folder (a synthetic receipt image rendered from text, plus a fake
  recogniser if real OCR in CI is too slow).

## Testing

- Domain: each rule against synthetic lines, including the traps seen in real receipts: a
  dropped decimal point, merchant and terminal masks, return-by dates, promotion ranges, a tip
  line, a misread month, two subtotals, an upside-down read.
- e2e: pick a folder of two synthetic receipts; the first prefills and saves; the second is
  skipped; reloading and picking the folder again shows only the skipped one.
- Measured: `score-receipts.ts` on the owner's photos, before and after.
