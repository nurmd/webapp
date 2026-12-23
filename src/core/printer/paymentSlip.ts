import { Party } from '../../models/party.ts';
import { CompanyProfile } from '../../models/company.ts';
import { amountInWords } from '../utils/currencyWords.ts';
import { escapeHtml } from '../utils/printBridge.ts';
import { formatThermalCurrency, sanitizeThermalText } from './thermalText.ts';
import {
  ThermalPrintSettings,
  DEFAULT_THERMAL_SETTINGS,
} from '../../services/printSettingsService.ts';

export interface PaymentSlipAllocation {
  documentNumber: string;
  amount: number;
}

export interface PaymentSlipSource {
  type: 'PAYMENT_IN' | 'PAYMENT_OUT';
  docNumber: string;
  date: string;
  amount: number;
  paymentMode?: string;
  notes?: string;
  allocations?: PaymentSlipAllocation[];
}

export interface PaymentSlipData {
  slipTitle: string;
  slipNumber: string;
  date: string;
  partyName: string;
  partyPhone?: string;
  amount: number;
  amountInWords: string;
  paymentMode?: string;
  notes?: string;
  allocations: PaymentSlipAllocation[];
  balanceAfter?: number;
  balanceLabel?: 'Remaining Balance:' | 'Balance After:';
  companyName: string;
  companyAddress?: string;
  companyPhone?: string;
  gstin?: string;
  centerHeader?: boolean;
  showPartyPhone?: boolean;
  showNotes?: boolean;
  showAllocations?: boolean;
  showSignature?: boolean;
}

export function buildPaymentSlipData(
  source: PaymentSlipSource,
  party: Party,
  company: CompanyProfile,
  options?: { balanceAfter?: number; balanceLabel?: 'Remaining Balance:' | 'Balance After:' },
  settings: ThermalPrintSettings = DEFAULT_THERMAL_SETTINGS
): PaymentSlipData {
  const slipTitle = source.type === 'PAYMENT_IN' ? 'PAYMENT RECEIPT' : 'PAYMENT VOUCHER';
  const companyName = settings.customStoreName?.trim() || company.tradeName || company.businessName || '';
  const gstin = settings.showGstin && company.gstin?.trim() ? company.gstin.trim() : undefined;
  const companyAddress = settings.showAddress && company.address?.trim() ? company.address.trim() : undefined;
  const companyPhone = settings.showPhone && company.phone?.trim() ? company.phone.trim() : undefined;
  const partyPhone = settings.showPartyPhone && party.phone?.trim() ? party.phone.trim() : undefined;
  const words = amountInWords(source.amount);

  return {
    slipTitle,
    slipNumber: source.docNumber,
    date: source.date,
    partyName: party.name,
    partyPhone,
    amount: source.amount,
    amountInWords: words,
    paymentMode: source.paymentMode,
    notes: settings.showPaymentNotes ? source.notes : undefined,
    allocations: settings.showPaymentAllocations && source.allocations ? [...source.allocations] : [],
    balanceAfter: options?.balanceAfter,
    balanceLabel: options?.balanceLabel ?? 'Balance After:',
    companyName,
    companyAddress,
    companyPhone,
    gstin,
    centerHeader: settings.centerHeader,
    showPartyPhone: settings.showPartyPhone,
    showNotes: settings.showPaymentNotes,
    showAllocations: settings.showPaymentAllocations,
    showSignature: settings.showPaymentSignature,
  };
}

function padCenter(str: string, len: number): string {
  const s = str.trim();
  if (s.length >= len) return s.substring(0, len);
  const left = Math.floor((len - s.length) / 2);
  const right = len - s.length - left;
  return ' '.repeat(left) + s + ' '.repeat(right);
}

function padRow(left: string, right: string, len: number): string {
  const l = left.trim();
  const r = right.trim();
  const space = len - l.length - r.length;
  if (space <= 0) {
    const maxLeftLen = Math.max(0, len - r.length - 1);
    const truncatedLeft = l.substring(0, maxLeftLen);
    const remainingSpace = Math.max(0, len - truncatedLeft.length - r.length);
    return truncatedLeft + ' '.repeat(remainingSpace) + r;
  }
  return l + ' '.repeat(space) + r;
}

