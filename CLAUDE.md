# Magpie — Project Context

## What this is

**Magpie** is a local-first personal budgeting web app: categories with monthly goals,
balances that roll forward every month including negative ones, transactions imported from
statement files, sync to a private GitHub repository. It grew out of dissatisfaction with
YNAB's philosophy and its transaction matching; the one rule that most defines it is that
category balances carry forward and are never reset or forgiven. The name is the bird that
supposedly hoards shiny things.

## Read this first

`docs/PLAYBOOK.md` is the architecture handoff from the previous project ("Organized Chaos",
same local-first / no-hosting shape). It is the recipe this app is built from: stack and
pinned versions, layer rules, row and merge conventions, the private-GitHub-repo-as-backend
sync design, and a lesson bank where every entry cost a real debugging round. Grep it before
debugging anything that smells familiar. Where the playbook and running code disagree, the
code wins and the playbook is stale.

The Organized Chaos repo lives beside this one (`../organizedchaos`, read-only; copy, never
modify). `src/lib/sync/` was copied from it.

`private/` is gitignored. It holds the owner's real exports and `private/NOTES.md`, the
personal specifics behind everything generic in this file (institutions, the shared sheet's
layout, anecdotes). Read it when doing import work; never quote it into the repo.

## Where things live

- `docs/HANDOFF.md`: where things stand, the to-do list, and setting up on another machine.
  Read it first when resuming.
- `docs/superpowers/specs/2026-09-04-magpie-design.md` is the design; the plans beside it
  record how each phase was built. Phases 1 to 6 are done: budget, accounts and ledgers,
  review queue, payees, YNAB cutover import, statement and CSV and shared-sheet import with
  matching and share claims, sync to a private GitHub repo, PWA and CI deploy, loans, charts.
- `src/lib/domain/`: pure rules, one `.test.ts` beside each file. Start with `budget.ts`
  (availability and Ready to Assign), `ledger.ts` (transfer rules, balances), `importPlan.ts`
  (skip / match / create), `ynab.ts` (the cutover builder), `sheet.ts` and `shares.ts`.
- `src/lib/storage/repo.ts` is the only Dexie caller; `src/lib/state/app.svelte.ts` is the
  one store (`commitEdits` is the undoable multi-table batch every mutation goes through);
  `src/lib/sync/` is the engine copied from Organized Chaos.
- `src/lib/ui/`: one `.svelte` per screen plus `charts/`; `router.svelte.ts` lists routes.
- `e2e/`: one spec per feature area, run against the production build with the seed dataset
  (`src/lib/domain/seed.ts`) or the synthetic YNAB fixture.
- `private/`: real files and `verify-*.ts` scripts that run the domain code against them
  headlessly (`npx vite-node private/verify-ynab.ts <Register.csv> <Plan.csv>`).

## Product rules (decided; the spec carries the detail)

- Desktop-first UI. A private GitHub data repo is the cloud source of truth; a mobile helper
  view may come later, so the data model must not assume one device.
- Money is integer cents; balances derive from rows; nothing stored is a running total.
- No provider auto-import or bank sync, ever. Files only. This is a privacy choice and a
  simplification, not a missing feature.
- Category balances roll forward including negatives. Ready to Assign is one global pool.
  The monthly goal fills on a click (one category or all, each to its own goal), never
  automatically, so future months can be partly funded without going negative.
- Stats on the budget row: all-time monthly average, trailing 12 complete months, last month,
  and lifetime (net activity over all time, money back in netted against spending; assignments
  never count).
- Credit cards are ordinary accounts that go negative. No card-specific tooling.
- Transactions enter almost only by file import; re-importing overlapping files is normal, so
  import is idempotent and matching is core. No formal statement reconciliation; cleared and
  uncleared exist as a gap-finding aid. Months before the YNAB cutover are read-only history.
- Payees are entities: many raw descriptors map to one payee; every view groups by payee.
  Look-alike payees are offered for merging, never merged on their own (`likePayees`, plan
  `docs/superpowers/plans/2026-12-19-similar-payees.md`, measured on the real list). Payees the
  user keeps apart are never grouped or suggested together again, until the user parts them;
  moving a row from one to the other moves that row, never merges the payees.
- Shared expenses: the partner is an on-budget "person" account; a percentage split per row;
  share claims from the sheet export match bank rows. The general rule (both people may have
  paid part) is in spec §4.4.
