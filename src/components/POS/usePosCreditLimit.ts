import { useState, useEffect, useMemo, useCallback } from 'react';
import { Party } from '../../models/party.ts';
import {
  CreditLimitEvaluation,
  evaluateCreditLimit,
  formatCreditLimitMessage,
} from '../../core/parties/creditLimit.ts';
import { showAppToast } from '../../services/toast.ts';

export interface UsePosCreditLimitResult {
  evaluation: CreditLimitEvaluation;
  message: string | undefined;
  allowOverLimit: boolean;
  setAllowOverLimit: (value: boolean) => void;
  /** Checks a candidate credit balance due at checkout; alerts and returns false if blocked without override. */
  checkCreditLimitAllowed: (candidateBalanceDue: number) => boolean;
}

export function usePosCreditLimit(
  party: Party | null | undefined,
  activeCreditBalanceDue: number
): UsePosCreditLimitResult {
  const [allowOverLimit, setAllowOverLimit] = useState(false);

  useEffect(() => {
    setAllowOverLimit(false);
  }, [party?.id]);

  const evaluation = useMemo(
    () =>
      evaluateCreditLimit({
        partyId: party?.id,
        creditLimit: party?.creditLimit,
        currentBalance: party?.currentBalance || 0,
        balanceDue: activeCreditBalanceDue,
      }),
    [party?.id, party?.creditLimit, party?.currentBalance, activeCreditBalanceDue]
  );

  const message = useMemo(
    () => formatCreditLimitMessage(evaluation, party?.name),
    [evaluation, party?.name]
  );

  const checkCreditLimitAllowed = useCallback(
    (candidateBalanceDue: number): boolean => {
      const checkoutEval = evaluateCreditLimit({
        partyId: party?.id,
        creditLimit: party?.creditLimit,
        currentBalance: party?.currentBalance || 0,
        balanceDue: candidateBalanceDue,
      });
      if (checkoutEval.status === 'BLOCK' && !allowOverLimit) {
        const msg =
          formatCreditLimitMessage(checkoutEval, party?.name) || 'Credit limit exceeded.';
        showAppToast(msg);
        window.alert(msg);
        return false;
      }
      return true;
    },
    [party?.id, party?.creditLimit, party?.currentBalance, party?.name, allowOverLimit]
  );

  return { evaluation, message, allowOverLimit, setAllowOverLimit, checkCreditLimitAllowed };
}
