export interface A4PrintSettings {
  invoiceTitle: string;
  invoiceSubtitle: string;
  defaultCopyLabel: string;
  showLogo: boolean;
  showPhone: boolean;
  showEmail: boolean;
  showReverseCharge: boolean;
  showDueDate: boolean;
  showStateCode: boolean;
  showHsnColumn: boolean;
  showDiscountColumn: boolean;
  showTaxBreakdown: boolean;
  showAmountInWords: boolean;
  showTaxInWords: boolean;
  showTaxSummaryTable: boolean;
  showBankDetails: boolean;
  showUpiQr: boolean;
  qrSize: 'small' | 'medium' | 'large';
  showSignatureBox: boolean;
  signatoryText: string;
  termsAndConditions: string;
  customFooterNote: string;
  showPartyBalance: boolean;
}

export interface ThermalPrintSettings {
  paperWidth: 32 | 48;
  receiptTitle: string;
  customStoreName: string;
  showAddress: boolean;
  showPhone: boolean;
  showGstin: boolean;
  centerHeader: boolean;
  showItemDiscount: boolean;
  showRateBreakdown: boolean;
  showHsn: boolean;
  showTaxBreakdown: boolean;
  showBalanceDue: boolean;
  showPartyBalance: boolean;
  showUpiQr: boolean;
  kickDrawer: boolean;
  autoCut: boolean;
  extraFeedLines: number;
  greetingText: string;
  showJurisdiction: boolean;
  jurisdictionText: string;
  showPoweredBy: boolean;
  showPartyPhone: boolean;
  showPaymentNotes: boolean;
  showPaymentAllocations: boolean;
  showPaymentSignature: boolean;
}

export interface AppPrintSettings {
  defaultFormat: 'A4' | 'Thermal-58mm' | 'Thermal-80mm';
  a4: A4PrintSettings;
  thermal: ThermalPrintSettings;
}

export const DEFAULT_A4_SETTINGS: A4PrintSettings = {
  invoiceTitle: 'TAX INVOICE',
  invoiceSubtitle: '(Issued under Section 31 of CGST Act, 2017 read with Rule 46 of CGST Rules, 2017)',
  defaultCopyLabel: 'ORIGINAL FOR RECIPIENT',
  showLogo: true,
  showPhone: true,
  showEmail: true,
  showReverseCharge: true,
  showDueDate: true,
  showStateCode: true,
  showHsnColumn: true,
  showDiscountColumn: true,
  showTaxBreakdown: true,
  showAmountInWords: true,
  showTaxInWords: true,
  showTaxSummaryTable: true,
  showBankDetails: true,
  showUpiQr: true,
  qrSize: 'medium',
  showSignatureBox: true,
  signatoryText: 'Authorised Signatory',
  termsAndConditions: '1. Goods once sold will not be taken back.\n2. Interest @ 18% p.a. will be charged for delayed payment.',
  customFooterNote: 'Thank you for your business!',
  showPartyBalance: true,
};

export const DEFAULT_THERMAL_SETTINGS: ThermalPrintSettings = {
  // 80mm / 3" roll is the default so image previews and shares never render a
  // narrower 58mm receipt unless the user explicitly chose 58mm.
  paperWidth: 48,
  receiptTitle: 'TAX INVOICE',
  customStoreName: '',
  showAddress: true,
  showPhone: true,
  showGstin: true,
  centerHeader: true,
  showItemDiscount: true,
  showRateBreakdown: true,
  showHsn: false,
  showTaxBreakdown: true,
  showBalanceDue: true,
  showPartyBalance: true,
  showUpiQr: true,
  kickDrawer: false,
  autoCut: true,
  extraFeedLines: 2,
  greetingText: 'Thank you! Visit again.',
  showJurisdiction: true,
  jurisdictionText: 'Subject to local jurisdiction',
  showPoweredBy: false,
  showPartyPhone: true,
  showPaymentNotes: true,
  showPaymentAllocations: true,
  showPaymentSignature: true,
};

const STORAGE_KEY = 'app_custom_print_settings';

