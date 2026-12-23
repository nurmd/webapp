import { describe, it, expect } from 'vitest';
import { formatThermalCurrency, sanitizeThermalText } from '../core/printer/thermalText.ts';
import {
  buildPaymentSlipData,
  formatPaymentSlipText,
  PaymentSlipSource,
} from '../core/printer/paymentSlip.ts';
import type { Party } from '../models/party.ts';
import type { CompanyProfile } from '../models/company.ts';

describe('Thermal Payment Slip ASCII & Sanitization', () => {
  const company: CompanyProfile = {
    id: 'COMP-1',
    businessName: 'Sharma Traders — Main',
    tradeName: 'Sharma Traders – Retail',
    gstin: '27AABCU9603R1ZM',
    pan: 'AABCU9603R',
    stateCode: '27',
    address: 'Shop 12 • Main Market, “Pune”',
    pincode: '411001',
    phone: '9876543210',
    email: 'sharma@example.com',
  };

  const hindiParty: Party = {
    id: 'PARTY-1',
    name: 'राम ट्रेडर्स ‘पुणे’',
    type: 'CUSTOMER',
    phone: '9822012345',
    stateCode: '27',
    billingAddress: 'Pune',
    currentBalance: 3500,
    openingBalance: 0,
    openingBalanceType: 'TO_RECEIVE',
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
  };

  it('formatThermalCurrency formats with ASCII Rs. and Indian comma grouping without ₹', () => {
    expect(formatThermalCurrency(7000)).toBe('Rs. 7,000.00');
    expect(formatThermalCurrency(123456.78)).toBe('Rs. 1,23,456.78');
    expect(formatThermalCurrency(-7000)).toBe('-Rs. 7,000.00');
    expect(formatThermalCurrency(7000, false)).toBe('7,000.00');
    expect(formatThermalCurrency(7000)).not.toContain('₹');
  });

  it('sanitizeThermalText replaces unsupported typography while preserving Hindi text', () => {
    const input = 'Paid ₹ 5,000 – Cash • Note: “राम ट्रेडर्स ‘पुणे’” — ok';
    const sanitized = sanitizeThermalText(input);

    expect(sanitized).toBe('Paid Rs. 5,000 - Cash * Note: "राम ट्रेडर्स \'पुणे\'" - ok');
    expect(sanitized).not.toContain('₹');
    expect(sanitized).not.toContain('–');
    expect(sanitized).not.toContain('—');
    expect(sanitized).not.toContain('•');
    expect(sanitized).toContain('राम ट्रेडर्स');
  });

  it('formatPaymentSlipText outputs Rs., zero ₹ characters, covers allocations and balance, and respects 32/48 column widths', () => {
    const source: PaymentSlipSource = {
      type: 'PAYMENT_IN',
      docNumber: 'RCP-101',
      date: '2026-12-23',
      amount: 7000,
      paymentMode: 'UPI',
      notes: 'Paid ₹7000 – via UPI • “verified”',
      allocations: [
        { documentNumber: 'INV-101', amount: 4500 },
        { documentNumber: 'INV-102', amount: 2500 },
      ],
    };

    const data = buildPaymentSlipData(source, hindiParty, company, {
      balanceAfter: 3500,
      balanceLabel: 'Remaining Balance:',
    });

    for (const width of [32, 48] as const) {
      const text = formatPaymentSlipText(data, width);
      const lines = text.split('\n');

      expect(text).not.toContain('₹');
      expect(text).toContain('Rs. 7,000.00');
      expect(text).toContain('Against #INV-101');
      expect(text).toContain('4,500.00');
      expect(text).toContain('Against #INV-102');
      expect(text).toContain('2,500.00');
      expect(text).toContain('Remaining Balance:');
      expect(text).toContain('Rs. 3,500.00 Dr');
      expect(text).toContain('राम ट्रेडर्स');

      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });
});
