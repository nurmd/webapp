import React, { useMemo, useCallback } from 'react';
import { Invoice } from '../../models/invoice.ts';
import { CompanyProfile } from '../../models/company.ts';
import { useParties } from '../../core/store/useDataStore.ts';
import {
  buildThermalReceiptData,
  buildThermalReceiptText,
} from '../../core/utils/thermalReceiptText.ts';
import { ThermalPrintSheet } from './ThermalPrintSheet.tsx';

export interface ThermalPrintModalProps {
  invoice: Invoice;
  company: CompanyProfile;
  onClose: () => void;
  onPrintA4?: (invoice: Invoice) => void;
}

export const ThermalPrintModal: React.FC<ThermalPrintModalProps> = ({
  invoice,
  company,
  onClose,
  onPrintA4,
}) => {
  const parties = useParties();

  const party = useMemo(() => {
    if (!invoice.partyName && !invoice.partyId) return null;
    return (
      parties.find(
        (p) =>
          (invoice.partyId && p.id === invoice.partyId) ||
          (p.name && p.name.trim().toLowerCase() === (invoice.partyName || '').trim().toLowerCase())
      ) || null
    );
  }, [invoice.partyId, invoice.partyName, parties]);

  const receiptData = useMemo(
    () => buildThermalReceiptData(invoice, company),
    [invoice, company]
  );

  const buildText = useCallback(
    (width: 32 | 48) => buildThermalReceiptText(invoice, company, width),
    [invoice, company]
  );

  return (
    <ThermalPrintSheet
      title="Thermal POS Receipt"
      subtitle={`Bill #${invoice.invoiceNumber} • ₹${invoice.grandTotal.toFixed(2)}`}
      receiptData={receiptData}
      buildText={buildText}
      fileNamePrefix={`Receipt-${invoice.invoiceNumber || 'Document'}`}
      sharePhone={party?.phone}
      enableUpiQr={Boolean(company.upiId)}
      onFallbackPrint={onPrintA4 ? () => onPrintA4(invoice) : undefined}
      onClose={onClose}
    />
  );
};
