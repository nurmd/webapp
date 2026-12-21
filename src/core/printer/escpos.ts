import { readRupeeOr } from '../accounting/paisePersistence.ts';

export interface ThermalReceiptData {
  companyName: string;
  companyAddress: string;
  gstin: string;
  phone: string;
  isGst?: boolean;
  receiptTitle?: string;
  invoiceNo: string;
  date: string;
  partyLabel?: string;
  customerName?: string;
  customerPhone?: string;
  totalCess?: number;
  items: Array<{
    name: string;
    qty: number;
    unit?: string;
    rate: number;
    rateInclusive?: number;
    cessRate?: number;
    amount: number;
  }>;
  taxableAmount: number;
  totalDiscount?: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  shippingAmount?: number;
  roundOff?: number;
  grandTotal: number;
  paidAmount?: number;
  balanceAmount?: number;
  partyBalance?: number;
  paymentSplits?: Array<{ mode: string; amount: number }>;
  upiId?: string;
  terms?: string;
  stateName?: string;
  isCompositionScheme?: boolean;
  isDeliveryChallan?: boolean;
  challanPurpose?: string;
  vehicleNumber?: string;
}

/**
 * Generates formatted text layout for 58mm (32 chars) or 80mm (48 chars) thermal printers.
 */
export function formatThermalReceiptText(
  data: ThermalReceiptData,
  width: 32 | 48 = 32,
  options: { showPartyBalance?: boolean; showAmounts?: boolean } = {}
): string {
  const showAmounts = options.showAmounts !== false;
  const fitLine = (str: string) => (!showAmounts && str.length > width ? str.substring(0, width) : str);
  const padCenter = (str: string, len: number) => {
    if (str.length >= len) return str.substring(0, len);
    const left = Math.floor((len - str.length) / 2);
    const right = len - str.length - left;
    return ' '.repeat(left) + str + ' '.repeat(right);
  };

  const padRow = (left: string, right: string, len: number) => {
    const space = len - left.length - right.length;
    if (space <= 0) return left.substring(0, len - right.length) + right;
    return left + ' '.repeat(space) + right;
  };

  const line = '-'.repeat(width);
  const doubleLine = '='.repeat(width);

  const lines: string[] = [];

  // Header
  lines.push(padCenter(data.companyName.toUpperCase(), width));
  if (data.companyAddress) lines.push(padCenter(data.companyAddress, width));
  if (data.gstin) lines.push(padCenter(`GSTIN: ${data.gstin}`, width));
  if (data.phone) lines.push(padCenter(`Ph: ${data.phone}`, width));

  // Dynamic receipt title honoring custom configuration, composition scheme, and delivery challans
  const isChallan = Boolean(
    data.isDeliveryChallan ||
    (data.receiptTitle && data.receiptTitle.trim().toUpperCase() === 'DELIVERY CHALLAN')
  );
  const title = isChallan
    ? 'DELIVERY CHALLAN'
    : (data.receiptTitle && data.receiptTitle.trim() && data.receiptTitle.trim().toUpperCase() !== 'TAX INVOICE' && data.receiptTitle.trim().toUpperCase() !== 'RETAIL INVOICE')
    ? data.receiptTitle.trim().toUpperCase()
    : data.isCompositionScheme
    ? 'BILL OF SUPPLY'
    : (data.receiptTitle && data.receiptTitle.trim())
    ? data.receiptTitle.trim().toUpperCase()
    : data.gstin ? 'TAX INVOICE' : 'RETAIL INVOICE';
  lines.push(padCenter(title, width));
  lines.push(doubleLine);

  // Invoice & Customer Meta
  const docLabel = isChallan ? 'Challan No' : 'Bill No';
  const dateLabel = isChallan ? 'Challan Date' : 'Date';
  if (width === 32 && isChallan) {
    lines.push(`Challan No: ${data.invoiceNo}`);
    lines.push(`Date      : ${data.date}`);
  } else {
    lines.push(padRow(`${docLabel}: ${data.invoiceNo}`, `${dateLabel}: ${data.date}`, width));
  }
  if (data.customerName) {
    lines.push(fitLine(`${data.partyLabel || 'Customer'}: ${data.customerName}`));
  }
  if (data.customerPhone) {
    lines.push(fitLine(`Mobile  : ${data.customerPhone}`));
  }
  if (isChallan && data.challanPurpose) {
    lines.push(`Purpose : ${data.challanPurpose}`);
  }
  if (isChallan && data.vehicleNumber) {
    lines.push(`Vehicle : ${data.vehicleNumber}`);
  }
  lines.push(line);

  const showGstDetails = Boolean(
    (data.isGst ?? Boolean(data.gstin)) && !data.isCompositionScheme
  );

  // Columnar Items Table
  if (!showAmounts) {
    if (width === 32) {
      lines.push('ITEM DESCRIPTION');
      lines.push('QTY'.padStart(width));
      lines.push(line);

      for (const item of data.items) {
        const qtyText = item.unit ? `${item.qty} ${item.unit}` : `${item.qty}`;
        lines.push(item.name.substring(0, width));
        lines.push(qtyText.padStart(width).substring(0, width));
      }
    } else {
      lines.push(padRow('ITEM DESCRIPTION', 'QTY', width));
      lines.push(line);

      for (const item of data.items) {
        const qtyText = item.unit ? `${item.qty} ${item.unit}` : `${item.qty}`;
        lines.push(fitLine(padRow(item.name, qtyText, width)));
      }
    }
  } else if (width === 32) {
    // 32-column: Two-line presentation for readable item names and dedicated columns
    // Header: QTY (6), RATE (10), TOTAL (12)
    lines.push('ITEM DESCRIPTION');
    lines.push('   ' + 'QTY'.padStart(5) + ' ' + 'RATE'.padStart(9) + ' ' + 'TOTAL'.padStart(11));
    lines.push(line);

    for (const item of data.items) {
      lines.push(item.name.substring(0, 32));
      const qtyStr = `${item.qty}`.padStart(5);
      const rateStr = readRupeeOr(item, 'rate', item.rate).toFixed(2).padStart(9);
      const amtStr = readRupeeOr(item, 'amount', item.amount).toFixed(2).padStart(11);
      lines.push('   ' + qtyStr + ' ' + rateStr + ' ' + amtStr);

      if (showGstDetails) {
        const hasIncl = typeof item.rateInclusive === 'number' && item.rateInclusive !== item.rate;
        const hasCess = Boolean(item.cessRate && item.cessRate > 0);
        if (hasIncl && hasCess) {
          const inclStr = `   Incl: Rs. ${item.rateInclusive!.toFixed(2)}`;
          const cessStr = `CESS: ${item.cessRate}%`;
          if (inclStr.length + 1 + cessStr.length <= width) {
            lines.push(`${inclStr} ${cessStr}`);
          } else {
            lines.push(inclStr.substring(0, width));
            lines.push(`   ${cessStr}`.substring(0, width));
          }
        } else if (hasIncl) {
          lines.push(`   Incl: Rs. ${item.rateInclusive!.toFixed(2)}`.substring(0, width));
        } else if (hasCess) {
          lines.push(`   CESS: ${item.cessRate}%`.substring(0, width));
        }
      }
    }
  } else {
    // 48-column: Direct single-line tabular alignment
    // ITEM (20), QTY (6), RATE (10), TOTAL (10)
    lines.push('ITEM DESCRIPTION     ' + 'QTY'.padStart(6) + ' ' + 'RATE'.padStart(9) + ' ' + 'TOTAL'.padStart(10));
    lines.push(line);

    for (const item of data.items) {
      const name = item.name.length > 20 ? item.name.substring(0, 20) : item.name.padEnd(20);
      const qtyStr = `${item.qty}`.padStart(6);
      const rateStr = readRupeeOr(item, 'rate', item.rate).toFixed(2).padStart(9);
      const amtStr = readRupeeOr(item, 'amount', item.amount).toFixed(2).padStart(10);
      lines.push(`${name} ${qtyStr} ${rateStr} ${amtStr}`);

      if (showGstDetails) {
        const hasIncl = typeof item.rateInclusive === 'number' && item.rateInclusive !== item.rate;
        const hasCess = Boolean(item.cessRate && item.cessRate > 0);
        if (hasIncl && hasCess) {
          const inclStr = `   Incl: Rs. ${item.rateInclusive!.toFixed(2)}`;
          const cessStr = `CESS: ${item.cessRate}%`;
          if (inclStr.length + 1 + cessStr.length <= width) {
            lines.push(`${inclStr} ${cessStr}`);
          } else {
            lines.push(inclStr.substring(0, width));
            lines.push(`   ${cessStr}`.substring(0, width));
          }
        } else if (hasIncl) {
          lines.push(`   Incl: Rs. ${item.rateInclusive!.toFixed(2)}`.substring(0, width));
        } else if (hasCess) {
          lines.push(`   CESS: ${item.cessRate}%`.substring(0, width));
        }
      }
    }
  }
  lines.push(line);

  if (showAmounts) {
  // Totals & Taxes
  lines.push(padRow(data.isCompositionScheme ? 'Subtotal:' : data.gstin ? 'Subtotal (Taxable):' : 'Subtotal:', `Rs. ${readRupeeOr(data, 'taxableAmount', data.taxableAmount).toFixed(2)}`, width));
  if (data.totalDiscount && data.totalDiscount > 0) {
    lines.push(padRow('Discount:', `-Rs. ${readRupeeOr(data, 'totalDiscount', data.totalDiscount).toFixed(2)}`, width));
  }
  if (!data.isCompositionScheme) {
    if (data.cgstAmount > 0) lines.push(padRow('CGST:', `Rs. ${readRupeeOr(data, 'cgstAmount', data.cgstAmount).toFixed(2)}`, width));
    if (data.sgstAmount > 0) lines.push(padRow('SGST:', `Rs. ${readRupeeOr(data, 'sgstAmount', data.sgstAmount).toFixed(2)}`, width));
    if (data.igstAmount > 0) lines.push(padRow('IGST:', `Rs. ${readRupeeOr(data, 'igstAmount', data.igstAmount).toFixed(2)}`, width));
    if (showGstDetails && data.totalCess && data.totalCess > 0) {
      lines.push(padRow('CESS:', `Rs. ${readRupeeOr(data, 'totalCess', data.totalCess).toFixed(2)}`, width));
    }
  }
  if (data.shippingAmount && data.shippingAmount > 0) {
    lines.push(padRow('Shipping:', `+Rs. ${readRupeeOr(data, 'shippingAmount', data.shippingAmount).toFixed(2)}`, width));
  }
  if (data.roundOff && data.roundOff !== 0) {
    const roundOffVal = readRupeeOr(data, 'roundOff', data.roundOff);
    const sign = roundOffVal > 0 ? '+' : '';
    lines.push(padRow('Round Off:', `${sign}Rs. ${roundOffVal.toFixed(2)}`, width));
  }
  lines.push(doubleLine);
  lines.push(padRow('GRAND TOTAL:', `Rs. ${readRupeeOr(data, 'grandTotal', data.grandTotal).toFixed(2)}`, width));
  lines.push(doubleLine);

  if (!isChallan) {
    if (data.paymentSplits && data.paymentSplits.length > 1) {
      data.paymentSplits.forEach((s) => {
        if (s.mode !== 'CREDIT' && s.amount > 0) {
          const modeLabel = s.mode === 'CREDIT_NOTE' ? 'Return' : s.mode;
          lines.push(padRow(`Paid (${modeLabel}):`, `Rs. ${readRupeeOr(s, 'amount', s.amount).toFixed(2)}`, width));
        }
      });
    } else if (typeof data.paidAmount === 'number' && data.paidAmount > 0) {
      lines.push(padRow('Paid Amount:', `Rs. ${readRupeeOr(data, 'paidAmount', data.paidAmount).toFixed(2)}`, width));
    }
    if (typeof data.balanceAmount === 'number' && data.balanceAmount > 0) {
      lines.push(padRow('Bill Balance Due:', `Rs. ${readRupeeOr(data, 'balanceAmount', data.balanceAmount).toFixed(2)}`, width));
    }
    if (options.showPartyBalance !== false && typeof data.partyBalance === 'number') {
      const partyBalVal = readRupeeOr(data, 'partyBalance', data.partyBalance);
      const balText = partyBalVal > 0
        ? `Rs. ${partyBalVal.toFixed(2)} Dr`
        : partyBalVal < 0
        ? `Rs. ${Math.abs(partyBalVal).toFixed(2)} Cr`
        : 'Rs. 0.00';
      lines.push(padRow('Total Party Bal:', balText, width));
      lines.push(line);
    }

    if (data.upiId) {
      lines.push(padCenter(`Pay via UPI: ${data.upiId}`, width));
    }
  }
  }
  lines.push(padCenter(data.terms || 'Thank you! Visit again.', width));
  if (data.stateName) {
    lines.push(padCenter(`Subject to ${data.stateName} jurisdiction`, width));
  }
  lines.push('\n\n');

  return lines.join('\n');
}