/**
 * Resolves the thermal paper width from the two places it can be written.
 *
 * `printer_paper_width` is written by BOTH the Settings screen
 * (`saveSettings`) and the thermal print dialog, so it is the freshest value.
 * `app_custom_print_settings.thermal.paperWidth` can be stale (for example when
 * the user last changed the size in the print dialog only), so it must never
 * override a valid legacy value. This ordering bug is what made share-as-image
 * render a 58mm receipt after the user had selected 80mm.
 */
function resolvePaperWidth(
  legacyWidth: number,
  canonicalWidth?: number,
  defaultFormat?: string
): 32 | 48 {
  if (legacyWidth === 48 || legacyWidth === 32) return legacyWidth;
  if (canonicalWidth === 48 || canonicalWidth === 32) return canonicalWidth;
  if (defaultFormat === 'Thermal-58mm') return 32;
  return 48;
}

/**
 * Single source of truth for thermal paper width across every preview, print
 * and share surface. Never read `printer_paper_width` directly from a component.
 */
export function getThermalPaperWidth(): 32 | 48 {
  try {
    return printSettingsService.getSettings().thermal.paperWidth;
  } catch {
    return 48;
  }
}

export const printSettingsService = {
  getSettings(): AppPrintSettings {
    const rawDefault = localStorage.getItem('defaultPrintOption');
    const legacyWidth = Number(localStorage.getItem('printer_paper_width'));

    let defaultFormat: 'A4' | 'Thermal-58mm' | 'Thermal-80mm' = 'A4';
    if (rawDefault === 'Thermal-58mm' || rawDefault === 'Thermal-80mm' || rawDefault === 'A4') {
      defaultFormat = rawDefault;
    } else if (legacyWidth === 48) {
      defaultFormat = 'Thermal-80mm';
    } else if (legacyWidth === 32) {
      defaultFormat = 'Thermal-58mm';
    }

    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        const resolvedFormat = parsed.defaultFormat || defaultFormat;
        return {
          defaultFormat: resolvedFormat,
          a4: { ...DEFAULT_A4_SETTINGS, ...parsed.a4 },
          thermal: {
            ...DEFAULT_THERMAL_SETTINGS,
            ...parsed.thermal,
            // Must stay after the spread: a stale canonical value would otherwise
            // win over the freshly-written legacy key.
            paperWidth: resolvePaperWidth(legacyWidth, parsed.thermal?.paperWidth, resolvedFormat),
          },
        };
      }
    } catch (e) {
      console.warn('Failed to parse print settings from storage', e);
    }

    return {
      defaultFormat,
      a4: { ...DEFAULT_A4_SETTINGS },
      thermal: {
        ...DEFAULT_THERMAL_SETTINGS,
        paperWidth: resolvePaperWidth(legacyWidth, undefined, defaultFormat),
      },
    };
  },

  saveSettings(settings: AppPrintSettings): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
      localStorage.setItem('defaultPrintOption', settings.defaultFormat);
      localStorage.setItem('printer_paper_width', settings.thermal.paperWidth.toString());
      window.dispatchEvent(new Event('print_settings_updated'));
    } catch (e) {
      console.error('Failed to save print settings', e);
    }
  },

  resetDefaults(): AppPrintSettings {
    const defaults: AppPrintSettings = {
      defaultFormat: 'A4',
      a4: { ...DEFAULT_A4_SETTINGS },
      thermal: { ...DEFAULT_THERMAL_SETTINGS },
    };
    this.saveSettings(defaults);
    return defaults;
  },
};

/**
 * Resolves the statutory document title based on company composition status and GSTIN presence.
 * Composition dealers (Section 10) are statutorily required to issue a "Bill of Supply".
 */
export function resolveReceiptTitle(
  configuredTitle: string | undefined,
  isCompositionScheme?: boolean,
  hasGstin?: boolean
): string {
  const trimmed = configuredTitle?.trim();
  if (isCompositionScheme) {
    if (!trimmed || trimmed.toUpperCase() === 'TAX INVOICE' || trimmed.toUpperCase() === 'RETAIL INVOICE') {
      return 'Bill of Supply';
    }
    return trimmed;
  }
  if (!trimmed || trimmed === '') {
    return hasGstin ? 'TAX INVOICE' : 'RETAIL INVOICE';
  }
  return trimmed;
}