- The shared sheet is linked live (`docs/superpowers/specs/2026-12-12-sheet-link-design.md`):
  Magpie writes the user's shared bank rows into it and reads the partner's rows back, through
  a script bound to the sheet. Purchases the partner paid that the user enters in the partner's
  account (with a receipt total and their percent) are written too, as the partner's row; one
  already in the sheet is linked, not written again
  (`docs/superpowers/specs/2026-12-13-partner-receipts-to-sheet-design.md`). Payments between
  the user and the partner (a whole transfer to or from her account after the cutover) are
  written too, as the payer paying it all at the other's 100%. Decisions live in TypeScript; the script only reads tabs and
  applies writes, and skips any write to a row that changed since Magpie read it. Edits made in
  the sheet are flagged in Review, never overwritten; rows Magpie can't read are flagged, never
  ignored. Magpie writes to a row the partner typed only when the user merges a receipt into it
  in quick add (the total and the partner's percent, once); a partner's edit made first wins. The sheet's pre-filled default rows ($0.00, $0.00, a percent) are padding.
- Receipt photos are read in the browser (`docs/superpowers/specs/2026-12-13-receipt-reader-design.md`):
  OCR and the HEIC decoder are served from Magpie's own build, never a CDN, and no AI or API is
  involved. A photo that is only read is never stored; a finished photo is remembered on the device
  by name, size and date. A field the reader can't back up shows ⚠; a confident wrong value is the
  failure to avoid.
- A photo the user attaches to a transaction is kept
  (`docs/superpowers/specs/2026-12-14-receipts-and-expense-report-design.md`, Part B): re-encoded
  as a JPEG in the browser (long side 2400px, quality 0.85, no metadata), its bytes on the device
  and in the private data repo at `receipts/<id>.jpg`, its row in `photos` (schema 3). Attaching
  is a choice: in the editor, or quick add's "Keep this photo with the transaction" (off unless the
  category has "Keep receipt photos"); Merge keeps it, Already entered never does. A deleted
  transaction takes its photos in the same undo entry; a join moves them to the row that stays.
  Photos never enter the public repo; tests use synthetic images. The receipt inbox (`#/inbox`,
  for a phone) holds photos of kind `inbox` with no transaction; quick add reads them as a folder,
  and Save or Merge with Keep attaches one as stored, anything else deletes it.
- Tax is GST and PST per line, typed as printed on the receipt
  (`docs/superpowers/plans/2026-12-18-expense-report.md`, decisions 1 to 4). On a shared or
  partner-paid row Magpie stores the user's share, scaled by the line over the receipt's total; a
  cent off is accepted. Every path that rebuilds a row's lines carries the tax over, scaled
  (`carryTax` in `tax.ts`); a new rebuild path must call it. A one-line row's tax is the whole
  receipt's, so a row becoming a share scales it by the user's line over the receipt's total
  (`shareReceiptTax`), not over what the row paid.
- The expense report exports from the category view (spec Part C): the ticked rows, or the shown
  month's outflows; problems are a warning, never a block. One zip: a folder named for the report
  holding `NN - <Payee>.jpg` photos and the PDF. Exporting stamps `reportedOn` on each row, as one
  undo step. The PDF and the zip are written by hand (`reportPdf.ts`, `zip.ts`), no libraries. The
  heading, name and signature live in Settings; the signature is a `signature` photo.
- Investment accounts track a CAD total only; the drift is a transaction with a designated
  payee and a reporting-only category. Loans carry terms; loans without statements get
  generated monthly interest (spec §4.8).
- A tracking account can hold an amount of one coin; prices come from CoinGecko's keyless
  API (coin ids only, no key) and write one adjustment row per account per day
  (`docs/superpowers/specs/2026-12-12-crypto-prices-design.md`). Prices are not bank sync and
  need no file.
- Network destinations: api.github.com (sync), api.coingecko.com (prices), www.bankofcanada.ca
  (USD/CAD rates for a broker activity file with US dollar rows; dates only), and, with the sheet
  linked, script.google.com and script.googleusercontent.com (Google answers from the second).
  Settings and the README name each one; a new destination updates both.
- Nothing personal in the public repo: institution names, card products, merchants, the
  partner's name, real amounts and account digits stay in `private/`. Import adapters are
  keyed by format (OFX/QFX; CSV column profiles stored as user data), never by institution.
  Test fixtures are synthetic.
