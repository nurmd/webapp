# Unified Improvement Audit — December 2026

Two independent audits of the same codebase, then a two-way cross-verification:

| Auditor | Scope | Report |
| --- | --- | --- |
| Instructor/auditor agent | money paths, persistence, audit trail, backup/privacy, print, delete flows, gate health | 8 findings (F1–F8) |
| Agy (implementer) | accounting & money, sync & persistence, audit trail, performance, UX/mobile, tests, security | 12 findings (A1–A12) |

Each auditor then verified the **other's** findings against the code. Every item below carries its
verification state, so nothing here rests on one opinion.

**Snapshot audited:** commit `7db2f25` (working tree clean) — `npx tsc --noEmit` clean,
`npm run test:all` → 189 files / 2352 tests pass, `npm run lint` → 0 errors / 1405 warnings.

**Legend**

- **Severity** — P0: wrong money now; P1: wrong data or a broken documented invariant in realistic use;
  P2: robustness/security risk; P3: quality.
- **Verified** — **E** empirically reproduced; **R** verified by reading the code at the cited lines;
  **C** confirmed by the other auditor after independent checking.
- **Effort** — S ≤ 1 file, M 2–4 files, L cross-cutting.

---

## 1. Summary

| ID | Finding | Sev | Verified | Effort |
| --- | --- | --- | --- | --- |
| U1 | Cash & Bank ignores cancelled docs, counts sales returns as inflows, purchase returns as outflows | **P0** | E + C | S |
| U2 | Cash Flow double-counts vouchered bills and treats internal contra transfers as net cash flow | **P0** | R + C | S |
| U3 | Unallocated advance receipts are swallowed by upfront-paid invoices | P1 | R + C | M |
| U4 | GSTR-3B includes quotes/challans in outward tax and purchase returns in ITC | P1 | R + C | S |
| U5 | Cancelling an invoice/bill does not restore stock; creating a cancelled one still decrements | P1 | R + C | S |
| U6 | Deleting a party removes their outstanding dues from receivables | P1 | R + C | M |
| U7 | Deleting a bank account orphans its balance (money vanishes, label remains) | P1 | R + C | M |
| U8 | Backups embed the raw CouchDB URL; restore auto-connects to whatever URL the file carries | P1 (security) | R + C | S/M |
| U9 | Backups omit loans, loan transactions and units; audit logs are truncated to the in-memory window | P1 | R + C | M |
| U10 | `repairLocalDatabase()` leaves replication dead while the UI reports "syncing" | P1 | R + C | S |
| U11 | A 409 during `persistDelete()` leaves a tombstone beside a live document | P1 | R + C | S |
| U12 | Employee/payroll keys are not cleared when switching databases → cross-DB contamination | P1 | R + C | S |
| U13 | No audit event for expense / bank-account / cash-bank-txn / settings mutations; party-group snapshots log the new value as "previous" | P2 | R + C | M |
| U14 | Every "today" default uses UTC, so early-morning entries get yesterday's date (61 sites) | P2 | **E** + C | M |
| U15 | Two full replica scans on every write and every Data & Sync refresh | P2 | R + C | S/M |
| U16 | `as any` at the money/sync boundary: 203 casts, rule only an error inside `src/core` | P3 | R + C | L |
| U17 | Coverage thresholds are configured but never enforced by the gate | P3 | R + C | S |

---

## 2. P0 — money is wrong today

### U1. `computeCashBankSummary` has four distinct document-filtering defects — **E**

`src/core/accounting/cashBankCalculator.ts:126-135` iterates invoices with no `isCancelled` check and no
`invoiceType` filter; `:278-286` filters purchase challans/POs but not cancellations or returns.
`saveInvoice` writes a linked `CREDIT_NOTE` with `paidAmount = grandTotal`, `paymentStatus: 'PAID'`,
`paymentMode: 'CASH'` (`src/services/db/invoicePurchaseStorage.ts:88-97`).

Empirical probe (one document at a time, `ACC_CASH` opening ₹0):

| Document | Cash balance produced | Correct |
| --- | --- | --- |
| Sale ₹1000, paid, `isCancelled: true` | **+1000** | 0 |
| Linked `CREDIT_NOTE` ₹500, paid (sales return) | **+500** | −500 |
| Purchase `RETURN` ₹300, paid | **−300** | +300 |
| Purchase `BILL` ₹800, paid, `isCancelled: true` | **−800** | 0 |

