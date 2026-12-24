# Vyapar Books PRO — Comprehensive Codebase & Architecture Guide

> **Target Audience:** Teamwork Multi-Agent Teams, SWE Implementers, Reviewers, and Auditors.  
> **Purpose:** Rapid onboarding, comprehensive mental model of system architecture, data flows, and non-negotiable invariants.

---

## 1. High-Level Overview & Tech Stack

**Vyapar Books PRO** is an offline-first GST billing, inventory management, point-of-sale (POS), and double-entry accounting application built for Indian SMEs, retail counters, and distributors.

### Technology Stack
- **Frontend / Runtime:** React 18, TypeScript 5.5, Vite 5.4, Tailwind CSS 3.4.
- **Persistence:** LocalStorage (fast key-value cache), IndexedDB (browser storage), and PouchDB 9.0 (CouchDB 2-way continuous cloud synchronization).
- **Security & Compliance:** Web Crypto API (SHA-256 chained MCA audit logs, PBKDF2 PIN hashing) and Role-Based Access Control (RBAC).
- **Cross-Platform Delivery:**
  - **Android:** Native WebView shell compiled via standalone Android build tools (`aapt2`, `kotlinc`, `d8`, `apksigner` with static keystore).
  - **PWA:** ServiceWorker offline caching, Web App Manifest, and Debian Nginx tarball distribution.
  - **Desktop (Planned / Scaffolding):** Tauri (Rust webview).

---

## 2. Directory Structure & Module Map

```
gst-billing-app/
├── AGENTS.md                  # Critical project invariants & engineering guardrails
├── CODEBASE_GUIDE.md          # This comprehensive guide
├── package.json               # Dependencies, scripts, and semver
├── public/                    # Static web assets (icons, manifest.json, sw.js, version.json)
├── android-native/            # Android native app shell & build tools
│   ├── app/src/main/assets/   # Bundled web assets synced for native offline runtime
│   ├── app/src/main/res/      # Android resource definitions & drawables
│   ├── keystore/              # Static release keystore (app-key.keystore)
│   └── build/                 # Staged compilation outputs
├── dist-android/              # Signed release APK (GSTBilling-Vyapar.apk) & SHA-256
├── dist-pwa/                  # Packaged PWA distribution archive (vyapar-pwa.tar.gz)
├── scripts/                   # Build, test, and release automation scripts
│   ├── build-apk.sh           # Standalone Android APK compilation and signing
│   ├── package-pwa.sh         # Production PWA packaging with checksums
│   └── generate-version.sh    # Syncs version.json & sw.js with package.json
└── src/
    ├── main.tsx               # Application bootstrap & DOM mount
    ├── App.tsx                # Master container, tab routing, lazy imports, modals
    ├── core/                  # Pure, zero-dependency domain engines (must never import from src/components)
    │   ├── gst/               # GST calculator, validator (Luhn Mod-36), state codes
    │   ├── inventory/         # Stock decrement/increment engine & constraints
    │   ├── accounting/        # Double-entry ledger vouchers & daybook rules
    │   ├── parties/           # Shared party/passbook types (passbookTypes.ts)
    │   ├── posting/           # Pure posting preparation & plans (invoicePostingPreparation.ts, invoiceStockPlan.ts)
    │   ├── reports/           # Pure report aggregations (reportAggregations.ts)
    │   ├── security/          # RBAC roles & access permissions
    │   ├── settings/          # Dashboard quick-action catalog & normalization
    │   └── utils/             # Formatters (INR ₹, dates), number-to-words (Lakhs/Crores)
    ├── models/                # TypeScript data schemas & entity contracts (must never import from core/services/components)
    │   ├── invoice.ts         # Invoice, InvoiceItemEntry, PaymentMode, PaymentStatus
    │   ├── documentGrid.ts    # DocumentGridRow, GridRow, PurchaseGridRow
    │   ├── party.ts           # Party (Customer/Supplier), balances, contact details, PartyGroup, PartyCategory
    │   ├── item.ts            # InventoryItem, StockAdjustment, units, pricing
    │   ├── purchase.ts        # PurchaseBill, PurchaseItemEntry, ITC eligibility
    │   ├── voucher.ts         # Voucher (Receipt, Payment, Journal, Contra), entries
    │   └── company.ts         # CompanyProfile, GSTIN, bank details, thermal settings
    ├── services/              # Stateful platform services & persistence
    │   ├── db.ts              # Primary storage coordinator & repository layer
    │   ├── db/writeQueue.ts   # Durable write-retry queue with exponential backoff & health
    │   ├── pouchdb.ts         # PouchDB / CouchDB continuous 2-way sync
    │   ├── conflictManifest.ts # Read-only conflict review manifest/backup builder
    │   ├── conflictDiff.ts    # Conflict field diffing and sensitive-value redaction
    │   ├── auditTrail.ts      # MCA-compliant SHA-256 tamper-evident audit logger
    │   ├── pinSecurity.ts     # Salted PIN hashing & user verification
    │   └── updateService.ts   # OTA updater & version checker
    ├── components/            # UI Views & Modal components
    │   ├── Dashboard/         # Executive metrics & quick-action cards
    │   ├── POS/               # QuickBillingView & quickBilling/ hooks (usePosCart, usePosCatalog, useHeldBills, usePosTotals)
    │   ├── Invoicing/         # TableGridInvoiceModal, CreateInvoiceModal, InvoicePrintModal
    │   ├── Challans/          # DeliveryChallansView (Rule 55 goods transport & 1-tap conversion)
    │   ├── Inventory/         # InventoryView, ItemDetailSheet, ItemFormModal, MarginAlertsModal, adjustments
    │   ├── Parties/           # PartiesView, AddEditPartyModal, usePartyPassbook, VoucherEditorModal
    │   ├── Purchases/         # PurchasesHubView, TableGridPurchaseModal, SimplifiedPurchaseModal
    │   ├── Accounting/        # DaybookView, CashBankManagementView
    │   ├── Reports/           # BusinessReportsView, GSTR-1, GSTR-3B, Stock Summary
    │   ├── Settings/          # CompanySettingsView, ItemSettingsTab, PrintSettingsView
    │   ├── Update/            # AppUpdateModal, AppUpdatePrompt (OTA update auto-prompt & modal)
    │   └── Navigation/        # NavigationMenuHubView, BottomNav, TopHeader
    └── __tests__/             # Comprehensive Vitest integration & stress suites
```

---

## 3. Core Business Engines (`src/core/`)

### A. GST Engine (`src/core/gst/`)
- **`pricing.ts`**: Bidirectional synchronization between GST-exclusive rates and GST-inclusive rates (`exclusiveFromInclusive`, `inclusiveFromExclusive`).
  - Supports `priceMode` (`'EXCLUSIVE' | 'INCLUSIVE'`).
  - Inclusive rate covers GST only; CESS is added on top.
  - Discount base follows the active price mode.
- **`calculator.ts`**: Pure calculation of taxable value, CGST, SGST, IGST, Cess, and Half-Up round-off.
  - Determines **Intra-State vs Inter-State** by comparing company `stateCode` with party/POS `stateCode`.
  - Intra-State: Split equally (50/50) between CGST and SGST.
  - Inter-State: 100% IGST.
- **`validator.ts`**: Validates 15-character Indian GSTIN strings using regex and **Luhn Mod-36 checksum algorithm**.
- **`stateCodes.ts`**: Official master list of all 38 Indian State and Union Territory 2-digit GST codes.

### B. Inventory & Stock Engine (`src/core/inventory/stockEngine.ts`)
- **Centralized Stock Routing**: All stock changes (sales invoices, invoice edits, deletions, purchase bills, stock adjustments) MUST pass through `stockEngine.ts`.
- **Delivery Challan & Non-Sale Documents**: Delivery Challans (Rule 55), Quotations/Estimates, and Sales Orders are strictly non-sale documents. Saving or deleting them bypasses inventory stock adjustments and party ledger postings. Stock decrements and receivable balances are only posted when the document is converted into a Tax Invoice.
- **Cancellation Stock Transitions (`invoicePurchaseStorage.ts`)**: Stock moves on the *cancellation edge*, not just on edit. For invoices (sale + `CREDIT_NOTE`) and purchase bills (`BILL` + `RETURN`): create-active applies the effect, create-cancelled applies nothing, `active → cancelled` reverses the original effect (restores stock for a sale/bill, re-deducts for a credit note/return), `cancelled → active` re-applies it, and active→active edits keep the revert-then-apply path. Cancelling a document whose `items` are unchanged must never be a silent no-op. Auto-registration of new purchased items is skipped for cancelled bills.
- **Purchase Challan (Goods Receipt Note / GRN Mode)**: Inward Purchase Challans (`purchaseType === 'CHALLAN'`) immediately increment physical inventory stock upon goods receipt. They strictly do NOT post accounts payable to the supplier ledger (vendor payable balance remains unchanged). When converted into a Purchase Bill via 1-tap conversion, the resulting bill records the supplier payable liability and double-entry accounting vouchers while skipping duplicate stock incrementation (since stock was already received on the challan). Cancelling or deleting an unconverted Purchase Challan decrements/reverts the received stock without affecting vendor ledger balances. Deleting a converted bill preserves the physical stock brought in by the source challan.
- **Negative Stock Configuration**:
  - Controlled by `db.getAllowNegativeStock()` and `allowNegativeStock` parameter.
  - **When disabled (`false`)**: Decrement operations clamp available stock at `0` to prevent negative quantities.
  - **When enabled (`true`)**: Decrements drop past zero (e.g. `10 - 15 = -5`).
- **Units & Sub-Unit Semantics** (see `.agents/skills/vyapar-inventory-units/SKILL.md`):
  - `item.unit` is the user-facing **billing/primary unit** (e.g. `BAG`); `item.subUnit` is the **stock unit** (e.g. `KG`); `item.subUnitFactor` = stock units per primary unit (`1 BAG = 40 KG` → `40`).
  - `currentStock` and `minStockAlert` are stored in the **stock (sub) unit**. Prices (`salePrice`, `purchasePrice`, tiers) are per **primary unit**.
  - Conversion helpers: `convertQuantityToBase` / `convertQuantityFromBase` / `getLineBaseQuantity(line, item)`. Aggregations (reconcile, stock audit, COGS, valuation) must use `getLineBaseQuantity` for transaction lines — never raw `line.quantity` against `currentStock`.
  - **Snapshot Priority Invariant (P1)**: `getLineBaseQuantity(line, item)` checks `line.subUnitQuantity` first (finite number > 0) before evaluating item sub-unit/factor. Historical transaction quantities remain invariant even if the catalog item's subUnit or factor is modified or removed.
  - **Unit Conversion Lock Invariant (P2)**: Modifying or adding `subUnit` or `subUnitFactor` on an item with existing stock movements (`itemHasStockMovements`) is strictly blocked and throws `UnitConversionLockedError` in `db.saveItem` (bypassable via `allowUnitConversionChange: true`). Renaming primary `unit` is blocked (`canRenameItemUnit`) unless the item has no sub-unit or every matched movement line carries a valid `subUnitQuantity` snapshot. In `ItemFormModal`, locked unit/sub-unit fields are disabled and display a lock hint.
  - **Stock Adjustment Snapshot (P3)**: `StockAdjustment.baseQuantity` captures the stock-unit quantity snapshot at entry time via `db.saveStockAdjustment`. `applyStockAdjustmentRecord` and aggregations in `inventoryStockAuditor.ts`, `InventoryView.tsx`, and `ItemDetailSheet.tsx` prefer `adj.baseQuantity` when finite.
  - **GST UQC Mapping (P4)**: `src/core/gst/uqc.ts` (`toUqc`) maps item units to standard GST Unit Quantity Codes (DOZEN→DOZ, PKT→PAC, HOURS/DAYS→OTH) for GSTR-1 Table 12 and e-Invoicing with fallback to `OTH` for service HSNs and `NOS` for goods.
  - Purchase price updates normalise the line price to per-primary-unit (`40 KG @ ₹10` → `purchasePrice 400/BAG`). The purchase modal's catalog Sale Price field stays in the active line unit and is recomputed on unit change; catalog writes compare with a `< 0.005` tolerance.
  - UI displays primary quantity first with a stock-unit hint (`2.5 BAG (100 KG)`), formatted via `formatQuantity(value, 4)`.
  - `StockDiscrepancyRecord` keeps base-unit fields for reconciliation plus `*Primary` fields (`recordedStockPrimary`, `computedStockPrimary`, `variancePrimary`, …) for display in `InventoryStockAuditorPanel`.
  - **Secondary-Unit Pricing Helper (`src/core/inventory/unitPricing.ts`)**: Pure helpers `isSubUnitSelected`, `convertPrimaryPriceToUnit`, `getItemTierPrimaryPrice`, and `resolveUnitLinePricing` convert primary-unit catalog prices and MRP to sub-units (dividing by finite `subUnitFactor > 0` with trimmed case-insensitive unit matching) while reusing `exclusiveFromInclusive` / `inclusiveFromExclusive` from `src/core/gst/pricing.ts`. Used by `InvoiceItemModal` for catalog selection, unit switching (`BAG ↔ KGS`), and tier switching without snapping back to primary-unit rates. Opening an existing bill line preserves its historical stored price.
  - **Canonical Stock Valuation (`src/core/inventory/stockValuation.ts`)**: Pure `computeItemStockValuation` and `computeCanonicalStockValuation` exclude disabled/inactive items, value only positive stock (negative/zero stock count for alerts without subtracting valuation), convert base stock to primary units via `convertQuantityFromBase`, and accumulate rounded item valuations in integer paise so `InventoryView`, `aggregateStockValuation()`, `computeTradingProfitAndStockSummary()` closing stock, `InventoryStockCategory`, and the Reports Hub card always match exactly. `InventoryStockCategory` displays quantities formatted to at most 3 decimals (`formatQuantity(stock, 3)`) and shows active item counts instead of summing mixed units.

- **Margin-Erosion Alerts (`src/core/inventory/marginAlerts.ts`, `src/components/Inventory/MarginAlertsModal.tsx`)**:
  - Pure module exporting `DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT` (5%), `DEFAULT_TARGET_MARGIN_PERCENT` (15%), `computeItemMargin`, `suggestSalePriceForTarget`, `isMarginAlertIgnored`, `getMarginAlerts`, `diffPurchasePriceChanges`, and `getMarginAlertsAfterPurchase` using GST-exclusive `purchasePrice` and `salePrice`. Items with `marginAlertIgnoredFor: { purchasePrice, salePrice }` matching their current prices (within `< 0.005`) are suppressed until either price changes.
  - `MarginAlertsModal` lists active non-ignored items with positive purchase & sale prices below the margin threshold, sorted ascending by margin percent then name, with an editable suggested sale price input (prefilled at `15%` target margin), a `Set sale price` action (updating `salePriceInclusive` when GST is active and clearing `marginAlertIgnoredFor`), and an `Ignore` action (persisting `marginAlertIgnoredFor` on the item). `ItemFormModal` preserves `marginAlertIgnoredFor` when editing without price changes and clears it when `purchasePrice` or `salePrice` changes.
  - `InventoryView` subscribes to `db` changes inside `useEffect` (no render-time storage reads) and renders a compact alert banner above the catalog when alerts exist; `App.tsx handleSavePurchase` diffs items before/after `db.savePurchase` and shows a non-blocking toast when price changes push items below the threshold.

- **One-Tap Reorder (`src/core/inventory/reorderEngine.ts`, `src/components/Inventory/ReorderModal.tsx`)**:
  - Pure engine exporting `buildReorderSuggestions` and `groupReorderSuggestionsBySupplier` for active low/out-of-stock items (`isItemNeedingRestock`), scanning active inward purchases (`BILL`, `CHALLAN`, or legacy bills with `purchaseType` omitted; excluding `PO`/`PURCHASE_ORDER`, `RETURN`/`PURCHASE_RETURN`, `noteType: 'D'`, and cancelled docs) newest first (`date`, then `createdAt`), matching `itemId` or trimmed case-insensitive `name` when `itemId` is absent, with sub-unit rate normalization and fallback to `item.purchasePrice`.
  - `ReorderModal` opens from Inventory's `Reorder` button (placed in a non-wrapping button row alongside `Need Restock` in `stock-valuation-card`, visible only when `lowStockCount > 0`), groups lines by supplier (`No supplier history` group disabled), builds normalized `purchaseType: 'PO'` drafts via `calculateInvoice` + `normalizePurchaseLineItem`, and saves via `db.savePurchase` without touching stock.

- **Purchase Order Thermal Print (`src/core/printer/escpos.ts`, `src/core/printer/escposBinary.ts`, `src/core/utils/thermalReceiptText.ts`, `src/core/utils/purchaseDocumentPrinter.ts`, `src/components/Printing/ThermalPrintSheet.tsx`, `src/components/Printing/PurchaseOrderThermalPrintModal.tsx`, `SimplifiedPurchaseModal.tsx`)**:
  - `ThermalReceiptData` accepts optional `partyLabel` and item `unit`; both `formatThermalReceiptText` and `buildThermalReceiptBinary` support `options.showAmounts === false` (defaults unchanged/byte-identical) to emit store header, title, meta, party (`partyLabel || 'Customer'`), item names + qty/unit, and terms without any rates, taxes, totals, payment lines, or UPI QR.
  - `ThermalPrintSheet` is the single shared in-app thermal preview/print/share sheet (58/80mm width toggle persisted to `printer_paper_width`, optional `initialWidth`, `buildBinary`, `onSystemPrint`, `shareEnabled`, `backPriority`, Bluetooth/Web-Bluetooth ESC/POS print, share-as-image, A4/system fallback, back navigation); `ThermalPrintModal` (invoices), `PurchaseOrderThermalPrintModal` (POs, no UPI QR, `showAmounts: false`, A4 fallback via `printPurchaseBill`), and `PaymentReceiptSlipModal` (payment slips, custom `EscPosBuilder` `buildBinary`, `shareEnabled: false`, `onSystemPrint` via `buildPaymentSlipHtml`) are thin wrappers over it.
  - `SimplifiedPurchaseModal`'s `[data-testid="po-thermal-print"]` button and `PurchaseOrdersView`'s `Thermal Print` menu item both open `PurchaseOrderThermalPrintModal` instead of the system print dialog; `generatePurchaseOrderThermalHtml` / `printPurchaseOrderThermal` remain exported.

- **Purchase Rate History & Supplier Comparison (`src/core/inventory/purchaseRateHistory.ts`, `src/components/Inventory/PurchaseRateHistoryModal.tsx`, `ItemDetailSheet.tsx`)**:
  - Pure module exporting `buildPurchaseRateHistory` (active `BILL`/`CHALLAN` lines, sub-unit rate normalization, simple-average `avgRate`, newest-first timeline) and `compareRatesBySupplier` (sorted ascending by `lastRate`).
  - `ItemDetailSheet` shows a `Last buy` hint and `trending_up` button opening `PurchaseRateHistoryModal`, both gated by `isBuyPriceVisible(item.id)`.

- **Overdue Collections Queue (`src/core/accounting/collectionsQueue.ts`, `src/core/utils/collectionFollowups.ts`, `src/components/Parties/CollectionsModal.tsx`)**:
  - Pure queue builder exporting `buildCollectionsQueue`, `buildCollectionReminderMessage`, and `summarizeCollectionsQueue` (skipping cancelled/CN/non-sale/settled/walk-in docs, reusing `aging.ts`).
  - Immutable follow-up state helpers (`snoozeParty`, `clearSnooze`, `setFollowupNote`, `isSnoozed`) persisted under `localStorage` key `gst_collection_followups`.
  - `CollectionsModal` opens from the `Collections` chip in `PartiesView`'s receivables card when the queue is non-empty, supporting one-tap WhatsApp reminders (`buildWhatsAppSendUrl`), 7-day snooze with `Show snoozed (N)` toggle, and inline follow-up notes.

- **Purchase Order Actions & PO → GRN Conversion (`src/core/utils/documentConversion.ts`, `src/components/Orders/PurchaseOrdersView.tsx`, `src/models/purchase.ts`)**:
  - `canConvertPurchaseOrderToChallan` / `convertPurchaseOrderToChallan` convert a pending, unconverted PO into a `CHALLAN` (`challanStatus: 'RECEIVED'`, `PURCHASE_CHALLAN` number series, cloned item IDs, `paidAmount: 0`, `balanceAmount: 0`, `paymentMode: 'CREDIT'`, `paymentStatus: 'UNPAID'`, `paymentSplits: []`, `convertedFromPoId/Number`), incrementing stock once with zero supplier payable posting, and marking the source PO `isConverted: true`, `orderStatus: 'FULFILLED'`, `convertedToChallanId/Number`. Subsequent GRN → Bill conversion skips duplicate stock incrementation.
  - `PurchaseOrdersView` cards expose inline Escape/back-dismissible menus for Print (`A4 Print` via `printPurchaseBill`, `Thermal Print` opening `PurchaseOrderThermalPrintModal`) and Status changes (`Cancel PO` / `Mark Fulfilled` when pending, `Reopen PO` clearing `isCancelled` when cancelled or unconverted fulfilled; hidden once converted), plus `Receive GRN` alongside `Inward Bill` (both hidden after either conversion, badge displays `GRN (#...)` or `Inwarded (#...)`).

### C. Double-Entry Accounting & Ledger (`src/core/accounting/`, `src/components/Parties/usePartyPassbook.ts`, `src/core/utils/systemParties.ts`)
- **Signed Party Balances**:
  - `TO_RECEIVE` / Customer receivable: Positive balance (`+`).
  - `TO_PAY` / Supplier payable / Customer advance: Negative balance (`-`).
- **Passbook Baseline Invariant**:
  - The `OPENING` transaction entry MUST ALWAYS be anchored at **index 0** as the starting baseline in the passbook ledger statement. Subsequent sales, purchases, and vouchers calculate running balances chronologically from this baseline.
