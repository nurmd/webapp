import type { Invoice } from '../../models/invoice.ts';
import type { InventoryItem } from '../../models/item.ts';
import type { BankAccount } from '../../models/bankAccount.ts';
import { getFinancialYear } from '../utils/dateFilters.ts';
import { derivePaymentSettlement } from '../accounting/paymentSplitUtils.ts';
import { applyInvoiceProfitSnapshot } from '../invoicing/invoiceProfitSnapshot.ts';

export type InvoiceAuditActionType = 'INVOICE_CREATE' | 'INVOICE_UPDATE' | 'INVOICE_CANCEL';

export interface PrepareInvoiceForPostingInput {
  invoice: Invoice;
  existingInvoices: Invoice[];
  bankAccounts: BankAccount[];
  catalogItems: InventoryItem[];
  skipSettlementDerivation?: boolean;
}

export interface PrepareInvoiceForPostingResult {
  preparedInvoice: Invoice;
  previousInvoice: Invoice | null;
  isNew: boolean;
  audit: {
    actionType: InvoiceAuditActionType;
    summary: string;
  };
}

/**
 * Pure domain preparation for invoice posting:
 * - financial year default
 * - CREDIT_NOTE parent-link eligibility & settlement rules
 * - centralized payment settlement derivation
 * - previous-invoice lookup & profit snapshot preservation
 * - audit action/summary derivation
 *
 * Does not mutate the input `invoice` or perform any persistence/accounting side effects.
 */
export function prepareInvoiceForPosting({
  invoice,
  existingInvoices,
  bankAccounts,
  catalogItems,
  skipSettlementDerivation = false,
}: PrepareInvoiceForPostingInput): PrepareInvoiceForPostingResult {
  let prepared: Invoice = { ...invoice };

  // Enforce statutory financial year (e.g. 2026-27)
  if (!prepared.financialYear) {
    prepared = {
      ...prepared,
      financialYear: getFinancialYear(prepared.date),
    };
  }

  if (!skipSettlementDerivation) {
    if (prepared.invoiceType === 'CREDIT_NOTE') {
      const parent = prepared.originalInvoiceId
        ? existingInvoices.find((i) => i.id === prepared.originalInvoiceId)
        : null;

      // If the link points to a different party, clear link fields so the document is honestly unlinked
      if (
        prepared.originalInvoiceId &&
        parent &&
        parent.partyId &&
        prepared.partyId &&
        parent.partyId !== prepared.partyId
      ) {
        prepared = {
          ...prepared,
          originalInvoiceId: undefined,
          originalInvoiceNumber: undefined,
          originalInvoiceDate: undefined,
        };
      }

      const isSameParty =
        parent && (!prepared.partyId || parent.partyId === prepared.partyId);
      const isEligibleLinked = Boolean(parent && isSameParty);

      if (isEligibleLinked) {
        const hasSplitNote =
          typeof prepared.notes === 'string' && /^\s*Split Payment\b/i.test(prepared.notes.trim());
        prepared = {
          ...prepared,
          paidAmount: prepared.grandTotal,
          balanceAmount: 0,
          paymentStatus: 'PAID',
          paymentMode: 'CASH',
          paymentSplits: undefined,
          notes: hasSplitNote ? undefined : prepared.notes,
        };
      } else {
        prepared = {
          ...prepared,
          paidAmount: 0,
          balanceAmount: prepared.grandTotal,
          paymentStatus: 'UNPAID',
          paymentMode: 'CREDIT',
          paymentSplits: [
            { id: 'split-credit', mode: 'CREDIT', amount: prepared.grandTotal },
          ],
        };
      }
    }

    // Centralize payment status & tender breakdown derivation (invariant enforcement)
    const settlement = derivePaymentSettlement({
      grandTotal: prepared.grandTotal,
      paymentMode: prepared.paymentMode,
      paymentStatus: prepared.paymentStatus,
      paidAmount: prepared.paidAmount,
      balanceAmount: prepared.balanceAmount,
      paymentSplits: prepared.paymentSplits,
      notes: prepared.notes,
      bankAccountId: prepared.bankAccountId,
      bankAccountName: prepared.bankAccountName,
      bankAccounts,
    });
    prepared = {
      ...prepared,
      paidAmount: settlement.paidAmount,
      balanceAmount: settlement.balanceAmount,
      paymentStatus: settlement.paymentStatus,
      paymentMode: settlement.paymentMode,
      paymentSplits: settlement.paymentSplits,
      notes: settlement.notes,
    };
  }

  const previousInvoice = existingInvoices.find((inv) => inv.id === prepared.id) ?? null;
  const isNew = previousInvoice === null;

  prepared = applyInvoiceProfitSnapshot(prepared, previousInvoice, catalogItems);

  let actionType: InvoiceAuditActionType = 'INVOICE_CREATE';
  let summary = `Created invoice #${prepared.invoiceNumber} for ${prepared.partyName}`;
  if (previousInvoice) {
    const isNowCancelled = Boolean(prepared.isCancelled);
    const wasCancelled = Boolean(previousInvoice.isCancelled);
    if (isNowCancelled && !wasCancelled) {
      actionType = 'INVOICE_CANCEL';
      summary = `Cancelled invoice #${prepared.invoiceNumber} for ${prepared.partyName}`;
    } else {
      actionType = 'INVOICE_UPDATE';
      summary = `Updated invoice #${prepared.invoiceNumber} for ${prepared.partyName}`;
    }
  }

  return {
    preparedInvoice: prepared,
    previousInvoice,
    isNew,
    audit: {
      actionType,
      summary,
    },
  };
}