**Impact** Cash in Hand, bank balances, the Cash & Bank passbook, the dashboard total, the balance
sheet's cash/bank lines and every report built on `computeCashBankSummary` carry these errors. A shop
that cancels paid bills or issues sales returns has a permanently wrong cash figure, and the passbook
shows phantom entries.

**Fix** Skip `isCancelled` on both sides; skip `ESTIMATE` / `SALES_ORDER` / `DELIVERY_CHALLAN`; treat
`CREDIT_NOTE` as an **outflow** (refund) and purchase `RETURN` / `noteType === 'D'` as an **inflow**;
drop `CREDIT_NOTE` splits (`s.mode !== 'CREDIT'` currently lets them through). Add the four probe rows
above as unit tests. **S**

### U2. `computeCashFlow` double-counts voucher-settled bills — **R + C**

`src/core/accounting/cashFlowCalculator.ts:68` declares
`const partyReceiptsHandled = new Set<string>();` with the comment "avoid duplicate counting" — and the
variable is **never referenced again** (single occurrence in the file). The invoice loop (`:71-95`)
counts `inv.paidAmount`, and the voucher loop (`:96-118`) counts the full receipt, so every bill settled
through a payment voucher appears twice. The same file also books `DEPOSIT` / `WITHDRAWAL` / `TRANSFER`
(`:193-205`) as investing inflows/outflows, so moving cash between the drawer and the bank appears to
create and destroy money in `netCashFlow` and `closingLiquidBalance`.

**Fix** Mirror the allocation-suppression logic `cashBankCalculator` already has
(`paymentAllocations` → `legacyPartyVoucherReceipts` fallback), exclude non-sale/return documents, and
exclude internal contra transfers from operating totals (or net them to zero). **S**

---

## 3. P1 — wrong data or broken invariants

### U3. Unallocated advances are swallowed — **R + C**

`src/services/db/partyStorage.ts:428-432` (and `:729-733`, supplier mirror at `:511-515`, `:741-745`):

```ts
const advancePaise = Math.max(0, allReceiptTotalsPaise - invoicePaidTotalPaise - openingAllocatedPaise);
balancePaise -= (openingAllocatedPaise + advancePaise);
```

`invoicePaidTotalPaise` includes **upfront POS payments that have no voucher**. A customer who pays
₹1,000 cash at the counter and later hands over a ₹500 advance shows ₹0 due instead of ₹500 credit.
`src/components/Parties/partyPassbook.ts:292-295` repeats the same clamp, so the khata and the passbook
agree on the wrong number.

**Fix** Offset vouchers against documents via `paymentAllocations` / `sourceDocumentId`, falling back to
the party-aggregate only for legacy unlinked vouchers — i.e. the same suppression `cashBankCalculator`
already implements. **M**

### U4. GSTR-3B and balance-sheet ITC include the wrong documents — **R + C**

`src/components/Reports/utils/reportAggregations.ts:351-353` filters only cancelled / credit / debit
notes, so `ESTIMATE`, `SALES_ORDER` and `DELIVERY_CHALLAN` (quotes that carry tax fields) inflate
Table 3.1 outward tax. `:385-387` includes `PO`, `CHALLAN` and purchase `RETURN` documents in Eligible
ITC, so a purchase return **increases** claimable credit instead of reducing it. Both call sites pass raw
arrays (`src/components/Reports/categories/GstTaxComplianceCategory.tsx:122`,
`src/core/accounting/balanceSheetCalculator.ts:108`), so the balance-sheet ITC figure is affected too.

**Fix** Exclude quotes/challans from outward supplies; exclude `PO`/`CHALLAN` from ITC and subtract
purchase-return tax. **S**

### U5. Stock is not restored when a bill is cancelled — **R + C**

`src/services/db/invoicePurchaseStorage.ts:169-177`: the update path always calls
`revertInvoiceStockAdjustment(current, prevInvoice.items, invoice.items, …)`. Cancelling via
`saveInvoice({ ...prev, isCancelled: true })` keeps `items` identical, so the revert is a no-op and the
goods stay deducted; a **new** document created already-cancelled still decrements stock. `savePurchase`
has the same gap for `BILL` and `RETURN` (contrast the `isChallan` transition handling at `:459-473`).

**Fix** Handle the `isCancelled` transition explicitly on both save paths (skip decrement on create;
restore on cancel), and add cancellation tests to `inventoryConstraints`. **S**

### U6. Deleting a party silently drops their receivables — **R + C**

