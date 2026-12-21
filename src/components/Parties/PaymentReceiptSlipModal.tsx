import React, { useMemo, useCallback } from 'react';
import { Party } from '../../models/party.ts';
import { CompanyProfile } from '../../models/company.ts';
import { PassbookEntry } from './usePartyPassbook.ts';
import {
  PaymentSlipSource,
  PaymentSlipAllocation,
  buildPaymentSlipData,
  formatPaymentSlipText,
  buildPaymentSlipHtml,
} from '../../core/printer/paymentSlip.ts';
import { ThermalPrintSheet } from '../Printing/ThermalPrintSheet.tsx';
import { printDocument } from '../../core/utils/printBridge.ts';
import { printSettingsService } from '../../services/printSettingsService.ts';
import { EscPosBuilder } from '../../core/printer/escposBinary.ts';

export interface PaymentReceiptSlipModalProps {
  entry: PassbookEntry;
  party: Party;
  company: CompanyProfile;
  onClose: () => void;
  defaultWidth?: 32 | 48;
  backPriority?: number;
}

export const PaymentReceiptSlipModal: React.FC<PaymentReceiptSlipModalProps> = ({
  entry,
  party,
  company,
  onClose,
  defaultWidth,
  backPriority,
}) => {
  const source: PaymentSlipSource = useMemo(() => {
    const isPaymentIn = entry.type === 'PAYMENT_IN';
    const amount = isPaymentIn ? entry.credit : entry.debit;
    const allocations: PaymentSlipAllocation[] = (entry.rawVoucher?.paymentAllocations || []).map(
      (alloc) => ({
        documentNumber: alloc.documentNumber,
        amount: alloc.amount,
      })
    );

    return {
      type: isPaymentIn ? 'PAYMENT_IN' : 'PAYMENT_OUT',
      docNumber: entry.docNumber,
      date: entry.date,
      amount: amount || 0,
      paymentMode: entry.paymentMode || (entry.rawVoucher as unknown as { paymentMode?: string })?.paymentMode,
      notes: entry.rawVoucher?.narration,
      allocations,
    };
  }, [entry]);

  const data = useMemo(() => {
    const thermalSettings = printSettingsService.getSettings().thermal;
    const showPartyBalance = thermalSettings?.showPartyBalance !== false;
    const isPaymentIn = source.type === 'PAYMENT_IN';
    const balanceLabel = isPaymentIn ? 'Remaining Balance:' : 'Balance After:';

    return buildPaymentSlipData(
      source,
      party,
      company,
      {
        balanceAfter: showPartyBalance ? party.currentBalance : undefined,
        balanceLabel,
      },
      thermalSettings
    );
  }, [source, party, company]);

  const buildText = useCallback(
    (width: 32 | 48) => formatPaymentSlipText(data, width),
    [data]
  );

  const handleSystemPrint = useCallback(
    (width: 32 | 48) => {
      const html = buildPaymentSlipHtml(data, width);
      printDocument({
        documentType: 'standalone-html',
        html,
        jobName: `Payment-${entry.docNumber}`,
        paperSize: 'default',
        skipPdfGeneration: true,
      });
    },
    [data, entry.docNumber]
  );

  const buildSlipBinary = useCallback(
    (width: 32 | 48) => {
      const thermalSettings = printSettingsService.getSettings().thermal;
      const text = formatPaymentSlipText(data, width);
      const builder = new EscPosBuilder();
      if (thermalSettings?.kickDrawer) {
        builder.pulseDrawer();
      }
      for (const line of text.split('\n')) {
        builder.line(line);
      }
      const extraFeeds = thermalSettings?.extraFeedLines ?? 2;
      builder.feed(Math.max(1, extraFeeds));
      if (thermalSettings?.autoCut !== false && width === 48) {
        builder.cut(0);
      }
      return builder.toUint8Array();
    },
    [data]
  );

  return (
    <ThermalPrintSheet
      title={entry.type === 'PAYMENT_IN' ? 'Payment Receipt Slip' : 'Payment Voucher Slip'}
      subtitle={`#${entry.docNumber} • ${party.name}`}
      buildText={buildText}
      buildBinary={buildSlipBinary}
      fileNamePrefix={`Payment-${entry.docNumber}`}
      initialWidth={defaultWidth}
      sharePhone={party.phone}
      shareEnabled={false}
      backPriority={backPriority ?? 10}
      printButtonLabel="Print slip"
      printButtonTestId="payment-slip-print"
      systemPrintButtonTestId="payment-slip-system-print"
      successMessage="Slip printed successfully!"
      onSystemPrint={handleSystemPrint}
      onFallbackPrint={handleSystemPrint}
      onClose={onClose}
    />
  );
};
