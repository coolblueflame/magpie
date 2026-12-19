# Similar Payees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Where a payee is set or changed (Review, the editor), list existing payees with similar names, each with a tick box, and "Merge these into it" in one undo entry; and a "Find duplicates" view on the Payees screen grouping likely duplicates for a cleanup sitting.

**Architecture:** One rule decides "likely the same place" (`likePayees` in `payees.ts`), built from the matcher's name tokens and letter ratio. `similarPayees` lists a payee's direct matches; `duplicateGroups` forms star groups (the most-used ungrouped payee with every ungrouped payee directly like it), never chains. Merging is the existing `app.mergePayees` (one undo entry). A `SimilarPayees.svelte` strip does the listing and merging for Review and the editor; the Payees screen gets a Find duplicates section.

**Spec:** the backlog entry in `docs/HANDOFF.md` ("Similar payees"), planned with the owner on 2026-12-18.

## Global Constraints

- No payee names, merchants or counts from the owner's data in the repo; tests use synthetic names.
- Merging stays `mergePayees`: all rows move, names become aliases, one undo entry.

## Decisions (rulings, measured)

Measured with `private/verify-similar.ts` over the owner's 2,261 payees (counts only):
1. The matcher's `similarity` (any shared word scores 1) chains nearly everything: union-find made one group of 1,635. Groups are therefore star-shaped, never transitive.
2. Comparing the first 14 letters (the matcher's truncation rule, made for bank descriptors) joins e-transfers to different people (one group of 84). Whole names are compared instead, digits ignored (store and order numbers).
3. The rule: two names are alike when their meaningful words overlap by Jaccard ≥ 0.6, or they start with the same four letters and their letters (digits and punctuation dropped) score ≥ 0.9 on the matcher's ratio. Measured: 321 groups over 1,053 payees, the largest a marketplace's order-code variants.
   Revised after the final review: Jaccard 0.6 alone joined "e-transfer to Alex Smith" and "to Alex Jones" (3 of 5 words) and a bank's Visa and mortgage payments, and a bank's bare "e-transfer sent" descriptor was a subset of every "e-transfer sent to <person>". Now: the same name (equal keys) is alike, which also catches short names with no long word ("BP"); otherwise every meaningful word of the shorter name must be in the longer, which has at most twice as many, with words that say how money moved (interac, e-transfer, sent, payment and the like) left out; the letter rule is unchanged. Measured: 377 groups over 1,206 payees, the largest still the marketplace's order codes, and no e-transfer group of 10 or more.
4. Suggested survivor: the most-used payee of a group; the user can pick another. Every member starts ticked in Find duplicates; at a payee edit none start ticked.
5. "Not the same" is not remembered: hiding a group lasts the visit. (A stored "kept apart" list is a possible follow-up.)
6. At a payee edit, at most 10 similar payees show, most used first.

## Tasks

### Task 1: the rule and the lists (domain)
- `matcher.ts` exports `nameTokens(s)` and `letterRatio(a, b)` (the existing token set and Ratcliff/Obershelp ratio); `similarity` unchanged.
- `payees.ts`: `likePayees(a: string, b: string): boolean`, `similarPayees(payee: Payee, payees: Payee[], usage, limit = 10): Payee[]`, `duplicateGroups(payees: Payee[], usage): Payee[][]`.
- Tests: store-number and order-code variants are alike; two e-transfers to different names are not; a shared generic word alone is not; star groups never chain (A~B, B~C, A≁C gives {A,B} and leaves C); the most-used payee leads its group; deleted payees never appear.

### Task 2: the strip at a payee edit
- `SimilarPayees.svelte` (props `payeeId`): "Similar payees" with a tick box per payee (name, row count) and "Merge N into <name>"; toast "Merged N payees into <name>", undoable.
- Review: after a row's payee is changed, the strip shows under that row (`rv-similar`), with "Not now".
- TransactionEditor: under the payee field when the typed name is an existing payee (`ed-similar`).
- Test ids: `similar`, `similar-pick-<id>`, `similar-merge`, `similar-dismiss`. e2e in `e2e/payees.spec.ts`.

### Task 3: Find duplicates
- Payees screen: "Find duplicates" (`pay-dupes`) lists groups (`dupe-group-<n>`), each member ticked (`dupe-pick-<id>`), a survivor picker (`dupe-into-<n>`), "Merge" (`dupe-merge-<n>`) and "Hide" (`dupe-hide-<n>`).
- e2e: two seeded look-alikes group; Merge leaves one payee with the other's name as an alias; Ctrl+Z restores both.
