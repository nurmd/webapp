import React from 'react';
import { CreditLimitEvaluation } from '../../../core/parties/creditLimit.ts';

export interface CreditLimitAlertProps {
  evaluation: CreditLimitEvaluation;
  message?: string;
  allowOverLimit: boolean;
  onAllowOverLimitChange: (checked: boolean) => void;
}

export const CreditLimitAlert: React.FC<CreditLimitAlertProps> = ({
  evaluation,
  message,
  allowOverLimit,
  onAllowOverLimitChange,
}) => {
  if (evaluation.status === 'OK' || !message) return null;

  const isBlock = evaluation.status === 'BLOCK';

  return (
    <div
      data-testid="credit-limit-alert"
      role="alert"
      className={`p-2 rounded-xl border text-[11px] flex flex-col gap-1.5 ${
        isBlock
          ? 'bg-rose-500/10 border-rose-500/30 text-rose-900 dark:text-rose-200'
          : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
      }`}
    >
      <div className="flex items-start gap-1.5">
        <span
          className={`material-symbols-outlined text-[15px] flex-shrink-0 ${
            isBlock ? 'text-error' : 'text-amber-600 dark:text-amber-400'
          }`}
        >
          {isBlock ? 'block' : 'warning'}
        </span>
        <span className="font-semibold leading-snug">{message}</span>
      </div>
      {isBlock && (
        <label className="inline-flex items-center gap-1.5 cursor-pointer font-bold select-none pt-1 border-t border-rose-500/20">
          <input
            type="checkbox"
            checked={allowOverLimit}
            onChange={(e) => onAllowOverLimitChange(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-error cursor-pointer"
          />
          <span>Allow over-limit sale</span>
        </label>
      )}
    </div>
  );
};
