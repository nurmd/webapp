import type { Invoice, PaymentMode, PaymentStatus, PaymentSplit } from '../../models/invoice.ts';
import type { PurchaseBill } from '../../models/purchase.ts';
import type { BankAccount } from '../../models/bankAccount.ts';
import { toPaise, fromPaise, addPaise, subPaise, clampPaise } from '../money.ts';
import { readPaiseOr } from './paisePersistence.ts';

export const BANK_TENDER_MODES = new Set([
  'UPI',
  'BANK',
  'CARD',
  'CHEQUE',
  'NET_BANKING',
]);

export function isBankTenderMode(mode: string | undefined | null): boolean {
  return BANK_TENDER_MODES.has((mode || '').toUpperCase().trim());
}

/**
 * Enforces mode <-> account consistency for a payment split:
 * - CREDIT / CREDIT_NOTE: returned as-is.
 * - CASH: accountId -> 'ACC_CASH', accountName -> 'Cash-in-hand'.
 * - Bank modes (UPI, BANK, CARD, CHEQUE, NET_BANKING): accountId must be an
 *   existing BANK account from `accounts`; otherwise falls back to the default
 *   bank account (or 'ACC_BANK' when no bank accounts exist), never 'ACC_CASH'.
 */
export function resolveSplitAccount<
  T extends { mode: string; accountId?: string; accountName?: string }
>(split: T, accounts: BankAccount[] = []): T & { accountId?: string; accountName?: string } {
  const modeUpper = (split.mode || '').toUpperCase().trim();
  if (modeUpper === 'CREDIT' || modeUpper === 'CREDIT_NOTE') {
    return split;
  }

  if (modeUpper === 'CASH') {
    if (split.accountId === 'ACC_CASH' && split.accountName === 'Cash-in-hand') {
      return split;
    }
    return {
      ...split,
      accountId: 'ACC_CASH',
      accountName: 'Cash-in-hand',
    };
  }

  if (isBankTenderMode(modeUpper)) {
    const bankAccounts = accounts.filter((a) => a && a.accountType === 'BANK');
    const matchedBank = split.accountId
      ? bankAccounts.find((a) => a.id === split.accountId)
      : undefined;

    if (matchedBank) {
      if (split.accountId === matchedBank.id && split.accountName === matchedBank.accountName) {
        return split;
      }
      return {
        ...split,
        accountId: matchedBank.id,
        accountName: matchedBank.accountName,
      };
    }

    const defaultBank = bankAccounts.find((a) => a.isDefault) || bankAccounts[0];
    if (defaultBank) {
      return {
        ...split,
        accountId: defaultBank.id,
        accountName: defaultBank.accountName,
      };
    }

    if (split.accountId && split.accountId !== 'ACC_CASH') {
      return split;
    }
    return {
      ...split,
      accountId: 'ACC_BANK',
      accountName:
        split.accountName && split.accountName !== 'Cash-in-hand'
          ? split.accountName
          : 'Bank Account',
    };
  }

  return split;
}

export interface SplitNotesAccountOptions {
  cashAccountId?: string;
  cashAccountName?: string;
  bankAccountId?: string;
  bankAccountName?: string;
}

/**
 * Extracts and reconstructs structured payment splits from human-readable notes.
 * Supports patterns like "Split Payment — Cash ₹500, UPI ₹500" or "Split: Cash ₹500, ...".
 */