- What If mode (`#/what-if`, `docs/what-if.md`) lays hypothetical changes over a copy of the
  budget and runs the real `computeBudget` on it; never write a second rollover for it. Scenarios
  live on the device only (not synced, not in backups) and no path leads from one to a real row.
- Assumed: CAD only; calendar months.

## Domain knowledge from a real reconciliation session (2026)

Observed in real Canadian bank QFX exports and a multi-hour forensic reconciliation. Bake
them into the design; do not rediscover them.

### QFX/OFX parsing

- Big-bank QFX is OFX 1.x SGML: headers, then unclosed tags. Regex extraction of
  `<STMTTRN>...</STMTTRN>` blocks works fine; don't reach for an XML parser.
- Fields per transaction: `TRNTYPE`, `DTPOSTED`, `TRNAMT` (negative = charge, positive =
  payment/credit), `FITID` (the bank's unique id; persist it, it is the dedup key across
  repeated imports), `NAME` (merchant descriptor; some banks put it in `MEMO` instead).
- **`<LEDGERBAL>` can be stale.** Files have shipped whose transaction list includes a charge
  the ledger balance doesn't yet reflect (same-day authorisation). Never treat the file's
  balance as ground truth; derive balances from transactions and surface any mismatch
  instead of silently trusting either number.
- The download feed, the web portal's posted list, and the portal's pending list are three
  pipelines with different lag. A transaction can appear in the QFX while absent from the
  portal entirely.

### Matching imported transactions to existing register entries

This algorithm beat YNAB's matcher on real data (186/186 correct, zero false pairs):

1. Candidate pairs require **exact amount match** (to the cent).
2. Date window is **directional**: register (transaction) date is 0–4 days *before* the
   file's posting date typically; allow roughly −2..+9 days for safety.
3. Rank candidates by **payee-name similarity**: token overlap after lowercasing, stripping
   short tokens and stopwords (city names, "SQ", "TST-", province codes), falling back to a
   sequence-similarity ratio on normalised prefixes. Greedy-assign highest similarity first,
   each side matched at most once.
4. A dozen-plus identical small charges on one day are legitimate; dedup on `FITID`, never on
   (date, amount, payee) alone.
5. Anything unmatched after this is a genuinely new transaction: import it.
6. A row imported from YNAB carries a `ynab:` id for traceability only; it is still a valid
   match target for a bank row (measured: 26 of 38 card rows link to history).

### Reconciliation lessons (checkpoints deliberately not built)

- Cleared balance and working balance are different numbers; both must be visible.
- Sub-dollar drift can survive months of eyeballing; a to-the-penny check per statement
  period catches it the month it appears. Cleared state and per-period sums keep this cheap
  to add later.
- The two-date model from OFX (transaction date vs posting date) survives into the data model.
- When balances disagree, show the *math*: which side, which period, what residual.
  Transposition errors are divisible by 9; worth a hint in any mismatch UI.

## Reference code

`statement_reconcile.py` is the cleaned-up parser + matcher from that session; its algorithm
is ported to `src/lib/domain/ofx.ts` and `matcher.ts` with integer cents. It stays as the
spec-by-example for import behaviour; the TypeScript is what runs.

## Working agreements

- Claude owns the architecture; ask the owner product questions, not design questions.
- Commit and push to `main` at will; no PRs. No environment changes and nothing outside this
  project folder without asking first (installs, global config, other repos).
- Keep the test suite real; the playbook's gate discipline applies. New rules agreed in
  conversation go into this file, not only into memory.
- Work in small chunks that can be resumed cold: keep `docs/HANDOFF.md` current (it travels
  between machines; a Claude memory file does not), commit finished pieces, write the next
  step down before a chunk ends.
- Every ask of the owner (a decision to review, a product question, something only the owner can
  try) goes on the private "Magpie questions" artifact as well as in chat. Find it with
  `list_artifacts`; its address stays out of this repo. At the start of a session, and whenever
  the owner says they have answered, `db_list` its `answers` and `asks` collections and take up
  the open asks that have an answer. Add an ask as `asks/<id>`: `title`, `why`, `steps` (strings),
  `options` (`id`, `label`, `detail`, `tag`; empty for a free answer), `topic`, `order`, `added`
  (YYYY-MM-DD), `status: 'open'`. When one is settled, set `status: 'done'`, `outcome` and
  `closed`; put a question back in `reply`. Never write to `answers`, which are the owner's.
  An answer there settles the decision, but a merge, a deploy or a change to a live service
  still gets one yes in chat. No real amounts, merchants or names on the page.