`src/services/db/partyStorage.ts:322` deletes with no reference check; `balanceSheetCalculator.ts:86-104`
builds receivables from **party** `currentBalance` and only falls back to invoice balances when the party
total is exactly 0. `App.tsx:1319-1328` says the delete "removes them from your active contacts list".

**Impact** A customer owing ₹50,000 is deleted while other customers also owe money → the ₹50,000
disappears from the dashboard, balance sheet and party lists, while the invoice and its GST liability
remain. No undo, and it contradicts the workspace rule "never delete records referenced by real bills".

**Fix** Block the delete when unpaid documents or advances reference the party, or require an explicit
`delete anyway — ₹X outstanding` confirmation; fix the dialog copy. **M**

### U7. Deleting a bank account orphans its balance — **R + C** *(mechanism refined during cross-check)*

`src/services/db/financialStorage.ts:204-212` guards only `ACC_CASH`. Documents keep their
`bankAccountId`, so `cashBankCalculator.ts:165`, `:195`, `:383-390` continue to accumulate into
`balancesPaise[deletedId]`, which no longer has an account row — the money leaves the per-account totals
while the ledger row still prints the deleted account's stored `bankAccountName`, and the same happens
to contra transfers and vouchers. Net effect: balances and statements disagree with no explanation.

**Fix** Refuse deletion while expenses, invoices, purchases, vouchers or cash/bank transfers reference
the id; offer reassignment to another account; audit the delete. **M**

### U8. Backups leak the CouchDB URL and adopt it silently — **R + C** (security)

- `src/services/db/backupRestoreStorage.ts:49-95` writes the raw `getStoredRemoteUrl()` into
  `syncRemoteUrl` — no redaction, although `redactSyncUrl()` exists in `src/core/utils/syncUrl.ts:6-30`.
- `DatabaseBackupModal.tsx:286-306` shares that JSON via WhatsApp / clipboard.
- `backupRestoreStorage.ts:435-437` calls `pouch.startSync(data.syncRemoteUrl)` automatically on
  `REPLACE` restore (or when the device has no link).
- `src/core/backup/backupEngine.ts:192-200` only verifies the checksum `if (bundle.checksum)` — an empty
  checksum silently skips integrity checking.

**Impact** Credentials for the shop's cloud replica travel inside a shareable file, and restoring a file
received from someone else points the device at *their* CouchDB, which then receives the whole business
database on the next replication.

**Fix** Redact userinfo on export; require a non-empty checksum; never adopt a sync link silently —
show the host and require confirmation, then audit the adopted link. **S/M**

### U9. Backup coverage gaps — **R + C**

`src/core/backup/backupEngine.ts:32-60` (`DatabaseBackupData`) and
`src/services/db/backupRestoreStorage.ts:69-95` carry invoices, purchases, items, parties, vouchers,
expenses, adjustments, bank accounts, cash/bank txns, categories, party groups/categories, employees,
attendance, employee ledger, salary payments and audit logs — but **not** `loans`, `loanTransactions` or
`units`. `createDatabaseBackupAsync()` (`:35-39`) awaits `ensureLoaded()` then delegates to a builder
that uses `auditTrail.getRecordsSync()` (`auditTrail.ts:351-353`), which returns only the in-memory
retention window (`maxInMemoryRecords`).

**Impact** Restoring on a new device (or `REPLACE`) silently loses all loan/advance records and custom
units; older audit records are absent from the "full" backup.

**Fix** Add `loans`, `loanTransactions`, `units` (+ counts) to the backup schema and restore path, and
page the full audit trail in the async backup. **M**

### U10. Sync stays dead after a tier-2 repair — **R + C**

`src/services/pouchdb.ts:1276-1289` `releaseLocalHandles()` cancels `syncHandler` and nulls it;
`destroyLocalDb()` (`:1300`) calls it. `repairLocalDatabase()`'s `finally` (`:1434-1441`) restarts the
**changes** listener and sets `status: this.shouldSync() ? 'syncing' : 'offline'` — but never calls
`startSync()`.

**Impact** After a repair, two-way replication is dead while the UI says "syncing": local edits are
never pushed and remote changes never arrive until the app is restarted or the user reconnects manually.

**Fix** In that `finally`, restart sync when `shouldSync()`: `const saved = getStoredRemoteUrl(); if (saved) void this.startSync(saved);` **S**

### U11. A 409 leaves a tombstone beside a live document — **R + C**

