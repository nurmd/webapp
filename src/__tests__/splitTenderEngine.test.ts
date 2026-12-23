import { describe, it, expect } from 'vitest';
import {
  createSplitTenderDraft,
  addTender,
  updateTender,
  removeTender,
  fillRemaining,
  summarizeSplitTender,
  normalizeSplitTender,
  toPaymentSplits,
  fromPaymentSplits,
  deriveInvoiceTenderFields,
} from '../core/accounting/splitTenderEngine.ts';
import { toPaise } from '../core/money.ts';
import type { PaymentMode } from '../models/invoice.ts';

describe('splitTenderEngine (Phase 1)', () => {
  it('cash + UPI + credit exactly balances after normalization', () => {
    let draft = createSplitTenderDraft(toPaise(1000));
    draft = addTender(draft, { mode: 'CASH', amountPaise: toPaise(400) });
    draft = addTender(draft, { mode: 'UPI', amountPaise: toPaise(350), reference: 'UTR-1' });
    draft = normalizeSplitTender(draft);

    const summary = summarizeSplitTender(draft);
    expect(summary.totalPaise).toBe(100000);
    expect(summary.paidPaise).toBe(75000);
    expect(summary.creditPaise).toBe(25000);
    expect(summary.remainingPaise).toBe(25000);
    expect(summary.changePaise).toBe(0);
    expect(summary.overpaidPaise).toBe(0);
    expect(summary.isBalanced).toBe(true);

    const creditLines = draft.tenders.filter((t) => t.mode === 'CREDIT');
    expect(creditLines).toHaveLength(1);
    expect(creditLines[0].realized).toBe(false);
    expect(creditLines[0].amountPaise).toBe(25000);

    const splits = toPaymentSplits(draft);
    expect(splits).toHaveLength(3);
    expect(splits.map((s) => s.amountPaise)).toEqual([40000, 35000, 25000]);
  });

  it('credit-only is UNPAID (paidPaise = 0) with remaining balance equal to total', () => {
    const draft = normalizeSplitTender(createSplitTenderDraft(toPaise(850)));
    const summary = summarizeSplitTender(draft);

    expect(summary.paidPaise).toBe(0);
    expect(summary.creditPaise).toBe(85000);
    expect(summary.remainingPaise).toBe(85000);
    expect(summary.isBalanced).toBe(true);
    expect(draft.tenders).toHaveLength(1);
    expect(draft.tenders[0].mode).toBe('CREDIT');
    expect(draft.tenders[0].realized).toBe(false);
  });

  it('handles overpay, underpay, and cash-only change', () => {
    // Underpay before normalization
    const under = addTender(createSplitTenderDraft(10000), { mode: 'UPI', amountPaise: 6000 });
    const underSummary = summarizeSplitTender(under);
    expect(underSummary.paidPaise).toBe(6000);
    expect(underSummary.remainingPaise).toBe(4000);
    expect(underSummary.overpaidPaise).toBe(0);
    expect(underSummary.changePaise).toBe(0);
    expect(underSummary.isBalanced).toBe(false);

    // Overpay with cash -> changePaise equals overpaidPaise capped at cash tendered
    let cashOver = createSplitTenderDraft(10000);
    cashOver = addTender(cashOver, { mode: 'UPI', amountPaise: 5000 });
    cashOver = addTender(cashOver, { mode: 'CASH', amountPaise: 7000 });
    const cashOverSummary = summarizeSplitTender(cashOver);
    expect(cashOverSummary.paidPaise).toBe(12000);
    expect(cashOverSummary.remainingPaise).toBe(0);
    expect(cashOverSummary.overpaidPaise).toBe(2000);
    expect(cashOverSummary.changePaise).toBe(2000);
    expect(cashOverSummary.isBalanced).toBe(false);

    // Overpay with UPI only -> overpaidPaise = 2000, changePaise = 0
    const upiOver = addTender(createSplitTenderDraft(10000), { mode: 'UPI', amountPaise: 12000 });
    const upiOverSummary = summarizeSplitTender(upiOver);
    expect(upiOverSummary.overpaidPaise).toBe(2000);
    expect(upiOverSummary.changePaise).toBe(0);
  });

  it('preserves exact paise precision with 0.01 rupee fractions', () => {
    let draft = createSplitTenderDraft(toPaise(100.03));
    draft = addTender(draft, { mode: 'CASH', amountPaise: toPaise(33.34) });
    draft = addTender(draft, { mode: 'UPI', amountPaise: toPaise(33.34) });
    draft = addTender(draft, { mode: 'CARD', amountPaise: toPaise(33.35) });

    const summary = summarizeSplitTender(draft);
    expect(summary.totalPaise).toBe(10003);
    expect(summary.paidPaise).toBe(10003);
    expect(summary.remainingPaise).toBe(0);
    expect(summary.isBalanced).toBe(true);
  });

  it('supports updateTender, removeTender, and fillRemaining', () => {
    let draft = createSplitTenderDraft(50000);
    draft = addTender(draft, { mode: 'CASH', amountPaise: 20000 });
    const cashId = draft.tenders[0].id;

    draft = updateTender(draft, cashId, { amountPaise: 15000 });
    expect(summarizeSplitTender(draft).remainingPaise).toBe(35000);

    draft = fillRemaining(draft, 'UPI', { accountId: 'ACC_BANK', accountName: 'HDFC' });
    expect(summarizeSplitTender(draft).paidPaise).toBe(50000);
    expect(summarizeSplitTender(draft).isBalanced).toBe(true);

    const upiId = draft.tenders[1].id;
    draft = removeTender(draft, upiId);
    expect(draft.tenders).toHaveLength(1);
    expect(summarizeSplitTender(draft).remainingPaise).toBe(35000);
  });

  it('never generates duplicate IDs across rapid additions', () => {
    let draft = createSplitTenderDraft(100000);
    for (let i = 0; i < 200; i++) {
      draft = addTender(draft, { mode: 'CASH', amountPaise: 100 });
    }
    const ids = new Set(draft.tenders.map((t) => t.id));
    expect(ids.size).toBe(200);
  });

  it('randomized invariant: normalized paid + credit == total and no negative lines', () => {
    const modes: PaymentMode[] = ['CASH', 'UPI', 'CARD', 'CREDIT'];
    let seed = 42;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let trial = 0; trial < 50; trial++) {
      const totalPaise = Math.floor(nextRand() * 500000);
      let draft = createSplitTenderDraft(totalPaise);
      const count = 1 + Math.floor(nextRand() * 5);
      let remainingBudget = totalPaise;

      for (let j = 0; j < count; j++) {
        const mode = modes[Math.floor(nextRand() * modes.length)];
        const amt = Math.floor(nextRand() * (remainingBudget + 1));
        if (mode !== 'CREDIT') {
          remainingBudget = Math.max(0, remainingBudget - amt);
        }
        draft = addTender(draft, { mode, amountPaise: amt });
      }

      const normalized = normalizeSplitTender(draft);
      const summary = summarizeSplitTender(normalized);

      expect(summary.paidPaise + summary.creditPaise).toBe(summary.totalPaise);
      expect(summary.isBalanced).toBe(true);
      for (const line of normalized.tenders) {
        expect(line.amountPaise).toBeGreaterThan(0);
      }
      expect(normalized.tenders.filter((t) => t.mode === 'CREDIT').length).toBeLessThanOrEqual(1);
    }
  });

  describe('deriveInvoiceTenderFields & fromPaymentSplits', () => {
    it('single cash tender derives PAID, CASH, no Split Payment note, and zero change', () => {
      const draft = createSplitTenderDraft(toPaise(500), [
        { mode: 'CASH', amountPaise: toPaise(500), accountId: 'ACC_CASH', accountName: 'Cash-in-hand' },
      ]);
      const fields = deriveInvoiceTenderFields(draft);

      expect(fields.paymentMode).toBe('CASH');
      expect(fields.paymentStatus).toBe('PAID');
      expect(fields.paidAmount).toBe(500);
      expect(fields.balanceAmount).toBe(0);
      expect(fields.notes).toBeUndefined();
      expect(fields.changeDue).toBe(0);
      expect(fields.paymentSplits).toHaveLength(1);
    });

    it('cash + UPI + credit derives PARTIAL, SPLIT, splits, and Split Payment notes', () => {
      let draft = createSplitTenderDraft(toPaise(1000));
      draft = addTender(draft, { mode: 'CASH', amountPaise: toPaise(400), accountId: 'ACC_CASH', accountName: 'Cash-in-hand' });
      draft = addTender(draft, { mode: 'UPI', amountPaise: toPaise(350), accountId: 'ACC_BANK', accountName: 'HDFC' });

      const fields = deriveInvoiceTenderFields(draft);
      expect(fields.paymentMode).toBe('SPLIT');
      expect(fields.paymentStatus).toBe('PARTIAL');
      expect(fields.paidAmount).toBe(750);
      expect(fields.balanceAmount).toBe(250);
      expect(fields.changeDue).toBe(0);
      expect(fields.paymentSplits.map((s) => s.mode)).toEqual(['CASH', 'UPI', 'CREDIT']);
      expect(fields.notes).toBe('Split Payment — Cash ₹400, Upi ₹350, Credit ₹250.00');
    });

    it('credit-only derives UNPAID, CREDIT, paidAmount 0, balanceAmount equal to total', () => {
      const draft = createSplitTenderDraft(toPaise(850));
      const fields = deriveInvoiceTenderFields(draft);

      expect(fields.paymentMode).toBe('CREDIT');
      expect(fields.paymentStatus).toBe('UNPAID');
      expect(fields.paidAmount).toBe(0);
      expect(fields.balanceAmount).toBe(850);
      expect(fields.notes).toBeUndefined();
      expect(fields.paymentSplits).toHaveLength(1);
      expect(fields.paymentSplits[0].mode).toBe('CREDIT');
    });

    it('overpay with cash caps paidAmount and paymentSplits at total and reports cash changeDue', () => {
      let draft = createSplitTenderDraft(toPaise(1000));
      draft = addTender(draft, { mode: 'CASH', amountPaise: toPaise(1200) });

      const fields = deriveInvoiceTenderFields(draft);
      expect(fields.paymentStatus).toBe('PAID');
      expect(fields.paidAmount).toBe(1000);
      expect(fields.balanceAmount).toBe(0);
      expect(fields.changeDue).toBe(200);
      const realizedSum = fields.paymentSplits
        .filter((s) => s.mode !== 'CREDIT')
        .reduce((acc, s) => acc + s.amount, 0);
      expect(realizedSum).toBe(1000);
      expect(fields.paymentSplits).toHaveLength(1);
      expect(fields.paymentSplits[0].amount).toBe(1000);
    });

    it('preserves 0.01 paise rounding and round-trips via fromPaymentSplits', () => {
      let draft = createSplitTenderDraft(toPaise(100.03));
      draft = addTender(draft, { mode: 'CASH', amountPaise: toPaise(33.34) });
      draft = addTender(draft, { mode: 'UPI', amountPaise: toPaise(66.69) });

      const fields = deriveInvoiceTenderFields(draft);
      expect(fields.paymentStatus).toBe('PAID');
      expect(fields.paidAmount).toBe(100.03);
      expect(fields.balanceAmount).toBe(0);

      const roundTripped = fromPaymentSplits(fields.paymentSplits, toPaise(100.03));
      expect(deriveInvoiceTenderFields(roundTripped).paidAmount).toBe(100.03);
    });
  });
});
