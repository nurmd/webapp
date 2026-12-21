import { Invoice } from '../../models/invoice.ts';
import { PurchaseBill } from '../../models/purchase.ts';
import { CompanyProfile } from '../../models/company.ts';
import {
  formatThermalReceiptText,
  ThermalReceiptData,
} from '../printer/escpos.ts';
import { printSettingsService } from '../../services/printSettingsService.ts';
import { inclusiveFromExclusive } from '../gst/pricing.ts';
import { db } from '../../services/db.ts';
import { readRupeeOr } from '../accounting/paisePersistence.ts';

/**
 * Builds structured receipt data for ESC/POS thermal printing and text rendering.
 * Extracts customer, items, tax breakdown, and company details matching thermal print settings.
 */
export function buildThermalReceiptData(
  invoice: Invoice,
  company: CompanyProfile
): ThermalReceiptData {
  const thermalSettings = printSettingsService.getSettings().thermal;

  let party = null;
  if (invoice.partyName || invoice.partyId) {
    const parties = db.getParties();
    party =
      parties.find(
        (p) =>
          (invoice.partyId && p.id === invoice.partyId) ||
          (p.name && p.name.trim().toLowerCase() === (invoice.partyName || '').trim().toLowerCase())
      ) || null;
  }

  const isDeliveryChallan = invoice.invoiceType === 'DELIVERY_CHALLAN';
  const challanPurpose =
    invoice.challanType === 'SUPPLY_ON_APPROVAL'
      ? 'Supply on approval'
      : invoice.challanType === 'JOB_WORK'
      ? 'Job work'
      : invoice.challanType === 'OTHERS'
      ? 'Others'
      : invoice.challanType === 'FOR_REMOVAL'
      ? 'For removal'
      : undefined;

  return {
    companyName: thermalSettings.customStoreName || company.tradeName || company.businessName,
    companyAddress: thermalSettings.showAddress ? company.address : '',
    gstin: thermalSettings.showGstin ? company.gstin : '',
    isGst: company.isGstEnabled !== false,
    phone: thermalSettings.showPhone ? company.phone : '',
    receiptTitle: isDeliveryChallan
      ? 'DELIVERY CHALLAN'
      : company.isCompositionScheme
      ? (!thermalSettings.receiptTitle || thermalSettings.receiptTitle === 'TAX INVOICE' || thermalSettings.receiptTitle === 'RETAIL INVOICE' ? 'Bill of Supply' : thermalSettings.receiptTitle)
      : thermalSettings.receiptTitle,
    invoiceNo: invoice.invoiceNumber,
    date: invoice.date,
    customerName: party?.name || invoice.partyName,
    customerPhone: party?.phone || (invoice.partyAddress?.match(/\b[6-9]\d{9}\b/)?.[0]),
    items: invoice.items.map((i) => {
      const stored = Number(i.unitPriceInclusive);
      const isGstActive = company.isGstEnabled !== false && !company.isCompositionScheme;
      const rateInclusive =
        Number.isFinite(stored) && stored > 0
          ? stored
          : isGstActive
          ? inclusiveFromExclusive(i.unitPrice, i.gstRate || 0)
          : undefined;
      return {
        name: i.name,
        qty: i.quantity,
        rate: readRupeeOr(i, 'unitPrice'),
        rateInclusive,
        cessRate: i.cessRate,
        amount: readRupeeOr(i, 'totalAmount'),
      };
    }),
    taxableAmount: readRupeeOr(invoice, 'totalTaxableAmount'),
    totalDiscount: thermalSettings.showItemDiscount ? readRupeeOr(invoice, 'totalDiscount') : 0,
    cgstAmount: (!company.isCompositionScheme && thermalSettings.showTaxBreakdown) ? readRupeeOr(invoice, 'totalCgst') : 0,
    sgstAmount: (!company.isCompositionScheme && thermalSettings.showTaxBreakdown) ? readRupeeOr(invoice, 'totalSgst') : 0,
    igstAmount: (!company.isCompositionScheme && thermalSettings.showTaxBreakdown) ? readRupeeOr(invoice, 'totalIgst') : 0,
    totalCess:
      !company.isCompositionScheme && thermalSettings.showTaxBreakdown
        ? readRupeeOr(invoice, 'totalCess')
        : 0,
    shippingAmount: readRupeeOr(invoice, 'shippingAmount'),
    roundOff: readRupeeOr(invoice, 'roundOff'),
    grandTotal: readRupeeOr(invoice, 'grandTotal'),
    paidAmount: isDeliveryChallan ? undefined : readRupeeOr(invoice, 'paidAmount'),
    balanceAmount: isDeliveryChallan ? undefined : (thermalSettings.showBalanceDue ? readRupeeOr(invoice, 'balanceAmount') : undefined),
    partyBalance: isDeliveryChallan ? undefined : (thermalSettings.showPartyBalance && party ? readRupeeOr(party, 'currentBalance') : undefined),
    paymentSplits: isDeliveryChallan ? undefined : invoice.paymentSplits,
    upiId: isDeliveryChallan ? undefined : (thermalSettings.showUpiQr ? company.upiId : undefined),
    terms: thermalSettings.greetingText || company.termsAndConditions,
    isCompositionScheme: Boolean(company.isCompositionScheme),
    isDeliveryChallan,
    challanPurpose,
    vehicleNumber: invoice.vehicleNumber,
  };
}