`src/services/pouchdb.ts:1672-1688` writes the tombstone, then `:1684-1689` does
`get(docId)` → `remove(existing)`. A replication landing in between makes `remove` throw 409, which is
rethrown; `deleteDoc()` (`:1693-1712`) then **skips** the retry queue for 409 (`if (!is409) enqueueWrite(...)`).

**Impact** The document survives next to its tombstone; a later pull can resurrect the record the user
deleted, and the tombstone keeps propagating.

**Fix** Catch 409 on both the tombstone `put` and the `remove`, re-read the latest `_rev` and retry
(bounded), and enqueue on final failure. **S**

### U12. Payroll records leak across databases — **R + C**

`src/services/db/syncStorage.ts:216-237` lists the keys cleared when the active database changes —
loans, units and tombstones are included, but `EMPLOYEES`, `EMPLOYEE_ATTENDANCE`, `EMPLOYEE_LEDGER`
and `SALARY_PAYMENTS` are not.

**Impact** Switching to Demo Mode or another remote DB leaves payroll data in `localStorage`; the next
reconcile treats it as local unsynced work and pushes it into the new database (and its CouchDB).

**Fix** Add the four keys to `SYNCED_KEYS`. **S**

---

## 4. P2 — robustness

### U13. Audit gaps and a wrong `previousSnapshot` — **R + C**

- `src/services/db/financialStorage.ts:139-270`: `saveExpense`, `deleteExpense`, `saveBankAccount`,
  `deleteBankAccount`, `saveCashBankTransaction`, `deleteCashBankTransaction` contain **no** `logEvent`.
- `src/services/db/settingsStorage.ts:164-182` `saveSettings()` (negative-stock flag, due days,
  round-off, company) writes no audit event.
- `src/services/db/partyStorage.ts:154`: `list[idx] = savedGroup` happens **before**
  `previousSnapshot: list[idx]` — so every group/category update logs the new value as the old one.

**Impact** Money-moving registers can be edited or deleted with a clean-looking, hash-verified trail
that shows nothing; the trail also misreports what changed for party groups.

**Fix** Emit `EXPENSE`, `BANK_ACCOUNT`, `CASH_BANK_TXN`, `SETTINGS` create/update/delete events with
before/after snapshots, and capture `const prev = list[idx]` before mutation. **M**

### U14. UTC "today" — **E + C**

61 production occurrences of `toISOString().split('T')[0]`, no local-date helper anywhere:
`cashBankCalculator.ts:63` (`todayStr` — drives "today's inflow/outflow"),
`CreateInvoiceModal.tsx:53`, `TableGridInvoiceModal.tsx:216-232` (date **and** due-date offset),
`ExpenseFormSheet.tsx:72`, `CashBankTransferModal.tsx:43`, `AddEditBankAccountModal.tsx:76`, …

Proof with `TZ=Asia/Kolkata`:
`new Date('2026-12-01T00:30:00+05:30').toISOString().split('T')[0]` → `2026-11-30`; a +15-day due date
→ `2026-12-15` instead of `2026-12-16`.

**Impact** A shop billing before 05:30 gets yesterday's date; on the 1st of a month that is the previous
month → the invoice lands in the wrong GST period and GSTR totals. Due dates come out a day short, and
"today" totals reset at 05:30 local instead of midnight.

**Fix** Add `toLocalISODate(date = new Date())` + `addDaysLocal()`, replace all 61 sites, and add a
`TZ=Asia/Kolkata` regression test. **M**

### U15. Two full replica scans per write and per refresh — **R + C**

`pouchdb.ts:1629` (`persistDoc`) and `:1697` (`persistDelete`) call `refreshConflicts()`;
`refreshConflicts()` (`:2023-2029`) → `getConflicts()` (`:1974`) → `purgeRedundantConflicts()` (`:1896`)
which runs `allDocs({ include_docs: true, conflicts: true })` — and then `getConflicts()` scans again.
Every save, delete, and Data & Sync refresh deserialises the entire replica twice.

**Fix** Debounce the post-write sweep, and run one scan that returns rows first and fetches full docs
only for ids whose `_conflicts` is non-empty (or sweep only the ids changed since the last sweep). **S/M**

---

## 5. P3 — quality

### U16. Type safety at the money/sync boundary — **R + C**

203 `as any` in non-test source (697 including tests). `eslint.config.js:45` sets
`@typescript-eslint/no-explicit-any: 'warn'` globally; `:59` makes it `error` only for `src/core/**`.
Gate result: 1405 warnings, 0 errors.