export function parseSplitsFromNotes(
  notes: string | undefined | null,
  options?: SplitNotesAccountOptions
): PaymentSplit[] {
  if (!notes || (!notes.includes('Split Payment') && !notes.includes('Split:'))) {
    return [];
  }

  const parsed: PaymentSplit[] = [];
  const cashMatch = notes.match(/Cash[:\s]*₹\s*([0-9.]+)/i);
  const upiMatch = notes.match(/UPI[:\s]*₹\s*([0-9.]+)/i);
  const cardMatch = notes.match(/Card[:\s]*₹\s*([0-9.]+)/i);
  const bankMatch = notes.match(/(?:Bank|Net\s*Banking)[:\s]*₹\s*([0-9.]+)/i);
  const chequeMatch = notes.match(/Cheque[:\s]*₹\s*([0-9.]+)/i);
  const creditMatch = notes.match(/(?:^|[^\w])Credit[:\s]*₹\s*([0-9.]+)/i);
  const cnMatch = notes.match(/(?:Sales\s*Return|Credit\s*Note)[:\s]*₹\s*([0-9.]+)/i);

  if (cashMatch) {
    const cashPaise = toPaise(Number(cashMatch[1]));
    if (cashPaise > 0) {
      parsed.push({
        id: `split-cash-${Date.now()}`,
        mode: 'CASH',
        amount: fromPaise(cashPaise),
        ...(options?.cashAccountId ? { accountId: options.cashAccountId } : {}),
        ...(options?.cashAccountName ? { accountName: options.cashAccountName } : {}),
      });
    }
  }
  if (upiMatch) {
    const upiPaise = toPaise(Number(upiMatch[1]));
    if (upiPaise > 0) {
      parsed.push({
        id: `split-upi-${Date.now()}`,
        mode: 'UPI',
        amount: fromPaise(upiPaise),
        ...(options?.bankAccountId ? { accountId: options.bankAccountId } : {}),
        ...(options?.bankAccountName ? { accountName: options.bankAccountName } : {}),
      });
    }
  }
  if (cardMatch) {
    const cardPaise = toPaise(Number(cardMatch[1]));
    if (cardPaise > 0) {
      parsed.push({
        id: `split-card-${Date.now()}`,
        mode: 'CARD',
        amount: fromPaise(cardPaise),
        ...(options?.bankAccountId ? { accountId: options.bankAccountId } : {}),
        ...(options?.bankAccountName ? { accountName: options.bankAccountName } : {}),
      });
    }
  }
  if (bankMatch) {
    const bankPaise = toPaise(Number(bankMatch[1]));
    if (bankPaise > 0) {
      parsed.push({
        id: `split-bank-${Date.now()}`,
        mode: 'NET_BANKING',
        amount: fromPaise(bankPaise),
        ...(options?.bankAccountId ? { accountId: options.bankAccountId } : {}),
        ...(options?.bankAccountName ? { accountName: options.bankAccountName } : {}),
      });
    }
  }
  if (chequeMatch) {
    const chequePaise = toPaise(Number(chequeMatch[1]));
    if (chequePaise > 0) {
      parsed.push({
        id: `split-cheque-${Date.now()}`,
        mode: 'CHEQUE',
        amount: fromPaise(chequePaise),
        ...(options?.bankAccountId ? { accountId: options.bankAccountId } : {}),
        ...(options?.bankAccountName ? { accountName: options.bankAccountName } : {}),
      });
    }
  }
  if (creditMatch) {
    const creditPaise = toPaise(Number(creditMatch[1]));
    if (creditPaise > 0) {
      parsed.push({ id: `split-credit-${Date.now()}`, mode: 'CREDIT', amount: fromPaise(creditPaise) });
    }
  }
  if (cnMatch) {
    const cnPaise = toPaise(Number(cnMatch[1]));
    if (cnPaise > 0) {
      parsed.push({ id: `split-cn-${Date.now()}`, mode: 'CREDIT_NOTE', amount: fromPaise(cnPaise) });
    }
  }

  return parsed;
}

/**
 * Extracts and reconstructs structured payment splits from an Invoice.
 * Preserves accountId, accountName, reference, and referenceNo.
 */