- Stage files by name, never `git add -A`. The repo is public; `private/` never enters
  history.
- Version (`package.json`, shown in Settings): 0.9.0 until the owner finishes the current
  round of categorising and budgeting and says so, then 1.0.0. From 1.0.0, bump it in the
  commit that ships the change: patch for a bug fix, minor for a feature, major only when the
  owner calls a change big enough. Bump with `npm version <patch|minor|major> --no-git-tag-version`.

## Build discipline

`npm run dev` serves `http://localhost:5173/magpie/`. Settings → Load sample data seeds an
empty database (the e2e specs set `localStorage['magpie:seed']='1'` before boot instead);
`#/import` takes a YNAB export into an empty database. Real files live in `private/`; to
check the importer against them without the UI: `npx vite-node private/verify-ynab.ts <Register.csv> <Plan.csv>`.

- Gates before every commit, in order: `npm run check` → `npx vitest run` →
  `npx playwright test`. Re-run from the top after the last edit; vitest does not typecheck
  what svelte-check does. Never claim "full gates" otherwise. Gate a commit on the commands'
  exit codes, not on grepping their output.
- e2e runs against the production build (`npm run build && npm run preview` under the
  Playwright `webServer`); rebuild after source edits mid-session or the run tests stale code.
- One unit file: `npx vitest run <path>.test.ts`; one case: add `-t "<name>"`.
  One e2e spec: `npx playwright test e2e/<name>.spec.ts`; one browser: `--project=chromium`.
- Fixes ship with teeth: the test is shown to fail without the fix and pass with it. Pair
  every "does not happen" assertion with a "does happen" one.
- Verify CI by full SHA (`git rev-parse`, never a SHA from memory) and the deployed bundle by
  grepping a literal chunk of the change.
- Domain layer (`src/lib/domain/`) is pure functions over plain data, every file with a
  `.test.ts` beside it. Screens call the store; the store calls domain functions and the
  repo; nothing else touches Dexie.
- Measure on the real files before theorising about import behaviour: the `private/verify-*`
  scripts exist for that, and every import rule so far was corrected by one of them.
- Reviews run as bounded workflows (a few dimension reviewers, one skeptic per batch), and
  findings are fixed by root cause, never by patching each symptom.
- The sheet's script (`scripts/sheet-link.js`) is pasted into the sheet by hand and runs on
  Google, so a change reaches nobody until the user re-pastes it and redeploys: Extensions →
  Apps Script, replace the code, then Deploy → Manage deployments → pencil → Version "New
  version" (keeps the web address). Bump its `VERSION` and `SCRIPT_VERSION` in
  `src/lib/sheetlink/protocol.ts` together (`protocol.test.ts` fails otherwise), and change
  `src/lib/sheetlink/fakeScript.ts`, the stand-in the unit and e2e tests use, in the same
  commit. Check a new script against a copy of the real sheet before the real one;
  `private/verify-sheet-live.ts` runs Magpie's reader over a live tab without writing.
- `@playwright/test` is pinned exact to match the chromium build already in
  `~/Library/Caches/ms-playwright`; bumping it means a browser download outside the project,
  which needs the owner's go-ahead.

Deploy: `.github/workflows/deploy.yml` runs check → vitest → chromium e2e → build → GitHub
Pages on every push to `main` (Pages must be enabled with source "GitHub Actions"). Sync:
Settings → Sync connects a private data repo via a fine-grained PAT (`docs/BEN-PAT-SETUP.md`);
the token lives in the `device` table only. The sheet link (Settings → Shared sheet) keeps its
web address and secret in the `device` table too; setup is `docs/SHEET-LINK-SETUP.md`. e2e
blocks service workers so route stubs work, and routes script.google.com to the fake script;
nothing tests offline behaviour.

## Working style

- Direct, technically precise. Flag gotchas proactively.
- Prefer finishing a small correct thing over starting a clever big thing.
- When stated numbers disagree with computed ones, say so plainly; verify inputs before
  building theories on them.
- No em dashes in user-facing copy.
