import React, { useState, useMemo, useCallback } from 'react';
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
import { ThermalReceiptPreview } from '../Printing/ThermalReceiptPreview.tsx';
import { printDocument } from '../../core/utils/printBridge.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { printSettingsService, getThermalPaperWidth } from '../../services/printSettingsService.ts';
import { EscPosBuilder, printViaWebBluetooth } from '../../core/printer/escposBinary.ts';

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
  useBackNavigation(() => {
    onClose();
    return true;
  }, true, backPriority ?? 10);

  const [width, setWidth] = useState<32 | 48>(() => {
    if (defaultWidth === 32 || defaultWidth === 48) return defaultWidth;
    return getThermalPaperWidth();
  });
  const [isPrinting, setIsPrinting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [printersList, setPrintersList] = useState<{ name: string; address: string }[]>([]);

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

  const previewText = useMemo(() => {
    return formatPaymentSlipText(data, width);
  }, [data, width]);

  const handleSystemPrint = useCallback(() => {
    const html = buildPaymentSlipHtml(data, width);
    printDocument({
      documentType: 'standalone-html',
      html,
      jobName: `Payment-${entry.docNumber}`,
      paperSize: 'default',
      skipPdfGeneration: true,
    });
  }, [data, width, entry.docNumber]);

  const buildSlipBinary = useCallback(() => {
    const thermalSettings = printSettingsService.getSettings().thermal;
    const builder = new EscPosBuilder();
    if (thermalSettings?.kickDrawer) {
      builder.pulseDrawer();
    }
    for (const line of previewText.split('\n')) {
      builder.line(line);
    }
    const extraFeeds = thermalSettings?.extraFeedLines ?? 2;
    builder.feed(Math.max(1, extraFeeds));
    if (thermalSettings?.autoCut !== false && width === 48) {
      builder.cut(0);
    }
    return builder.toUint8Array();
  }, [previewText, width]);

  const handleThermalPrint = useCallback(async (macAddress?: string) => {
    const androidBridge = (window as any).AndroidBridge;

    // a. Native Android Bluetooth ESC/POS printing
    if (androidBridge && typeof androidBridge.checkBluetoothStatus === 'function') {
      const btStatus = androidBridge.checkBluetoothStatus();
      if (btStatus === 'DISABLED') {
        androidBridge.enableBluetooth();
        setStatusMessage('Please enable Bluetooth and try again.');
        setIsError(true);
        return;
      }

      if (!macAddress) {
        try {
          const printersJson = androidBridge.getPairedPrinters();
          const printers = JSON.parse(printersJson);
          if (printers.length === 0) {
            setStatusMessage('No paired Bluetooth printers found. Pair one in OS settings.');
            setIsError(true);
            return;
          }
          if (printers.length === 1) {
            macAddress = printers[0].address;
          } else {
            setPrintersList(printers);
            return;
          }
        } catch {
          setStatusMessage('Failed to read paired printers.');
          setIsError(true);
          return;
        }
      }

      setIsPrinting(true);
      setStatusMessage('Sending print job to printer...');
      setIsError(false);

      try {
        const binary = buildSlipBinary();
        const base64Data = btoa(String.fromCharCode.apply(null, binary as unknown as number[]));

        const res = androidBridge.printToBluetoothDevice(macAddress, base64Data);
        if (res === 'SUCCESS') {
          setStatusMessage('Slip printed successfully!');
          setTimeout(() => onClose(), 1500);
        } else {
          setIsError(true);
          setStatusMessage(res || 'Failed to print.');
        }
      } catch (err: any) {
        setIsError(true);
        setStatusMessage(err?.message || 'Bluetooth printing error.');
      } finally {
        setIsPrinting(false);
        setPrintersList([]);
      }
      return;
    }

    // b. Web Bluetooth API fallback (Chrome/Edge)
    if (typeof navigator !== 'undefined' && 'bluetooth' in navigator) {
      setIsPrinting(true);
      setStatusMessage('Scanning for nearby Bluetooth thermal printers...');
      setIsError(false);

      try {
        const binary = buildSlipBinary();
        const res = await printViaWebBluetooth(binary);
        if (res.success) {
          setStatusMessage('Slip printed successfully!');
          setTimeout(() => onClose(), 1500);
        } else {
          setIsError(true);
          setStatusMessage(res.error || 'Failed to print.');
        }
      } catch (err: any) {
        setIsError(true);
        setStatusMessage(err?.message || 'Bluetooth printing error.');
      } finally {
        setIsPrinting(false);
      }
      return;
    }

    // c. System / Browser HTML Print Fallback
    handleSystemPrint();
  }, [buildSlipBinary, onClose, handleSystemPrint]);

  const handleBluetoothPrint = useCallback(
    (macAddress?: string) => {
      void handleThermalPrint(macAddress);
    },
    [handleThermalPrint]
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fade-in">
      <div className="bg-surface-container-lowest rounded-2xl w-full max-w-lg shadow-2xl border border-outline-variant/30 flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-outline-variant/20 px-4 py-3 flex-shrink-0 bg-surface">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-secondary text-[22px]">receipt_long</span>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-on-surface truncate">
                {entry.type === 'PAYMENT_IN' ? 'Payment Receipt' : 'Payment Voucher'} Slip
              </h2>
              <p className="text-[11px] text-on-surface-variant truncate">
                #{entry.docNumber} • {party.name}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* 58mm / 80mm toggle */}
            <div className="flex bg-surface-container rounded-lg p-0.5 border border-outline-variant/30 text-xs font-bold">
              <button
                type="button"
                onClick={() => setWidth(32)}
                className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                  width === 32
                    ? 'bg-secondary text-on-secondary shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                58mm
              </button>
              <button
                type="button"
                onClick={() => setWidth(48)}
                className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                  width === 48
                    ? 'bg-secondary text-on-secondary shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                80mm
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high transition-all cursor-pointer"
              aria-label="Close"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </div>

        {/* Scrollable Body showing Status, Printer Picker, or ThermalReceiptPreview */}
        <div className="flex-1 overflow-y-auto p-4 bg-surface-container-low/40 overscroll-contain space-y-3">
          {statusMessage && (
            <div
              className={`p-2.5 rounded-xl text-xs font-medium flex items-center gap-2 ${
                isError
                  ? 'bg-error-container text-on-error-container border border-error/30'
                  : 'bg-secondary-container text-on-secondary-container border border-secondary/30'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">
                {isError ? 'warning' : 'info'}
              </span>
              <span className="flex-1">{statusMessage}</span>
            </div>
          )}

          {printersList.length > 0 ? (
            <div className="bg-surface-container-low p-2 rounded-xl border border-outline-variant/30 flex flex-col gap-2 max-h-[300px] overflow-y-auto">
              <div className="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider px-1">
                Select Bluetooth Printer
              </div>
              {printersList.map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleBluetoothPrint(p.address)}
                  className="text-left px-4 py-3 rounded-lg bg-surface hover:bg-surface-container-high transition-colors flex items-center justify-between border border-outline-variant/20 shadow-sm cursor-pointer"
                >
                  <div>
                    <div className="font-bold text-sm text-on-surface">{p.name}</div>
                    <div className="text-[10px] text-on-surface-variant font-mono">{p.address}</div>
                  </div>
                  <span className="material-symbols-outlined text-secondary">print</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPrintersList([])}
                className="mt-1 text-xs font-bold text-on-surface-variant text-center py-2 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex justify-center">
              <ThermalReceiptPreview previewText={previewText} width={width} />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 sm:p-4 border-t border-outline-variant/20 bg-surface-container-lowest flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-on-surface-variant font-bold text-xs cursor-pointer hover:bg-surface-container-high transition-all"
          >
            Close
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="payment-slip-system-print"
              onClick={handleSystemPrint}
              className="px-3.5 py-2 rounded-xl border border-outline-variant/30 bg-surface-container-low hover:bg-surface-container-high text-on-surface font-bold text-xs flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              title="System Print / Save PDF"
            >
              <span className="material-symbols-outlined text-[16px]">description</span>
              <span>System Print</span>
            </button>
            <button
              type="button"
              data-testid="payment-slip-print"
              disabled={isPrinting}
              onClick={() => handleThermalPrint()}
              className="px-5 py-2 rounded-xl bg-secondary hover:bg-secondary/90 disabled:opacity-50 text-on-secondary font-bold text-xs shadow-sm flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">print</span>
              <span>{isPrinting ? 'Printing...' : 'Print slip'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