export function parseSplitsFromInvoice(
  inv: Invoice | null | undefined,
  currentGrandTotal: number
): PaymentSplit[] {
  const currentGrandTotalPaise = toPaise(currentGrandTotal);
  if (!inv) {
    return [{ id: '1', mode: 'CASH', amount: fromPaise(currentGrandTotalPaise) }];
  }

  // 1. Explicit array
  if (inv.paymentSplits && inv.paymentSplits.length > 0) {
    return inv.paymentSplits.map((s, idx) => ({
      id: s.id || `split-${idx}-${Date.now()}`,
      mode: s.mode,
      amount: fromPaise(toPaise(Number(s.amount) || 0)),
      accountId: s.accountId,
      accountName: s.accountName,
      reference: s.reference,
      referenceNo: s.referenceNo,
    }));
  }

  // 2. Parse from notes (e.g. "Split Payment — Cash ₹500, UPI ₹500" or "Split: Cash ₹500, ...")
  if (inv.notes) {
    const fromNotes = parseSplitsFromNotes(inv.notes, {
      cashAccountId: inv.cashAccountId,
      cashAccountName: inv.cashAccountName,
      bankAccountId: inv.bankAccountId,
      bankAccountName: inv.bankAccountName,
    });
    if (fromNotes.length > 0) {
      return fromNotes;
    }
  }

  // 3. Partial invoice (with non-zero paid amount and non-zero balance)
  const paidPaise = typeof inv.paidAmount === 'number' ? readPaiseOr(inv, 'paidAmount') : 0;
  const balancePaise =
    typeof inv.balanceAmount === 'number'
      ? readPaiseOr(inv, 'balanceAmount')
      : Math.max(0, readPaiseOr(inv, 'grandTotal') - paidPaise);

  if (inv.paymentStatus === 'PARTIAL' || (paidPaise > 0 && balancePaise > 0)) {
    const paidMode: PaymentMode =
      inv.paymentMode === 'CREDIT' || inv.paymentMode === 'SPLIT' ? 'CASH' : inv.paymentMode || 'CASH';
    const isCash = paidMode === 'CASH';
    const targetAccountId = isCash ? inv.cashAccountId : inv.bankAccountId;
    const targetAccountName = isCash ? inv.cashAccountName : inv.bankAccountName;
    return [
      {
        id: '1',
        mode: paidMode,
        amount: fromPaise(paidPaise),
        ...(targetAccountId ? { accountId: targetAccountId } : {}),
        ...(targetAccountName ? { accountName: targetAccountName } : {}),
      },
      { id: '2', mode: 'CREDIT', amount: fromPaise(balancePaise) },
    ];
  }

  // 4. Unpaid / Credit
  if (inv.paymentStatus === 'UNPAID' || inv.paymentMode === 'CREDIT') {
    return [{ id: '1', mode: 'CREDIT', amount: 0 }];
  }

  // 5. Normal single mode
  const singleMode: PaymentMode = inv.paymentMode === 'SPLIT' ? 'CASH' : inv.paymentMode || 'CASH';
  const isCash = singleMode === 'CASH';
  const targetAccountId = isCash ? inv.cashAccountId : inv.bankAccountId;
  const targetAccountName = isCash ? inv.cashAccountName : inv.bankAccountName;
  return [
    {
      id: '1',
      mode: singleMode,
      amount: fromPaise(paidPaise > 0 ? paidPaise : currentGrandTotalPaise),
      ...(targetAccountId ? { accountId: targetAccountId } : {}),
      ...(targetAccountName ? { accountName: targetAccountName } : {}),
    },
  ];
}

/**
 * Extracts and reconstructs structured payment splits from a PurchaseBill.
 * Preserves accountId, accountName, reference, and referenceNo.
 */