function wrapText(text: string, maxWidth: number): string[] {
  if (!text) return [];
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const safeWord = word.length > maxWidth ? word.substring(0, maxWidth) : word;
    if (!current) {
      current = safeWord;
    } else if (current.length + 1 + safeWord.length <= maxWidth) {
      current += ' ' + safeWord;
    } else {
      lines.push(current);
      current = safeWord;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

export function formatPaymentSlipText(data: PaymentSlipData, width: 32 | 48): string {
  const lines: string[] = [];
  const dashedLine = '-'.repeat(width);

  const shouldCenter = data.centerHeader !== false;

  // Store name
  if (data.companyName) {
    const storeLines = wrapText(sanitizeThermalText(data.companyName).toUpperCase(), width);
    for (const sl of storeLines) {
      lines.push(shouldCenter ? padCenter(sl, width) : sl);
    }
  }

  // Address, phone, gstin lines
  if (data.companyAddress) {
    const addrLines = wrapText(sanitizeThermalText(data.companyAddress), width);
    for (const al of addrLines) {
      lines.push(shouldCenter ? padCenter(al, width) : al);
    }
  }
  if (data.companyPhone) {
    const phoneLine = `Ph: ${sanitizeThermalText(data.companyPhone)}`;
    lines.push(shouldCenter ? padCenter(phoneLine, width) : phoneLine);
  }
  if (data.gstin) {
    const gstinLine = `GSTIN: ${sanitizeThermalText(data.gstin)}`;
    lines.push(shouldCenter ? padCenter(gstinLine, width) : gstinLine);
  }

  // Separator & Title
  lines.push(dashedLine);
  lines.push(padCenter(sanitizeThermalText(data.slipTitle), width));
  lines.push(dashedLine);

  // Slip number and date
  const slipNoLabel = `Slip No: ${sanitizeThermalText(data.slipNumber)}`;
  const dateLabel = `Date: ${sanitizeThermalText(data.date)}`;
  if (slipNoLabel.length + dateLabel.length + 1 <= width) {
    lines.push(padRow(slipNoLabel, dateLabel, width));
  } else {
    lines.push(...wrapText(slipNoLabel, width));
    lines.push(...wrapText(dateLabel, width));
  }

  // Party info
  const isVoucher = data.slipTitle === 'PAYMENT VOUCHER';
  const partyPrefix = isVoucher ? 'Paid to: ' : 'Received from: ';
  const partyLines = wrapText(`${partyPrefix}${sanitizeThermalText(data.partyName)}`, width);
  for (const pl of partyLines) {
    lines.push(pl);
  }
  if (data.showPartyPhone !== false && data.partyPhone) {
    lines.push(...wrapText(`Phone: ${sanitizeThermalText(data.partyPhone)}`, width));
  }

  // Amount line & words
  lines.push(dashedLine);
  lines.push(padRow('Amount:', formatThermalCurrency(data.amount), width));
  if (data.amountInWords) {
    const wordLines = wrapText(sanitizeThermalText(data.amountInWords), width);
    for (const wl of wordLines) {
      lines.push(wl);
    }
  }

  // Payment mode
  if (data.paymentMode) {
    const safeMode = sanitizeThermalText(data.paymentMode);
    const modeLabel = `Payment Mode: ${safeMode}`;
    if (modeLabel.length <= width) {
      lines.push(padRow('Payment Mode:', safeMode, width));
    } else {
      lines.push(...wrapText(modeLabel, width));
    }
  }

  // Notes
  if (data.showNotes !== false && data.notes && data.notes.trim()) {
    const noteLines = wrapText(`Notes: ${sanitizeThermalText(data.notes.trim())}`, width);
    for (const nl of noteLines) {
      lines.push(nl);
    }
  }

  // Allocations: one line per allocation ('Against #INV-1  1,000.00')
  if (data.showAllocations !== false && data.allocations && data.allocations.length > 0) {
    lines.push(dashedLine);
    for (const alloc of data.allocations) {
      const docNum = sanitizeThermalText(alloc.documentNumber || '');
      const docRef = docNum.startsWith('#') || docNum.toLowerCase().startsWith('opening')
        ? docNum
        : `#${docNum}`;
      const amtStr = formatThermalCurrency(alloc.amount, false);
      lines.push(padRow(`Against ${docRef}`, amtStr, width));
    }
  }

  // Balance after
  if (data.balanceAfter !== undefined) {
    lines.push(dashedLine);
    const label = sanitizeThermalText(data.balanceLabel || 'Balance After:');
    const balSign = data.balanceAfter > 0 ? 'Dr' : data.balanceAfter < 0 ? 'Cr' : '';
    const balStr = `${formatThermalCurrency(Math.abs(data.balanceAfter))}${balSign ? ' ' + balSign : ''}`;
    if (label.length + 1 + balStr.length <= width) {
      lines.push(padRow(label, balStr, width));
    } else {
      lines.push(...wrapText(label, width));
      lines.push(padRow('', balStr, width));
    }
  }

  // Signature footer
  if (data.showSignature !== false) {
    lines.push(dashedLine);
    lines.push('');
    lines.push('');
    if (width === 32) {
      lines.push(padRow(isVoucher ? 'Receiver Sign' : 'Customer Sign', 'Auth Signatory', width));
    } else {
      lines.push(padRow(isVoucher ? 'Receiver Signature' : 'Customer Signature', 'Authorized Signatory', width));
    }
  }

  return lines
    .map((line) => (line.length > width ? line.substring(0, width) : line))
    .join('\n');
}

export function buildPaymentSlipHtml(data: PaymentSlipData, width: 32 | 48): string {
  const pageSize = width === 32 ? '58mm auto' : '80mm auto';
  const rawText = formatPaymentSlipText(data, width);
  const escapedText = escapeHtml(rawText);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.slipTitle)} #${escapeHtml(data.slipNumber)}</title>
  <style>
    @page {
      size: ${pageSize};
      margin: 0;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      background: #ffffff;
      color: #000000;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    @media print {
      body {
        margin: 2mm;
      }
    }
    pre {
      margin: 0;
      padding: 4px;
      font-family: inherit;
      white-space: pre;
      line-height: 1.25;
      font-size: ${width === 32 ? '11px' : '10px'};
    }
  </style>
</head>
<body>
  <pre>${escapedText}</pre>
</body>
</html>`;
}
