import type { PaymentMode, PaymentSplit } from '../../models/invoice.ts';
import { addPaise, subPaise, fromPaise } from '../money.ts';

export interface TenderLine {
  id: string;
  mode: PaymentMode;
  amountPaise: number;
  accountId?: string;
  accountName?: string;
  reference?: string;
  realized: boolean;
}

export interface SplitTenderDraft {
  grandTotalPaise: number;
  tenders: TenderLine[];
}

export interface SplitTenderSummary {
  totalPaise: number;
  paidPaise: number;
  creditPaise: number;
  remainingPaise: number;
  changePaise: number;
  overpaidPaise: number;
  isBalanced: boolean;
}

export type TenderLineInput = Omit<TenderLine, 'id' | 'realized'> & {
  id?: string;
  realized?: boolean;
};

let fallbackIdCounter = 0;

function generateTenderId(): string {
  fallbackIdCounter += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tender-${fallbackIdCounter}`;
}

function sanitizePaise(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded <= 0 ? 0 : rounded;
}

function isCreditMode(mode: PaymentMode): boolean {
  return mode === 'CREDIT';
}

function buildTenderLine(input: TenderLineInput): TenderLine {
  const realized = !isCreditMode(input.mode);
  return {
    id: input.id && input.id.trim() ? input.id : generateTenderId(),
    mode: input.mode,
    amountPaise: sanitizePaise(input.amountPaise),
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    ...(input.accountName !== undefined ? { accountName: input.accountName } : {}),
    ...(input.reference !== undefined ? { reference: input.reference } : {}),
    realized,
  };
}

export function createSplitTenderDraft(
  grandTotalPaise: number,
  initialTenders: TenderLineInput[] = []
): SplitTenderDraft {
  return {
    grandTotalPaise: sanitizePaise(grandTotalPaise),
    tenders: initialTenders.map(buildTenderLine),
  };
}

export function addTender(
  draft: SplitTenderDraft,
  tender: TenderLineInput
): SplitTenderDraft {
  return {
    grandTotalPaise: sanitizePaise(draft.grandTotalPaise),
    tenders: [...draft.tenders, buildTenderLine(tender)],
  };
}

export function updateTender(
  draft: SplitTenderDraft,
  id: string,
  patch: Partial<Omit<TenderLine, 'id'>>
): SplitTenderDraft {
  return {
    grandTotalPaise: sanitizePaise(draft.grandTotalPaise),
    tenders: draft.tenders.map((t) => {
      if (t.id !== id) return t;
      const nextMode = patch.mode ?? t.mode;
      const nextAmount = patch.amountPaise !== undefined ? sanitizePaise(patch.amountPaise) : t.amountPaise;
      const nextAccountId = patch.accountId !== undefined ? patch.accountId : t.accountId;
      const nextAccountName = patch.accountName !== undefined ? patch.accountName : t.accountName;
      const nextReference = patch.reference !== undefined ? patch.reference : t.reference;
      return {
        id: t.id,
        mode: nextMode,
        amountPaise: nextAmount,
        ...(nextAccountId !== undefined ? { accountId: nextAccountId } : {}),
        ...(nextAccountName !== undefined ? { accountName: nextAccountName } : {}),
        ...(nextReference !== undefined ? { reference: nextReference } : {}),
        realized: !isCreditMode(nextMode),
      };
    }),
  };
}

export function removeTender(draft: SplitTenderDraft, id: string): SplitTenderDraft {
  return {
    grandTotalPaise: sanitizePaise(draft.grandTotalPaise),
    tenders: draft.tenders.filter((t) => t.id !== id),
  };
}

export function summarizeSplitTender(draft: SplitTenderDraft): SplitTenderSummary {
  const totalPaise = sanitizePaise(draft.grandTotalPaise);

  let paidPaise = 0;
  let cashPaise = 0;
  let creditPaise = 0;

  for (const t of draft.tenders) {
    const amt = sanitizePaise(t.amountPaise);
    if (isCreditMode(t.mode) || !t.realized) {
      if (isCreditMode(t.mode)) {
        creditPaise = addPaise(creditPaise, amt);
      }
      continue;
    }
    paidPaise = addPaise(paidPaise, amt);
    if (t.mode === 'CASH') {
      cashPaise = addPaise(cashPaise, amt);
    }
  }

  const diff = subPaise(totalPaise, paidPaise);
  const remainingPaise = diff > 0 ? diff : 0;
  const overpaidPaise = diff < 0 ? -diff : 0;
  const changePaise = overpaidPaise > 0 ? Math.min(overpaidPaise, cashPaise) : 0;
  const isBalanced = overpaidPaise === 0 && addPaise(paidPaise, creditPaise) === totalPaise;

  return {
    totalPaise,
    paidPaise,
    creditPaise,
    remainingPaise,
    changePaise,
    overpaidPaise,
    isBalanced,
  };
}

/**
 * Normalizes a split tender draft:
 * - Realized tenders keep their amounts (>= 0) and drop zero-amount lines.
 * - At most one CREDIT line is retained, set to the exact residual (total - paid).
 * - If paid >= total, no CREDIT line is emitted.
 */
export function normalizeSplitTender(draft: SplitTenderDraft): SplitTenderDraft {
  const totalPaise = sanitizePaise(draft.grandTotalPaise);
  const realizedTenders: TenderLine[] = [];
  let existingCreditId: string | undefined;
  let paidPaise = 0;

  for (const t of draft.tenders) {
    if (isCreditMode(t.mode)) {
      if (!existingCreditId) existingCreditId = t.id;
      continue;
    }
    const amt = sanitizePaise(t.amountPaise);
    if (amt <= 0) continue;
    paidPaise = addPaise(paidPaise, amt);
    realizedTenders.push({
      ...t,
      amountPaise: amt,
      realized: true,
    });
  }

  const residualPaise = Math.max(0, subPaise(totalPaise, paidPaise));
  if (residualPaise > 0) {
    realizedTenders.push({
      id: existingCreditId || generateTenderId(),
      mode: 'CREDIT',
      amountPaise: residualPaise,
      realized: false,
    });
  }

  return {
    grandTotalPaise: totalPaise,
    tenders: realizedTenders,
  };
}

export function fillRemaining(
  draft: SplitTenderDraft,
  mode: PaymentMode = 'CASH',
  options?: { accountId?: string; accountName?: string; reference?: string }
): SplitTenderDraft {
  const summary = summarizeSplitTender(draft);
  if (summary.remainingPaise <= 0) {
    return draft;
  }

  if (isCreditMode(mode)) {
    return normalizeSplitTender(draft);
  }

  const nonCreditTenders = draft.tenders.filter((t) => !isCreditMode(t.mode));
  const nextDraft = addTender(
    { grandTotalPaise: summary.totalPaise, tenders: nonCreditTenders },
    {
      mode,
      amountPaise: summary.remainingPaise,
      accountId: options?.accountId,
      accountName: options?.accountName,
      reference: options?.reference,
    }
  );
  return nextDraft;
}

export function toPaymentSplits(draft: SplitTenderDraft): PaymentSplit[] {
  return draft.tenders
    .filter((t) => sanitizePaise(t.amountPaise) > 0)
    .map((t) => {
      const amountPaise = sanitizePaise(t.amountPaise);
      return {
        id: t.id,
        mode: t.mode,
        amount: fromPaise(amountPaise),
        amountPaise,
        ...(t.accountId !== undefined ? { accountId: t.accountId } : {}),
        ...(t.accountName !== undefined ? { accountName: t.accountName } : {}),
        ...(t.reference !== undefined ? { reference: t.reference } : {}),
      };
    });
}