export function parseSplitsFromPurchase(
  bill: PurchaseBill | null | undefined,
  currentGrandTotal: number
): PaymentSplit[] {
  const currentGrandTotalPaise = toPaise(currentGrandTotal);
  if (!bill) {
    return [{ id: '1', mode: 'NET_BANKING', amount: fromPaise(currentGrandTotalPaise) }];
  }

  // 1. Explicit array
  if (bill.paymentSplits && bill.paymentSplits.length > 0) {
    return bill.paymentSplits.map((s, idx) => ({
      id: s.id || `split-${idx}-${Date.now()}`,
      mode: s.mode,
      amount: fromPaise(toPaise(Number(s.amount) || 0)),
      accountId: s.accountId,
      accountName: s.accountName,
      reference: s.reference,
      referenceNo: s.referenceNo,
    }));
  }

  // 2. Parse from notes
  if (bill.notes) {
    const fromNotes = parseSplitsFromNotes(bill.notes, {
      cashAccountId: bill.cashAccountId,
      cashAccountName: bill.cashAccountName,
      bankAccountId: bill.bankAccountId,
      bankAccountName: bill.bankAccountName,
    });
    if (fromNotes.length > 0) {
      return fromNotes;
    }
  }

  // 3. Partial bill
  const paidPaise = typeof bill.paidAmount === 'number' ? readPaiseOr(bill, 'paidAmount') : 0;
  const balancePaise =
    typeof bill.balanceAmount === 'number'
      ? readPaiseOr(bill, 'balanceAmount')
      : Math.max(0, readPaiseOr(bill, 'grandTotal') - paidPaise);

  if (bill.paymentStatus === 'PARTIAL' || (paidPaise > 0 && balancePaise > 0)) {
    const paidMode: PaymentMode =
      bill.paymentMode === 'CREDIT' || bill.paymentMode === 'SPLIT' ? 'NET_BANKING' : bill.paymentMode || 'NET_BANKING';
    const isCash = paidMode === 'CASH';
    const targetAccountId = isCash ? bill.cashAccountId : bill.bankAccountId;
    const targetAccountName = isCash ? bill.cashAccountName : bill.bankAccountName;
    return [
      {
        id: '1',
        mode: paidMode,
        amount: fromPaise(paidPaise),
        ...(targetAccountId ? { accountId: targetAccountId } : {}),
        ...(targetAccountName ? { accountName: targetAccountName } : {}),
      },
      { id: '2', mode: 'CREDIT', amount: fromPaise(balancePaise) },
    ];
  }

  // 4. Unpaid / Credit
  if (bill.paymentStatus === 'UNPAID' || bill.paymentMode === 'CREDIT') {
    return [{ id: '1', mode: 'CREDIT', amount: 0 }];
  }

  // 5. Normal single mode
  const singleMode: PaymentMode = bill.paymentMode === 'SPLIT' ? 'NET_BANKING' : bill.paymentMode || 'NET_BANKING';
  const isCash = singleMode === 'CASH';
  const targetAccountId = isCash ? bill.cashAccountId : bill.bankAccountId;
  const targetAccountName = isCash ? bill.cashAccountName : bill.bankAccountName;
  return [
    {
      id: '1',
      mode: singleMode,
      amount: fromPaise(paidPaise > 0 ? paidPaise : currentGrandTotalPaise),
      ...(targetAccountId ? { accountId: targetAccountId } : {}),
      ...(targetAccountName ? { accountName: targetAccountName } : {}),
    },
  ];
}

const GENERATED_SPLIT_NOTE_SEGMENT_RE = /^(?:Split Payment\s*[—–:-]|Split:\s*)/i;

/**
 * Returns true when `notes` contains a generated "Split Payment — ..." / "Split: ..." segment.
 */
export function hasGeneratedSplitNote(notes: string | undefined): boolean {
  if (!notes) return false;
  return notes
    .split(/\s*\|\s*|\r?\n/)
    .some((p) => GENERATED_SPLIT_NOTE_SEGMENT_RE.test(p.trim()));
}

/**
 * Removes generated "Split Payment — ..." / "Split: ..." segments from notes
 * while preserving any unrelated user-entered note lines/segments.
 */
