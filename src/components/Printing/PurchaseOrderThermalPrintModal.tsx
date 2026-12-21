import React, { useMemo, useCallback } from 'react';
import { PurchaseBill } from '../../models/purchase.ts';
import { CompanyProfile } from '../../models/company.ts';
import { useParties } from '../../core/store/useDataStore.ts';
import {
  buildPurchaseOrderThermalReceiptData,
  buildPurchaseOrderThermalText,
} from '../../core/utils/thermalReceiptText.ts';
import { printPurchaseBill } from '../../core/utils/purchaseDocumentPrinter.ts';
import { ThermalPrintSheet } from './ThermalPrintSheet.tsx';

export interface PurchaseOrderThermalPrintModalProps {
  bill: PurchaseBill;
  company: CompanyProfile;
  onClose: () => void;
}

export const PurchaseOrderThermalPrintModal: React.FC<PurchaseOrderThermalPrintModalProps> = ({
  bill,
  company,
  onClose,
}) => {
  const parties = useParties();

  const supplier = useMemo(() => {
    if (!bill.supplierId && !bill.supplierName) return null;
    return (
      parties.find(
        (p) =>
          (bill.supplierId && p.id === bill.supplierId) ||
          (p.name && p.name.trim().toLowerCase() === (bill.supplierName || '').trim().toLowerCase())
      ) || null
    );
  }, [bill.supplierId, bill.supplierName, parties]);

  const receiptData = useMemo(
    () => buildPurchaseOrderThermalReceiptData(bill, company),
    [bill, company]
  );

  const buildText = useCallback(
    (width: 32 | 48) => buildPurchaseOrderThermalText(bill, company, width),
    [bill, company]
  );

  const itemCount = bill.items?.length || 0;

  return (
    <ThermalPrintSheet
      title="Thermal Purchase Order"
      subtitle={`PO #${bill.billNumber} • ${itemCount} items`}
      receiptData={receiptData}
      buildText={buildText}
      fileNamePrefix={`PurchaseOrder-${bill.billNumber || bill.id}`}
      sharePhone={supplier?.phone || receiptData.customerPhone}
      enableUpiQr={false}
      showAmounts={false}
      onFallbackPrint={() => printPurchaseBill(company, bill)}
      onClose={onClose}
    />
  );
};
