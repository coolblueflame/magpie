# Receipt Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** On a phone, take or pick receipt photos into an inbox that syncs to the data repo; on the computer, quick add works through the inbox as it works through a folder, attaching a kept photo to its transaction and removing one not kept.

**Architecture:** An inbox photo is a `photos` row with `kind: 'inbox'` and no transaction, its bytes stored and synced exactly as Part B's photos are (`receipts/<id>.jpg`; a tombstone deletes the file). The phone screen (`#/inbox`) converts each photo with Part B's `convertPhoto` and creates the rows in one undo step. Quick add's "Read the inbox" builds its queue from those rows (bytes from the device, or downloaded through `app.photoData`) and reuses the folder pass. Where the folder pass marks a file done on the device, an inbox photo leaves the inbox instead: attached to the row it became when "Keep this photo with the transaction" is ticked on Save or Merge, otherwise deleted. Both are plain writes reversed by the pass's own combined undo entry, as marking a folder file done is.

**Spec:** the backlog entry in `docs/HANDOFF.md` ("Receipt inbox (replaces the phone view)"), planned with the owner on 2026-12-18; Part B is `docs/superpowers/specs/2026-12-14-receipts-and-expense-report-design.md`.

## Global Constraints

- Photos never enter the public repo; tests use synthetic images.
- Re-encoding as Part B does (long side 2400px, quality 0.85, no metadata). A kept inbox photo is attached as is, never re-encoded a second time.
- Undo: adding photos to the inbox is one undo step; finishing an inbox photo undoes with the row it became, in one Ctrl+Z, as the folder pass does.
- No new network destination (the data repo is api.github.com).

## Decisions (rulings, provisional)

1. `Photo.kind` gains `'inbox'`. An inbox photo has no `transactionId`; attaching sets `kind: 'receipt'`, `transactionId`, `addedAt`.
2. Leaving the inbox is a write outside the undo stack (`app.inboxDone(id, transactionId?)` / `app.inboxBack(id)`), folded into the pass's own undo entry by `finishPhoto`, exactly as `markReceiptPhotoDone` / `unmarkReceiptPhotoDone` are for folder files.
3. Keep on Save or Merge attaches; Already entered, Not an expense, and Save or Merge with the box unticked delete. (Part B: Already entered never keeps a photo.)
4. The inbox screen works without sync but says so: "Sync is not connected on this device: photos stay here until it is (Settings → Sync)." It lists inbox photos newest first with a thumbnail and Remove, and offers "Take a photo" (`capture="environment"`) and "Choose photos".
5. Quick add shows "Read the inbox (N)" beside "Read receipts from a folder" when N > 0. A photo whose bytes cannot be had (not synced yet from the phone) is left out of the pass with a note "N photos are not here yet; sync on the phone".

## Tasks

### Task 1: inbox rows in the store
- `addInboxPhotos(kept: KeptPhoto[]): Promise<void>` (one undo step "add N photos to the inbox"), `inboxPhotos` (live inbox rows, oldest first), `inboxDone(id, transactionId?)`, `inboxBack(id)`, `removeInboxPhoto(id)` (undoable).
- Tests in `app.test.ts`: adding stores rows and bytes; done with a transaction attaches; done without deletes; back restores the inbox row; remove is undoable; an inbox photo is not a transaction's photo.

### Task 2: the phone screen
- Route `#/inbox`, `src/lib/ui/InboxView.svelte`, nav entry "Inbox". Test ids `inbox-take`, `inbox-choose`, `inbox-list`, `inbox-photo-<id>`, `inbox-remove-<id>`, `inbox-sync-note`.
- e2e `e2e/inbox.spec.ts` (mobile viewport): choosing two synthetic images lists two photos; Remove and Ctrl+Z.

### Task 3: quick add reads the inbox
- `QuickAddView.svelte`: `qa-inbox` button with the count; the pass's queue from inbox photos; `keptPhotos()` returns nothing for an inbox file; `finishPhoto` calls `inboxDone`/`inboxBack` for an inbox file.
- e2e: two inbox photos; Save with Keep attaches the first to the new row (editor shows one photo; inbox count drops); Not an expense deletes the second; Ctrl+Z brings it back into the pass.