/**
 * Builds formatted monospace receipt text for 32 or 48 column thermal receipt printers.
 */
export function buildThermalReceiptText(
  invoice: Invoice,
  company: CompanyProfile,
  width: 32 | 48
): string {
  const receiptData = buildThermalReceiptData(invoice, company);
  const thermalSettings = printSettingsService.getSettings().thermal;
  return formatThermalReceiptText(receiptData, width, {
    showPartyBalance: thermalSettings.showPartyBalance,
  });
}

/**
 * Builds structured thermal receipt data for a Purchase Order (quantities only, no amounts).
 */
export function buildPurchaseOrderThermalReceiptData(
  bill: PurchaseBill,
  company: CompanyProfile
): ThermalReceiptData {
  const thermalSettings = printSettingsService.getSettings().thermal;
  const firstNoteLine = bill.notes ? bill.notes.split(/\r?\n/)[0].trim() : '';
  const party = bill.supplierId
    ? db.getParties().find((p) => p.id === bill.supplierId) || null
    : null;

  return {
    companyName: thermalSettings.customStoreName || company.tradeName || company.businessName,
    companyAddress: thermalSettings.showAddress ? company.address : '',
    gstin: thermalSettings.showGstin ? company.gstin : '',
    isGst: company.isGstEnabled !== false,
    phone: thermalSettings.showPhone ? company.phone : '',
    receiptTitle: 'PURCHASE ORDER',
    invoiceNo: bill.billNumber,
    date: bill.date,
    partyLabel: 'Supplier',
    customerName: bill.supplierName,
    customerPhone: party?.phone || undefined,
    items: (bill.items || []).map((i) => ({
      name: i.name,
      qty: i.quantity,
      unit: i.unit || undefined,
      rate: 0,
      amount: 0,
    })),
    taxableAmount: 0,
    totalDiscount: 0,
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount: 0,
    totalCess: 0,
    shippingAmount: 0,
    roundOff: 0,
    grandTotal: 0,
    terms: firstNoteLine || 'Please supply the above items as per agreed rates.',
  };
}

/**
 * Builds formatted monospace Purchase Order slip text (no money amounts) for 32 or 48 column rolls.
 */
export function buildPurchaseOrderThermalText(
  bill: PurchaseBill,
  company: CompanyProfile,
  width: 32 | 48
): string {
  return formatThermalReceiptText(
    buildPurchaseOrderThermalReceiptData(bill, company),
    width,
    { showAmounts: false, showPartyBalance: false }
  );
}
