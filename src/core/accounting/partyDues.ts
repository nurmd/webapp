import { Party } from '../../models/party.ts';
import { absPaise, addPaise, fromPaise, toPaise } from '../money.ts';
import { readPaiseOr } from './paisePersistence.ts';
import { computePartyBalance, type PartyBalanceCollections } from './partyBalance.ts';

export interface PartyDuesSummary {
  totalReceivables: number;
  totalPayables: number;
  debtorParties: Party[];
  creditorParties: Party[];
  creditCustomers: Party[];
  advanceSuppliers: Party[];
}

/**
 * Single source of truth for party due totals.
 *
 * When `collections` is provided, delegates each party's net balance to
 * `computePartyBalance(party, collections)` and classifies strictly by sign:
 * - `net > 0` -> receivable / debtor
 * - `net < 0` -> payable / creditor
 * `creditCustomers` (CUSTOMER with net < 0) and `advanceSuppliers` (SUPPLIER
 * with net > 0) are still surfaced for existing UI filter labels.
 */
export function computePartyDues(
  parties: Party[] = [],
  collections?: PartyBalanceCollections
): PartyDuesSummary {
  let totalReceivablesPaise = 0;
  let totalPayablesPaise = 0;
  const debtorParties: Party[] = [];
  const creditorParties: Party[] = [];
  const creditCustomers: Party[] = [];
  const advanceSuppliers: Party[] = [];

  for (const party of parties) {
    if (!party) continue;

    if (collections !== undefined) {
      const netPaise = toPaise(computePartyBalance(party, collections).net);
      if (netPaise > 0) {
        totalReceivablesPaise = addPaise(totalReceivablesPaise, netPaise);
        debtorParties.push(party);
        if (party.type === 'SUPPLIER') {
          advanceSuppliers.push(party);
        }
      } else if (netPaise < 0) {
        totalPayablesPaise = addPaise(totalPayablesPaise, absPaise(netPaise));
        creditorParties.push(party);
        if (party.type === 'CUSTOMER') {
          creditCustomers.push(party);
        }
      }
      continue;
    }

    const balPaise = readPaiseOr(party, 'currentBalance');

    if (party.type === 'CUSTOMER') {
      if (balPaise > 0) {
        totalReceivablesPaise = addPaise(totalReceivablesPaise, balPaise);
        debtorParties.push(party);
      } else if (balPaise < 0) {
        creditCustomers.push(party);
      }
    } else if (party.type === 'SUPPLIER') {
      if (balPaise < 0) {
        totalPayablesPaise = addPaise(totalPayablesPaise, absPaise(balPaise));
        creditorParties.push(party);
      } else if (balPaise > 0) {
        advanceSuppliers.push(party);
      }
    }
  }

  return {
    totalReceivables: fromPaise(totalReceivablesPaise),
    totalPayables: fromPaise(totalPayablesPaise),
    debtorParties,
    creditorParties,
    creditCustomers,
    advanceSuppliers,
  };
}