export function stripGeneratedSplitNote(notes: string | undefined): string | undefined {
  if (!notes) return notes;
  const parts = notes
    .split(/\s*\|\s*|\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !GENERATED_SPLIT_NOTE_SEGMENT_RE.test(p));
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

/**
 * Creates human-readable notes detailing the split breakdown.
 */
export function formatSplitNotes(splits: PaymentSplit[], balanceDue: number): string {
  const parts: string[] = [];
  splits.forEach((s) => {
    if (s.mode !== 'CREDIT' && toPaise(Number(s.amount) || 0) > 0) {
      const label =
        s.mode === 'CREDIT_NOTE'
          ? 'Sales Return'
          : s.mode === 'NET_BANKING'
          ? 'Bank'
          : s.mode.charAt(0) + s.mode.slice(1).toLowerCase();
      parts.push(`${label} ₹${s.amount}`);
    }
  });
  if (toPaise(balanceDue) > 0) {
    parts.push(`Credit ₹${balanceDue.toFixed(2)}`);
  }
  return parts.length > 0 ? `Split Payment — ${parts.join(', ')}` : '';
}

export interface DerivedPaymentSettlement {
  paidAmount: number;
  balanceAmount: number;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  paymentSplits?: PaymentSplit[];
  notes?: string;
}

/**
 * Centralized payment status derivation for Invoices and Purchase Bills.
 * Invariants:
 * - PAID when totalPaid >= grandTotal
 * - PARTIAL when 0 < totalPaid < grandTotal
 * - UNPAID when totalPaid <= 0, including CREDIT-only
 * - Clamps overpayment so paidAmount never exceeds grandTotal
 * - BalanceAmount is strictly grandTotal - paidAmount
 * - Never trusts a caller-supplied CASH status on an unpaid/partial document
 * - Preserves split breakdown in paymentSplits and notes for audit
 */
export function derivePaymentSettlement(doc: {
  grandTotal: number;
  paymentMode?: PaymentMode;
  paymentStatus?: PaymentStatus;
  paidAmount?: number;
  balanceAmount?: number;
  paymentSplits?: PaymentSplit[];
  notes?: string;
  bankAccountId?: string;
  bankAccountName?: string;
  bankAccounts?: BankAccount[];
}): DerivedPaymentSettlement {
  const grandTotalPaise = Math.max(0, readPaiseOr(doc, 'grandTotal', 0));

  // Explicit Credit/Unpaid edit wins over any stale non-credit paymentSplits or generated split note
  const incomingModeUpper = (doc.paymentMode || '').toUpperCase();
  const isExplicitCredit =
    incomingModeUpper === 'CREDIT' &&
    (doc.paymentStatus === 'UNPAID' ||
      doc.paymentStatus === undefined ||
      (typeof doc.paidAmount === 'number' && readPaiseOr(doc, 'paidAmount') <= 0));

  if (isExplicitCredit) {
    return {
      paidAmount: 0,
      balanceAmount: fromPaise(grandTotalPaise),
      paymentStatus: grandTotalPaise <= 0 ? 'PAID' : 'UNPAID',
      paymentMode: 'CREDIT',
      paymentSplits: [
        {
          id: 'split-credit',
          mode: 'CREDIT',
          amount: fromPaise(grandTotalPaise),
        },
      ],
      notes: stripGeneratedSplitNote(doc.notes),
    };
  }

  // 1. Calculate raw total paid from explicit payment splits if present
  let rawPaidPaise: number;
  let splits = doc.paymentSplits && doc.paymentSplits.length > 0
    ? doc.paymentSplits.map((s) => ({ ...s }))
    : undefined;

  // If no structured splits, but notes contain split breakdown, parse them
  if ((!splits || splits.length === 0) && doc.notes) {
    const fromNotes = parseSplitsFromNotes(doc.notes, {
      bankAccountId: doc.bankAccountId,
      bankAccountName: doc.bankAccountName,
    });
    if (fromNotes.length > 0) {
      splits = fromNotes;
    }
  }

  if (splits && splits.length > 0) {
    const nonCreditSplits = splits.filter((s) => (s.mode || '').toUpperCase() !== 'CREDIT');
    rawPaidPaise = nonCreditSplits.reduce(
      (sum, s) => addPaise(sum, toPaise(Number(s.amount) || 0)),
      0
    );
  } else {
    const modeUpper = (doc.paymentMode || '').toUpperCase();
    if (typeof doc.paidAmount === 'number' && readPaiseOr(doc, 'paidAmount') > 0) {
      rawPaidPaise = readPaiseOr(doc, 'paidAmount');
    } else if (doc.paymentStatus === 'UNPAID' || (modeUpper === 'CREDIT' && doc.paymentStatus !== 'PARTIAL')) {
      rawPaidPaise = 0;
    } else if (typeof doc.paidAmount === 'number') {
      rawPaidPaise = readPaiseOr(doc, 'paidAmount');
    } else if (doc.paymentStatus === 'PAID') {
      rawPaidPaise = grandTotalPaise;
    } else if (typeof doc.balanceAmount === 'number') {
      rawPaidPaise = Math.max(0, grandTotalPaise - readPaiseOr(doc, 'balanceAmount'));
    } else {
      rawPaidPaise = grandTotalPaise;
    }
  }

  // 2. Strict mathematical invariants:
  // Clamp overpayment: paid cannot exceed grandTotal; balance is grandTotal - paid
  const paidPaise = clampPaise(rawPaidPaise, 0, grandTotalPaise);
  const balancePaise = subPaise(grandTotalPaise, paidPaise);

  // 3. Centralized Payment Status:
  // - PAID when totalPaid >= grandTotal
  // - PARTIAL when 0 < totalPaid < grandTotal
  // - UNPAID when totalPaid <= 0, including CREDIT-only
  let paymentStatus: PaymentStatus;
  if (grandTotalPaise <= 0) {
    paymentStatus = 'PAID';
  } else if (paidPaise >= grandTotalPaise) {
    paymentStatus = 'PAID';
  } else if (paidPaise > 0) {
    paymentStatus = 'PARTIAL';
  } else {
    paymentStatus = 'UNPAID';
  }

  // 4. Centralized Payment Mode:
  let paymentMode: PaymentMode;
  if (splits && splits.length > 0) {
    const activeNonCredit = splits.filter(
      (s) => (s.mode || '').toUpperCase() !== 'CREDIT' && toPaise(Number(s.amount) || 0) > 0
    );
    if (paymentStatus === 'UNPAID' || activeNonCredit.length === 0) {
      paymentMode = 'CREDIT';
    } else if (activeNonCredit.length === 1 && balancePaise <= 1) {
      paymentMode = activeNonCredit[0].mode;
    } else {
      paymentMode = 'SPLIT';
    }

    // Normalize splits amounts to match clamped paidAmount and balanceAmount
    let remainingPaidToAllocatePaise = paidPaise;
    splits = splits.map((s) => {
      if ((s.mode || '').toUpperCase() === 'CREDIT') {
        return { ...s, amount: fromPaise(balancePaise) };
      }
      const sAmt = Number(s.amount) || 0;
      const allocatedPaise = Math.min(toPaise(sAmt), remainingPaidToAllocatePaise);
      remainingPaidToAllocatePaise = subPaise(remainingPaidToAllocatePaise, allocatedPaise);
      return {
        ...s,
        amount: fromPaise(allocatedPaise),
      };
    });

    // Ensure credit split is present if balanceAmount > 0
    if (balancePaise > 0 && !splits.some((s) => (s.mode || '').toUpperCase() === 'CREDIT')) {
      splits.push({
        id: `split-bal-${Date.now()}`,
        mode: 'CREDIT',
        amount: fromPaise(balancePaise),
      });
    }
  } else {
    if (paymentStatus === 'UNPAID') {
      paymentMode = 'CREDIT';
    } else if (balancePaise > 0 && paidPaise > 0) {
      paymentMode = doc.paymentMode === 'CREDIT' ? 'SPLIT' : doc.paymentMode || 'SPLIT';
    } else {
      paymentMode = doc.paymentMode && doc.paymentMode !== 'CREDIT' ? doc.paymentMode : 'CASH';
    }

    if (paidPaise > 0) {
      const isCash = paymentMode === 'CASH';
      const mainSplit: PaymentSplit = {
        id: 'split-1',
        mode: paymentMode === 'SPLIT' ? 'CASH' : paymentMode,
        amount: fromPaise(paidPaise),
        accountId: isCash ? 'ACC_CASH' : doc.bankAccountId,
        accountName: isCash ? 'Cash-in-hand' : doc.bankAccountName,
      };
      splits = [mainSplit];
      if (balancePaise > 0) {
        splits.push({
          id: `split-bal-${Date.now()}`,
          mode: 'CREDIT',
          amount: fromPaise(balancePaise),
        });
      }
    }
  }

  // Enforce mode <-> account consistency on all resolved splits
  if (splits && splits.length > 0) {
    const accountsForResolution: BankAccount[] =
      doc.bankAccounts && doc.bankAccounts.length > 0
        ? doc.bankAccounts
        : doc.bankAccountId && doc.bankAccountId !== 'ACC_CASH'
        ? [
            {
              id: doc.bankAccountId,
              accountName: doc.bankAccountName || 'Bank Account',
              accountType: 'BANK',
              openingBalance: 0,
              isDefault: true,
              createdAt: '',
              updatedAt: '',
            },
          ]
        : [];
    splits = splits.map((s) => resolveSplitAccount(s, accountsForResolution));
  }

  // 5. Notes formatting for audit trail
  let notes = doc.notes;
  if (splits && splits.length > 0 && (doc.paymentSplits || splits.length > 1 || notes?.includes('Split Payment'))) {
    const splitNote = formatSplitNotes(splits, fromPaise(balancePaise));
    if (splitNote && (!notes || !notes.includes('Split Payment'))) {
      notes = notes ? `${notes} | ${splitNote}` : splitNote;
    }
  }

  return {
    paidAmount: fromPaise(paidPaise),
    balanceAmount: fromPaise(balancePaise),
    paymentStatus,
    paymentMode,
    paymentSplits: splits,
    notes,
  };
}
