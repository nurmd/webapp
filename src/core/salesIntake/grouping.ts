import type { CompanyProfile } from '../../models/company.ts';
import type { Party } from '../../models/party.ts';
import type { GridRow } from '../../components/Invoicing/TableGridInvoiceModal.tsx';
import { round2 } from '../gst/pricing.ts';
import {
  createWalkInCustomer,
  SYSTEM_WALK_IN_PARTY_ID,
  SYSTEM_WALK_IN_PARTY_NAME,
} from '../utils/systemParties.ts';
import type {
  MatchedNotebookRow,
  NotebookInvoiceGroup,
  NotebookRowFlag,
  SalesIntakeDraftInvoice,
} from './types.ts';

function normalizePartyName(name?: string): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolvePartyForRow(
  row: MatchedNotebookRow,
  parties: Party[]
): { party?: Party; partyId: string; partyName: string; isWalkIn: boolean } {
  if (row.customerId && row.customerId !== SYSTEM_WALK_IN_PARTY_ID) {
    const byId = parties.find((p) => p.id === row.customerId);
    if (byId) {
      return { party: byId, partyId: byId.id, partyName: byId.name, isWalkIn: false };
    }
  }

  const normRowCust = normalizePartyName(row.customerName);
  if (normRowCust && normRowCust !== 'walk in' && normRowCust !== 'walk in customer') {
    const byName = parties.find((p) => normalizePartyName(p.name) === normRowCust);
    if (byName) {
      return { party: byName, partyId: byName.id, partyName: byName.name, isWalkIn: false };
    }
    return {
      partyId: `NAMED:${normRowCust}`,
      partyName: row.customerName!.trim(),
      isWalkIn: false,
    };
  }

  return {
    partyId: SYSTEM_WALK_IN_PARTY_ID,
    partyName: SYSTEM_WALK_IN_PARTY_NAME,
    isWalkIn: true,
  };
}

/**
 * Groups matched notebook rows into draft invoice buckets:
 * - One invoice per named customer
 * - One Walk-in Customer invoice for unassigned rows
 */
export function groupNotebookRows(
  rows: MatchedNotebookRow[],
  parties: Party[],
  invoiceDate: string,
  companyStateCode = '18'
): NotebookInvoiceGroup[] {
  const groupMap = new Map<string, NotebookInvoiceGroup>();

  for (const row of rows) {
    const resolved = resolvePartyForRow(row, parties);
    const groupKey = resolved.isWalkIn ? 'WALK_IN' : `PARTY:${resolved.partyId}`;

    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        partyId: resolved.partyId,
        partyName: resolved.partyName,
        party: resolved.isWalkIn
          ? createWalkInCustomer(companyStateCode)
          : resolved.party,
        isWalkIn: resolved.isWalkIn,
        invoiceDate,
        rows: [],
        subtotal: 0,
        validationIssues: [],
      };
      groupMap.set(groupKey, group);
    }

    group.rows.push(row);
    group.subtotal = round2(group.subtotal + row.lineTotal);
  }

  // Collect per-group validation issues
  for (const group of groupMap.values()) {
    const issues: NotebookRowFlag[] = [];
    for (const r of group.rows) {
      for (const f of r.flags) {
        issues.push(f);
      }
    }
    group.validationIssues = issues;
  }

  // Sort Walk-in first or named customers first? Named customers first, Walk-in last (or deterministic order)
  return Array.from(groupMap.values()).sort((a, b) => {
    if (a.isWalkIn !== b.isWalkIn) return a.isWalkIn ? 1 : -1;
    return a.partyName.localeCompare(b.partyName);
  });
}

/**
 * Validates whether reviewed rows are eligible for draft invoice creation.
 * Blocks when any row is unmatched/ambiguous or has invalid quantity/rate.
 */
export function canConfirmNotebookDrafts(rows: MatchedNotebookRow[]): {
  allowed: boolean;
  reason?: string;
} {
  if (rows.length === 0) {
    return { allowed: false, reason: 'Add at least one row before creating drafts.' };
  }
  const hasInvalidQtyOrRate = rows.some(
    (r) =>
      !Number.isFinite(r.quantity) ||
      r.quantity <= 0 ||
      !Number.isFinite(r.rate) ||
      r.rate <= 0
  );
  if (hasInvalidQtyOrRate) {
    return {
      allowed: false,
      reason: 'Fix invalid quantity or rate before creating drafts.',
    };
  }
  const hasUnmatched = rows.some(
    (r) => r.matchStatus !== 'MATCHED' || !r.matchedItem
  );
  if (hasUnmatched) {
    return {
      allowed: false,
      reason: 'Match all rows to catalog items before creating drafts.',
    };
  }
  return { allowed: true };
}

/**
 * Converts reviewed invoice groups into draft-only payloads compatible with
 * `draftService.saveInvoiceDraft` and `TableGridInvoiceModal`.
 * Performs ZERO database writes, stock mutations, or payment allocations.
 */
export function buildDraftInvoicesFromGroups(
  groups: NotebookInvoiceGroup[],
  company: CompanyProfile,
  sourcePageNames: string[] = []
): SalesIntakeDraftInvoice[] {
  const now = new Date().toISOString();

  return groups
    .filter((g) => g.rows.length > 0)
    .map((group, idx) => {
      const gridRows: GridRow[] = group.rows.map((r) => {
        const item = r.matchedItem;
        const priceMode = item?.salePriceMode || 'EXCLUSIVE';
        return {
          id: r.id,
          itemId: item ? item.id : '',
          name: item ? item.name : r.itemText,
          description: r.notes || (r.rawText ? `Notebook: ${r.rawText}` : undefined),
          hsnSacCode: item ? item.hsnSacCode || '' : r.hsnSacCode || '',
          quantity: r.quantity,
          unit: item ? item.unit : r.unit || 'PCS',
          subUnit: item?.subUnit,
          unitPrice: r.rate,
          unitPriceInclusive: priceMode === 'INCLUSIVE' ? r.rate : undefined,
          priceMode,
          discountPercent: 0,
          discountAmount: 0,
          gstRate: item ? item.gstRate : r.gstRate,
          cessRate: item?.cessRate || 0,
          totalAmount: r.lineTotal,
        };
      });

      const partyObj =
        group.party ||
        (group.isWalkIn
          ? createWalkInCustomer(company.stateCode)
          : {
              id: group.partyId,
              name: group.partyName,
              type: 'CUSTOMER' as const,
              phone: '',
              stateCode: company.stateCode,
              billingAddress: '',
              currentBalance: 0,
              createdAt: now,
              updatedAt: now,
            });

      const hasGstin = Boolean(partyObj.gstin && partyObj.gstin.trim().length === 15);
      const manualInvoiceType = hasGstin ? 'B2B' : 'B2CS';

      return {
        id: `nb_draft_${Date.now().toString(36)}_${idx + 1}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        invoiceDate: group.invoiceDate,
        partyId: partyObj.id,
        partyName: partyObj.name,
        isWalkIn: group.isWalkIn,
        draft: {
          invoiceDate: group.invoiceDate,
          selectedParty: partyObj,
          posStateCode: partyObj.stateCode || company.stateCode,
          manualInvoiceType,
          rows: gridRows,
        },
        totalAmount: group.subtotal,
        rowCount: group.rows.length,
        sourcePageNames,
      };
    });
}
