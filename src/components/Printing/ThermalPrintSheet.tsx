import React, { useState, useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { ThermalReceiptData } from '../../core/printer/escpos.ts';
import {
  buildThermalReceiptBinary,
  printViaWebBluetooth,
} from '../../core/printer/escposBinary.ts';
import { printSettingsService, getThermalPaperWidth } from '../../services/printSettingsService.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { printCurrentPage } from '../../core/utils/printBridge.ts';
import {
  renderThermalPreviewImage,
  renderThermalReceiptImage,
  shareReceiptImage,
} from '../../core/utils/receiptImageShare.ts';
import { ThermalReceiptPreview } from './ThermalReceiptPreview.tsx';
import { showAppToast } from '../../services/toast.ts';

export interface ThermalPrintSheetProps {
  title: string;
  subtitle: string;
  receiptData?: ThermalReceiptData;
  buildText: (width: 32 | 48) => string;
  buildBinary?: (width: 32 | 48) => Uint8Array;
  fileNamePrefix: string;
  initialWidth?: 32 | 48;
  sharePhone?: string;
  shareEnabled?: boolean;
  enableUpiQr?: boolean;
  showAmounts?: boolean;
  backPriority?: number;
  printButtonLabel?: string;
  printButtonTestId?: string;
  systemPrintButtonTestId?: string;
  successMessage?: string;
  onSystemPrint?: (width: 32 | 48) => void;
  onFallbackPrint?: (width: 32 | 48) => void;
  onClose: () => void;
}

export const ThermalPrintSheet: React.FC<ThermalPrintSheetProps> = ({
  title,
  subtitle,
  receiptData,
  buildText,
  buildBinary,
  fileNamePrefix,
  initialWidth,
  sharePhone,
  shareEnabled = true,
  enableUpiQr = false,
  showAmounts = true,
  backPriority = 30,
  printButtonLabel = 'Print Receipt',
  printButtonTestId,
  systemPrintButtonTestId,
  successMessage = 'Receipt printed successfully!',
  onSystemPrint,
  onFallbackPrint,
  onClose,
}) => {
  useBackNavigation(() => {
    onClose();
    return true;
  }, true, backPriority);

  const [width, setWidth] = useState<32 | 48>(() =>
    initialWidth === 32 || initialWidth === 48 ? initialWidth : getThermalPaperWidth()
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [isSharingImage, setIsSharingImage] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const thermalPreviewRef = useRef<HTMLDivElement>(null);
  const skipInitialPersistRef = useRef(initialWidth === 32 || initialWidth === 48);

  useEffect(() => {
    if (skipInitialPersistRef.current) {
      skipInitialPersistRef.current = false;
      return;
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('printer_paper_width', width.toString());
      }
    } catch {
      // ignore
    }
  }, [width]);

  const thermalSettings = printSettingsService.getSettings().thermal;

  const previewText = useMemo(
    () => buildText(width),
    [buildText, width]
  );

  const [printersList, setPrintersList] = useState<{ name: string; address: string }[]>([]);

  const resolveBinary = (): Uint8Array => {
    if (buildBinary) {
      return buildBinary(width);
    }
    if (!receiptData) {
      throw new Error('No printable receipt data provided.');
    }
    return buildThermalReceiptBinary(receiptData, {
      width,
      kickDrawer: thermalSettings.kickDrawer,
      printQr: showAmounts && thermalSettings.showUpiQr && Boolean(enableUpiQr),
      autoCut: thermalSettings.autoCut,
      extraFeedLines: thermalSettings.extraFeedLines,
      showPartyBalance: showAmounts && thermalSettings.showPartyBalance,
      showAmounts,
    });
  };

  const handleBluetoothPrint = async (macAddress?: string) => {
    const androidBridge = (window as any).AndroidBridge;

    // Check if running inside Android native wrapper
    if (androidBridge && typeof androidBridge.checkBluetoothStatus === 'function') {
      const btStatus = androidBridge.checkBluetoothStatus();
      if (btStatus === 'DISABLED') {
        androidBridge.enableBluetooth();
        setStatusMessage('Please enable Bluetooth and try again.');
        setIsError(true);
        return;
      }

      // Native Android Printing Logic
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
            // Auto connect if only 1 printer
            macAddress = printers[0].address;
          } else {
            // Show picker UI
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
        const binary = resolveBinary();
        const base64Data = btoa(String.fromCharCode.apply(null, binary as unknown as number[]));

        const res = androidBridge.printToBluetoothDevice(macAddress, base64Data);
        if (res === 'SUCCESS') {
          setStatusMessage(successMessage);
          setTimeout(() => onClose(), 1500);
        } else {
          setIsError(true);
          setStatusMessage(res || 'Failed to print.');
        }
      } catch (err: any) {
        setIsError(true);
        setStatusMessage(err.message || 'Bluetooth printing error.');
      } finally {
        setIsPrinting(false);
        setPrintersList([]);
      }
      return;
    }

    // Web Bluetooth API Fallback (for Chrome/Edge)
    if (typeof navigator !== 'undefined' && 'bluetooth' in navigator) {
      setIsPrinting(true);
      setStatusMessage('Scanning for nearby Bluetooth thermal printers...');
      setIsError(false);

      try {
        const binary = resolveBinary();

        const res = await printViaWebBluetooth(binary);
        if (res.success) {
          setStatusMessage(successMessage);
          setTimeout(() => onClose(), 1500);
        } else {
          setIsError(true);
          setStatusMessage(res.error || 'Failed to print.');
        }
      } catch (err: any) {
        setIsError(true);
        setStatusMessage(err.message || 'Bluetooth printing error.');
      } finally {
        setIsPrinting(false);
      }
      return;
    }

    // Fallback: A4 / system callback if provided, otherwise native current page print
    if (onFallbackPrint) {
      onClose();
      onFallbackPrint(width);
      return;
    }
    printCurrentPage(fileNamePrefix, 'default');
  };

  const handleShareImage = async () => {
    setIsSharingImage(true);
    try {
      // The printable width can change in Settings while this modal is mounted.
      // Resolve it once and make the preview DOM match before capturing.
      const shareWidth: 32 | 48 = getThermalPaperWidth();
      if (shareWidth !== width) {
        flushSync(() => setWidth(shareWidth));
      }
      const shareText = buildText(shareWidth);

      let blob: Blob | null = null;
      if (thermalPreviewRef.current) {
        try {
          blob = await renderThermalPreviewImage(thermalPreviewRef.current, shareText, shareWidth);
        } catch (err: any) {
          console.warn('[share] dom capture failed:', err);
          blob = null;
        }
      }
      if (!blob) {
        blob = await renderThermalReceiptImage(shareText, shareWidth);
      }

      const fileName = `${fileNamePrefix}.png`;
      const res = await shareReceiptImage(blob, fileName, { phone: sharePhone });
      if (res === 'shared') {
        showAppToast('Receipt image shared.');
      } else if (res === 'copied') {
        showAppToast('Receipt image copied to clipboard. Paste it in WhatsApp.');
      } else if (res === 'downloaded') {
        showAppToast('Receipt image saved. Attach it in the WhatsApp chat.');
      } else if (res === 'cancelled') {
        showAppToast('Share cancelled.');
      } else {
        showAppToast('Could not create the receipt image.');
      }
    } catch (err: any) {
      console.warn('[share] dom capture failed:', err);
      const detail = err?.message ? `: ${err.message}` : '';
      showAppToast(`Could not create the receipt image${detail}.`);
    } finally {
      setIsSharingImage(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-surface-container-lowest rounded-2xl shadow-2xl max-w-md w-full max-h-[92vh] flex flex-col border border-outline-variant/30 overflow-hidden">
        {/* Header */}
        <div className="p-3 sm:p-4 border-b border-outline-variant/20 flex items-center justify-between bg-surface-container-low/50">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-secondary text-[22px]">print</span>
            <div>
              <h3 className="font-headline-sm text-sm sm:text-base font-bold text-on-surface">
                {title}
              </h3>
              <p className="text-[10px] sm:text-[11px] text-on-surface-variant">
                {subtitle}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container transition-colors cursor-pointer"
            aria-label="Close"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-3 sm:p-4 flex-1 overflow-y-auto space-y-3">
          {/* Single Paper Size Toggle */}
          <div className="flex items-center justify-between bg-surface-container-low px-3 py-2 rounded-xl border border-outline-variant/20">
            <span className="text-xs font-bold text-on-surface-variant">Paper Size</span>
            <div className="flex bg-surface-container rounded-lg p-0.5 border border-outline-variant/30 text-xs font-bold">
              <button
                type="button"
                onClick={() => setWidth(32)}
                className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                  width === 32
                    ? 'bg-secondary text-on-secondary shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                58mm (2")
              </button>
              <button
                type="button"
                onClick={() => setWidth(48)}
                className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                  width === 48
                    ? 'bg-secondary text-on-secondary shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                80mm (3")
              </button>
            </div>
          </div>

          {/* Feedback Alert */}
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

          {/* Thermal Slip Preview or Printer Picker */}
          <div>
            <div className="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider mb-1 flex items-center justify-between">
              <span>{printersList.length > 0 ? 'Select Printer' : 'Receipt Preview'}</span>
              {!printersList.length && (
                <span className="text-[10px] font-mono text-secondary">
                  {width === 32 ? '32 Columns' : '48 Columns'}
                </span>
              )}
            </div>

            {printersList.length > 0 ? (
              <div className="bg-surface-container-low p-2 rounded-xl border border-outline-variant/30 flex flex-col gap-2 max-h-[300px] overflow-y-auto">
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
                  className="mt-2 text-xs font-bold text-on-surface-variant text-center py-2 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex justify-start items-start overflow-x-auto p-2 bg-surface-container-low/60 rounded-2xl border border-outline-variant/20">
                <ThermalReceiptPreview
                  ref={thermalPreviewRef}
                  previewText={previewText}
                  width={width}
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-3 sm:p-4 border-t border-outline-variant/20 bg-surface-container-low/50 flex items-center justify-end gap-2 flex-wrap">
          {onFallbackPrint && onFallbackPrint !== onSystemPrint && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onFallbackPrint(width);
              }}
              className="px-3 py-2 rounded-xl bg-surface-container text-on-surface border border-outline-variant/30 text-xs font-bold hover:bg-surface-container-high active:scale-95 transition-all cursor-pointer flex items-center gap-1.5"
              title="Print or save as full A4 / PDF"
            >
              <span className="material-symbols-outlined text-[16px]">picture_as_pdf</span>
              <span>A4 / PDF</span>
            </button>
          )}
          {onSystemPrint && (
            <button
              type="button"
              data-testid={systemPrintButtonTestId}
              onClick={() => onSystemPrint(width)}
              className="px-3.5 py-2 rounded-xl border border-outline-variant/30 bg-surface-container-low hover:bg-surface-container-high text-on-surface font-bold text-xs flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              title="System Print / Save PDF"
            >
              <span className="material-symbols-outlined text-[16px]">description</span>
              <span>System Print</span>
            </button>
          )}
          {shareEnabled && (
            <button
              type="button"
              data-testid="share-thermal-image"
              disabled={isSharingImage}
              onClick={handleShareImage}
              className="px-3.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#20ba59] disabled:opacity-50 text-white text-xs font-bold shadow-xs active:scale-95 transition-all cursor-pointer flex items-center gap-1.5"
              title="Share receipt as image to WhatsApp"
            >
              {isSharingImage ? (
                <>
                  <span className="material-symbols-outlined text-[16px] animate-spin">progress_activity</span>
                  <span>Generating...</span>
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-[16px]">share</span>
                  <span>Share Image</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-outline-variant/30 text-xs font-bold text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-all cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid={printButtonTestId}
            disabled={isPrinting}
            onClick={() => handleBluetoothPrint()}
            className="flex-1 sm:flex-initial px-5 py-2.5 bg-secondary text-on-secondary rounded-xl text-xs font-bold shadow-md hover:bg-secondary/90 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-[18px]">print</span>
            <span>{isPrinting ? 'Printing...' : printButtonLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