**Why it matters here** `services/db` and `pouchdb.ts` are exactly where `any` hides field-shape drift —
the class of defect behind this week's dropped `bankAccountId` on expense edit and the phantom conflicts.

**Fix** Ratchet the rule to `error` for `src/services/db/**` and `src/core/accounting/**`, draining
warnings incrementally. **L**

### U17. Coverage exists but is not a gate — **R + C** *(corrected during cross-check)*

`package.json` does define `"coverage": "vitest run --coverage"` with `@vitest/coverage-v8`, so the
earlier claim of "no coverage script" was wrong. But `vitest.config.ts:25-46` sets **no thresholds**, and
the gate (`npm run test:all`) does not run coverage at all. `cashBankCalculator.ts` — ~800 lines of money
rules — has 16 tests and zero mentions of `isCancelled`, `CREDIT_NOTE` or `RETURN`, which is precisely
how U1 shipped.

**Fix** Run coverage in the gate with a modest global floor and a higher floor for
`src/core/accounting/**` + `src/services/db/**`. **S**

---

## 6. Recommended order of work

**Sprint 1 — stop wrong money (U1, U2, U3, U4, U5).** All five are same-file or two-file fixes and can
share one regression suite: cancelled sale, cancelled bill, sales return, purchase return, upfront-paid
invoice + separate advance, quote/challan in GSTR-3B. Nothing else in this report matters while these
report wrong numbers.

**Sprint 2 — make data recoverable (U9, U8, U11, U10, U12).** Backup completeness first (you cannot
recover from anything else without it), then the credential/auto-sync boundary, then the two silent
sync failures.

**Sprint 3 — delete guards (U6, U7).** Both are "one wrong tap, no undo". Block deletion when
referenced, or make the consequence explicit and audited.

**Sprint 4 — audit trail and dates (U13, U14, U15).** The trail is used as a trust feature; gaps and the
`previousSnapshot` bug undermine the claim. The UTC fix protects GST period boundaries.

**Sprint 5 — quality ratchets (U16, U17).** Do these as the guard that stops Sprint 1's class of bug
from recurring.

Deliberately **not** in this report: framework/upgrade suggestions, styling nits, and "nice to have"
features. Everything listed has a code citation and a user-visible consequence.

---

## 7. Areas audited with nothing found

- GST calculator, inclusive/exclusive pricing, `core/money.ts` paise arithmetic.
- `stockEngine` centralisation and `getAllowNegativeStock()` clamping/negative paths.
- Party balance maths beyond U3 (signed opening balances, cancelled invoices, unallocated receipts);
  `syncAllPartyBalances` writes only when a balance actually changes.
- Backup restore safety: pre-restore verified snapshot, rollback, and audit event are all present.
- Word-level catalog search (`InventoryView.tsx:361`, `PartiesView.tsx:291`).
- Thermal/ESC-POS wrapping, 58 mm cut guard, print privacy (`showPartyBalance`, hidden buy prices).
- Audit chain internals: RFC 8785 preimage, SHA-256 chaining, FIFO mutex, epoch verification.
- Write queue, `conflictPolicy`, `derivedFields` helpers.
- Form edit hydration for party/item/bank/employee/loan/expense sheets.
- Bundle health: 522 KB main chunk, 7.7 MB total with lazy chunks.

---

## 8. Appendix — reproducing U1 in 30 seconds

```ts
// src/__tests__/scratch.test.ts, then delete
import { computeCashBankSummary } from '../core/accounting/cashBankCalculator.ts';
const accounts = [
  { id: 'ACC_CASH', accountName: 'Cash in Hand', accountType: 'CASH', openingBalance: 0 },
  { id: 'BANK1', accountName: 'SBI', accountType: 'BANK', openingBalance: 0, isDefault: true },
] as any[];
const doc = (extra: object) => ({
  date: '2026-12-10', createdAt: '2026-12-10T10:00:00.000Z',
  grandTotal: 1000, paidAmount: 1000, balanceAmount: 0,
  paymentStatus: 'PAID', paymentMode: 'CASH', ...extra,
});
console.log(computeCashBankSummary({ accounts,
  invoices: [doc({ id: 'I1', invoiceNumber: 'INV/1', invoiceType: 'TAX_INVOICE', isCancelled: true })],
  purchases: [], expenses: [], vouchers: [], transactions: [] }).totalCashBalance); // 1000, expected 0
```

Same table as U1 applies for `CREDIT_NOTE`, purchase `RETURN`, and a cancelled `BILL`.