- **Deterministic Passbook Ordering & `totalPaid` Invariant**:
  - `comparePassbookEntries` is a total order that sorts strictly by each entry's own stored fields (no linked-document anchoring or repositioning). After the `OPENING` baseline rule (first ascending, last descending on the same date), entries sort by their own business `date`, then tie-break by their own `createdAt`, then document-priority (`SALE`/`PURCHASE` before `PAYMENT_IN`/`PAYMENT_OUT`, normal `SALE` before `CREDIT_NOTE` on identical timestamps), then `id` — reversed when `descending` is true.
  - Upfront payment vouchers created for new sales invoices, credit-note refunds, and purchase bills are stamped with `createdAt = getLinkedPaymentCreatedAt(doc.createdAt)` (exactly `+1000ms` after the parent document's `createdAt`, keeping the voucher `date` equal to the business date), so in `NEWEST` order the payment naturally displays above its bill and in `OLDEST` order immediately after it. Existing source voucher `createdAt` values are preserved during edits/reconciliation.
  - `totalPaid` is derived from the built passbook rather than from `invoice.paidAmount` / `purchase.paidAmount`: customers sum `credit` on `PAYMENT_IN` entries, suppliers sum `debit` on `PAYMENT_OUT` entries, accumulated in integer paise. This counts standalone/unallocated payment vouchers (advances) and still cannot double count, because the passbook already deduplicates vouchers against direct invoice payments. `totalBilled` stays bills-only.
  - Covered by `src/__tests__/partyPassbookBalance.test.tsx` (plain stored-timestamp comparator, cross-day source-linked payment staying on its own date, `getLinkedPaymentCreatedAt` +1s ordering for sales and purchases, closing balance on the top `NEWEST` row, voucher-only supplier `totalPaid`) plus `customerOpeningBalanceLedger` (same-date sales-before-payments priority when timestamps match).
- **Unallocated Receipt ↔ Invoice Matching (`src/core/accounting/receiptInvoiceMatching.ts`)**:
  - Legacy receipts can have no `paymentAllocations` even though they were the payment for an invoice that is already marked paid. Counting them as advances as well subtracts the same money twice (and the passbook credits both the receipt and the invoice's paid amount).
  - `matchUnallocatedReceipts(invoices, receipts)` pairs each allocation-less receipt with at most one active paid invoice of the same party, the **exact same amount in paise** and the **same calendar date** (greedy, sorted by date then id). `matchUnallocatedPaymentsToPurchases` is the symmetric supplier version.
  - Matched receipts are not advances and matched invoices are excluded from the "unvouchered paid" credits, in both `recalculatePartyBalance`/`syncAllPartyBalances` and `buildPartyPassbook`, so the two stay in parity. Genuine advances (amounts that do not equal any invoice paid amount) are unaffected, and allocated receipts never participate.
- **Single Party Balance Engine (`src/core/accounting/partyBalance.ts`)**:
  - `computePartyBalance(party, { invoices, purchases, vouchers })` is the only implementation of party balance math: opening balance sign rules, unpaid invoices and credit notes, receipt/payment totals, unallocated-receipt matching, opening allocations and explicit/legacy advance fallbacks for customers and suppliers.
  - Every consumer delegates to it: `db.recalculatePartyBalance`/`syncAllPartyBalances` (persist its `net` as `currentBalance`), `computePartyLiveBalance` (passbook), `getPartyTotalBalanceDue`, `computeWalkInVirtualBalance`, and the `usePartyBalance(party)` selector hook used by the purchase header (`Payable (all bills)` / `Advance (all bills)` plus a separate `This bill: ₹X`), the invoice header (`Due (all bills)`), the party card and the party list. The stored `currentBalance` is only a cache of the engine's result.
  - Sign convention (type-independent): `net > 0` = the party owes us (receivable), `net < 0` = we owe the party (payable). `receivable = max(0, net)`, `payable/advance/credit = max(0, -net)`. Every party nets all sides - unpaid sales and credit notes, unpaid purchases and returns/debit notes, receipts, payments and opening balance - so a supplier can carry sales and a customer can carry purchases; `party.type` only affects labels and the inference of a missing legacy opening-balance type.
  - **Link independence**: the balance is ledger-derived - each document enters at its full total minus only the genuinely unvouchered paid portion (direct counter payments), and each active receipt/payment voucher enters at its full amount. Linking, unlinking or over-allocating a voucher is bookkeeping attribution and cannot change `net`; `src/__tests__/partyBalanceLinkIndependence.test.ts` asserts the engine, the passbook final running balance and the persisted balance agree for both representations.
- **Return Ledger & Netting Invariant**:
  - Sales Returns (`CREDIT_NOTE`): In `usePartyPassbook`, Credit Notes post as **Credit** (`credit: inv.grandTotal, debit: 0`), strictly reducing customer receivable balance rather than increasing it.
  - Purchase Returns (`RETURN` / `noteType: 'D'`): Post as **Debit** (`debit: pur.grandTotal, credit: 0`), reducing supplier payable balance.
  - `totalBilled` nets returns (`CREDIT_NOTE` subtracted for customers, `RETURN`/`D` subtracted for suppliers).
  - Returns are excluded from upfront payment derivation (`totalPaidOnInvoices`, `totalPaidOnPurchases`) so return credits are never double-counted as incoming/outgoing cash vouchers.
  - In `PartyPassbookTable`, sales returns display with `assignment_return` icon, `Return #<doc>` title, and `- ₹<amount>` rose styling.
- **System Walk-in Customer Invariant (`systemParties.ts`)**:
  - Canonical system party `SYSTEM_WALK_IN_PARTY_ID = 'CUSTOM_PARTY'`, `name: 'Walk-in Customer'`.
  - Pure virtual balance aggregation (`computeWalkInVirtualBalance`): dynamically aggregates unpaid, non-cancelled retail invoices matching historical walk-in variants without DB migrations.
  - Pinned at index 0 of Customers list with `isSystem: true` and a dedicated `System` badge.
  - Read-only profile: Edit and Delete buttons are strictly hidden; hard-coded deletion guard protects against programmatic deletion.
  - POS Integration: In `SelectPosPartyModal`, selecting the default counter row selects this canonical system party; duplicate walk-in records in the registered customer list are filtered out.
- **Opening Balance Payment Allocation & Allocation-Aware Party Balance Invariant (`partyStorage.ts`, `usePartyPassbook.ts`, `paymentAllocation.ts`, `invoicePurchaseStorage.ts`)**:
  - In `partyStorage.ts` (`recalculatePartyBalance` and `syncAllPartyBalances`) and `partyPassbook.ts`, a receipt/payment is classified as **explicitly allocated** when `paymentAllocations.length > 0` **or** `allocationMode === 'UNALLOCATED'`; only then is its unapplied remainder (`totalAmount - Σ allocations`, integer paise) treated as an advance (`customer balance -= notApplied`, `supplier balance += notApplied`). Vouchers with **no** `allocationMode` (legacy rows, including `paymentAllocations: []`) keep the historical aggregate fallback `max(0, legacyTotals - documentPaidTotal)`, because their amount is already inside the document's `paidAmount`. An upfront POS payment must therefore never cancel a separate advance: only the explicit branch can produce a credit. Receipts linked to opening balance (`OPENING-BALANCE-<partyId>`) reduce party balance without mutating `openingBalance`.
  - In `usePartyPassbook.ts`, `totalVoucherReceipts` / `totalVoucherPayments` count only voucher portions applied to invoices/purchases (excluding `OPENING-BALANCE-`), ensuring upfront unvouchered invoice payments and opening-balance payment vouchers both properly credit the running balance to match `currentBalance`.
  - In `paymentAllocation.ts`, `getOutstandingDocuments` accepts optional `vouchers?: Voucher[]` to net prior active allocations targeting `OPENING-BALANCE-<partyId>` from the opening balance pseudo-doc's `balanceAmount`/`paidAmount`, omitting the pseudo-doc when remaining balance `<= 0.01`.
  - In `invoicePurchaseStorage.ts`, `savePaymentVoucher` pre-validation enforces that allocations to `OPENING-BALANCE-<partyId>` do not exceed the remaining opening balance via the shared helper `getPartyOpeningBalanceAllocationStatus`.
- **Global Keyboard Shortcuts & Tab Navigation Invariant (`src/hooks/useKeyboardShortcuts.ts`, `src/components/Navigation/KeyboardShortcutHelpModal.tsx`)**:
  - Single `window` keydown listener (`passive: false`) provides 1-key chord tab navigation (`Alt + <letter>` case-insensitive) and help overlay toggle (`?` / Shift + `/`, `Alt + H`, `Esc` to close).
  - Shortcut map: `Alt+D` (Dashboard), `Alt+S` (Sales), `Alt+P` (Payment In), `Alt+B` (Purchases), `Alt+O` (Payment Out), `Alt+R` (Parties), `Alt+C` (Cash & Bank), `Alt+I` (Inventory), `Alt+E` (Expenses), `Alt+A` (Reports), `Alt+G` (Accounting), `Alt+K` (POS), `Alt+T` (Settings), `Alt+M` (Menu).
  - **Typing Isolation Guard**: Any event originating from or within an `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable` element is strictly ignored without calling `preventDefault()`, guaranteeing text entry is never intercepted.
  - **Modal State Guard**: When an application modal or dialog is open (`isAnyModalOpen`), tab navigation shortcuts are disabled to prevent state changes underneath open workflows.
  - **RBAC Compliance**: Respects `rbac.canAccessTab` so unauthorized roles cannot jump to restricted views.
  - **Discoverability**: `KeyboardShortcutHelpModal` presents a categorized grid of all shortcuts, accessible via `?`, `Alt + H`, and the `Shortcuts` hint in `TabletSidebar`. Covered by `src/__tests__/keyboardShortcuts.test.tsx`.

### D. Audit Trail Engine (`src/services/auditTrail.ts`)
- Implements Indian Ministry of Corporate Affairs (MCA) audit trail mandates (Companies (Accounts) Rules, 2014 Rule 3(1)).
- Every create, update, or delete operation on invoices, bills, parties, vouchers, or settings emits an immutable log record.
- **Covered registers**: expenses (`EXPENSE_*`), bank accounts (`BANK_ACCOUNT_*`) and cash/bank transactions (`CASH_BANK_TXN_*`) emit create/update/delete events with deep-copied before/after snapshots, in addition to the existing invoice, purchase, voucher, party, item, employee, salary and loan events. `saveSettings()` emits `SETTINGS_UPDATE` with the changed keys in its summary.
- **Secret redaction**: snapshots pass through `redactAuditSnapshot()` (`src/core/utils/auditRedaction.ts`) before hashing, which drops keys matching `password|token|secret|apiKey` (case-insensitive) and runs every URL through `redactSyncUrl()`. A CouchDB URL with embedded credentials can never be persisted into the audit chain. It lives outside `auditTrail.ts` so modules that mock the audit service keep working.
- **Correct before/after**: group and category updates capture `previousSnapshot` *before* mutating the stored list, so a rename logs the old name as the previous value.
- **Tamper-Evident Chaining**: Each record computes a SHA-256 hash incorporating the previous record's hash (`previousHash + timestamp + action + documentId + payload`), forming an unbroken cryptographic chain.
- **Audit Epoch Architecture**:
  - **Legacy Archive (`epoch` absent or 1)**: Historical records are permanently preserved byte-for-byte without mutation, deletion, or backfilled epoch tags. Legacy chain diagnostics are isolated via `auditTrail.verifyLegacyChain()`.
  - **Current Epoch (`epoch: 2`)**: All new mutations start cleanly in Epoch 2 at `sequence: 1` anchored to `GENESIS_PREVIOUS_HASH` (64 zeros). Sequencing and previousHash links only consider current epoch records.
  - **Independent Verification**: `auditTrail.verifyCurrentEpoch()` cryptographically verifies Epoch 2 from genesis to sequence $N$ independently of legacy chain defects. `verifyChainIntegrity()` provides backward-compatible dispatch.
  - **UI Scope & Notices**: `AuditLogView` defaults to the **Current Epoch** scope with an amber/neutral notice indicating the preserved legacy record count (`Legacy archive: X records preserved`), while suppressing false-positive integrity banners on legacy records. Scope selector allows toggling between Current, Legacy (with `Legacy` badges), and All.
  - **Statutory Exports**: CSV and JSON statutory exports explicitly include `epoch` and `epochStatus` (`Current` vs `Legacy`) for complete regulatory traceability.
  - **Paginated Viewer**: `getAuditTrail(filter)` supports optional `limit`/`offset` (applied after filtering and epoch-aware sorting) and `getAuditTrailCount(filter)` returns the filtered total. `AuditLogView` renders 50 records per page with Prev/Next controls, resets to page 1 on filter changes, and keeps global epoch badge counts independent of the current page. Exports and `getRecordsForDocument` still request the full filtered set.
  - **Retention, Paging & In-Memory Cap (`src/services/auditRetention.ts`)**: `maxInMemoryRecords` (default 5000, clamped 1-50000, override at `vyapar_audit_retention_v1`) caps the in-memory window to the newest records. Older records stay in PouchDB untouched; `getFullRecords()` rehydrates them on demand so verification, counts, document lookups, and exports always operate on the complete chain. `truncatedCount` and `chainAnchor` track the evicted prefix, and `getRetentionInfo()` exposes them.
  - **Sequence-Bounded Queries**: `AuditTrailFilter` accepts exclusive `afterSequence` / `beforeSequence` bounds in addition to `limit`/`offset`, enabling stable cursor paging over `sequence`.
  - **Truncation Notice & Sequence Footer**: When the in-memory window is truncated, `AuditLogView` shows an amber notice (retained vs total) and prints the current page's sequence range; nothing is hidden from exports or verification.
  - **Legacy Archival Is Export-Only**: `auditTrail.archiveLegacyEpoch()` returns a JSON bundle plus manifest (count, first/last sequence, last record hash) for the legacy epoch. It never deletes, rewrites, or compacts audit records.

### E. PIN Security & RBAC (`src/services/rbac.ts`, `src/core/utils/crypto.ts`)
- **PBKDF2 PIN Cryptography**:
  - Standard PIN hashing utilizes PBKDF2-HMAC-SHA-256 with **100,000 iterations** and 32-byte (256-bit) output, encoded as 64 lowercase hex characters (`hashPin` / `pbkdf2Hex`).
  - Web Crypto API (`crypto.subtle.deriveBits`) provides hardware-accelerated execution in secure contexts, with an iterated SHA-256 fallback in non-secure or test environments.
  - Profiles track `pinAlgo?: 'sha256' | 'pbkdf2'` (defaulting to `'sha256'` on legacy rows).
  - **Transparent JIT Migration**: When a user authenticates with a legacy single-round SHA-256 PIN hash (`verifyPin`), successful verification automatically re-hashes the PIN using PBKDF2, upgrades `pinAlgo` to `'pbkdf2'`, and persists the upgraded profile. Wrong PIN attempts do not migrate the record.
- **Roles**: `OWNER` (full access), `CASHIER` (sales POS, view items, billing), `ACCOUNTANT` / `CA` (ledgers, reports, audit logs).
- **Persistent Lockout Defense**: Progressive lockout tiers (3 attempts = 30s, 5 attempts = 60s, 10+ attempts = 300s) mirrored across local storage keys.

### F. Invoice-Linked Returns Engine (`src/core/returns/returnEngine.ts`, `src/components/Returns/`)
- **Document Linking**: Sales Returns (`CREDIT_NOTE`, Table 9B) link directly to source sales invoices (`originalInvoiceId`, `originalInvoiceNumber`, `originalInvoiceDate`, `noteType: 'C'`). Purchase Returns (`RETURN`, Debit Notes) link directly to source purchase bills (`originalBillId`, `originalBillNumber`, `originalBillDate`, `noteType: 'D'`).
- **Parent Invoice Linking & Delta Reconciliation**:
  - In `TableGridInvoiceModal` and `InvoiceHeaderMeta`, creating or editing a Credit Note allows picking an eligible parent sales invoice from a `<select>` dropdown (`parent-invoice-select`), dynamically filtered to matching party, non-cancelled sales invoices.
  - **Single Counting Accounting Invariant**:
    - *Linked Credit Note*: Applied to parent invoice balance. The credit note is stored fully settled (`paidAmount = grandTotal`, `balanceAmount = 0`, `paymentStatus = 'PAID'`, `paymentMode = 'CASH'`). Since `recalculatePartyBalance` subtracts unpaid credit note balance (0), the reduced parent invoice carries the return once.
    - *Unlinked Credit Note*: Carries the return itself (`paidAmount = 0`, `balanceAmount = grandTotal`, `paymentStatus = 'UNPAID'`, `paymentMode = 'CREDIT'`), leaving parent invoices untouched.
  - **Delta Reconciliation (`reconcileCreditNoteParent`)**:
    Updates compute delta per parent: `delta = (newGrandTotal if linked to parent X) - (oldGrandTotal if previously linked to parent X)`.
    - `delta > 0` → `applyReturnToInvoice(parent, delta)`
    - `delta < 0` → `revertReturnFromInvoice(parent, -delta)`
    Adjusted parents are saved with `{ skipSettlementDerivation: true }` to preserve balance adjustments.
  - **Document Deletion**: Deleting a linked credit note in `deleteInvoice` restores the parent invoice via `revertReturnFromInvoice(parent, inv.grandTotal)`.
  - **Dynamic Link / Unlink for Credit Notes**:
    - Unlinked sales-return credit notes (`!cn.originalInvoiceNumber`) can be linked later to an eligible source sales invoice directly from `SalesReturnsView` via the **"Link to Invoice"** action button, which opens `InvoiceSelectorModal`.
    - `linkCreditNoteToInvoice(creditNote, invoice)` guards party match, applies `applyReturnToInvoice` to reduce the source invoice's balance/paid, sets `originalInvoiceId` / `originalInvoiceNumber` / `originalInvoiceDate`, settles the credit note to `PAID`, saves both documents (`skipParentReconciliation: true` to prevent duplicate reconciliation), emits a `RETURN_LINK` MCA audit log event, and displays a confirmation toast.
    - Linked credit notes can be unlinked via the **"Unlink"** action button with a confirmation modal (`docToUnlink`). `unlinkCreditNoteFromInvoice(creditNote)` restores the source invoice balance/paid via `revertReturnFromInvoice`, clears reference fields, flips the credit note to `UNPAID` (`balanceAmount = grandTotal`), emits a `RETURN_UNLINK` audit record, and triggers view refresh.
- **Item-Level Return Tracking**: Computes available return quantities per line item across multiple prior returns against the same source invoice/bill. Returned quantities are strictly clamped to available quantities (`0 <= returnQty <= availableQty`).
- **Settlement & Value Reversal**: Updates the source document's `balanceAmount`, `paidAmount`, and `paymentStatus`:
  - Reduces outstanding `balanceAmount` first.
  - Excess return amounts (or returns on already-paid documents) reduce `paidAmount` to accurately reverse returned payments.
  - Automatically updates `paymentStatus` (`PAID` if balance is 0, `PARTIAL` if partially paid, `UNPAID` otherwise) using `skipSettlementDerivation` to preserve reverse adjustments.
- **Centralized Stock Engine Integration**: Saving a sales return Credit Note restores inventory stock (`restoreInvoiceStock`), and saving a purchase return Debit Note decrements inventory stock (`applyPurchaseStockDecrement`).
- **UI & Modal Flow**:
  - `SalesReturnsView` and `PurchaseReturnsView` provide dedicated invoice/bill selectors (`select-invoice-return-btn`, `select-bill-return-btn`, and inline `<select>` pickers).
  - Selecting an invoice or bill opens `ReturnItemPickerModal` displaying line items, quantities, rates, return reasons, and live GST calculations.
  - Returns can also be initiated directly from document previews via `SimplifiedInvoiceModal` and `SimplifiedPurchaseModal`.

---

## 4. Data Persistence & Synchronization (`src/services/`)

### A. The Storage Service (`src/services/db.ts`)
The `StorageService` class (`db`) is the unified database facade composing focused domain storages:
- **Keys**: `invoices`, `parties`, `items`, `purchases`, `vouchers`, `expenses`, `bank_accounts`, `cash_bank_transactions`, `company_profile`, `synced_settings`.
- **Reactive Subscriptions**:
  - Components subscribe to changes via `db.subscribe(callback)`.
  - DB mutations broadcast changes across browser tabs via `BroadcastChannel('gst_billing_sync')`.
  - PouchDB changes from remote CouchDB instances trigger `db.applyRemoteDoc()`.
- **Storage Quota Handling & User Awareness (`src/services/db/storageHealth.ts`, `src/components/Common/StorageQuotaBanner.tsx`)**:
  - When `localStorage` hits quota limits (`QuotaExceededError`), writes are **never silently dropped**: the in-memory heap cache (`memoryCache`/`rawCache`) and the PouchDB replica remain intact.
  - Quota failures are recorded in-memory via `storageHealth.ts` (`recordQuotaExceeded`) so the recorder itself cannot recurse under quota pressure.
  - `StorageQuotaBanner` shows the count of uncached changes plus live diagnostics from `navigator.storage.estimate()` (formatted B/KB/MB/GB).
  - The engine performs a safe one-time-per-session reclaim of the legacy `gst_audit_logs` key and exposes `db.retryQuotaFailedWrites()` for explicit 1-tap recovery; the banner clears reactively once all keys succeed.

### B. Distributed Sync & Revision Handling (`src/services/pouchdb.ts`, `src/services/db/syncStorage.ts`)
- **PouchDB `_rev` Conflict Detection**:
  - Abolished clock-skewed last-write-wins (`updatedAt` comparison) for financial documents.
  - Financial records (`invoice`, `purchase`, `voucher`, `expense`, `bank_account`, `cash_bank_txn`, `loan`, `loan_txn`) that undergo concurrent mutations on multiple devices are preserved and enqueued in an operator-visible **Revision Conflict Queue** instead of silently overwriting local unsynced edits.
  - HTTP 409 Put Conflicts: `putDoc()` compares content divergence (`isDocDivergent`); if divergent, it captures both revisions into explicit conflict state rather than performing blind overwrites.
  - **Redundant-Branch Sweep (`PouchService.purgeRedundantConflicts()`)**: revision branches whose only divergence is derived/volatile bookkeeping (`updatedAt`, `syncedAt`, recomputed `currentBalance`, `*Paise`, `paiseSchema`, `docType`) — i.e. `!isDocDivergent()` or `hasOnlyDerivedDivergence()` — are auto-cleared before the queue renders, because two terminals recomputing a party balance after a sync otherwise raise phantom conflicts. No business field is ever discarded: any divergence in amounts, names, dates, quantities, statuses or ids still lands in the manual queue. `CONFLICT_POLICY.allowAutoResolve` stays `false` (see `REDUNDANT_CONFLICT_AUTO_CLEAR`), and `refreshConflicts()` publishes `autoResolvedConflicts` so Data & Sync can state exactly how many duplicates were swept.
  - **Coalesced Single-Scan Sweep**: writes only schedule the sweep (`scheduleConflictSweep`, trailing `CONFLICT_SWEEP_DEBOUNCE_MS = 1500`), so a burst of saves costs one sweep. A sweep performs exactly one `allDocs({ include_docs, conflicts })`, fetches losing revisions only for ids that actually conflict, purges redundant branches and returns the surviving conflicts from the same pass. Explicit callers (`getConflicts()`, `purgeRedundantConflicts()`, the Data & Sync refresh) cancel the pending timer and await an immediate sweep, so debouncing can never hide a conflict from the UI.
- **Remote URL Safety, Redaction & Rotation (`src/core/utils/syncUrl.ts`, `docs/sync-url-rotation.md`)**:
  - User-configured CouchDB URLs are never auto-deleted, regardless of host or database name. A sync link must survive app updates and browser-storage resets.
  - The link is stored redundantly in `localStorage`, Android SharedPreferences (`AndroidBridge.get/set/removePreference`), and a local-only PouchDB doc (`_local/sync_remote_url`, never replicated). Full backups also carry an optional `syncRemoteUrl`.
  - **Credential Redaction Invariant**: All diagnostics bundles, support exports, and console logs pass remote sync URLs through `redactSyncUrl()`, masking credentials (`user:password@` -> `***:***@`, `user@` -> `***@`) and returning `[REDACTED_INVALID_URL]` on malformed URLs.
  - **Rotation Procedure & Keystore Hardening Follow-up**:
    - Changing the remote URL in Settings derives a new per-remote database name (`vyapar_remote_${hash}`), preserving the previous local database without auto-deletion.
    - Future native follow-up will migrate plaintext SharedPreferences to Android `EncryptedSharedPreferences` backed by the Android Keystore (see `docs/sync-url-rotation.md`).
  - The service worker (`public/sw.js`) bypasses cross-origin traffic and CouchDB/PouchDB endpoints (`_changes`, `_all_docs`, `_bulk_docs`, `_bulk_get`, `_revs_diff`, `_local`, `_find`, `_design`, `_session`). Replication responses are never cached, and responses to requests carrying `Authorization` are never persisted.
- **Sync Push Path Hardening & Error Latch Isolation**:
  - `createRemoteDB()` strips inline credentials from the target database URL and passes authentication cleanly via `opts.auth` (with percent-decoded username and password), avoiding Fetch API `Request cannot be constructed from a URL that includes credentials` errors and handling complex special characters (e.g. `:` and `@`) in passwords.
  - Independent `pushError` and `pullError` tracking decouples replication legs. Push permission denials (403/401) or pull failures surface without latching permanently into `status: 'error'`, and transient errors auto-recover to `synced`/`syncing` as soon as healthy replication reaches idle `paused(null)`.
  - Background database writes (`partyStorage`, `itemStorage`, `financialStorage`, `settingsStorage`, `invoicePurchaseStorage`) attach `.catch()` handlers to all asynchronous `putDoc` and `deleteDoc` background promises so disk/quota or put-conflict errors surface in `syncState` without triggering unhandled promise rejections.
  - Initial `PouchService` auto-start is deferred via `setTimeout` to guarantee `StorageService` finishes instantiation and hydration before replication commences.
  - `startSync()` is asynchronous, dedupes concurrent calls from online, visibility, and UI events, and verifies `shouldSync()` before initiating replication.
- **Multi-Database Isolation & Company Switching**:
  - Eliminates single-database cross-contamination by creating dedicated, partitioned local PouchDB databases:
    - Default local store: `vyapar_fintech_store` (active in offline mode or fresh installs).
    - Dedicated demo sandbox: `vyapar_demo` (isolated testing sandbox; sync is strictly disabled).
    - Per-remote databases: `vyapar_remote_<sanitizedPath>_<fnv1aHex>` (e.g. `vyapar_remote_vyapar_prod_4a12bc90`), uniquely mapped via FNV-1a hash to the remote CouchDB endpoint.
  - `determineActiveLocalDbName()` resolves active local database priority at startup:
    1. If `pouch.isDemoMode()` is set -> `vyapar_demo`.
    2. Authoritative `gst_active_local_db` from `localStorage` (if set and non-empty).
    3. Saved remote URL (read synchronously from `localStorage` or fallback to Android SharedPreferences `AndroidBridge.getPreference('couchdb_remote_url')`) -> maps to `vyapar_remote_*`.
    4. Default -> `vyapar_fintech_store`.
  - Persists derived `gst_active_local_db` to `localStorage` at startup.
  - `shouldSync()` enforces that the active DB matches `getPerRemoteDbName(savedUrl)` and is not demo mode, preventing URL/registry mismatch from ever replicating into an unintended database.
  - Multi-DB switching helpers (`activateLocalDatabase()`, `switchToRemoteDb()`, `switchToOfflineDb()`, and `enterDemoMode()`) maintain a registry `gst_local_databases` (`LocalDatabaseEntry[]`) and reload the UI.
  - `SyncStorage` hydration detects DB changes (`if (lastHydratedDb !== activeDb)`) and clears local memory/synced data keys (`STORAGE_KEYS.TOMBSTONES` (`gst_sync_tombstones`), `STORAGE_KEYS.CONFLICTS`, entity collections, and `STORAGE_KEYS.SETTINGS` (`gst_app_settings`, preserving device-local printing and privacy settings)).
  - `loadDemoData()` strictly enforces: `if (!pouch.isDemoMode()) { throw new Error('Demo data can only be loaded in the isolated demo database. Use the demo-mode switch first.'); }` (saved remote URL remains intact while demo mode is active).
- **Replicated Tombstones**:
  - Deletions are persisted across devices using replicated tombstone documents (`_id: 'tombstone:${type}:${id}'`, `docType: 'tombstone'`, `deletedAt: ISOString`).
  - `syncAllFromPouch()` consumes remote tombstones via `getAllTombstones()`, ensuring remote deletions are respected locally and never resurrected during sync handshakes.
  - Local domain stores (`invoicePurchaseStorage`, `partyStorage`, `itemStorage`, `financialStorage`) clear tombstones on save and record tombstones on delete.
- **Durable Local Write-Retry Queue & Sync Health (`src/services/db/writeQueue.ts`, `src/services/pouchdb.ts`)**:
  - Transient local write failures (disk quota, busy IndexedDB transactions, temporary storage locks) in `putDoc`/`deleteDoc` are captured in a bounded localStorage-backed queue (`vyapar_pouch_write_queue_v1:${dbName}`) instead of being dropped.
  - **Deduplication & Op Superseding**: entries are keyed by `${op}:${type}:${id}`. A newer `PUT` supersedes a queued `DELETE` for the same entity (keeping the latest snapshot), and a newer `DELETE` supersedes a queued `PUT`.
  - **Bounded Capacity**: capped at `MAX_ENTRIES = 500`; overflow drops the oldest entries by `enqueuedAt` and increments a persistent `dropped` counter.
  - **Backoff**: `min(2000 * 2 ** (attempts - 1), 300000)` ms plus 0-1000 ms jitter.
  - **Drain Triggers**: startup, `online`, visibility `visible`, successful `startSync`/`syncNow`, and a self-scheduled timer. 409 conflicts and strict writes (`putDocStrict`/`deleteDocStrict`) bypass the queue.
  - **Isolation**: the queue is per-database and retained across database switches, so retries resume when the user returns to that database; it is never replayed into another database.
  - **Health**: `PouchSyncState.writeQueue` and `pouch.getWriteQueueHealth()` expose `pending`, `retrying` (`attempts > 0`), `failed` (`attempts >= 3`), `oldestEnqueuedAt`, and `dropped`. `DataSyncTab` appends retry counts to the pending/error descriptions and highlights failing writes.
  - **Truthful pending counter**: `notifySyncState` floors `pendingChanges` at the durable queue depth, so diagnostics never report `0` while hundreds of writes are stuck. Explicit values (e.g. `0` after a clean sync) still win.
  - **Bounded drain**: each replay is capped by `writeQueueEntryTimeoutMs` (5s). After 5 consecutive timeouts the drain pauses and logs a repair hint instead of burning minutes on a wedged store.
  - **Wedge recovery (`pouch.repairLocalDatabase()`, surfaced as "Repair sync" in `DataSyncTab`)**: escalates in three tiers — (1) close + reopen the local handle to abort abandoned IndexedDB transactions, (2) cancel the live changes feed and sync handler, then destroy the replica (PouchDB `destroy()` with a raw `indexedDB.deleteDatabase` fallback) and pull the authoritative state back from CouchDB, (3) if the replica cannot even be deleted (the handle will not close), abandon it in place and switch to a fresh physical IndexedDB name via the per-database `DB_EPOCH` counter. The logical database name — and therefore the write queue, `lastSyncedAt`, and sync bookkeeping — never changes. All steps are timeout-bounded (`DEFAULT_REPAIR_TIMEOUTS`). A repair that recovers the replica **restarts replication** in its `finally` block: when `shouldSync()` holds and a stored remote URL exists it emits `syncing` and calls `startSync(url)`; otherwise it reports `offline`. The UI therefore never claims "syncing" while no channel is open.
- **Delete durability (`persistDelete`)**: tombstone write and document removal both retry a `409`/`conflict` with a freshly re-read `_rev` (3 attempts). A delete that still fails is enqueued in the write queue, so a tombstone is never left beside a live document with no pending retry.
- **Database-switch data isolation (`clearSyncedDataKeys`)**: switching databases clears company, parties, items, categories, invoices, purchases, expenses, adjustments, vouchers, bank accounts, cash-bank transactions, loans, loan transactions, party groups/categories, units, **employees, attendance, employee ledger, salary payments**, tombstones, conflicts and settings — payroll records must never survive into another database's sync.
- **Read-Only Conflict Manifest & Backup Export (`src/services/conflictManifest.ts`, `scripts/conflict-manifest.ts`)**:
  - `npm run conflict:manifest` reads CouchDB through `COUCHDB_URL` using **GET requests only** (`/`, `/_all_docs?conflicts=true`, and `/{doc}?rev=`). It never PUTs, POSTs, or deletes.
  - Produces a dependency-ordered, credential-redacted manifest, a full-body backup of every winning and conflicting revision, a human summary, and `SHA256SUMS` in `~/conflict-review/<timestamp>/` with directory mode `0700` and files mode `0600`.
  - The shareable manifest redacts password/token/API-key/sync-URL values while preserving field names; the backup intentionally contains full bodies and must be treated as sensitive.
  - `node --experimental-strip-types scripts/conflict-manifest.ts --verify-only FILE` re-hashes every revision, content hash, document index, and root hash before any restore attempt.
  - The exporter fails closed if any conflict revision cannot be fetched: the manifest warns that the bundle is incomplete, backup verification reports the missing revision, and the CLI exits non-zero.
  - Resolution remains manual and per-document in the Data & Sync conflict queue. Use the manifest's dependency warnings (company/settings → catalog → parties → financial documents) before accepting any branch.
  - When the source does not expose all documents, the manifest explicitly warns that dependency counts are limited rather than silently under-reporting references.
  - The Data & Sync conflict queue also provides a read-only, collapsed-by-default detail view (`src/services/conflictDiff.ts`, `src/components/Settings/tabs/DataSyncTab.tsx`). It shows full document/revision IDs, changed fields with Version A/B values, recursive redaction for passwords, tokens, API keys, sync URLs, and credentials, plus explicit unavailable-payload and metadata-only warnings. It never resolves a conflict, merges branches, or writes to PouchDB/CouchDB.
  - **Enforced Conflict Resolution Policy (`src/services/conflictPolicy.ts`)**: `CONFLICT_POLICY` pins `mode: 'MANUAL_PER_DOCUMENT'` with `allowAutoResolve`, `allowBulkResolve`, `allowMerge`, and `allowDirectRemoteWrite` all `false`. `assertManualConflictResolution()` runs before any database work in `pouch.resolveConflict` and `db.resolveConflict`, rejecting batch identifiers (`BULK_RESOLUTION_BLOCKED`), the `merge` choice (`MERGE_BLOCKED`), and unknown choices (`UNSUPPORTED_CHOICE`) with a `ConflictPolicyViolationError`. The `merge` branch and `mergedDoc` option were removed from the API entirely. `DataSyncTab` shows a read-only policy note stating that nothing is auto-resolved, merged, or bulk-resolved.
- **Startup Divergence Report (`src/services/db/divergenceReport.ts`, `src/components/Settings/tabs/DataSyncTab.tsx`)**:
  - Compares per-entity record counts and FNV-1a deterministic content hashes between the browser `localStorage` cache and the local PouchDB replica for all 10 domain entities (`invoice`, `purchase`, `party`, `item`, `expense`, `voucher`, `bank_account`, `cash_bank_txn`, `loan`, `loan_txn`).
  - **Zero-Mutation Guarantee**: Strictly read-only; it never writes, fixes, merges, or deletes any documents or cache entries.
  - **Content Normalization & Hashing**: Drops transport metadata (`_id`, `_rev`, `_deleted`, `docType`, `syncedAt`) before hashing, sorts records by `id`, normalizes object keys recursively via `stableStringify`, and computes a 32-bit FNV-1a hex digest. Detects count mismatches and payload divergences.
  - **Non-Blocking Startup Execution**: `scheduleStartupDivergenceCheck()` runs at most once per session via `requestIdleCallback` (fallback `setTimeout 4000ms`), skips demo mode, and logs a console warning only when divergent types exist.
  - **UI Diagnostics**: A compact "Data integrity check" card in Data & Sync shows the last-check timestamp, an on-demand "Run check" action, per-entity local/cloud counts, and match/divergent badges. It reports only and offers no repair action.

### C. Local-Only Support Diagnostics (`src/core/utils/supportDiagnostics.ts`, `src/services/supportDiagnosticsService.ts`)
- **Schema & Architecture (`SupportDiagnosticsBundle` schemaVersion `1.0.0`)**:
  - Pure, dependency-free builder and defensive collector service (`SupportDiagnosticsService`).
  - Bundle contains:
    - `app`: Application name, version (from `package.json`), build timestamp, and runtime platform (`android` vs `web`).
    - `environment`: Online status, user agent, locale language, and timezone.
    - `database`: Active database reference (privacy-safe: `offline-primary`, `demo`, `remote-db-<hash>`, `custom-db-<hash>`), demo mode indicator, and remote database active indicator. Raw local PouchDB names are never emitted.
    - `sync`: Current status, remote host/database (as non-reversible references `host-<hash>[:port]` and `db-<hash>`, with literal IP addresses and loopback preserved with ports), pending changes count, last synced timestamp, sanitized coarse error string, and conflict summary.
    - `sync.conflictSummary`: Aggregate conflict count (`revisions`), unique conflicted document count (`uniqueDocuments`), and distribution breakdown `byDocType`.
    - `recordCounts`: Defensive record counts across `company`, `parties`, `items`, `invoices`, `purchases`, `expenses`, `vouchers`, `bankAccounts`, and `cashBankTransactions`.
    - `privacyFlags`: Guarantees `localOnly: true`, `noDocumentBodies: true`, `noBusinessIdentifiers: true`, `noCredentials: true`, accompanied by human-readable `redactionList`.
    - `warnings`: Sanitized and length-truncated operational warnings.
- **Privacy & Redaction Guarantees**:
  - Remote URLs & Identifiers: Strips usernames, passwords, auth tokens, query parameters, and URL fragments. Remote hostnames, remote database names, and active database names are represented as non-reversible references (`host-<short-hash>`, `db-<short-hash>`, `remote-db-<short-hash>`, `custom-db-<short-hash>`); readable business hostnames are excluded while literal IP addresses and `localhost` loopback remain readable with ports.
  - Free-Form Error/Warning Sanitization: Recursively redacts basic auth credentials, Bearer tokens, password/secret/token key-value assignments, `file://` URLs, Windows paths (`C:\...`), and local POSIX paths (`/home/...`, `/data/...`, `/sdcard/...`, `/mnt/...`, `/proc/...`, `/run/...`).
  - Strict Exclusion: Document payloads, customer names, vendor names, GSTINs, and revision hashes are strictly excluded from the diagnostics bundle.
  - Zero Mutations: Diagnostics collection is read-only; it never invokes write methods (`putDoc`, `deleteDoc`), conflict resolution (`resolveConflict`), or sync triggers (`syncNow`, `startSync`, `stopSync`).
  - Export: Serializes bundle to an offline JSON `Blob`, initiates browser anchor download with safe filename (`support-diagnostics-YYYY-MM-DDTHH-mm-ss-sssZ.json`), and revokes the object URL after download initiation (intentionally deferred by 1000 ms to avoid cancelling downloads on WebViews/Safari).

### D. Ledger Reversals & Double-Entry Integrity (`src/core/accounting/`, `src/services/db/reconcileAndRepair.ts`)
- **No Hard-Deletes of Posted Vouchers**:
  - Deleting an invoice or purchase bill NEVER purges historical accounting vouchers.
  - Instead, the system posts an automated Contra/Reversal Journal Voucher (`VCH-REV-SAL-*` / `VCH-REV-PUR-*`) with debits and credits exactly swapped, referencing the original voucher ID, and marks the original voucher `isReversed: true`.
  - The books net out to exactly zero while preserving an unbroken statutory CARO 2020 / MCA audit trail.
- **Quote & Order Accounting Isolation**:
  - Documents of type `ESTIMATE`, `SALES_ORDER`, `DELIVERY_CHALLAN`, and purchase orders (`PO`) are purely commercial/operational records and are strictly isolated from accounting voucher generation.
- **Passbook Single-Engine Stock Routing**:
  - Passbook and ledger deletion flows delegate exclusively to `db.deleteInvoice()` and `db.deletePurchase()`, preventing double-decrement/increment bugs.
- **Idempotent Reconciliation & Repair Tool (`reconcileAndRepair.ts`)**:
  - Gated by mandatory restorable pre-migration backup snapshot (`preMigrationBackup.ts`). Aborts immediately if the backup cannot be cryptographically verified.
  - Scans and consolidates duplicate vouchers from repeat edits, reverses orphan vouchers referencing deleted documents, prunes invalid estimate vouchers, realigns stock discrepancies, and resynchronizes party balances.
  - Strictly idempotent across repeated executions.

### E. Payment Voucher & Invoice/Bill Linking Architecture (`paymentAllocation.ts`, `voucherTypes.ts`, `invoicePurchaseStorage.ts`)
- **Standalone Payment Vouchers & Upfront Invariant**:
  - Upfront payments made on sales invoices or purchase bills create first-class standalone `RECEIPT` or `PAYMENT` vouchers linked directly to the parent document via `paymentAllocations`, `sourceDocumentId`, and `sourceDocumentNumber`. New-document upfront vouchers are saved with `createdAt` exactly 1 second newer than the parent document (`getLinkedPaymentCreatedAt`) so they sort above the bill in NEWEST passbook order.
  - Upfront/source vouchers are identified strictly by `allocationMode === 'SOURCE_DOCUMENT'` and `sourceDocumentId === document.id`.
  - On editing an existing document: party payment vouchers are never touched or overwritten, no duplicate source vouchers are created, and source vouchers reconcile in-place. If active party payments already cover the paid amount, reducing below that is blocked.
  - Safe deletion: deleting an invoice or purchase bill with active linked payment vouchers is blocked with an explicit error, preventing data corruption of multi-document vouchers.
- **Invoice / Bill Linking (`PaymentAllocation`)**:
  - Payment vouchers record allocated documents via `paymentAllocations: PaymentAllocation[]`, detailing `documentType` (`INVOICE` | `PURCHASE`), `documentId`, `documentNumber`, and allocated `amount`.
  - `allocationMode` tracks whether allocations were `MANUAL`, `AUTO_FIFO`, `UNALLOCATED` (advance), or `SOURCE_DOCUMENT`.
  - Pure allocation engine (`paymentAllocation.ts`):
    - `getOutstandingDocuments()` resolves pending invoices/bills with remaining balances, matching party IDs and names. When `parties` is provided, includes an opening-balance pseudo-document (`OPENING-BALANCE-${partyId}`) placed first in the list if the party has a non-zero opening balance matching the flow (`CUSTOMER` with `TO_RECEIVE` in `INVOICE` flow, `SUPPLIER` with `TO_PAY` in `PURCHASE` flow).
    - `allocateOldestFirst()` automatically applies funds chronologically (FIFO), prioritizing the party's opening balance as oldest before subsequent documents.
    - `validateAllocations()` strictly checks against over-allocation, party mismatch, negative amounts, wrong document types, and duplicate document links (supporting pseudo-doc allocations without requiring a real document).
    - `applyAllocations()` and `reverseAllocations()` accurately adjust `paidAmount`, `balanceAmount`, `paymentMode`, and `paymentStatus` while preserving payment split breakdown ratios and actual payment modes (`UPI`, `BANK`, `CASH`, `SPLIT`), safely skipping opening-balance pseudo-documents.
- **Persistent Transactions & Atomic Reversals (`db.savePaymentVoucher`, `db.reversePaymentVoucher`)**:
  - `db.savePaymentVoucher` pre-validates allocations on in-memory projections before state mutations, rejecting invalid allocations without touching existing records.
  - Editing a payment voucher seamlessly reverses previous allocations before applying new allocations, preventing double-counting.
  - `db.reversePaymentVoucher` rejects already reversed or cancelled vouchers and restores document balances.
  - Party ledger balances (`recalculatePartyBalance`) are automatically recomputed on every voucher write/reversal.
- **Pre-Save Guards & Source Voucher Reconciliation (`validateInvoicePreSave`, `validatePurchasePreSave`)**:
  - In `handleSaveInvoice` and `handleSavePurchase`, all guard checks run strictly **BEFORE** `db.saveInvoice` or `db.savePurchase` so a blocked edit cannot save an inconsistent paid amount or balance into the database.
  - When other active payment vouchers exist:
    - Attempting to reduce `paidAmount` below what other vouchers cover is blocked before save.
    - Attempting to change `paidAmount` such that the source voucher amount would change while other vouchers exist is blocked before save, advising the user to edit or reverse the linked vouchers separately.
    - The source voucher is NOT rebuilt with document `paymentSplits` (which include later payments and would overstate cash).
  - When no other active payment vouchers exist, source voucher updates may use the document splits.
- **Global Payment Modal Architecture (`PaymentModalContext.tsx` & `PaymentModalProvider`)**:
  - Centralized application-wide modal provider wrapping `App.tsx` that coordinates recording customer receipts (`flow: 'IN'`) and supplier payouts (`flow: 'OUT'`) across any view or navigation context.
  - Exposes `usePaymentModal()` hook and global `openPaymentModal({ flow, party, partyId, onSuccess })` dispatching either directly via context callback or custom window events (`open_payment_modal`, `close_payment_modal`).
  - Automatically resolves payment flow based on party type (`CUSTOMER` -> `IN`, `SUPPLIER` -> `OUT`) when omitted.
  - Consumed seamlessly by:
    - **Dashboard Quick Actions (`DashboardView`)**: 1-tap `PAYMENT_IN` and `PAYMENT_OUT` buttons trigger the global modal without full-tab navigation context switching.
    - **Navigation Menu Hub (`NavigationMenuHubView`)**: "Payment In" and "Payment Out" navigation entries route directly to their respective transaction registers (`payment_in` / `payment_out`), while dedicated "Record Payment In" and "Record Payment Out" quick actions trigger the global modal directly.
    - **Payment In/Out Hubs (`PaymentTransactionsView`)**: "+ Record Receipt" and "+ Record Payment" trigger the global payment modal (or standalone `RecordPaymentModal` dialog fallback), leaving transaction ledger lists mounted and interactive in the background. Android hardware back key (priority 20) closes the modal.
    - **Party Detail View (`PartyDetailModal` / `PartyDetailPage`)**: The "Record Payment" button invokes `handleRecordPaymentClick`, routing into the global payment modal with party context pre-selected and invoking `onRefresh` upon successful voucher persistence; falls back to an inline collapsible drawer if rendered outside provider without custom opener.
  - Obsolete direct-settlement fallback blocks in `PartiesView` and `DashboardRecordPaymentModal` were removed to guarantee that all payment recording strictly routes through the central accounting voucher engine.
- **Passbook & Ledger Presentation**:
  - Passbooks and Payment In / Payment Out views display linked document numbers and unallocated advance amounts.
  - Automatic credit offset logic prevents double-counting between upfront vouchers and auto-generated sale ledger rows.
  - Legacy invoices and vouchers without `paymentAllocations` continue to display and compute balances seamlessly without requiring data migrations.
  - `VoucherEditorModal` opens payment vouchers (Payment In / Payment Out) in a clean read-only view by default (`isEditing: false`) displaying doc number, amount hero badge, party info, total balance due, payment mode (with bank or split breakdown), notes, and linked documents. All React hooks within `VoucherEditorModal` are hoisted strictly before conditional guards to preserve hook order invariance during dynamic modal mounting and passbook row selection.
  - Read-only view includes a 1-tap WhatsApp Share button (`data-testid="voucher-share-whatsapp"`) dispatching formatted payment receipts with total balance due, and an Edit button (`data-testid="voucher-edit-button"`) to toggle into editable fields with a Cancel option that reverts uncommitted inputs back to the read-only card.

### F. Split-Bank Architecture & Tender Routing (`paymentSplitUtils.ts`, `ledger.ts`, `cashBankCalculator.ts`)
- **Multi-Bank Account Allocation**:
  - `PaymentSplit` supports optional `accountId`, `accountName`, `reference`, and `referenceNo` metadata.
  - Multi-tender splits (UPI, CARD, BANK, CHEQUE, NET_BANKING) route directly to the designated bank account selected by the user, rather than defaulting globally to `ACC_BANK`.
  - Cash portions route to `ACC_CASH` (`Cash-in-hand`).
  - `resolveAccountForSplit()` provides pure domain account resolution with default bank fallback.
- **Centralized Payment Status & Settlement Invariant (`derivePaymentSettlement`)**:
  - Derives payment status and amounts synchronously in `saveInvoice()` and `savePurchase()`:
    - `PAID`: `totalPaid >= grandTotal`
    - `PARTIAL`: `0 < totalPaid < grandTotal`
    - `UNPAID`: `totalPaid <= 0` or single `CREDIT` tender.
  - Never trusts caller-supplied `CASH` mode if payment is unpaid.
  - Clamps overpayment so `paidAmount <= grandTotal` and deducts excess from cash splits to prevent business cash inflation by returned customer change.
  - Preserves tender breakdown in `paymentSplits` and audit notes.
- **Pure Paise Split Tender Engine (`src/core/accounting/splitTenderEngine.ts`, Phases 1–5)**:
  - Single source of truth for all split-payment UIs (`SplitPaymentModal` + `QuickBillingView`, `DashboardRecordPaymentModal`, `RecordPaymentModal`, `SalesHubView`, and `VoucherEditorModal` / `useVoucherEditorForm`), each using `SplitTenderDraft` + `PaymentSettlementDock`. `PaymentEntryForm` no longer carries split-tender props or rendering, and legacy `splitCash`/`splitUPI`/`splitBank`/`splitCard` UI state is eliminated.
  - Pure operations: `createSplitTenderDraft`, `addTender`, `updateTender`, `removeTender`, `fillRemaining`, `summarizeSplitTender`, `normalizeSplitTender` (at most one residual `CREDIT` line; `realized = mode !== 'CREDIT'`; `paidPaise = sum(realized)`), `toPaymentSplits`, `fromPaymentSplits`, and `deriveInvoiceTenderFields` (derives `paymentMode`, `paidAmount`, `balanceAmount`, `paymentStatus`, `paymentSplits`, `notes`, and cash-only `changeDue`).
  - Uses integer paise helpers from `src/core/money.ts` and stable IDs via `crypto.randomUUID()` (with a module counter fallback, never `Date.now()` alone); cash change (`changePaise`) is derived solely from cash over-tender.
  - **Notes Output-Only Rule**: For new documents, structured `paymentSplits` are authoritative and `notes` are output-only (human-readable audit text); `derivePaymentSettlement()` delegates allocation math to `splitTenderEngine` (`fromPaymentSplits` + `deriveInvoiceTenderFields`) and only falls back to `parseSplitsFromNotes()` when no structured `paymentSplits` exist (legacy migration).
- **Account Attribution Is Frozen, Never Re-derived**:
  - The bank/cash accounts table (`gst_bank_accounts`, cash included as `ACC_CASH`) is the single authority. Existing documents resolve as `explicit accountId -> document bankAccountId -> ACC_BANK_LEGACY` ("Legacy Bank (unassigned)"); the **current default bank is never used for an existing entry**, so changing the default cannot move historical money between accounts.
  - `runAccountAttributionMigration()` fills missing ids exactly once per device (marker `gst_account_attribution_v1` in device-local storage, never synced), using the migration-time default bank for legacy bank rows and `ACC_CASH` for cash rows. It never overwrites a non-empty id, is per-record idempotent, persists through the normal `db.save*` paths, and its invariant is that total cash and bank balances are identical before and after.
  - Payment In/Out rows and split-tender pills resolve account names **by id** from that table (no name matching, no default fallback for existing entries).

### E. Idempotent Legacy Payment Split Migration (`migrateLegacySplits.ts`)
- **Safe & Gated Migration**:
  - Gated by mandatory pre-migration backup snapshot (`preMigrationBackup.ts`).
  - Scans legacy invoices and purchase bills containing old notes-based splits or single-tender records.
  - Fills missing `accountId` and `accountName` using the active primary bank account for bank tenders and `ACC_CASH` for cash.
  - Strictly idempotent: does not rewrite or duplicate splits that already have `accountId`.
  - Integrated into `reconcileAndRepairLedgerAndInventory()`.

### F2. Local Calendar Dates (`src/core/utils/localDate.ts`)
> **INVARIANT:** A calendar day (document date, due date, "today" bucket, date-picker default) is never derived with `toISOString()`.
- `toLocalISODate(date?)` formats the *local* year/month/day; `todayLocalISODate()` is the no-arg alias; `addDaysToISODate('YYYY-MM-DD', n)` does pure Gregorian arithmetic on date strings (month/year rollover, no DST drift).
- `toISOString().split('T')[0]` shifts midnight–05:30 IST instants to the previous day: at 00:30 on 1 Jan IST it yields 31 Dec, which puts a bill in the previous GST period and shortens due dates by a day. It remains correct only for genuine UTC instants (server release timestamps, internal bucket iteration keyed on `getUTC*`, arbitrary parsed-string normalization).

### F. Non-Destructive Entity Persistence Rule
> **CRITICAL INVARIANT:** Calling `db.saveParty(party)` or `db.saveItem(item)` with a partial record must **NEVER** strip existing baseline metadata.
- If incoming party omits `openingBalance`, `openingBalanceType`, or `openingBalanceDate`, existing values are strictly preserved.
- To intentionally remove an opening balance, call `db.clearPartyOpeningBalance(partyId)` or pass explicit `0`.

### G. Permissionless Backup & Disaster Recovery Architecture (`backupRestoreStorage.ts`, `preMigrationBackup.ts`, `DatabaseBackupModal.tsx`)
- **Android Permissionless Storage Operations**:
  - Zero storage permissions declared or requested: no `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `MANAGE_EXTERNAL_STORAGE`, or legacy storage flags.
  - Export on Android 10+ (API 29+) writes directly to `Download/GSTBilling` via compile-safe reflection on `MediaStore.Downloads` without storage permissions; falls back to SAF `ACTION_CREATE_DOCUMENT` on earlier versions or upon error. Completely permissionless.
  - Import / restore uses native WebView `<input type="file">` triggering `WebChromeClient.onShowFileChooser` (SAF), requiring zero permissions.
  - Web & PWA environments leverage `showSaveFilePicker` / `showOpenFilePicker` with standard blob download fallbacks.
- **PouchDB Durability & Strict Write Invariant**:
  - `restoreDatabaseBackup()` guarantees durability against offline PouchDB sync resurrection:
    - In `REPLACE` mode, reads all existing docs in PouchDB per entity type and executes `deleteDocStrict()` with tombstone generation for every stale ID not present in the incoming bundle.
    - All final documents, company profile, and settings are written with strict awaited PouchDB operations (`putDocStrict()`).
    - 409 conflict resolution: explicitly re-reads latest `_rev` and overwrites it so restore state always wins.
    - If any PouchDB write rejects, the operation rolls back local storage and PouchDB to the pre-restore snapshot and rethrows. Never reports false success.
- **Backup Contents, Integrity & Sync-Safety Boundary (`backupEngine.ts`, `backupRestoreStorage.ts`)**:
  - The bundle carries invoices, purchases, items, parties, vouchers, expenses, adjustments, bank accounts, cash-bank transactions, categories, party groups/categories, employees, attendance, employee ledger, salary payments, **loans, loan transactions and the unit registry (`UnitSetting[]`)**, plus audit logs and settings. New collections are optional so pre-existing backups keep validating (`validateBackupBundle` only type-checks a key that is actually present); loans/loan-txns merge by id and units merge by `id || code`, applied through `setUnits()` so subscribers refresh, and an empty/absent `units` key never wipes the standard seeds.
  - `createDatabaseBackupAsync()` awaits `auditTrail.getAuditTrail({})` and injects the **full** trail; the synchronous builder still falls back to the in-memory window, so older callers are unchanged but a "full" backup no longer truncates at retention.
  - A **checksum is mandatory**: a bundle with a missing or empty `checksum` is rejected with "Missing backup checksum", and a mismatch still fails with the existing integrity error.
  - The exported `syncRemoteUrl` is **redacted** with `redactSyncUrl()` (`https://***:***@host/db`) even though the bundle is otherwise complete; raw CouchDB credentials must never leave the device in a shareable file.
  - Restoring data **never** opens a replication channel: `restoreDatabaseBackup()` no longer calls `pouch.startSync()` from the bundle (regardless of mode or existing link). Reconnecting cloud sync is a deliberate user action in Settings.
- **Pre-Restore Safety Snapshot & Rollback**:
  - Before mutating any data during restore, `DatabaseBackupModal` executes `createAndVerifyPreMigrationBackup(snapshotId)`.
  - If restore encounters an error, the UI displays an actionable Rollback button to instantly revert via `restorePreMigrationBackup(snapshotId)`.
  - Immutable audit trail is preserved on device: restore appends an audit event recording the restore mode, timestamp, and entity counts without clobbering existing local audit history.
- **Dynamic App Versioning**:
  - Backups dynamically resolve `appVersion` from `package.json` rather than hardcoding version strings.

### H. Party Groups & Categories Domain Architecture
- **Data Models (`src/models/party.ts`)**:
  - `PartyGroup` & `PartyCategory`: User-defined classification entities (`id`, `name`, `color`, `description`, `createdAt`, `updatedAt`).
  - `Party`: Includes optional `groupId?: string` and `categoryId?: string` references.
- **Persistence & Storage Keys (`src/services/db/storageEngine.ts`, `src/services/db/partyStorage.ts`)**:
  - Stored under `gst_party_groups` (`STORAGE_KEYS.PARTY_GROUPS`) and `gst_party_categories` (`STORAGE_KEYS.PARTY_CATEGORIES`).
  - `PartyStorage` provides validated CRUD (`savePartyGroup`, `deletePartyGroup`, `savePartyCategory`, `deletePartyCategory`) enforcing trimmed non-empty names and case-insensitive uniqueness.
  - Partial updates via `db.saveParty` merge and strictly preserve existing `groupId` and `categoryId` unless explicitly passed.
  - Deleting a group or category unassigns references from affected parties (`groupId: undefined` / `categoryId: undefined`) with updated timestamp; parties are never deleted.
- **Sync & Backup Resilience (`src/services/db/syncStorage.ts`, `src/services/db/backupRestoreStorage.ts`)**:
  - Included in PouchDB sync reconciliation, real-time incoming changes (`applyIncomingChange`), and cross-tab BroadcastChannel mutations (`applyLocalEntityMutation`).
  - Centralized dangling reference pruning (`pruneDanglingPartyReferences`) cleans unassigned references during local deletion, incoming changes, and full sync reconciliation.
  - Full round-trip backup/restore with backward compatibility for legacy backups omitting group/category collections.

### H2. Referential Delete Guards (`src/core/accounting/referenceGuards.ts`, `partyStorage.ts`, `financialStorage.ts`, `ConfirmDeleteModal.tsx`)
- **Pure reference detection**: `findPartyDeleteBlock(party, collections)` counts references from invoices (`partyId`), purchases (`supplierId`), vouchers (`partyId` or entry `accountId`), loans (`partyId`) and cash/bank transactions (top-level or entry `partyId`). `findBankAccountDeleteBlock(account, collections)` counts `fromAccountId`/`toAccountId` in cash-bank transactions (including entry-level), expenses (`bankAccountId`/`cashAccountId`), purchases, invoices (direct ids and `paymentSplits[].accountId`), vouchers, loan transactions, loans and salary payments. Both return a `DeleteBlock` (`entity`, `name`, `total`, `reasons[{label,count}]`) or `null`; `describeDeleteBlock` renders the user-facing sentence.
- **Enforcement before mutation**: `db.deleteParty` / `db.deleteBankAccount` throw `EntityReferencedError` *before* any tombstone, list change, broadcast or audit entry. The `ACC_CASH` register remains undeletable. There is deliberately no bypass flag; the only production call sites are the two `App.tsx` handlers.
- **Blocked UI**: `App.tsx` pre-checks the same functions so `ConfirmDeleteModal` opens with `blockedReason`, hides the destructive button and relabels cancel to `Close`. A race between the pre-check and the confirmed action surfaces the thrown error as a toast instead of an unhandled rejection.
- **Conservative counting**: every stored document counts, cancelled ones included, so a party or account with any historical reference can never be silently removed.

### I. Unified Native Print Bridge, Shared CSS & Modal Unification Phase 1 (`src/core/utils/printBridge.ts`, `src/styles/print.css`, `src/core/utils/whatsAppMessageBuilders.ts`, `src/components/Common/PaymentEntryForm.tsx`)
- **Shared Print Bridge (`printBridge.ts`)**:
  - All printing paths route through a unified abstraction: `printDocument` with `documentType` (`'invoice-current-page' | 'standalone-html'`), `printHtmlNative`, `printCurrentPageNative`, `generatePdfNative`, `printHtmlDocument`, `printCurrentPage`, and `escapeHtml`. Supports `skipPdfGeneration?: boolean` to bypass the native PDF export step and route directly to `printHtmlNative` (used for thermal slips).
  - Android Native Bridge (`MainActivity.kt` & `android.print.PdfPrint.kt`): When running inside Android, calls `@JavascriptInterface` methods:
    - `generatePdfFromCurrentPage(jobName)`: Direct PDF generation rendering current WebView to ISO A4 PDF in `cacheDir` via `createPrintDocumentAdapter`, opened with `Intent.ACTION_VIEW` using `GenericFileProvider`.
    - `printHtml(html, jobName)`: ISO A4 portrait printing via offscreen WebView.
    - `printHtmlWithPaper(html, jobName, paperSize)`: Supports `"A4"`, `"A4-landscape"`, and `"default"` using explicit `PrintAttributes` (`MediaSize.ISO_A4`, `MediaSize.ISO_A4.asLandscape()`, `COLOR_MODE_COLOR`, `Margins.NO_MARGINS`).
    - `printCurrentPage(jobName)` and `printCurrentPageWithPaper(jobName, paperSize)`: Dispatches `createPrintDocumentAdapter` on the main UI thread.
    - Guarded with `hasStartedPrint` to prevent double-invocations on page finish, and wrapped in try-catch with UI toast feedback.
  - Browser Fallback: Standalone HTML uses hidden iframe or pop-up window printing; current page printing falls back to `window.print()`.
- **Shared Print Stylesheet (`src/styles/print.css`)**:
  - Consolidated `@media print` rules imported at top of `src/index.css`. Includes `@page` geometry, `.no-print`, `.print-modal-overlay`, `.print-modal-container`, `.print-preview-viewport` (ensuring non-clipped print viewports), `.printable-invoice`, and `#invoice-a4-print-root` isolation (`body:has(#invoice-a4-print-root) * { visibility: hidden; }` and `#invoice-a4-print-root * { visibility: visible; }`).
- **Modal Unification & Lazy-Loading Architecture (Phases 1-4)**:
  - **Shared WhatsApp Message Builders (`src/core/utils/whatsAppMessageBuilders.ts`)**: Pure typed message builders `buildInvoiceWhatsAppMessage`, `buildPurchaseWhatsAppMessage`, and `buildPaymentVoucherWhatsAppMessage` consolidating message construction across `InvoicePreviewModal`, `TableGridInvoiceModal`, `CashBankTransactionDetailModal`, `DashboardVoucherModal`, `VoucherEditorModal`, and `DashboardView`.
  - **Lazy-Loaded Modals & Preloading Engine (`src/core/utils/modalPreload.ts`)**: Heavy modal dialogs loaded on demand via `React.lazy` and wrapped in `<React.Suspense fallback={null}>`. Preloading utilities (`preloadAllModalsOnIdle`, `useModalPreloadOnMount`, and button hover/focus listeners) asynchronously warm up modal chunks before user tap. Includes `preloadPartyDetailModal`, `preloadReportPreviewModal`, and dynamic Service Worker `CACHE_URLS` precache support.
  - **Shared Billing Components (`src/components/Common/Billing/`)**:
    - `DocumentLineItemsGrid.tsx`: Unified line items table supporting `DocumentGridRow`, `InvoiceItemEntry`, and `PurchaseItemEntry` with inline price mode badges (Incl./Excl.), HSN/SAC, discounts, and item tax breakdowns.
    - `DocumentTaxSummary.tsx`: Unified tax summary dock computing taxable amounts, SGST/CGST/IGST/UTGST/CESS, discounts, shipping, round-off, and grand totals.
  - **Shared Document Modal Shells (`src/components/Common/DocumentViewModal.tsx`, `InvoiceDocumentModal.tsx`, `PurchaseDocumentModal.tsx`, `ReportPreviewModal.tsx`)**:
    - `DocumentViewModal.tsx`: Generic modal shell providing standardized responsive widths, hardware back navigation, header leading/trailing slots, scrollable viewport, and bottom action bar.
    - `InvoiceDocumentModal.tsx`: Specialized shell for invoice documents with invoice number/status header, format toggle (Mobile, A4 Laser, 3" Thermal, 2" Thermal), zoom controls, print-preview-viewport, and unified action bar (Print, A4/PDF, WhatsApp, Edit, Delete, E-Way, E-Invoice). Consumed by `SimplifiedInvoiceModal`, `InvoicePreviewModal`, and `TableGridInvoiceModal`.
    - `PurchaseDocumentModal.tsx`: Specialized shell for purchase documents with PO/Challan/Bill status header, print-preview-viewport, and action bar (Print, Edit, Delete). Consumed by `SimplifiedPurchaseModal` and `TableGridPurchaseModal`.
    - `ReportPreviewModal.tsx`: Shared report preview shell featuring report name header, date range badge, back button, mobile cards vs A4 sheet mode switch, zoom fit toggle, page count indicator, CSV export action, and direct PDF/print action bar. Consumed by `ReportPdfPreviewModal.tsx`, `BusinessReportsView.tsx`, and `DaybookView.tsx`.
  - **Invoice Preview Decomposition (`src/components/Invoicing/preview/`)**:
    - `useInvoicePreviewModel.ts`: Single derivation hook for the invoice preview — sample-item fallback, party lookup, normalized line items, HSN summary, tax totals, amount-in-words, challan metadata, thermal receipt text, and UPI QR data. Exposes `InvoiceViewMode`, `InvoiceCopyType`, and `InvoicePreviewModel` (`ReturnType` of the hook) so no interfaces are duplicated.
    - `ThermalDocument.tsx`, `MobileCardsDocument.tsx`, `A4Document.tsx`: Pure presentational document templates with no hooks and no storage access; they consume the model plus a few UI props (`thermalWidth`, `copyType`, `viewMode`, `a4FitZoom`, `containerWidth`, `a4ContentHeight`, `contentRef`). `A4Document` keeps `id="invoice-a4-print-root"` as the scoped print root.
    - `InvoicePreviewModal.tsx` is now a 355-line orchestrator holding only UI state (view mode, zoom, copy feedback, measurements, modal flags) and the print/PDF handlers.
  - **Consolidated Party Detail Architecture (`src/components/Parties/PartyDetailModal.tsx`)**:
    - Single consolidated component supporting `mode: 'page' | 'modal'`. Employs shared subcomponents `PartyInfoCard` (high-contrast light transaction card with `text-slate-900` primary balances, non-wrapping Total Bill/Total Paid metrics, and inline Record Payment + New Invoice/Bill action buttons), `PartyPassbookTable` (light card container with high-contrast white transaction cards, dark primary text, and slate-500/600 metadata), `PartyOrdersTable`, and `PartyWhatsAppReminder`. Features an animated collapsible header action container housing Call, Print, WhatsApp, Edit, and Delete actions. `PartyDetailPage.tsx` acts as a clean backward-compatible wrapper (`mode="page"`).
    - **Unified Inset Transaction Previews**:
      - Clicking any passbook entry opens a sleek, inset preview modal (`maxWidth="xl"`, overlay padding `p-3 sm:p-5`, `maxHeight="sm:max-h-[90vh]"`, hardware back navigation priority 25):
        - `SALE` &rarr; `SimplifiedInvoiceModal`
        - `PURCHASE` &rarr; `SimplifiedPurchaseModal`
        - `PAYMENT_IN` / `PAYMENT_OUT` / `OPENING` &rarr; `PartyPaymentPreviewModal`
      - Standardized layout across all preview modals:
        - **Top-left**: Delete button (`headerLeading`)
        - **Top-right**: Edit button (`headerTrailing`) alongside Close button
        - **Body**: Document header, party details, scrollable item grid (`max-h-[45vh] overflow-y-auto`) or payment breakdown, and running balance impact
        - **Bottom**: Secondary actions (WhatsApp share, Print slip/voucher, Return items, E-Way/E-Inv)
  - **Unified Delete Confirmation Pattern (`ConfirmDeleteModal.tsx`)**:
    - Standardized confirmation across all domain deletion actions: invoices, purchases, payments/vouchers, parties, inventory items/categories, bank accounts, and cash/bank ledger transactions. Protects against accidental data loss and preserves statutory warnings.
  - **Unified Party Selector (`src/components/Parties/SelectPartyModal.tsx`)**:
    - Unified component with `mode: 'general' | 'pos'` supporting both full customer/supplier filtering, search, and loop sorting (Recent -> Name -> Amount) and POS-optimized quick-add and system walk-in customer row. `SelectPosPartyModal.tsx` serves as a backward-compatible wrapper.
  - **Shared Payment Entry Form (`src/components/Common/PaymentEntryForm.tsx`)**: Reusable component encapsulating common payment fields (amount, date, discount, mode selector or chip buttons, bank account selection, split tender breakdown with `+Fill` allocation and secondary bank selector, notes) utilized across `RecordPaymentModal`, `DashboardRecordPaymentModal`, `DirectCashBankModal`, and POS `SplitPaymentModal.tsx` (supporting both box and full-width row layouts with multi-tender cash, UPI, card, and credit settlement) while leaving allocation calculations in their respective consumers.
  - **Extended Direct PDF Pipeline**:
    - Reuses `PdfPrint.kt` and `AndroidBridge.generatePdfFromCurrentPage` / `generatePdfFromHtml` to deliver instant, direct A4 PDF generation (opening via `Intent.ACTION_VIEW` and `GenericFileProvider`) across Invoices, Purchases (`SimplifiedPurchaseModal`), Reports (`ReportPreviewModal`), Ledgers (`ledgerStatementPrinter`), Vouchers (`voucherDocumentPrinter`), and Expenses (`expenseVoucherPrinter`) with clean print dialog fallbacks.
- **Standalone A4 Document Generators**:
  - Expense vouchers: `expenseVoucherPrinter.ts` (`generateExpenseVoucherHtml`, `printExpenseVoucher`) with `.no-print` desktop toolbar (`window.print()`, `window.close()`).
  - Accounting vouchers: `voucherDocumentPrinter.ts` (`generateAccountingVoucherHtml`, `printAccountingVoucher`) including entries, debits/credits, narration, signature block, and desktop toolbar.
  - Purchase bills/challans: `purchaseDocumentPrinter.ts` (`generatePurchaseBillHtml`, `printPurchaseBill`) with line items, HSN, taxes, signature block, and desktop toolbar.
  - E-Way bill slips: `eWayBillSlipPrinter.ts` (`generateEWayBillSlipHtml`, `printEWayBillSlip`).
  - Party ledger statements: `ledgerStatementPrinter.ts` (`generatePartyLedgerStatementHtml`, `printPartyLedgerStatement`).
  - Report previews: `reportExportUtils.ts` (`printReportHtmlNative`, `printReportDocumentDirect` choosing `A4-landscape` whenever `config.orientation === 'landscape' || config.headers.length > 7`).
- **Modal Integrations & A4/PDF UX**:
  - `InvoicePreviewModal`: Responsive preview with Mobile touch cards and official A4 Sheet toggle, direct PDF generation on Print/PDF tap via `generatePdfNative` falling back to `printCurrentPage`, removed Set Default and Export menu, and scoped print CSS targeting `#invoice-a4-print-root`.
  - `BulkPrintModal`: Uses `print-modal-overlay` and `print-modal-container` with scoped `#bulk-print-container` height/overflow resets for multi-page document batches.
  - `BarcodeLabelModal`: Uses `print-modal-overlay` and `print-modal-container` with scoped `#barcode-print-canvas` resets and conditional `@page` size (`A4 portrait` vs `auto`).
  - Global `.print-modal-container` reset in `src/index.css` (`height: auto !important; max-height: none !important; min-height: 0 !important; overflow: visible !important;`).
  - `ThermalPrintModal` & `WhatsAppShareModal`: Dedicated `A4 / PDF` action in thermal modal, plus a direct WhatsApp-green **Share Image** action in both modals (`renderThermalPreviewImage` + `shareReceiptImage`) where thermal receipt images are captured from the live styled DOM via `html-to-image` (with a canvas-text fallback `renderThermalReceiptImage`). When running inside the Android native app, images are shared directly via `AndroidBridge.shareImage` (dispatching native `ACTION_SEND` intent with `FileProvider` URI), falling back to Web Share API or local download with WhatsApp deep-link.
  - `SimplifiedInvoiceModal`: Streamlined invoice preview that omits the redundant `A4 / PDF` button (full A4 preview lives in `ThermalPrintModal`), displays Print Slip and WhatsApp share actions, and contains line items inside a scroll container (`data-testid="invoice-preview-items-scroll"` with `max-h-[45vh] overflow-y-auto`).
  - `App.tsx`: Full A4 `InvoicePreviewModal` rendering state wired to `ThermalPrintModal.onPrintA4`.
  - **Payment Slip Printing (`src/core/printer/paymentSlip.ts`, `src/core/printer/thermalText.ts`, `PaymentReceiptSlipModal.tsx`)**: Payment In / Payment Out vouchers can be printed as a customer slip. `formatThermalCurrency` (ASCII `"Rs. 7,000.00"` with Indian comma grouping) and `sanitizeThermalText` (replaces `₹`, en/em dashes, bullets, and curly quotes while preserving Hindi/Devanagari) ensure ESC/POS slips never emit Unicode `₹`. `buildPaymentSlipData` shapes a `PassbookEntry` + `Party` + `CompanyProfile` into slip data (`PAYMENT RECEIPT` for `PAYMENT_IN`, `PAYMENT VOUCHER` for `PAYMENT_OUT`), `formatPaymentSlipText` renders fixed-width 32/48-column text (every line clamped to the paper width, word-wrapped names/addresses, one `Against #DOC` line per allocation, amount in words, balance after with Dr/Cr), and `buildPaymentSlipHtml` wraps that text in a standalone document with `@page { size: 58mm auto | 80mm auto }` escaped via `escapeHtml`. `PaymentReceiptSlipModal` is a thin wrapper over the shared `ThermalPrintSheet` (preview, 58mm/80mm toggle with `defaultWidth` initial, custom `EscPosBuilder` Bluetooth payload, no share image) and its `System Print` action (`onSystemPrint`) prints via `printDocument({ documentType: 'standalone-html', paperSize: 'default', skipPdfGeneration: true })`, bypassing native PDF export so Android routes directly to `printHtmlNative` (`AndroidBridge.printHtmlWithPaper` / `printHtml`) and the thermal printer instead of system print PDF view. Opened from the `VoucherEditorModal` read-only footer button `voucher-print-slip` for `PAYMENT_IN` / `PAYMENT_OUT` entries, from the Payment In / Payment Out list row print action (`payment-row-print-<voucherId>`) in `PaymentTransactionsView`, the `CashBankTransactionDetailModal` footer button `cash-bank-print-slip` via `onPrintSlip`, the `PartyPaymentPreviewModal` footer button `thermal-payment-btn`, and the `DashboardVoucherModal` footer button `thermal-payment-btn` when a linked party exists.
- **Cash & Bank Transaction Sharing & Mobile Simplification**:
  - `CashBankTransactionDetailModal.tsx`: Adds WhatsApp sharing (`data-testid="cash-bank-share-whatsapp"`) formatting structured WhatsApp messages with company branding, txn number, amount, date, account/contra route, reference, and narration via `safeOpenExternalUrl`. Includes party `*Total Balance Due:*` for non-transfer records when linked to a customer/supplier. Resolves `linkedParty` via priority fallback (1. `entry.partyId`, 2. `entry.rawVoucherId` → linked voucher `partyId`, 3. `entry.rawInvoiceId` → invoice `partyId` / `partyName`, 4. `entry.rawPurchaseId` → purchase `supplierId` / `supplierName`) so passbook `SALE` and `PURCHASE` ledger entries correctly include the party's total balance due.
  - `DashboardVoucherModal.tsx`: Includes optional `parties?: Party[]` prop; adds `*Total Balance Due:*` after voucher amount when linked to a customer or supplier with outstanding balance.
  - WhatsApp Total Balance Due helper (`getPartyTotalBalanceDue` in `src/core/utils/upiAndShare.ts`): Resolves signed overall party balances (`Math.max(0, currentBalance)` for customers, `Math.max(0, -currentBalance)` for suppliers, or fallback to document balance). Integrated across `buildWhatsAppMessage`, `InvoicePreviewModal`, `TableGridInvoiceModal`, `DashboardView`, `DashboardVoucherModal`, and `CashBankTransactionDetailModal`.
  - In `src/services/whatsappService.ts`: Appends vernacular `📊 *कुल बकाया राशि:*` for Hindi language shares, with duplicate inclusion guards.
  - Horizontally scrollable account card strip on mobile (`w-[175px] shrink-0 sm:w-auto`).
  - Compact 2-line passbook ledger rows with inline direction icon, title, reference, amount, and concise contra route cues (`Cash in Hand → HDFC Current A/C`), with reference and contra badges hidden on smallest screens (`hidden sm:inline-flex`) to prevent 360px viewport overflow.
  - Preserved testids (`cash-bank-reconcile-button`, `account-statement-ACC_CASH`, `account-statement-${acc.id}`), filter pills, and detail modal triggers.
  - Full backups include an optional `syncRemoteUrl` so a restore after reinstall restores the cloud link. Backups containing this field must be stored securely because it may include CouchDB credentials.
- **Reactive State & UI Integration (`src/core/store/useDataStore.ts`, `src/components/Parties/`)**:
  - `usePartyGroups()` and `usePartyCategories()` hooks provide selective reactive updates via `useSyncExternalStore`.
  - Phase 2.1 Batch 1: Migrated render-time `db.get*()` calls in `InventoryView`, `PartiesView`, and `BusinessReportsView` to granular store hooks (`useCompany`, `useInvoices`, `usePurchases`, `useStockAdjustments`, `useVouchers`, `useBankAccounts`, `useCashBankTxns`); remaining direct `db.get*` calls under `src/components` dropped from 152 to 141 (grep-measured). Handler-time reads stay direct by design.
  - Phase 2.1 Batch 2 (wave 1): Migrated 19 further render-time reads to domain hooks — `Sidebar`, `DaybookView`, `ExpensesView`, `ItemDetailSheet`, `CustomItemModal` and `CashBankTransactionDetailModal` (`useCompany`), `Gstr1View` (`useExpenses`), `SplitPaymentModal`, `InvoicePaymentModal`, `PaymentSettlementDock` and `VoucherEditorModal` (`useBankAccounts`), `ThermalPrintModal`, `WhatsAppShareModal` and `useInvoicePreviewModel` (`useParties`), `PartyInfoCard` (`usePartyGroups` + `usePartyCategories`), `ItemSettingsTab`, `ItemFormModal` and `CategoryManagementModal` (`useItems`). Prop overrides are preserved (`company || storeCompany`). Remaining direct `db.get*` calls under `src/components` dropped from 133 to 114 (App.tsx's 23 handler-only calls are unchanged). Deliberately deferred to wave 2: 21 sites whose arrays are consumed as `useMemo`/`useCallback` dependency identities (`TableGridInvoiceModal`, `RecordPaymentModal`, `VoucherEditorModal`, `PartyDetailModal`, `PaymentModalContext`, `SelectPartyModal`, `ItemDetailSheet`), plus props-destructuring defaults, post-early-return reads and JSX `map()` callbacks. `src/__tests__/dataAccessStandardization.test.ts` statically guards every migrated file.
  - **Tab-level View Memoization & App Subscription Narrowing (Phase 2.5 & 2.4)**:
    - *View Memoization*: `DashboardView`, `SalesHubView`, `PurchasesHubView`, `PartiesView`, `InventoryView`, `BusinessReportsView`, `CompanySettingsView` and the shell (`Header`, `TabletSidebar`, `BottomNav`) are exported as `React.memo(...)` components, and every handler `App.tsx` passes to them is a `useCallback`. This is only safe because (a) `useDataStore` snapshots are referentially stable, and (b) no memoized view reads storage during render — any such read must go through a `useDataStore` hook (e.g. `useItemCategories`) or the view must stay unmemoized. `src/__tests__/viewMemoization.test.tsx` enforces both the memo exports and the absence of inline arrow props in `App.tsx`.
    - *App.tsx Subscription Narrowing (Phase 2.5 & Follow-up)*: `App.tsx` external store subscriptions are narrowed from 9 collection hooks down to 3 domain hooks (`useCompany`, `useParties`, `useItems`) plus 1 derived primitive selector (`useWalkInVirtualBalance` backed by `withWalkInCustomerBalance` split out of `withWalkInCustomer`). All other data props (`invoices`, `purchases`, `expenses`, `vouchers`, `bankAccounts`, `cashBankTxns`) were removed from `App.tsx` view render paths (`DashboardView`, `SalesHubView`, `PurchasesHubView`, `PaymentTransactionsView`, `QuotationsEstimatesView`, `SalesOrdersView`, `DeliveryChallansView`, `SalesReturnsView`, `PurchaseOrdersView`, `PurchaseChallansView`, `PurchaseReturnsView`, `ExpensesView`, `InventoryView`, `PartiesView`, `DaybookView`, `CashBankManagementView`, `BusinessReportsView`, `NavigationMenuHubView`, `PaymentModalProvider`, `TableGridInvoiceModal`), with leaf views reading their own granular `useDataStore` hooks. A static assertion in `src/__tests__/viewMemoization.test.tsx` strictly guards that `App.tsx` imports and calls at most 4 hooks, restricted to `['useCompany', 'useParties', 'useItems', 'useWalkInVirtualBalance']`, and asserts that `App.tsx` contains no `db.get` calls in render paths.
    - *Derived Indexes Memoization (Phase 2.4)*: In `DashboardView.tsx`, party lookup maps (`partyById`, `partyByName`) are wrapped in `useMemo([activeParties])` for O(1) resolution during unified activity timeline construction; `totalSales`, `totalReceivables`, `totalPayables`, and `totalCashBankBalance` are memoized. In `Gstr1View.tsx`, unmemoized loops across invoices/purchases/expenses (HSN summary, GSTR-3B tax offset reductions, P&L aggregates) are wrapped in `useMemo`. In `DaybookView.tsx`, filtered voucher rows, `totalDebits`, and `totalCredits` are wrapped in `useMemo`. Regression tests in `src/__tests__/viewMemoization.test.tsx` assert that derived values remain unchanged and memoized builders do not recompute when unrelated state changes.
  - **POS QuickBillingView Decomposition (Phase 2.3a)**: Monolithic `QuickBillingView.tsx` decomposed into 4 focused hooks under `src/components/POS/quickBilling/` with zero behaviour change, while preserving the complete JSX and split-payment direct execution flow (no async React state race):
    - `usePosCart.ts`: Cart state (`cart`, `cartDiscountType`, `cartDiscountValue`, `additionalCharges`) and cart manipulation callbacks (`addToCart`, `updateCartQty`, `updateCartExclusivePrice`, `updateCartInclusivePrice`, `toggleCartPriceMode`, `updateCartPrice`, `removeFromCart`, `clearCart`).
    - `usePosCatalog.ts`: Catalog filtering state (`search`, `selectedCategory`, `catalogViewMode`), `categories` memo, `filteredItems` memo (tokenized multi-word search matching across `name`, `sku`, `barcode`, `category`, `hsnSacCode`), `handleBarcodeScanned`, single-mount hardware scanner subscriber, and search keyboard shortcuts.
    - `useHeldBills.ts`: Parked bills state with `localStorage` persistence under `'vyapar_pos_held_bills'`, pending resume confirmation state, and hold/resume/discard operations.
    - `usePosTotals.ts`: Derived invoice computations including intra/inter-state determination, per-line GST/cess calculation via `calculateInvoice`, overall discount allocation, additional charges, and integer-rounded grand total.
    - Static decomposition guard: `src/__tests__/quickBillingDecomposition.test.ts` (asserts the 4 hooks exist and export, `QuickBillingView.tsx` imports all four, no inline cart state or filteredItems useMemo, and total lines < 1400).
  - **VoucherEditorModal Decomposition (Phase 2.3b)**: Monolithic `VoucherEditorModal.tsx` decomposed by extracting edit-form state and allocation engine logic into 2 focused hooks under `src/components/Parties/voucherEditor/` with zero behaviour change, leaving `handleSaveLedgerItem`, `db.save*`/`db.reverse*` persistence calls, and the entire JSX untouched:
    - `useVoucherEditorForm.ts`: Edit-form state lifecycle (`isEditing`, `editDate`, `editAmount`, `editMode`, `editSplitCash`, `editSplitUPI`, `editSplitBank`, `editDiscount`, `editNotes`, `editType`, `editOpeningType`), `populateForm` callback (and seeding/resetting effects), bank-account selection (`availableBankAccounts`, `editBankAccountId`, `selectedBankName`), `partyTotalDue`, amount parsing/derived values (`totalSettled`, `isReceipt`, `currentAmount`, `currentDiscount`), and cancel/back reset hooks.
    - `useVoucherAllocations.ts`: Payment allocation engine state (`allocationsMap`, `allocationModeState`, `isManualAllocation`), document resolution (`resolvedParties`, `rawVoucherAllocations`, `effectiveInvoices`, `effectivePurchases`, `outstandingDocs`), allocation summary calculations (`totalAllocated`, `unallocatedAmount`, `isOverAllocated`, `isAnyDocOverAllocated`, `isSubmitDisabled`), interactive handlers (`handleAutoAllocate`, `handleSelectAll`, `handleClearAllocations`, `handleToggleDoc`, `handleAllocationValueChange`), and reset effects on `editType`/`party`/`editingLedgerEntry`.
    - Static decomposition guard: `src/__tests__/voucherEditorDecomposition.test.ts` (asserts both hook files exist and export, `VoucherEditorModal.tsx` imports both, no inline `useState<Record<string, number>>({})` or `handleAutoAllocate`, and total lines < 1300).
  - **Progressive Windowing (`src/core/utils/useProgressiveWindow.ts`)**: Lists above 100 rows render an initial window of 60 rows and grow by 60 via an IntersectionObserver sentinel rooted at `#main-content-scroll` (with a "Show more (N remaining)" button as the accessible fallback). The page scroll is preserved — no nested scroll containers and no new dependencies. Below the threshold, rendering is unchanged. Applied to `SalesHubView` invoices, `PartiesView` parties, `InventoryView` items, `ExpensesView` expenses, `PurchasesHubView` purchases, `PartyPassbookTable` ledger entries, `PaymentTransactionsView` Payment In/Out transactions and `CashBankManagementView` Cash & Bank ledger entries. Only the rendered rows are sliced: totals/counts, CSV exports, select-all/isIndeterminate and the precomputed passbook running balances always operate on the full list, so ordering (including `OPENING` first in oldest / last in newest order) is preserved.
  - `PartiesView`: Includes "Groups & Categories" management launcher, Group and Category filter dropdowns with auto-reset for stale IDs, and search token matching on group/category names.
  - `PartyGroupsCategoriesModal`: Tabbed palette editor for groups and categories with duplicate name validation and RBAC deletion protection (`rbac.canDeleteParty()`).
  - `AddEditPartyModal`: Live group and category assignment dropdowns with "Unassigned" default and "Party Type" classification.
  - **Shared Line-Item Engine (`src/core/invoicing/lineItemEngine.ts`)**: Phase 3.1. Centralizes `normalizeInvoiceLineItem`, `normalizePurchaseLineItem`, `recomputePrices`/`normalizePriceMode`, `finalizeTotals` (GST gating, overall discount, shipping, integer-rupee rounding), and unified payment status derivation via `derivePurchasePaymentStatus` and `derivePaymentStatus` (both sharing identical `(grandTotal: number, totalPaid: number)` signature and strict semantics: `grandTotal <= 0 → PAID`, `totalPaid >= grandTotal → PAID`, `totalPaid > 0 → PARTIAL`, else `UNPAID`; the 1-paise tolerance was removed from the invoice export to eliminate drift per Audit 4.11), and unified purchase bill calculations via `finalizePurchaseTotals` (reproducing `Math.max(0, Math.round(netAmount + shipping))` and two-decimal roundOff byte-for-byte). Composition gating is intentionally NOT applied to purchase bills (inward GST still incurred). Migrated: CreateInvoiceModal, TableGridInvoiceModal, QuickBillingView, TableGridPurchaseModal (item mapping, totals, and payment status). Covered by `src/__tests__/lineItemEngine.test.ts`, `src/__tests__/purchaseTotalsEngine.test.ts`, and `src/__tests__/settlementInvariants.test.ts`.
  - **Immutable Invoice Cost & Profit Snapshots (`src/core/invoicing/invoiceProfitSnapshot.ts`)**: Persists positive-magnitude cost/profit snapshots on `Invoice` (`totalCogs`, `grossProfit`, `profitMarginPct`, `profitSnapshotVersion: 1`) and `InvoiceItemEntry` (`purchasePrice`, `purchasePriceUnit`, `unitCost`, `lineCogs`, `lineProfit`) inside `db.saveInvoice()`. Stable line `id` values are preserved across edit flows (`TableGridInvoiceModal`, `InvoiceItemModal`, `QuickBillingView`, `lineItemEngine.ts`) with legacy `itemId+unit` matching fallback. Unchanged lines keep their locked snapshot even after catalog `purchasePrice` changes; qty/price/unit edits recalculate from the locked cost snapshot; new/changed items capture the current catalog cost; non-line saves (payments, E-Way Bill, status changes) preserve snapshots untouched. `returnEngine.calculateReturnLineEntries()` inherits source line cost snapshots and prorates `lineCogs` for credit notes. Reports (`calculateInvoiceLineProfit`, `calculateBillProfit`, `calculateSignedBillProfit`, `aggregateItemWiseSales`, `SalesRevenueCategory`) are snapshot-first with legacy fallback when missing, and `SalesRevenueCategory` treats `CREDIT_NOTE` as a contra row (`-1` multiplier, `Credit Note (CN)` badge, signed totals/CSV/PDF).
  - **Daybook Balanced Check & Cash/Bank Unassigned Balance Visibility**: `DaybookView` sums debits/credits in integer paise (`isBalanced = Math.abs(totalDebits - totalCredits) < 0.01`) and displays `Balanced` vs `Out of balance by ₹X` in both the header and PDF summary row (hardcoded `Balanced` badges removed from `ReportsNavList`). `CashBankManagementView` renders read-only cards for `summary.virtualAccounts` (e.g. `Legacy Bank (unassigned)`) fed from `summary.accountBalances[acc.id]` with a `Reconcile` CTA and no edit/withdraw actions so visible bank cards sum to `summary.totalBankBalance`.
  - **Settlement Module Architecture & Unification Deferral**: Payment splits, allocation, and cash-bank tracking span `paymentSplitUtils.ts`, `paymentAllocation.ts`, and `cashBankCalculator.ts`, all computing in integer paise via `src/core/money.ts`. Full unification of these three modules into a single consolidated settlement module is deferred to a dedicated batch with device verification due to high payment semantics risk. Cross-module settlement invariants are enforced by `src/__tests__/settlementInvariants.test.ts` (Audit 4.11).
  - **Typed Repository Layer (`src/core`)**: Phase 3.3. All `as any` casts removed from `src/core` (69 sites) by adding typed optional fields to `Invoice`/`PurchaseBill`/`Expense` (bank/cash account attribution) and replacing bridge casts with `getAndroidBridge()` plus typed `as <Type>` access. `@typescript-eslint/no-explicit-any` is now `error` for `src/core/**` in `eslint.config.js`. Covered by full tsc + lint gate.
  - **Integer-Paise Money Engine (`src/core/money.ts`)**: Phase 3.2 step 1. Added `Paise` type and integer-paise helpers (`addPaise`, `subPaise`, `mulPaiseByRate`, `divPaise`, `mulPaiseByFactor`, `negatePaise`, `absPaise`, `isZeroPaise`, `clampPaise`, `comparePaise`) alongside existing rupee helpers (additive, no breaking changes). Covered by `src/__tests__/moneyPaise.test.ts` (32 tests) + `money.test.ts` (15 tests).
  - **Payment Allocation Paise Migration (`src/core/accounting/paymentAllocation.ts`)**: Phase 3.2 step 2 (complete for this module). `getOutstandingDocuments`, `allocateOldestFirst`, `validateAllocations`, `applyAllocations`, `reverseAllocations`, `resolveSourceVoucherSplits`, `validateInvoicePreSave`, `validatePurchasePreSave` all accumulate in integer paise and convert with `fromPaise` only at their rupee boundaries. Rupee contracts, error strings, FIFO ordering, and payment-status derivation are unchanged. Tolerance mapping: `0.005 ₹ → 0 paise`, `0.01 ₹ → 1 paise`. Comparisons that were strict before (`paid < linkedTotal`, `targetSourceAmount !== existingSourceVoucher.totalAmount`) remain strict. Covered by `paymentAllocationOpeningBalance` (22), `paymentVoucherInvoiceLink` (41), `invoiceLinkedReturns` (13).
  - **Ledger Voucher Paise Migration (`src/core/accounting/ledger.ts`)**: Phase 3.2 step 2 (complete for this module). `validateVoucherBalance`, `createSalesInvoiceVoucher`, `createPurchaseInvoiceVoucher`, `createPaymentReceiptVoucher`, `createPaymentOutVoucher` compute tax, net, round-off, tender splits and totals in integer paise, emitting rupee `debit`/`credit`/`totalAmount` via a single `fromPaise` conversion. `createRcmJournalVoucher`, `createReversalVoucher` and `resolveAccountForSplit` are pure pass-throughs and stay unchanged. Entries remain exactly balanced under paise equality. Covered by `doubleEntryLedger`, `agingAndSplitPosting`, `paymentDiscountAccounting`, `ledgerReversalsAndRepair`, `splitBankArchitectureAndMigration` (58 tests). Model twins declared (Phase 3.2 step 3); UI input migration pending.
  - **Typed Model Paise Twins (`src/models`, `src/core/accounting/voucherTypes.ts`)**: Phase 3.2 step 3. Optional integer paise twin fields (`?: number`) declared across all entity model interfaces to strictly match runtime `KIND_CONFIGS` in `paisePersistence.ts` with zero behavior change. Purely additive typing with rupee fields remaining authoritative: `Party` (`openingBalancePaise`, `currentBalancePaise`), `Expense` (`amountPaise`, `taxableAmountPaise`, `taxAmountPaise`, `cgstAmountPaise`, `sgstAmountPaise`, `igstAmountPaise`), `BankAccount` (`openingBalancePaise`), `CashBankTransaction` (`amountPaise`), `LoanAccount` (`sanctionAmountPaise`, `emiAmountPaise`, `currentPrincipalOutstandingPaise`), `LoanTransaction` (`principalPaidPaise`, `interestPaidPaise`, `chargesPaidPaise`, `chargesPaise`, `totalAmountPaise`, `remainingPrincipalPaise`), `Voucher` (`totalAmountPaise`), `JournalEntryLine` (`debitPaise`, `creditPaise`), `PaymentAllocation` (`amountPaise`), `Invoice`/`PurchaseBill` (`totalGrossAmountPaise`, `totalDiscountPaise`, `totalTaxableAmountPaise`, `totalCgstPaise`, `totalSgstPaise`, `totalUtgstPaise`, `totalIgstPaise`, `totalCessPaise`, `totalTaxPaise`, `roundOffPaise`, `shippingAmountPaise`, `grandTotalPaise`, `paidAmountPaise`, `balanceAmountPaise`), line items (`unitPricePaise`, `discountAmountPaise`, `taxableAmountPaise`, `cgstAmountPaise`, `sgstAmountPaise`, `utgstAmountPaise`, `igstAmountPaise`, `cessAmountPaise`, `totalAmountPaise`), and `PaymentSplit` (`amountPaise`). Covered by `src/__tests__/modelPaiseTwinCoverage.test.ts` (72 tests) verifying dynamic extraction from `KIND_CONFIGS`, exact field coverage, and optional-only contract.
  - **Cash & Bank Document Filtering & Return Direction (`src/core/accounting/cashBankCalculator.ts`)**: `computeCashBankSummary` never moves money for `isCancelled` sales or purchases, for `ESTIMATE` / `SALES_ORDER` / `DELIVERY_CHALLAN` (non-sale types), or for `CREDIT_NOTE` payment splits (`s.mode !== 'CREDIT' && s.mode !== 'CREDIT_NOTE'`). Direction is document-aware: a paid **`CREDIT_NOTE` (sales return) is an outflow** (`flow: 'OUT'`, refund narration) and a purchase **`RETURN` / `noteType === 'D'` is an inflow**, including the `todayInflow` / `todayOutflow` split. `CREDIT`-mode (unpaid) documents are still ignored, voucher-allocation suppression is unchanged, and balances are never clamped. `computeCashFlowStatement` mirrors the same filters plus voucher-allocation suppression (`paymentAllocations` → `sourceDocument` → legacy party aggregate, using `remainingLegacyCredit` / `remainingLegacyDebit`) and excludes internal `DEPOSIT` / `WITHDRAWAL` / `TRANSFER` contra movements from `totalInflows` / `totalOutflows` / `netCashFlow`. Covered by `src/__tests__/auditSprint1MoneyFixes.test.ts`.
  - **GSTR-3B Document Scope & Signed ITC (`src/core/reports/reportAggregations.ts`)**: Table 3.1 outward supplies exclude cancelled documents and `CREDIT_NOTE` / `DEBIT_NOTE` / `ESTIMATE` / `SALES_ORDER` / `DELIVERY_CHALLAN`. Eligible ITC (Table 4) excludes cancelled documents, `PO`, `CHALLAN` and `INELIGIBLE_*` purchases, and **subtracts** `purchaseType === 'RETURN'` / `noteType === 'D'` tax from each component, so a purchase return reduces claimable credit. ITC components stay **signed** (no `Math.max(0, …)` clamp) — a return-heavy period legitimately reports negative net ITC, which is the reversal signal; only outward-supply totals are clamped at zero.
  - **Enforced Dependency Direction (`src/__tests__/architectureDependencyDirection.test.ts`)**: `src/models` must not import from `src/core`, `src/services`, or `src/components`; `src/core` and `src/services` must never import from `src/components`. Pure report aggregations live in `src/core/reports/reportAggregations.ts`, document grid row types in `src/models/documentGrid.ts`, and `PassbookEntry` in `src/core/parties/passbookTypes.ts`.
  - **Invoice Posting Preparation & Plans (`src/core/posting/invoicePostingPreparation.ts`, `src/core/posting/invoiceStockPlan.ts`, Phases 1–2)**: `prepareInvoiceForPosting()`, `findInvoiceNumberConflict()`, `buildInvoiceAuditEvent()`, and `planInvoiceStockAdjustment()` isolate pure invoice posting derivations, invoice-number conflict detection, stock adjustment planning, and audit event payload construction from `InvoicePurchaseStorage.saveInvoice()`. Persistence, `attachPaiseFields()`, `persistStockUpdates()`, party balance recalculation, `reconcileCreditNoteParent()`, and `auditTrail.logEvent()` execution remain in `InvoicePurchaseStorage`.
  - **`App.tsx` Composition Root & Feature Action Hooks (`src/hooks/useInvoiceActions.ts`, `src/hooks/usePurchaseActions.ts`, `src/hooks/usePartyActions.ts`, `src/hooks/useInventoryActions.ts`, `src/hooks/useBankingActions.ts`, `src/hooks/useExpenseActions.ts`, `src/hooks/useCompanyActions.ts`, `src/hooks/usePaymentLinkActions.ts`, `src/core/utils/documentLabels.ts`, Phases 1–6)**: `App.tsx` acts as the composition root (wiring state, modals, and callbacks) rather than housing business command handlers. Invoice save/delete command orchestration (`handleSaveInvoice`, `handleDeleteInvoice`, `reconcileInvoiceSourceVoucher`) lives in `src/hooks/useInvoiceActions.ts`, purchase save/delete command orchestration (`handleSavePurchase`, `handleDeletePurchase`) lives in `src/hooks/usePurchaseActions.ts`, party CRUD & payment recording (`handleSaveParty`, `handleDeleteParty`, `handleRecordPartyPayment`) lives in `src/hooks/usePartyActions.ts`, inventory CRUD & stock adjustments (`handleSaveItem`, `handleDeleteItem`, `handleSaveAdjustment`) lives in `src/hooks/useInventoryActions.ts`, bank account & cash/bank transaction CRUD (`handleSaveBankAccount`, `handleDeleteBankAccount`, `handleSaveCashBankTxn`, `handleDeleteCashBankTxn`) lives in `src/hooks/useBankingActions.ts`, expense CRUD (`handleSaveExpense`, `handleDeleteExpense`) lives in `src/hooks/useExpenseActions.ts`, company profile save (`handleSaveCompany`) lives in `src/hooks/useCompanyActions.ts`, payment allocation unlinking (`handleUnlinkPaymentAllocation`) lives in `src/hooks/usePaymentLinkActions.ts`, and pure document kind labels (`getInvoiceKindLabel`, `getPurchaseKindLabel`) live in `src/core/utils/documentLabels.ts`.
  - **Cash & Bank Summary Paise Migration (`src/core/accounting/cashBankCalculator.ts`)**: Phase 3.2 step 2 (complete for this module). `computeCashBankSummary` accumulates account balances, `todayInflow`/`todayOutflow`, per-invoice/per-purchase voucher allocations, legacy party/supplier aggregates, expenses, receipt/payment/contra vouchers and explicit cash-bank transactions entirely in integer paise (`addPaise`/`subPaise`/`comparePaise`). Proportional split allocation is exact integer math: `Math.round((splitPaise * unvoucheredPaise) / totalSplitsPaise)` with the legacy `|| unvoucheredPaise` fallback retained. Rupee values are emitted only at the boundary (`ledgerEntries[].amount`, `accountBalances`, and the four summary totals via `fromPaise`); `roundMoney` wrappers are gone. Chronological processing order, entry IDs, categories/modes and narration templates are unchanged. Covered by `cashBankCalculator`, `cashBankInvoiceOrder`, `cashBankReconciliation`, `ledgerReversalsAndRepair`, `splitBankArchitectureAndMigration`, `paymentVoucherInvoiceLink`, `paymentInBankOption`, `paymentTransactionsAndSystemParties` (123 tests).
  - **Cash & Bank Reconciliation Paise Migration (`src/core/accounting/cashBankReconciliation.ts`)**: Phase 3.2 step 2 (complete for this module). `buildCashBankReconciliation` accumulates opening balance, inflows, outflows, per-source breakdown and closing figures in integer paise, and computes `differencePaise` exactly instead of with a `0.005` epsilon. Balance-presence filtering uses `!isZeroPaise(...)`, mismatch/status/explanation branches use `differencePaise !== 0`, and duplicate-outflow grouping keys on integer paise instead of `round2(amount).toFixed(2)`. Every rupee field (`openingBalance`, `totalInflow`, `totalOutflow`, `netMovement`, `computedClosing`, `ledgerClosing`, `difference`, breakdown rows, candidate `amount`, report totals) is emitted via `fromPaise`; the `round2` helper is gone. Issue codes/severities/messages, `ORDERED_SOURCES` ordering, account ordering, status rules and `buildReconciliationCsvRows` are unchanged. Covered by `cashBankReconciliation`, `cashBankCalculator`, `cashBankInvoiceOrder`, `splitBankArchitectureAndMigration`, `ledgerReversalsAndRepair` (43 tests).
  - **Payment Split Utils Paise Migration (`src/core/accounting/paymentSplitUtils.ts`)**: Phase 3.2 step 2 (complete for this module). `parseSplitsFromNotes`, `parseSplitsFromInvoice`, `parseSplitsFromPurchase` and `derivePaymentSettlement` compute guards, raw paid totals, overpayment clamping and balance in integer paise; `paidAmount`/`balanceAmount`/split `amount` values are emitted via `fromPaise`. `derivePaymentSettlement` uses `clampPaise(rawPaidPaise, 0, grandTotalPaise)` and `balancePaise <= 1` (the former `0.01 ₹` single-mode tolerance) for payment-mode selection. `formatSplitNotes` only converts its inclusion guards; the rendered text still interpolates the original rupee amounts and `balanceDue.toFixed(2)`, so notes stay byte-identical. Covered by `paymentSplitUtils`, `splitBankArchitectureAndMigration`, `paymentVoucherInvoiceLink`, `lineItemEngine`, `paymentDiscountAccounting` (89 tests).
  - **Report Calculator Paise Migration (`partyDues.ts`, `aging.ts`, `cashFlowCalculator.ts`)**: Phase 3.2 step 2 (complete for these modules). `computePartyDues` sums receivables/payables in paise (`absPaise` for supplier payables); `computeAgingBreakdown` accumulates bucket summaries and per-party brackets/totals in paise with the settled filter `balancePaise <= 1` (formerly `<= 0.01 ₹`), converting to rupee rows at return; `computeCashFlowStatement` accumulates opening liquid balance, per-section inflow/outflow/net and the closing balance in paise, replacing every `Math.round(x * 100) / 100`. All three emit rupee numbers only at the return boundary; classification, ordering and section shapes are unchanged. Covered by `agingAndSplitPosting`, `partyDues`, `gstr3bAndCogsCalculations`, `ledgerReversalsAndRepair` (56 tests).
  - **Balance Sheet Paise Migration (`balanceSheetCalculator.ts`)**: Phase 3.2 step 2 (complete for this module). `computeBalanceSheetSummary` accumulates liquid balances, receivables (with invoice fallback), ITC, payables (with purchase fallback), loan principal, section totals, assets/liabilities, equity and variance in integer paise; section totals are summed from paise variables rather than re-summed from rupee items, and every emitted amount/total/variance uses `fromPaise`. The balancing-equation tolerance is `Math.abs(variancePaise) < 100` (the former `< 1 ₹`). `roundMoney`/`addMoney`/`subMoney`/`sumMoney` imports removed. Covered by `gstr3bAndCogsCalculations`, `cashBankCalculator`, `ledgerReversalsAndRepair`, `dashboardCashBankBalance` (52 tests).
  - **Additive Paise Persistence (`src/core/accounting/paisePersistence.ts`)**: Phase 3.2 step 3.1–3.2. `attachPaiseFields(doc, kind)` is a pure, idempotent transform that adds `__paiseSchema: 1`, `__paiseKind`, and a `<field>Paise` integer twin for every present, finite rupee field, including nested `items[]`, `paymentSplits[]`, `entries[]` and `paymentAllocations[]`. Absent optional fields get no twin (never a fabricated `0`). `verifyPaiseFields(doc)` re-checks `fromPaise(twin) === rupee` per field (dotted paths for nested rows) and `hasCurrentPaiseSchema(doc)` gates on the schema version. Attachment happens only at the storage write choke points — `saveInvoice`, `savePurchase`, `saveVoucher`, `saveExpense`, `saveBankAccount`, `saveCashBankTransaction`, `saveLoan`, `saveLoanTransaction`, `saveParty` — so UI code keeps passing rupee values. Rupee fields remain authoritative; twins are caches, so rollback is "ignore the new fields". Read adoption and the print/UI adapters are still pending (steps 3.5+). Covered by `src/__tests__/paisePersistence.test.ts` (17 tests).
  - **Paise Backfill Migration (`src/services/db/paiseMigrationStorage.ts`)**: Phase 3.2 step 3.3–3.4. `StorageService` now extends `PaiseMigrationStorage` (chain tail: `… → SyncStorage → PaiseMigrationStorage`). Three read-only-or-gated entry points:
    - `planPaiseMigration()` — pure inspection: per entity (`invoice`, `purchase`, `voucher`, `expense`, `party`, `bankAccount`, `cashBankTxn`, `loan`, `loanTxn`) it reports `total` / `current` (`__paiseSchema === 1`) / `pending`. Never writes.
    - `runPaiseMigration({ dryRun, batchSize })` — backup-gated by `createAndVerifyPreMigrationBackup('paise-schema-v1')`; if the backup cannot be created and read back it aborts with `BACKUP_FAILED: …` and performs **zero** writes. Otherwise it walks documents in original array order: for already-current docs with stale twins (`fromPaise(twin) !== rupee`), it repairs them with `attachPaiseFields` and counts them as `repaired` (recording divergences for report visibility) rather than skipping them; attaches + verifies each pending doc, refuses to write any doc whose twins fail verification (recorded as a divergence instead), then flushes cloned arrays through `set(storageKey, list)` and `backgroundPouchPut(...)` every `batchSize` (default 50) changes. Order, `_id`/`_rev` and every rupee field are preserved. Idempotent and resumable by construction: a completed or interrupted run leaves every migrated doc stamped, so the next run migrates 0.
    - `verifyPaiseIntegrity()` — read-only sweep returning `{ entity, id, path, rupee, paise }` divergences for docs that carry `paiseSchema`. Derived rates (`unitPrice` in items) carry sub-paise precision from `lineTotal / quantity` and are stamped as best-effort integer projections by `attachPaiseFields` but excluded from `verifyPaiseFields` round-trip equality checks. Docs without the marker are skipped, never treated as errors.
    - `scheduleStartupPaiseIntegrityCheck(db)` is called from `src/services/db.ts` beside `scheduleStartupDivergenceCheck()`; it runs after paint, only `console.warn`s a summary count and can never throw or write. `runPaiseMigration` is never invoked automatically — it requires an explicit call.
    Covered by `src/__tests__/paiseMigration.test.ts` (11 tests: plan counts, dry-run no-write, full run + twins, idempotency, backup-failure abort, tampered-twin detection, rupee-field byte-identity, startup warn, stale twin repair [W1], sub-paise unitPrice [W2], payment voucher allocation edit regression [W4]).
  - **Paise Read Adoption (`readPaiseOr` in `src/core/accounting/paisePersistence.ts`)**: Phase 3.2 step 4. `readPaiseOr(doc, field, fallbackPaise = 0)` returns the persisted integer twin **only** when the document carries `__paiseSchema: 1` and the twin equals `toPaise(rupee)` exactly; in every other case (no marker, tampered twin, non-integer, `NaN`, missing field, non-object doc) the rupee-derived paise — or `fallbackPaise` — wins. It never throws, never mutates and never logs, so a rollback is simply ignoring the twins. Adopted across core accounting calculators and report boundaries: `partyDues.ts` (`currentBalance`), `balanceSheetCalculator.ts` (customer/supplier `currentBalance` ×2, invoice `balanceAmount`, purchase `balanceAmount`, loan `currentPrincipalOutstanding`), `aging.ts` (`balanceDue`, reading `balanceDue`/`balanceDuePaise`/`paiseSchema` forwarded by `BusinessReportsView.tsx` and `PartyKhataDuesCategory.tsx`), `cashBankCalculator.ts` (account `openingBalance`, invoice `paidAmount`/`grandTotal`, purchase `paidAmount`/`grandTotal`, expense `amount`, transaction `amount`, voucher entries), `cashBankReconciliation.ts` (account `openingBalance`), `cashFlowCalculator.ts` (account `openingBalance`, invoice/purchase `paidAmount`/`grandTotal` with line items using `readRupeeOr`), `ledger.ts` (`validateVoucherBalance` for entry `debit`/`credit`), `paymentAllocation.ts` (`openingBalance`, invoice/purchase `balanceAmount`, `grandTotal`, `paidAmount`), and `paymentSplitUtils.ts` (`paidAmount`, `balanceAmount`, `grandTotal`). Aggregates that already return paise (`cashBankSummary`, GSTR-3B, stock valuation, trading summary) are untouched. Adoption is numerically neutral by construction; real precision gains require a later step where the twin is allowed to win. Covered by `src/__tests__/paiseReadAdoption.test.ts` (15 tests).
  - **Paise Print Adapters (`readRupeeOr` in `src/core/accounting/paisePersistence.ts`)**: Phase 3.2 step 5. `readRupeeOr(doc, field, fallback = 0)` returns the twin only when the doc is schema-current and `fromPaise(twin) === rupee`; in every other case it returns the **raw** stored rupee value (never re-rounded), so printed output is byte-identical by construction. Adopted across document print builders and thermal adapters reading persisted fields: `thermalReceiptText.ts` (item rate/amount, taxable, discount, CGST/SGST/IGST/cess, shipping, round-off, grand total, paid, balance, party balance), `purchaseDocumentPrinter.ts`, `eWayBillSlipPrinter.ts`, `expenseVoucherPrinter.ts`, `paymentReceiptText.ts` (`amount`, `partyBalance`), `ledgerStatementPrinter.ts` (`party.currentBalance`), `src/core/printer/escpos.ts` (`item.rate`, `item.amount`, totals/tax/subtotal/discount), and `src/core/printer/escposBinary.ts` (`item.rate`, `item.amount`, totals/tax/subtotal/discount). A later "trust the twin" switch only has to change `readRupeeOr`. Covered by `src/__tests__/paisePrintAdapters.test.ts` (19 tests: reader table incl. 3-decimal rupees staying unrounded, plus identical output with/without twins and with a tampered twin for each builder).
  - **Paise Backfill UI (`src/components/Settings/PaiseBackfillCard.tsx`)**: manual maintenance surface rendered at the end of Settings → Data & Sync, immediately after the read-only integrity check card. *Check plan* calls `db.planPaiseMigration()` and lists total/current/pending per entity; *Run backfill* switches to an inline two-step confirm (never `window.confirm`) and only then calls `db.runPaiseMigration()`, which stays backup-gated, per-doc verified and idempotent. The card then re-plans and renders `Migrated · Repaired · Skipped · Divergences` plus the backup id and a shortened checksum (or the verbatim `BACKUP_FAILED: …` reason), along with an expandable collapsible list of all `divergences[]` (entity, id, path, rupee, paise) with dedicated row test IDs. Both calls are wrapped so the component never throws. The migration is still never invoked automatically. Covered by `src/__tests__/paiseBackfillCard.test.tsx` (7 tests: initial disabled state, plan counts, confirm/cancel without writes, successful run + refreshed plan, backup-failure abort, empty database, divergence collapsible list [W3]).

### J. OTA Update Detection & Auto-Prompt (`updateService.ts`, `AppUpdatePrompt.tsx`, `otaPromptStorage.ts`)
- **Launch-Only Detection**: Background check runs strictly once on mount in `App.tsx` (`updateService.checkForUpdates()`). No foreground polling or timer-based checks.
- **Auto-Prompt Invariants (`otaPromptStorage.ts`)**:
  - `shouldAutoPromptOta(version, { currentVersion })`: Evaluates whether the detected version warrants an automatic prompt. Returns `false` if `version` equals `currentVersion`, matches `readSkippedOtaVersion()`, or matches `readNotifiedOtaVersion()`.
  - Keys in `localStorage`: `vyapar_ota_skipped_version` (skipped version), `vyapar_ota_notified_version` (notified version).
  - Defensive `try/catch` storage wrappers ensure corruption or missing storage never throws or crashes.
  - Manual update check from Settings (`handleCheckUpdate(true)`) intentionally ignores skipped/notified state, always opening `AppUpdateModal` directly.
- **Compact Overlay UI (`AppUpdatePrompt.tsx`)**:
  - Centered dismissible card dialog (`role="dialog"`, `aria-modal="true"`, `aria-labelledby`) with primary button autofocus and Escape dismissal.
  - Platform-aware subtitle via `updateService.isPwaEnvironment()`: "A new web build is ready to apply." (PWA) vs "A new APK download is ready to install." (Android).
  - Dynamic release notes fetched via `updateService.fetchDynamicReleaseNotes()` (max 3 bullets + "+N more" indicator), upholding repository invariant 13 (zero hardcoded fallback release notes).
  - Priority 25 back navigation (`useBackNavigation`) handles Android hardware/gesture back to dismiss cleanly.
  - Actions: **Update Now** (opens full `AppUpdateModal`), **Later** (dismisses prompt; retains tappable bottom status toast), and **Skip this version** (dismisses prompt, persists skipped version, suppresses update toast for that version).
  - `isMandatory` releases hide Later/Skip buttons and switch primary button label to `Update now (required)`.
  - Covered by `src/__tests__/appUpdatePrompt.test.tsx` (8 tests).
- **Dashboard OTA Notification Card (`DashboardView.tsx`)**:
  - Rendered as the first child of the dashboard container, directly above the Financial Overview card, when an update is available (`updateInfo?: AppReleaseInfo | null`).
  - Gated in `App.tsx` via `updateInfo={hasUpdate && !isUpdateBannerDismissed ? latestRelease : null}` with per-session dismissal (`isUpdateBannerDismissed`).
  - Optional props in `DashboardViewProps`: `updateInfo?: AppReleaseInfo | null`, `onOpenUpdate?: () => void`, `onDismissUpdate?: () => void`.
  - Compact presentation: `system_update` icon, clean version headline (`Update available — v{cleanVersion}`), optional release title, 1-tap "Update" button (opens `AppUpdateModal`), and dismiss button (`aria-label="Dismiss update notification"`). Whole card body is also clickable.
  - Zero release notes bullets rendered in banner (preserves dashboard compactness). Renders nothing when `updateInfo` is null/undefined (no layout shifts).
  - Covered by `src/__tests__/dashboardOtaBanner.test.tsx` (6 tests).

### I. Read-Only Cash/Bank Reconciliation Audit (`cashBankReconciliation.ts`, `CashBankReconciliationPanel.tsx`)
- **What the Report Shows**:
  - Comprehensive per-account audit: configured opening balance, total inflows, total outflows, net movement, computed closing balance, ledger closing balance, and difference.
  - Verification of the fundamental double-entry equation: `Opening + Inflows − Outflows = Closing`.
  - Detailed breakdown of inflows and outflows grouped by transaction source (Sales receipts, Purchase payments, Expenses, Party vouchers, Contra transfers, Direct in/out).
  - Explicit audit signals and issue flagging: negative opening balance, negative closing balance, lack of recorded inflows, unconfigured account IDs found in transactions, ledger mismatch, and candidate duplicate outflows.
- **Why a Negative Balance Can Be Real**:
  - The cash/bank ledger balance can legitimately be negative when opening balances are negative or when recorded outflows (expenses, vendor payments, drawings, bank transfers) exceed opening balance and recorded inflows.
  - A negative total or account balance is a **real ledger position arising from recorded entries, not a calculation error**. Possible real-world causes include unrecorded cash infusions/funding, unrecorded sales/receipts, bank overdraft facilities, or duplicate outflow entries.
- **Strictly Read-Only Guarantee**:
  - The reconciliation engine is a pure, zero-dependency service with no mutations, network calls, or database writes.
  - The UI panel is strictly read-only: it contains no "Fix", "Adjust", "Auto-resolve", "Repair", or "Write" actions.
  - The app will **never** silently auto-adjust or alter account balances or voucher entries. Any adjustments or corrections must be entered manually and explicitly by the user with proper source documents.
- **Duplicate Payment Candidates as Review Signals**:
  - Only non-contra outflow entries sharing the exact account, date, amount (to 2 decimals), and non-empty reference number are flagged.
  - Candidates are surfaced strictly as review signals for manual verification, not proof of error or duplicate payments.
- **Exporting the Reconciliation Report**:
  - Users can export the complete audit via the "Export CSV" button in the Balance Reconciliation panel.
  - Generates RFC 4180-compliant CSV files with UTF-8 BOM and CWE-1236 formula sanitization, including distinct sections for Account Summaries, Source Breakdowns, and Duplicate Candidates. Filename format: `cash_bank_reconciliation_YYYY-MM-DD.csv`.

---

## 5. Key Presentation Flows & Navigation

### A. Invoice Generation
- **`TableGridInvoiceModal.tsx`**: Full-featured desktop/tablet tax invoicing with multi-item grid, tax breakdowns, HSN picker, and payment splits.
- **`QuickBillingView.tsx`**: High-speed retail POS counter mode with barcode scanning, quick cash tender calculator, dynamic UPI QR, and multi-tender splits.
- **Split Payments**: Pass resolved tender breakdown directly into checkout handlers to prevent asynchronous React state race conditions. Derive status as `PAID` (`totalPaid >= grandTotal`), `PARTIAL`, or `UNPAID`.

### B. Inventory Management
- **`InventoryView.tsx`**: Searchable, filterable stock catalog.
  - Search bar is **sticky / floating** (`sticky top-0 z-20`) for seamless search while scrolling.
  - Tokenized search: searches every word across name, SKU, barcode, and HSN.
  - Quick 1-tap **'X'** clear button on non-empty search.
- **`ItemDetailSheet.tsx`**: Displays live stock, pricing, and full transaction history.
  - Each sales transaction row links to `invoiceId` and opens the sales invoice preview.
  - Each purchase transaction row links to `purchaseId` and opens the purchase bill preview.
- **`ItemFormModal.tsx`**: Add/Edit item modal. Displays a real-time warning banner if the typed name already exists in the catalog (excluding the current item in edit mode).

#### Item Name Display Invariant (all item surfaces)
- Item names must **never** be hidden behind an ellipsis due to narrow viewports. Every surface that renders an item name (`PosCatalogCard` grid + list rows, `QuickBillingView` cart rows, `InventoryItemCard`, `ItemDetailSheet`, `InvoiceItemModal` picker, `ReturnItemPickerModal`, `DocumentLineItemsGrid` card/compact views) uses `line-clamp-2 break-words leading-tight` and carries `title={item.name}` for the full value.
- Avoid `truncate`/`whitespace-nowrap` on item names, and avoid wrapping the name in horizontally scrolling (`overflow-x-auto`) containers.
- Regression guard: `src/__tests__/itemNameWrapping.test.tsx`.

### C. Parties & Ledger Architecture (`PartyDetailPage.tsx`)
- **Responsive Layout**:
  - **Tablet & Wide (`md:` and above)**: Split into non-scrolling Left Column (fixed Party Info Card, Record Payment, New Invoice / New Bill) and Right Column (Transaction Ledger table).
  - **Mobile (`< md`)**:
    - Full Party Info Card in natural document flow.
    - Sticky party name topbar automatically slides out of view on scroll (`-translate-y-full opacity-0 pointer-events-none`).
    - Floating compact card (with back button, party avatar, name, and live balance) slides down into `top-1.5` (`z-30`) to replace the topbar.
    - Zero-height anchor wrapper (`h-0 overflow-visible pointer-events-none`) prevents ghost vertical spacing above the balance card.
    - Scroll hysteresis: activates at `scrollTop > 80px`, deactivates only when scrolling back to `< 40px`.
    - Bound to `#main-content-scroll` scroll events.

### D. Settings Hub & Overhaul (`CompanySettingsView.tsx`)
- Responsive split-pane Hub with vertical navigation sidebar on desktop (`md:`) and stacked view on mobile:
  1. Business Profile (Company details, GST & Tax compliance, Composition scheme toggle)
  2. Billing & Invoices (Prefixes, numbering, payment QR, default print format)
  3. Inventory & Items (Negative stock allow toggle, buy price visibility)
  4. Hardware & Printing (Thermal 58mm/80mm, margins, auto-cut)
  5. App Preferences (Language, theme, app lock, OTA updates, Dashboard Quick Actions — choose 1–8 shortcuts)
  6. Data & Sync (Cloud sync, multi-device pairing, import/export)
  7. Security & Audit (Immutable SHA-256 MCA audit trail)
- Dashboard Quick Actions are stored in `SyncedSettings.dashboardQuickActions` (max 8, normalized by `src/core/settings/dashboardQuickActions.ts`) and rendered by `DashboardView` as compact tiles (`h-14 sm:h-16`) in a 4-column responsive matrix using the same navigation/creation handlers as the legacy shortcuts.
- **Dashboard & Party Phase 1 Light Theme High-Contrast Redesign & Declutter (`DashboardView.tsx`, `PartyInfoCard.tsx`, `PartyDetailModal.tsx`, `PartyPassbookTable.tsx`)**:
  - **Layout & Floating Clearance**: Dashboard root container enforces `pb-28 sm:pb-6` bottom padding so the activity feed cleanly clears mobile bottom navigation bars and floating action buttons without obstructing transaction items.
  - **Dashboard Financial Overview Light Card**: High-contrast light card (`bg-white dark:bg-surface-container-lowest`, `text-on-surface`, `border border-outline-variant/40`, soft shadow) with `text-slate-900` values, `text-slate-600` labels, emerald accents for money in (`Total Sales`, `To Collect`), rose accents for money out (`To Pay`), and `bg-slate-50` tinted subpanels (`Total Sales`, `Cash & Bank`). Decluttered redundant helper text ("X bills recorded", "from X parties", "to X suppliers", "• Cash in hand & bank accounts", "Fast Shortcuts") while retaining count badges and tightened vertical padding.
  - **Party Summary Card & Sticky Header**: `PartyInfoCard` and mobile floating sticky summary in `PartyDetailModal` render as clean high-contrast light surfaces (`bg-white text-on-surface`, `text-slate-900` primary balances, `text-slate-600` labels, light tinted metric panels for Total Bill/Paid, `bg-slate-200` credit line progress track, and light status badges). In `PartyInfoCard`'s sub-metrics bar, `Total Bill:` and `Total Paid:` sit on the left, with `Record Payment` and `New Invoice`/`New Bill` action buttons placed right-aligned on the right (`ml-auto justify-end`), eliminating the separate quick actions bar in `PartyDetailModal` while preserving the collapsible `RecordPaymentModal` drawer. Redundant opening balance info chip and collapsible drawer opening balance row are removed from `PartyInfoCard` for a decluttered presentation.
  - **Business Activity Timeline & Party Passbook Feeds**:
    - Timeline transactions sort descending by latest creation time (`createdAt`) so newly recorded activities render at the top, falling back to document business date (`date`) when `createdAt` is absent, while each row continues to display the document's business date. Ties break on document `identifier` then `id`.
    - Transaction rows rendered as clean white surface cards (`bg-white dark:bg-surface-container-lowest`, `text-slate-900` party/voucher titles, `text-slate-600` document identifiers, `text-slate-500` dates, `text-emerald-700` money-in, `text-rose-700` money-out, `border-outline-variant/30`, soft shadow) within a light gray outer section (`bg-slate-50 dark:bg-surface-container-low`) for crisp contrast and legibility without dark cards.
    - Decluttered per-row payment mode, multi-line descriptions, and full inline action bars. Retains type badge, overdue badge, date, party name, document identifier, amount, and payment status / balance due.
    - Preserves 1-tap WhatsApp sharing via a single compact share icon (`button[title="Share Receipt"]`, `aria-label="Share receipt"`) on each row with `stopPropagation`.
    - Row tap opens contextual document details (`onViewInvoice`, `onViewPurchase`, `DashboardVoucherModal`, `SimplifiedExpenseModal`).
    - Search input remains sticky and instantly accessible; transaction type, payment status, and date range filters are collapsed behind a compact expandable "Filter" toggle button with an active filter count badge.
- **Business Activity Timeline Feed Tags (`DashboardView.tsx`)**:
  - Feed items derive their `typeLabel` strictly from the document's specific type:
    - Sales: `CREDIT_NOTE` -> `Sales Return`, `DEBIT_NOTE` -> `Debit Note`, `DELIVERY_CHALLAN` -> `Delivery Challan`, `ESTIMATE` -> `Quotation / Estimate`, `SALES_ORDER` -> `Sale Order`, standard -> `Sale Invoice`.
    - Purchases: `CHALLAN` -> `Purchase Challan (GRN)`, `PO` -> `Purchase Order`, `RETURN` / `DEBIT_NOTE` -> `Purchase Return`, standard -> `Purchase Bill`.
    - Vouchers: `RECEIPT` -> `Receipt Voucher`, `PAYMENT` -> `Payment Voucher`, `CONTRA` -> `Contra Voucher`, `JOURNAL` -> `Journal Voucher`, `DEBIT_NOTE` -> `Debit Note`, `CREDIT_NOTE` -> `Credit Note`.
    - Expenses: `Expense`.
  - Return documents (Sales Return, Purchase Return) render with distinctive purple return badges and `assignment_return` icons.
- **Phase 2: Inventory, Purchases, and Sales Hubs Light-Theme Contrast & Declutter (`InventoryView.tsx`, `InventoryItemCard.tsx`, `PurchasesHubView.tsx`, `SalesHubView.tsx`)**:
  - **High-Contrast Typography & Hierarchy**: Replaced low-contrast secondary labels (`text-outline`, `text-on-surface-variant`) with high-contrast `text-slate-600` (or `text-slate-500` minimum), item/party headings with `text-slate-900`, and monetary amounts with high-contrast tabular figures.
  - **Card & Border Strengthening**: Strengthened card, row, and input borders from `/15` or `/20` to at least `border-outline-variant/30` and elevated card surfaces to `shadow-sm` for crisp visual separation across high-density lists.
  - **Inventory Hub Valuation & Sticky Controls**: Converted top stock valuation to a high-contrast light card (`bg-surface-container-lowest border border-outline-variant/30 shadow-sm`) with `text-slate-600` labels, `text-slate-900` values, and an amber alert badge for restock. Preserved sticky search bar with 1-tap clear button, privacy toggles, and filter sheet.
  - **Purchases & Sales Hubs Declutter**: Removed redundant helper text (e.g. "X items" within line 3 and redundant "bill/bills" duplications) to keep transaction cards compact and readable. Preserved sticky search bars, date range filters, multi-select bulk toolbars, quick pay triggers, and statutory E-Way / conversion badges.
- **Phase 3: Payments, Cash & Bank, Reports, and Settings Light-Theme Contrast & Declutter (`PaymentTransactionsView.tsx`, `CashBankManagementView.tsx`, `BusinessReportsView.tsx`, `BusinessPerformanceCard.tsx`, `ReportsNavList.tsx`, `DedicatedReportPageHeader.tsx`, `CompanySettingsView.tsx`)**:
  - **Business Performance Card Converted to Light High-Contrast (`BusinessPerformanceCard.tsx`)**:
    - Eliminated dark card theme (`bg-slate-950`, `bg-slate-900`, `border-slate-850`, `text-white`), replacing it with a light surface (`bg-white dark:bg-surface-container-lowest text-slate-900 border border-outline-variant/30 shadow-sm`).
    - Metric cards across all 3 slides (Profits & Margins, Sales & Purchases, Stock Valuation) render in light tinted panels (`bg-emerald-50/70 border-emerald-200`, `bg-teal-50/70 border-teal-200`, `bg-blue-50/70 border-blue-200`, `bg-amber-50/70 border-amber-200`, `bg-purple-50/70 border-purple-200`) with high-contrast 700-level amounts (`text-emerald-700`, `text-teal-700`, `text-blue-700`, `text-amber-700`, `text-purple-700`, `text-rose-700`) and `text-slate-900` values.
    - SVG Area Chart container upgraded to light surface (`bg-slate-50 border border-slate-200/80 shadow-xs`) with `#cbd5e1` zero baseline/vertical guides, `#64748b` axis typography, and `#ffffff` stroke halos around active beacons and badges.
    - Bottom slide navigation selector upgraded to a light tab matrix (`bg-slate-100 border border-slate-200`, active tab `bg-white text-slate-900 shadow-xs border border-slate-200`, inactive tab `text-slate-600 hover:text-slate-900`).
  - **Reports Hub & Dedicated Page Headers (`ReportsNavList.tsx`, `DedicatedReportPageHeader.tsx`)**:
    - Report navigation cards elevated to `shadow-sm` and `border-outline-variant/30` with `text-slate-900` titles, `text-slate-600` subtitles, and `text-slate-600` chip tags.
    - Standalone report page headers updated with `text-slate-900` titles, `text-slate-600` subtitles, and `text-slate-500` search placeholders.
  - **Payments Hub (`PaymentTransactionsView.tsx`)**:
    - Total summary metrics card upgraded to `border-outline-variant/30 shadow-sm` with `text-slate-600` uppercase labels, `text-slate-900` figures, and `text-slate-500` sublabels.
    - Sticky search & filter bar uses `border-outline-variant/30 shadow-xs` with `text-slate-900` input and `text-slate-500` placeholder/icons.
    - Payment In and Payment Out transaction rows use `border-outline-variant/30 shadow-sm hover:shadow-md` with `text-slate-900` counterparty names, `text-slate-600` date/mode/ref secondary details, and light badges.
  - **Cash & Bank Management (`CashBankManagementView.tsx`)**:
    - Compact financial summary strip upgraded to `border-outline-variant/30 shadow-sm` with `text-slate-600` labels, `text-slate-900` balances, and `text-slate-500` subtexts.
    - Preserved negative balance banner and its invariant test phrase (`not a calculation error`).
    - Account register cards use `border-outline-variant/30 shadow-sm` with `text-slate-900` titles and `text-slate-500` sublabels.
    - Passbook ledger feed items use `border-outline-variant/30 shadow-sm` with `text-slate-900` titles, `text-slate-600` secondary lines, and `bg-slate-100 text-slate-700` mode chips.
  - **Company Settings Hub (`CompanySettingsView.tsx`)**:
    - Settings navigation sidebar elevated to `border-outline-variant/30 shadow-sm` with `text-slate-900` item labels, `text-slate-600` subtitles, and `text-slate-500` version footer.
- **Phase 4: Billing & POS (`QuickBillingView.tsx`) Light-Theme Contrast & Declutter**:
  - **High-Contrast Light Catalog Pane**:
    - Replaced all low-contrast `text-outline` labels with `text-slate-600` (or `text-slate-500` minimum), item headings with `text-slate-900`, and prices with bold tabular numbers.
    - Upgraded top control ribbon with `text-slate-600` bill numbers and high-contrast held bills button (`border border-outline-variant/30`).
    - Sticky search & barcode input upgraded to `border-outline-variant/30 shadow-sm focus-within:border-secondary` with `text-slate-900` input, `text-slate-500` placeholder, and 1-tap clear button.
    - Category pills and grid/dense list view toggles use `border-outline-variant/30 shadow-sm` with `text-slate-700` inactive states.
    - Catalog grid items use `border-outline-variant/30 shadow-sm hover:border-secondary` with `text-slate-900` titles, `text-slate-500` categories, and `bg-slate-100 text-slate-600 border border-slate-200` stock badges.
    - Dense list items use `border-outline-variant/30 shadow-sm divide-outline-variant/20` with `text-slate-900` names, `text-slate-500` metadata, and `border-outline-variant/30` add buttons.
  - **Right Desktop Cart Pane & Mobile Cart Drawer**:
    - Customer selection bar upgraded to `border-outline-variant/30 shadow-sm` with `text-slate-900` party names, `text-slate-500` phone/balance details, and `bg-slate-100 text-slate-600 border border-slate-200` B2C badges.
    - Cart item rows upgraded to `border-outline-variant/30 shadow-sm hover:border-secondary/30` with `text-slate-900` titles, `text-slate-500` unit/GST details, `text-slate-400 hover:text-rose-600` trash action, and high-contrast quantity stepper & rate inputs.
    - Summary & checkout dock uses `border-outline-variant/30` for discount/extra charges inputs, `text-slate-600` taxable/GST labels, `text-slate-900` grand total, `border-outline-variant/30` payment mode tabs, and high-contrast cash tendered calculator.
    - Mobile bottom bar and slide-up cart drawer use `border-outline-variant/30 shadow-sm`, `text-slate-900` titles, and `text-slate-600` sublabels while preserving all responsive interactions.
  - **Accounting & Tender Invariants Preserved**:
    - Unaltered split payment breakdown derivation and `PAID`/`PARTIAL`/`UNPAID` status logic per guardrails.
    - Barcode scanning, camera scanner, held bills manager, dynamic UPI QR modal, and keyboard shortcuts remain intact.
    - Desktop banner and mobile summary cards styled with `border-outline-variant/30 shadow-sm`, `text-slate-900` business titles, and `text-slate-600` status indicators.
- **Phase 5: Mobile-Only Reports Redesign & Responsive Party Action Buttons (`BusinessReportsView.tsx`, `BusinessPerformanceCard.tsx`, `ReportsNavList.tsx`, `PartyInfoCard.tsx`, `PartyDetailModal.tsx`)**:
  - **Reports Hub Mobile-Only Redesign (`< md`)**:
    - `BusinessReportsView.tsx`: Compact container padding (`p-2 sm:p-3.5 md:p-5`) and vertical spacing (`space-y-2.5 sm:space-y-3.5 md:space-y-5`).
    - `BusinessPerformanceCard.tsx`: Reduced mobile padding (`p-2.5 md:p-4`), tighter header row (`pb-1.5 md:pb-2 mb-1.5 md:mb-2`), compact date and collapse toggles, and compact 2-column collapsed metric cards (`p-2 md:p-3`, `text-base sm:text-xl md:text-2xl`). Secondary details (Revenue, COGS, Operating Expenses, Trade Surplus, Stock Change, and 2-line SVG interactive area chart) remain collapsed by default behind the toggle. Slim carousel tab bar uses `py-1 md:py-1.5 px-1 md:px-2`. Tablet/desktop (`md:`) styling remains completely unchanged.
    - `ReportsNavList.tsx`: Single-column grid on mobile (`grid-cols-1 md:grid-cols-2`), compact cards (`p-2 md:p-3`), smaller icon tiles (`p-1.5 md:p-2.5`, 16px icon), single-line truncated subtitles (`text-[10px] md:text-xs`), and concise chip padding (`text-[9px] md:text-[11px] px-1.5 md:px-2 py-0.2 md:py-0.5`). Tablet/desktop retains its 2-column layout and full sizing.
  - **Party Action Buttons Responsive Placement**:
    - Mobile (`< md`): "Record Payment" and "New Invoice" / "New Bill" buttons reside inside `PartyInfoCard`'s sub-metrics bar, right-aligned (`ml-auto justify-end md:hidden`).
    - Desktop / Landscape (`md:`+): The buttons are hidden from `PartyInfoCard` via `md:hidden` and rendered in a dedicated quick actions section below `PartyInfoCard` in the left column (`hidden md:flex items-center gap-2`).
    - `RecordPaymentModal` collapsible drawer remains functional across both mobile and desktop views.
- **Phase 6: Small-Screen UI Audit & Viewport Clearance (320px–360px phones)**:
  - **Dashboard (`DashboardView.tsx`)**: Replaced `<span>Passbook</span>` with responsive `<span className="hidden sm:inline">Passbook</span>` in the Cash & Bank balance strip to avoid squeezing ledger balances on 320px viewports. Timeline filter row converted to `grid grid-cols-1 sm:grid-cols-3` to stack filter dropdowns full-width on mobile without label clipping. Root container padding (`pb-28 sm:pb-6`) guarantees clearance above mobile bottom navigation.
  - **Party Detail & Payment Workflows (`PartyInfoCard.tsx`, `PartyDetailModal.tsx`, `PartyPassbookTable.tsx`, `RecordPaymentModal.tsx`)**:
    - `PartyInfoCard.tsx`: Sub-metrics container padding adjusted to `p-1.5 sm:p-2` with `text-[10px] sm:text-[11px]` labels, fitting Total Bill and Total Paid comfortably side-by-side on 320px screens. Mobile action buttons wrap cleanly as full-width flex items (`w-full sm:w-auto mt-1 sm:mt-0 flex-1 sm:flex-initial`).
    - `PartyDetailModal.tsx`: Page mode enforces `pb-28 sm:pb-8` bottom clearance, preventing mobile bottom nav obstruction. Modal mode enforces `pb-20 sm:pb-4`. Header action buttons scaled to `w-7 h-7 sm:w-8 sm:h-8` with `text-[16px] sm:text-[17px]` to maximize horizontal width for party names and phone numbers.
    - `PartyPassbookTable.tsx`: Search bar clear button styled with accessible touch target (`min-w-[32px] min-h-[32px]`).
    - `RecordPaymentModal.tsx`: Note input and Save button stack responsively on mobile (`flex flex-col sm:flex-row items-stretch sm:items-center gap-2`), providing comfortable tap targets without horizontal overflow.
  - **Catalog & Inventory (`InventoryView.tsx`)**: Search header buttons scaled to `w-9 h-9 sm:w-11 sm:h-11 md:w-12 md:h-12` with `gap-1.5 sm:gap-2` and `h-10 sm:h-12` search input wrapper, saving ~36px of horizontal space and ensuring the search text input does not clip on 320px screens.
  - **POS & Billing (`QuickBillingView.tsx`)**: Top status ribbon container given `min-w-0 gap-1` and truncated bill numbers. Camera scanner and custom item buttons scaled to `px-2 sm:px-3` with responsive text labels. Floating mobile cart bar moved to `bottom-20` (clearing the floating "+ Bill" bottom nav action), and catalog scroll area padded with `pb-28 md:pb-3`.
  - **Hubs & Viewport Bottom Clearance (`BusinessReportsView.tsx`, `CashBankManagementView.tsx`, `PaymentTransactionsView.tsx`, `SalesHubView.tsx`, `PurchasesHubView.tsx`)**: All primary views and dedicated sub-pages enforce `pb-28` on mobile screens (`< sm`), preventing floating navigation buttons or the persistent `BottomNav` dock from obscuring bottom ledger rows, export controls, or pagination indicators.
  - **Action Docks (`InvoiceActionDock.tsx`, `PurchaseActionDock.tsx`)**: Primary modal action buttons use `flex-1 sm:flex-initial justify-center` and compact labels, preventing button wrapping or clipping on 320px mobile displays while maintaining full tablet/desktop (`md:`) sizing.
- **Expenses Modular Architecture & Mobile-First Redesign (`src/components/Expenses/`)**:
  - **Component Splitting & Orchestration (`ExpensesView.tsx`)**: Split the monolithic 1300-line `ExpensesView.tsx` into focused presentational components while preserving public exports (`ExpensesViewProps`, `ExpensesView`, `CATEGORIES`, `ExpenseSortOption`, `EXPENSE_SORT_LABELS`) and all existing functional capabilities (date filtering, categories, payment modes, search, sort, CSV export, WhatsApp voucher share, thermal/A4 voucher printing, create, edit, delete, GST inclusive/exclusive, inter-state IGST, and ITC eligibility).
  - **Category Metadata & Light Tokens (`expenseCategoryMeta.ts`)**: Pure map assigning consistent icons and high-contrast light tint badges (`bg-blue-50 text-blue-700`, `bg-amber-50 text-amber-700`, etc.) to all 10 expense categories without dark fills.
  - **Header Simplification & Zero Idle Chrome (`ExpensesHeader.tsx`)**:
    - Row 1: Title, wallet icon, voucher count chip, compact date selector, CSV export, and responsive `+ Add` button (icon-only on `<sm` with 44px touch target).
    - Row 2: KPI Strip: exactly 2 tiles on mobile (`<md`) for Total Spent and Claimable ITC (when GST is enabled), expanding to all 4 tiles (Total, Cash, Bank, ITC) on desktop (`md:`+).
    - Row 3: Sticky search bar with 1-tap clear button and a `Filters` trigger button with active count badge. Always-visible pill rows and sort dropdown removed from idle state; when filters are active, renders a single scrollable row of removable chips with `Clear all`.
  - **List Card & Mobile Kebab Popover (`ExpenseCard.tsx`)**:
    - Mobile (`<md`): Clean single-row layout displaying category icon tile, title, date, payment mode, vendor, and amount with a 40x40 kebab button opening an action popover (`View`, `Edit`, `Share`, `Print`, `Delete`).
    - Desktop (`md:`+): Rich card layout with category chip, vendor info, ITC status, and inline hover action buttons.
  - **Record/Edit Bottom Sheet (`ExpenseFormSheet.tsx`)**: Mobile-first bottom sheet with a combined amount hero + title card (`inputMode="decimal"`), a single-line horizontally scrollable category chip row (all 10 categories, selected chip scrolled into view), date, 4-way payment mode segmented control (`Cash`, `UPI`, `Bank`, `Card`), inline validation hints (no `alert()`), and collapsible sections for Tax & GST and More Details (vendor, GSTIN, voucher no, notes — auto-expanded when editing records containing that data). A **"Paid from" account selector** (`useBankAccounts()`) lists bank accounts only for `UPI` / `BANK_TRANSFER` / `CREDIT_CARD` (cash shows a static "Cash in Hand" hint; no bank accounts shows a hint and leaves attribution empty); it defaults to the last account used for that mode (`gst_expense_last_account` in `localStorage`) → `isDefault` → first bank, hydrates `bankAccountId` on edit (falling back to the default when the stored id no longer exists), and writes `cashAccountId: 'ACC_CASH'` only for `CASH` expenses — `computeCashBankSummary` debits `exp.cashAccountId` only when `paymentMode === 'CASH'`, so a cash selection must never be offered on a non-cash mode.
  - **Shared Detail Sheet (`ExpenseDetailSheet.tsx`) & Unified Dashboard Modal (`DashboardExpenseModal.tsx`)**: Shared bottom sheet for viewing expense vouchers with amount hero, category badge, payment mode, voucher number, vendor info, collapsible tax details, notes, and actions (`Share`, `Print`, `Edit`, `Close`, and danger-tinted `Delete` trigger). `DashboardExpenseModal.tsx` delegates directly to `ExpenseDetailSheet`.
  - **Filter & Sort Bottom Sheet (`ExpensesFilterSheet.tsx`)**: Bottom sheet with local draft state committing only on `Apply`, managing category chips, payment mode chips, and radio-style sort selection.

### E. WhatsApp Integration & Chooser Architecture (`whatsappIntent.ts`, `whatsappService.ts`)
- **URL Normalization & Phone Validation (`src/core/utils/whatsappIntent.ts`)**:
  - Pure helper with zero dependencies on React, PouchDB, or storage.
  - Normalizes 5 accepted Indian mobile formats (`9876543210`, `+91 98765 43210`, `91-98765-43210`, `09876543210`, `0091 98765 43210`) into standard E.164 (`919876543210`) and national 10-digit formats.
  - Rejects empty input, < 10 digits (`TOO_SHORT`), > 10 digits (`TOO_LONG`), non-6-9 prefix (`INVALID_MOBILE`), and non-+91 country codes (`UNSUPPORTED_COUNTRY_CODE`).
  - Supports deep links via `buildWhatsAppSendUrl`: `channel: 'app'` (`https://wa.me/<e164>?text=...` or `https://wa.me/?text=...`) and `channel: 'api'` (`https://api.whatsapp.com/send?phone=<e164>&text=...` or `https://api.whatsapp.com/send?text=...`).
  - URL text payload is encoded exactly once (`encodeURIComponent`) to preserve newlines, emoji (`🙏`), `&`, `#`, `%`, and spaces without double encoding.
- **JavaScript Bridge & Fallback Routing (`src/core/utils/upiAndShare.ts`)**:
  - `isWhatsAppIntentUrl` matches `https://wa.me/`, `https://api.whatsapp.com/`, and `whatsapp://`.
  - When running inside the native Android WebView, links route via `window.AndroidBridge.openWhatsAppUrl(url)`.
  - The bridge call is wrapped in a `try/catch` block; if the native bridge throws, execution falls through gracefully to `window.open` / anchor click fallback without crashing.
- **Demo Mode Guardrail & Copy Message Fallback**:
  - The sharing hub (`Common/WhatsAppShareModal.tsx`) checks `isDemoModeActive()` (`POUCH_PERSIST_KEYS.DEMO_MODE`).
  - When active, a non-blocking warning banner (`whatsapp-demo-warning`) alerts the merchant that sample demo data is being sent and real WhatsApp will be opened without changing production records.
  - The modal provides a 1-tap **Copy message** action (`whatsapp-copy-button`) with clipboard feedback, serving as the graceful fallback when WhatsApp is not installed.
  - Does not accept or perform production data mutations.
- **Unified Sharing Hub & Action Tiles (`src/components/Common/WhatsAppShareModal.tsx`)**:
  - Serves as the single sharing hub across Invoice Preview, Table Grid Invoicing, Simplified Invoicing, Parties, Payment Vouchers, and Cash/Bank.
  - Features an inline **Text | Image** toggle, phone input, template selector, language toggle, and primary **Share on WhatsApp** button.
  - Includes a compact secondary action row under the primary button for **A4 / PDF** (`onPrintA4`) and **Print** (`onPrint`) tiles when provided by invoicing call sites.
- **Party Phone Prefill & Fallback Hierarchy**:
  - Resolves the default phone value using strict priority fallback order:
    1. `initialPhone` (if non-empty / trimmed)
    2. `invoice.partyPhone` (if non-empty / trimmed)
    3. `party.phone` (if non-empty / trimmed)
    4. `''` (empty string)
  - Prevents empty string prop overrides (`initialPhone=""`) from masking pre-existing invoice or party phone numbers.
  - Explicit user clears in the input field remain cleared after mount; the reactive re-synchronization effect only updates state if the resolved `defaultPhone` reference changes.
- **Native Intent Chooser Contract (`MainActivity.kt` & `AndroidManifest.xml`)**:
  - Android manifest declares `<queries>` for both `com.whatsapp` and `com.whatsapp.w4b` (WhatsApp Business).
  - When both packages are installed, `MainActivity.kt` builds `Intent.createChooser` with `EXTRA_INITIAL_INTENTS` to prompt the user.
  - When only one package is installed, it launches that package directly.
  - When neither is installed, it triggers an "Open with" fallback chooser and displays "WhatsApp is not installed".
  - *Note:* Real physical/emulator smoke testing with WhatsApp installed remains pending because no such environment is available on this build host. Static contract testing (`whatsAppNativeContract.test.ts`) guards against native drift.

---

## 6. App Shell & Detached Scroll Architecture

To prevent sticky headers and modal backdrops from scrolling behind the topbar:
- **Detached Shell in `App.tsx`**:
  - Root container: `h-screen h-[100dvh] overflow-hidden flex flex-row`.
  - Global `<Header />`: Fixed outside the scroll hierarchy (`flex-shrink-0 z-30`).
  - Scroll container: `<main id="main-content-scroll" className="flex-1 min-h-0 w-full overflow-y-auto pb-24 md:pb-8 overscroll-contain">`.
- **Responsive Dual-Tier Navigation Shell**:
  - Tablet & Desktop (`md:` and above) mount the persistent, collapsible `<TabletSidebar />` providing direct 1-tap access to all primary domain hubs (Dashboard, Sales, Purchases, Orders, Returns, Parties, Inventory, Finance, Reports, Print Settings, and Settings).
  - Mobile viewports utilize `<BottomNav />` paired with the primary `<NavigationMenuHubView />` (More hub).
  - The legacy mobile slide-out `<Drawer />` is **no longer mounted** in the application shell.
  - **POS & Create Sale Bill Isolation**: To avoid duplication and preserve intentional workflow hierarchy, inline POS and Create Sale Bill shortcuts are omitted from both `TabletSidebar` and `NavigationMenuHubView`; creation flows remain anchored to Dashboard quick actions, Header controls, and mobile BottomNav.
  - `<Header />` provides always-visible `grid_view` (More hub) and `settings` (Settings gear) shortcuts, enabling instant 1-tap navigation across all form factors.
  - Quick action controls (`+ New Bill`, `qr_code_scanner`, Search `⌘K`, User Profile) remain in `<Header />`.
  - **More Hub (`NavigationMenuHubView`) & Menu/Settings Merge**:
    - Acts as the single entry for navigation and settings (`Menu & Settings` in `TabletSidebar` / `Drawer`, `More` in `BottomNav`), which stay active when `activeTab` is `'settings'` or `'print_settings'`.
    - Separate `Company Settings` and `Print Settings` items are removed from navigation sidebars/drawers; the `Settings & Configuration` section presents 7 category cards (`business_profile`, `billing_invoices`, `inventory_items`, `hardware_printing`, `app_preferences`, `data_sync`, `security_audit`) that route to `'settings'` and dispatch `switch_settings_tab`.
    - Low-stock restock badges are removed from `BottomNav` (and `Low Stock Alerts` / duplicate settings cards are omitted from `NavigationMenuHubView`); low-stock alerts remain inside Inventory and Reports.
- **Payment In & Payment Out Views (`src/components/Payments/PaymentTransactionsView.tsx`)**:
  - Distinct top-level `payment_in` (Sales group) and `payment_out` (Purchases group) pages with RBAC permissioning (CASHIER has access to `payment_in`; ACCOUNTANT and OWNER have access to both).
  - Uses `computeCashBankSummary` without duplicate math, excluding CONTRA transfers. Defaults to `ALL_TIME` date preset, supports live account filtering, text search, count & sum summary cards, and direct cash/bank modal creation.
  - Cash & Bank Deep-Linking: Statements icon button on cash and bank cards routes directly to Reports -> Bank Statement with `THIS_FY` preselected and period opening balance dynamically calculated.
- **Dynamic Code Splitting & Performance Architecture**:
  - **Lazy Unwrapping Contract in `App.tsx`**: Secondary views and modals are dynamically imported:
    ```typescript
    const TableGridInvoiceModal = React.lazy(() =>
      import('./components/Invoicing/TableGridInvoiceModal.tsx').then((m) => ({ default: m.TableGridInvoiceModal }))
    );
    ```
  - **Modal Preload & Offline Cache Engine (`src/core/utils/modalPreload.ts`)**:
    - `lazyWithPreload`: wraps `React.lazy` with an explicit `.preload()` hook caching the dynamic import promise.
    - `useModalPreloadOnMount`: preloads view-specific modals asynchronously on view entrance without blocking initial render.
    - `preloadAllModalsOnIdle`: schedules non-blocking idle chunk preloads (`requestIdleCallback`) to pre-warm the browser module cache.
    - `public/sw.js` precache handler listens for `CACHE_URLS` messages to store modal chunks in CacheStorage for full offline access.
  - **Unified Document Components (`src/components/Common/Billing/`)**:
    - `DocumentLineItemsGrid.tsx`: consolidated line-item grid supporting interactive workstation mode and compact mobile preview mode with complete GST pricing mode compliance.
    - `DocumentTaxSummary.tsx`: unified tax breakdown supporting `variant="full"` (collapsible tax base breakdown) and `variant="compact"` (streamlined invoice/bill values).
    - `DocumentViewModal.tsx`: shared preview dialog shell with backdrop blur, accessible close button, Android hardware back navigation (`useBackNavigation`), responsive viewport, and sticky action docks.
  - **Direct PDF Generation & Printing Bridge (`src/core/utils/directPdf.ts`, `src/services/printBridge.ts`)**:
    - Direct PDF export generates print-ready documents without requiring print dialog interception.
    - Android native WebView printing bridge (`AndroidBridge.printPdfDirect`, `PdfPrint.kt`) delivers 1-tap PDF generation, file saving, and sharing across sales invoices, delivery challans, purchase bills, and financial reports.
  - **Entry Chunk Ceiling**: Main bundle (`index.js`) must strictly remain under **450 kB** uncompressed. Zero-CLS Suspense fallback skeletons are rendered during chunk loads.
- **Mobile Layout Conventions (measured at 411x914 dp)**:
  - Every top-bar action keeps its icon size but exposes a hit area of at least **44x44 dp** (`min-w-[44px] min-h-[44px]`), including sub-page back buttons.
  - Currency values are **never** truncated with an ellipsis: give the amount `flex-1 min-w-0`, shrink the font step for long values (`text-xs` above ~11 characters) and keep `whitespace-nowrap`. Account cards are `w-[216px]` so even `-₹1,83,543.00` fits at readable size.
  - Financial summary labels are at least **12px**; the three Cash & Bank metrics stack vertically below 400dp (`grid-cols-1 min-[400px]:grid-cols-3`).
  - Warning banners wrap (`flex-wrap`, no `truncate`) instead of clipping their explanation.

---

## 7. Testing & Quality Assurance

All features must maintain 100% test coverage with zero regressions:
```bash
# Run core Vitest suite (fast)
npm test

# Run heavy UI integration suites
npm run test:ui

# Run the full suite (CI/release gate)
npm run test:all

# Run TypeScript compilation check
npx tsc --noEmit

# Run production build & verify bundle chunks
npm run build

# Run ESLint (0 errors required; warnings are tracked)
npm run lint
npm run lint:fix

# Run full suite with coverage report (coverage/ is gitignored)
npm run coverage
```

**Lint gate:** `eslint.config.js` uses the flat config with `js.configs.recommended`, `typescript-eslint` recommended, and the classic `react-hooks/rules-of-hooks` + `exhaustive-deps` rules only. The React Compiler diagnostics bundled with `eslint-plugin-react-hooks` v7 are intentionally excluded (not actionable here and prohibitively slow). `@typescript-eslint/no-explicit-any` is a **warning** globally but an **error** for `src/core/**`, `src/services/db/**` and `src/core/accounting/**` (the money & persistence boundary), so a new `any` there fails lint; `no-unused-vars` stays a warning; `--cache` (`.eslintcache`, gitignored) keeps repeat runs fast.

**Coverage baseline & gate:** `npm run coverage` runs the full suite under `@vitest/coverage-v8` (v8, `all: true`, reports in `coverage/`, gitignored) and `npm run test:all` now runs the same command, so coverage is part of the release gate. `vitest.config.ts` enforces floors set 2 points below the measured baseline of 2026-12-16: global **70% statements / 69% branches / 50% functions / 70% lines** (measured 72.84 / 71.85 / 52.22 / 72.84), `src/core/accounting/**` **89 / 74 / 96 / 89** (measured 91.52 / 76.28 / 98.15 / 91.52) and `src/services/db/**` **85 / 76 / 87 / 85** (measured 87.25 / 78.85 / 89.25 / 87.25). Lowering a floor is never the fix for a red gate; add tests. `testTimeout` is 60s because render-heavy suites exceed 30s when the full suite runs with coverage on the device CPU.

### Key Test Suites (`src/__tests__/`)
- `splitBankArchitectureAndMigration.test.ts`: Split-bank tender routing, metadata persistence, overpayment clamping, legacy migration idempotency.
- `ledgerReversalsAndRepair.test.ts`: Double-entry reversals, repair engine, non-hard-delete RCM vouchers, pre-migration backup verification.
- `gstCalculator.test.ts`: Tax calculation, interstate vs intrastate, round-off.
- `inventoryConstraints.test.ts`: Stock decrement, overselling clamping, `allowNegativeStock`.
- `customerOpeningBalanceLedger.test.tsx`: Opening balance preservation across invoice lifecycles.
- `itemEnhancements.test.tsx`: Duplicate item warning, transaction bill previews, floating search bar.
- `auditTrail.test.ts`: MCA audit log hashing, chain verification, tamper detection.
- `auditEpoch.test.tsx`: Audit epoch separation, legacy archive preservation, epoch-2 genesis/sequencing, reloadFromStorage persistence, broken legacy chain isolation, UI scope defaults, and statutory exports.
- `gstr3bAndCogsCalculations.test.ts`: GSTR-3B ITC offset, COGS/margin calculations, aging boundaries, and stock valuation.
- `updateServiceOtaFallback.test.ts`: Signed GitHub release asset selection, checksum parsing, and release-page fallback.
- `appUpdatePrompt.test.tsx`: Auto-prompt popup rendering, dynamic release notes, Update Now / Later / Skip flows, mandatory release gating, priority 25 back navigation, defensive storage fallback, and App.tsx static guards.
- `dashboardOtaBanner.test.tsx`: Dashboard OTA update notification banner presence/absence, document order placement above Financial Overview, Update button callback, dismiss button callback isolation, compactness guard (zero bullet text), and App.tsx static prop passing guards.
- `conflictManifest.test.ts`: Synthetic 31-document/48-revision conflict inventory, dependency-order warnings, credential redaction, backup round-trip hashes, and tamper detection.
- `supportDiagnostics.test.ts`: Pure support diagnostics builder, URL credential redaction, path sanitization, and conflict aggregation.
- `supportDiagnosticsService.test.ts`: Defensive collector service, zero-mutation guarantee, and local download helper.
- `supportDiagnosticsUI.test.tsx`: Support diagnostics UI card, release gate assertions, truthful sync/conflict verification, and privacy assertions.
- `paymentTransactionsAndSystemParties.test.tsx`: Payment In/Out navigation, RBAC access, CONTRA exclusion, calculation parity, Cash/Bank statement deep linking, Walk-in Customer system invariants, delete guards, and POS customer selection.
- `paymentVoucherInvoiceLink.test.ts`: Payment voucher and invoice/bill link spec (23 scenarios): upfront source vouchers, multi-document allocations, party payment preservation on document edits, stable voucher numbering, storage pre-validation, safe deletion guards, split payment mode consistency, and legacy compatibility.
- `whatsAppModals.test.tsx`: WhatsApp modal phone prefill hierarchy, validation, clipboard fallback, and demo guardrails.
- `granularStateDecoupling.test.tsx`: Fine-grained render isolation and `useSyncExternalStore` reactive stability across domain mutations.
- `scripts/verify-release.sh`: APK badging, versionCode parity, SHA-256, signature, and optional PWA artifact verification.
- `billIntake.test.ts`: GSTR-2B/2A parsing, printed-vs-computed reconciliation, supplier/item/duplicate matching, model-output coercion, and the auto-post confidence gate.
- `stableLineItemKeysAndBackdrop.test.tsx`: Stable React keys for editable invoice/purchase line items (no index keys) and accessible button backdrops for the Sales/Purchases sort menus.
- `purchaseTotalsEngine.test.ts`: Purchase bill totals (`finalizePurchaseTotals`) and payment status (`derivePurchasePaymentStatus`) characterization matrix, equivalence proof, and TableGridPurchaseModal integration guard.
- `settlementInvariants.test.ts`: Audit 4.11 cross-module settlement invariant suite (split sum === payment amount in paise for invoice and purchase contexts, allocation guards never exceed document total/balance, status derivation consistency between invoice and purchase, engine parity round-tripping through integer paise, and strict 2-decimal formatting in allocation error paths).
- `pouchdbReplicationIntegration.test.ts`: Real IndexedDB-backed (`fake-indexeddb`) PouchDB live replication integration (round trip, update propagation, bi-directional sync, MVCC conflict detection without doc loss, deletion propagation, and 200-document bulkDocs replication).
- `pouchdbPersistDocIntegration.test.ts`: Real IndexedDB-backed (`fake-indexeddb`) `persistDoc` integration with live replication (clean write rev parity, concurrent remote edit reconciliation, derived-only divergence conflict shield via `hasOnlyDerivedDivergence`, and zero `local-409` leakage in stored docs or conflict arrays).
- `storageQuotaIntegration.test.ts`: Real storage quota integration using `QuotaLocalStorageShim` (`QuotaExceededError` code 22): `recordQuotaExceeded` tracking, quota expansion recovery via `recordQuotaRecovered`, and reactive `StorageHealthSnapshot` verification.

---

## 7A. AI Bill Intake (`src/agent/billIntake/`)

Full design and rollout notes: [docs/AI_BILL_INTAKE.md](./docs/AI_BILL_INTAKE.md).

### Trust boundary
A vision model is used **only to transcribe** a supplier invoice. It never produces a
number that reaches the ledger: every taxable value and tax head is recomputed by
`src/core/gst/calculator.ts` and diffed against the printed totals. A mismatch is a
`BLOCKER`, never a silent correction.

### Pipeline
```
File (PDF/image)  -> server/bill-intake proxy -> RawBillExtraction
GSTR-2B/2A JSON   -> gstr2b.ts (no model)    -> RawBillExtraction
RawBillExtraction -> schema.ts (coerce)      -> matchSupplier / matchItem
                  -> calculateInvoice + reconcile -> scoreDraft -> IntakeDraft
IntakeDraft       -> buildPurchaseBill       -> db.savePurchase (stock + ledger + audit)
```

### Modules
| File | Responsibility |
|---|---|
| `types.ts` | `RawBillExtraction`, `IntakeDraft`, settings contracts |
| `schema.ts` | Defensive coercion of model output (`₹1,180.00`, `03/04/2025`, unit aliases) |
| `matcher.ts` | Supplier (GSTIN → name → tokens), item (SKU → name → HSN → tokens), duplicate detection |
| `reconcile.ts` | Recompute via GST engine; 1-rupee / 0.1% tolerance per head |
| `confidence.ts` | Deterministic 0–1 score + `canAutoPost` gate |
| `toPurchaseBill.ts` | Assembles the exact `PurchaseBill` shape the manual modal produces |
| `gstr2b.ts` | Deterministic GSTR-2B/2A parser (B2B + CDNR; IMPG skipped with warning) |
| `queue.ts` | Review queue in `localStorage` (`gst_bill_intake_queue_v1`), open drafts pinned |
| `settings.ts` | `localStorage` config (`gst_bill_intake_settings_v1`) |
| `visionClient.ts` | Authenticated client for the extraction proxy |
| `agent.ts` | Orchestrator: `ingestFiles`, `ingestGstr2bFile`, `postDraft`, `runAutoPost` |

### Invariants
- **No provider keys in the client.** Extraction goes through `server/bill-intake` (zero-dependency Node proxy, shared-token auth, no document retention).
- **Auto-post requires**: zero `BLOCKER` issues, score ≥ `autoPostThreshold` (default 0.92), a known supplier, and catalog-matched items (both toggleable).
- **Never auto-post a duplicate**; duplicates are detected on supplier GSTIN + normalised document number, independent of date.
- **2B imports have no quantity** — lines are grouped per (HSN, rate) and flagged `QTY_NOT_REPORTED`.
- **Provenance** (source, file, confidence) is written to the bill `notes`; the audit record comes from `db.savePurchase` as usual.
- **UI entry point**: Purchases Hub → `AI Intake` → `BillIntakeView.tsx`, which reuses `TableGridPurchaseModal` for human review.

---

## 7B. Notebook Sales Intake (`src/core/salesIntake/`, `src/services/salesIntakeService.ts`, `NotebookSalesIntakeModal.tsx`)

Isolated handwritten-notebook-to-draft-invoice flow mounted from `SalesHubView.tsx` (`Notebook Intake` FAB):
- **Pure core (`src/core/salesIntake/`)**:
  - `parser.ts`: Parses handwritten dates (`DD/MM/YY` etc.), fractions/units (`1pc`, `1/2`, `5kg`), rates, and preserves `rawText`; flags possible corrections and ambiguous text without auto-applying.
  - `matcher.ts`: Fuzzy/token+variant catalog matching (`catalog` wins for GST/HSN/unit; notebook rate wins for pricing).
  - `grouping.ts`: Groups rows into one draft per named customer plus one `Walk-in Customer` (`CUSTOM_PARTY`) draft for unassigned rows, and builds `InvoiceDraft`-compatible payloads.
- **Vision & Draft-Only Isolation**: `salesIntakeService.ts` defaults to the direct **Google Gemini** vision engine (`gemini-3.8-flash`, `temperature: 0`, `mediaResolution: 'MEDIA_RESOLUTION_HIGH'`, authenticated via `x-goog-api-key` header, using `CapacitorHttp` on native to avoid WebView CORS and `fetch` on web with retry on 429/5xx). BYOK (user-supplied key) is intentional; the developer key is never bundled, and the key is stored device-locally under `gst_sales_intake_settings_v1` (never synced to PouchDB/CouchDB). Google recommends a backend proxy for production secrets; the custom proxy (`PROXY` engine) remains available for that. Catalog matching stays local and deterministic (`matcher.ts`) so GST/HSN/unit are never hallucinated. Drafts are stored in `gst_sales_intake_drafts_v1` with **zero** `db.saveInvoice` / PouchDB / stock writes until the user explicitly opens a draft in `TableGridInvoiceModal` and saves it.

---

## 7C. Employees & Payroll Domain (Phase 1 Data + Phase 2 UI MVP)

`src/models/employee.ts`, `src/core/employees/salary.ts`, `src/services/db/employeeStorage.ts`, `src/core/store/useDataStore.ts`, and `src/components/Employees/` implement employee management, attendance, advances, and salary payouts.
- **Models & Storage Keys**: `Employee` (`gst_employees`), `AttendanceRecord` (`gst_employee_attendance`, id `${employeeId}_${date}`), `EmployeeLedgerEntry` (`gst_employee_ledger`), and `SalaryPayment` (`gst_employee_salary_payments`).
- **Storage Chain**: `EmployeeStorage extends FinancialStorage` and `InvoicePurchaseStorage extends EmployeeStorage`, reusing `saveExpense` for `Salaries & Wages` advances and net salary payouts. Employees with recorded salary payments cannot be deleted (must be marked `INACTIVE`).
- **Salary & Advance Rules**:
  - `MONTHLY`: `gross = max(0, monthlySalary - (monthlySalary / 30) * (absentDays + halfDays * 0.5))`
  - `DAILY`: `gross = dailyWage * (presentDays + halfDays * 0.5 + leaveDays + holidayDays)`
  - `overtimeAmount = overtimeHours * overtimeRatePerHour`; `advanceDeducted` is clamped to `[0, gross + overtimeAmount]`; `netPayable = max(0, gross + overtimeAmount - advanceDeducted - otherDeductions)`.
  - `calculateEmployeeAdvanceBalance`: sums `employee.openingAdvance` + `ADVANCE`/`ADJUSTMENT` entries + negative `SALARY_PAYMENT` deductions (ignoring `OPENING_ADVANCE` entries to prevent double counting).
- **Sync, Backup & Hooks**: `syncStorage.ts` and `backupRestoreStorage.ts` handle `employee`, `employee_attendance`, `employee_ledger`, and `salary_payment`; `useDataStore.ts` exposes `useEmployees()`, `useAttendance()`, `useEmployeeLedger()`, and `useSalaryPayments()`.
- **Phase 2 UI & RBAC (`AppTab: 'employees'`)**: `EmployeesView` + sheets provide staff list/search/filter, monthly attendance marking with overtime, live salary preview, advance recording, duplicate-month-guarded salary payment, and owner-only delete with confirm/error handling. Nav entry `Employees & Payroll` is wired in `TabletSidebar`, `Drawer`, `NavigationMenuHubView`, and lazy-loaded in `App.tsx`; `rbac.canAccessTab('employees')` allows OWNER/ACCOUNTANT (not CASHIER), `canDeleteEmployee` is OWNER-only.

---

## 7D. Loans & Advances Domain (MVP)

`src/models/loan.ts`, `src/services/db/financialStorage.ts`, `src/core/store/useDataStore.ts`, and `src/components/Loans/` provide loans/advances tracking.
- **Models & Storage**: `LoanAccount` (`gst_loans`) and `LoanTransaction` (`gst_loan_txns`) support borrowings and advances (`ADVANCE_GIVEN` / `ADVANCE_TAKEN`), with optional party linkage.
- **Rules**: loan save/delete emits audit events; deleting a loan is blocked when transactions exist. Transaction save/delete records tombstones, recalculates `currentPrincipalOutstanding` deterministically (sanction + disbursements − principal repaid, clamped >= 0), and audits txn events.
- **Sync/Hooks**: `syncStorage.ts` handles `loan`/`loan_txn`; `useDataStore.ts` exposes `useLoans()` and `useLoanTransactions()`.
- **UI & RBAC (`AppTab: 'loans'`)**: `LoansView` + sheets provide list/filter, add/edit loan, detail ledger, record txn (disbursement/EMI/prepayment/charges), and delete guards. Nav entry `Loans & Advances` wired in Sidebar/Drawer/More hub; RBAC allows OWNER/ACCOUNTANT.

---

## 8. Release & Deployment Pipeline

Refer to [`.agents/skills/vyapar-release/SKILL.md`](./.agents/skills/vyapar-release/SKILL.md) for detailed execution:
1. Bump version in `package.json` and sync `public/version.json` via `./scripts/generate-version.sh`.
2. Run `./scripts/build-apk.sh` (Vite build, version sync, signed `dist-android/GSTBilling-Vyapar.apk`, SHA-256).
3. Run `npx tsc --noEmit && npm run test:all` after the build so `dist/assets` exists for bundle-integrity tests.
4. Run `./scripts/package-pwa.sh` and copy release artifacts to `~/release-artifacts/vX.Y.Z/`.
5. Run `./scripts/verify-release.sh` (badging, versionCode, checksum, signature).
6. Git commit, create annotated tag `vX.Y.Z`, push the tag first, then `master`.
7. Wait for the GitHub release workflow, upload the signed APK and SHA-256, and include the checksum in the release body.
8. Verify release assets, latest release status, APK badging, and signature.

