import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompanyProfile } from '../../models/company.ts';
import type { InventoryItem } from '../../models/item.ts';
import { isItemActive } from '../../models/item.ts';
import type { Party } from '../../models/party.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { round2 } from '../../core/gst/pricing.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import {
  SYSTEM_WALK_IN_PARTY_ID,
  SYSTEM_WALK_IN_PARTY_NAME,
} from '../../core/utils/systemParties.ts';
import { SelectPartyModal } from '../Parties/SelectPartyModal.tsx';
import { parseNotebookPageText } from '../../core/salesIntake/parser.ts';
import { matchNotebookRows } from '../../core/salesIntake/matcher.ts';
import {
  buildDraftInvoicesFromGroups,
  canConfirmNotebookDrafts,
  groupNotebookRows,
} from '../../core/salesIntake/grouping.ts';
import type {
  MatchedNotebookRow,
  NotebookRowFlag,
  SalesIntakeDraftInvoice,
  SalesIntakeSettings,
} from '../../core/salesIntake/types.ts';
import {
  extractNotebookPageFromPhoto,
  GEMINI_DEFAULT_MODEL,
  getConfirmedSalesDrafts,
  getSalesIntakeSettings,
  loadSalesDraftIntoInvoiceEditor,
  removeConfirmedSalesDraft,
  saveConfirmedSalesDrafts,
  saveSalesIntakeSettings,
} from '../../services/salesIntakeService.ts';
import { showAppToast } from '../../services/toast.ts';

export interface NotebookSalesIntakeModalProps {
  isOpen: boolean;
  company: CompanyProfile;
  parties: Party[];
  itemsCatalog: InventoryItem[];
  onClose: () => void;
  onOpenDraftInEditor?: (draft: SalesIntakeDraftInvoice) => void;
}

interface PhotoPreview {
  id: string;
  name: string;
  url: string;
}

function tokenizeQuery(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function itemMatchesTokens(item: InventoryItem, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = [item.name, item.sku, item.barcode, item.category, item.hsnSacCode]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

function recomputeRowFlags(
  row: MatchedNotebookRow,
  allRows: MatchedNotebookRow[]
): NotebookRowFlag[] {
  const preserved = row.flags.filter(
    (f) => f.code === 'POSSIBLE_CORRECTION' || f.code === 'AMBIGUOUS_TEXT'
  );
  const next: NotebookRowFlag[] = [...preserved];

  if (!Number.isFinite(row.quantity) || row.quantity <= 0) {
    next.push({
      code: 'INVALID_QTY',
      severity: 'ERROR',
      message: 'Quantity must be greater than 0.',
    });
  }
  if (!Number.isFinite(row.rate) || row.rate <= 0) {
    next.push({
      code: 'INVALID_RATE',
      severity: 'ERROR',
      message: 'Rate must be greater than 0.',
    });
  }
  if (!row.matchedItem) {
    next.push({
      code: 'UNMATCHED_ITEM',
      severity: 'WARNING',
      message: `Unmatched item "${row.itemText}" — pick a catalog item.`,
    });
  } else {
    const dup = allRows.find(
      (other) =>
        other.id !== row.id &&
        other.matchedItem?.id === row.matchedItem?.id &&
        (other.customerId || SYSTEM_WALK_IN_PARTY_ID) ===
          (row.customerId || SYSTEM_WALK_IN_PARTY_ID)
    );
    if (dup) {
      next.push({
        code: 'DUPLICATE_ROW',
        severity: 'INFO',
        message: `Duplicate item "${row.matchedItem.name}" in same group.`,
      });
    }
  }
  return next;
}

function getLocalIsoDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const NotebookSalesIntakeModal: React.FC<NotebookSalesIntakeModalProps> = ({
  isOpen,
  company,
  parties,
  itemsCatalog,
  onClose,
  onOpenDraftInEditor,
}) => {
  const [activeView, setActiveView] = useState<'INTAKE' | 'DRAFTS'>('INTAKE');
  const [settings, setSettings] = useState<SalesIntakeSettings>(() =>
    getSalesIntakeSettings()
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [photos, setPhotos] = useState<PhotoPreview[]>([]);
  const [rawTextInput, setRawTextInput] = useState('');
  const [sourceNames, setSourceNames] = useState<string[]>([]);
  const [invoiceDate, setInvoiceDate] = useState<string>(() => getLocalIsoDate());
  const [dateIssue, setDateIssue] = useState<NotebookRowFlag | null>(null);
  const [rows, setRows] = useState<MatchedNotebookRow[]>([]);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [pickingItemRowId, setPickingItemRowId] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState('');
  const [pickingPartyRowId, setPickingPartyRowId] = useState<string | 'ALL_WALK_IN' | null>(
    null
  );

  const [savedDrafts, setSavedDrafts] = useState<SalesIntakeDraftInvoice[]>(() =>
    getConfirmedSalesDrafts()
  );

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const photoUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urls = photoUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  useBackNavigation(() => {
    if (pickingItemRowId) {
      setPickingItemRowId(null);
      return true;
    }
    if (pickingPartyRowId) {
      setPickingPartyRowId(null);
      return true;
    }
    onClose();
    return true;
  }, isOpen, 30);

  const activeCatalog = useMemo(
    () => itemsCatalog.filter(isItemActive),
    [itemsCatalog]
  );

  const filteredCatalog = useMemo(() => {
    const tokens = tokenizeQuery(itemSearch);
    return activeCatalog.filter((item) => itemMatchesTokens(item, tokens)).slice(0, 40);
  }, [activeCatalog, itemSearch]);

  const groups = useMemo(
    () => groupNotebookRows(rows, parties, invoiceDate, company.stateCode),
    [rows, parties, invoiceDate, company.stateCode]
  );

  const validationSummary = useMemo(() => {
    let errors = 0;
    let unmatched = 0;
    let warnings = 0;
    for (const r of rows) {
      for (const f of r.flags) {
        if (f.severity === 'ERROR') errors += 1;
        else if (f.code === 'UNMATCHED_ITEM') unmatched += 1;
        else if (f.severity === 'WARNING') warnings += 1;
      }
    }
    if (dateIssue) warnings += 1;
    return { errors, unmatched, warnings };
  }, [rows, dateIssue]);

  const applyParsedPages = useCallback(
    (
      newRows: MatchedNotebookRow[],
      parsedDate?: string,
      parsedDateIssue?: NotebookRowFlag,
      pageName?: string,
      append = false
    ) => {
      setRows((prev) => {
        const merged = append ? [...prev, ...newRows] : newRows;
        return merged.map((r) => ({ ...r, flags: recomputeRowFlags(r, merged) }));
      });
      if (parsedDate) {
        setInvoiceDate(parsedDate);
      }
      setDateIssue(parsedDateIssue || null);
      if (pageName) {
        setSourceNames((prev) => (append ? [...prev, pageName] : [pageName]));
      }
    },
    []
  );

  const handleParseText = useCallback(() => {
    setErrorBanner(null);
    if (!rawTextInput.trim()) {
      setErrorBanner('Paste or type notebook lines first.');
      return;
    }
    const page = parseNotebookPageText(rawTextInput, 'Transcribed Notebook');
    const matched = matchNotebookRows(page.rows, activeCatalog);
    applyParsedPages(
      matched,
      page.invoiceDate,
      page.pageFlags.find((f) => f.code === 'DATE_PARSE_ISSUE'),
      page.sourceName,
      false
    );
  }, [rawTextInput, activeCatalog, applyParsedPages]);

  const handlePhotoFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList);
      setErrorBanner(null);

      const previews: PhotoPreview[] = files.map((f) => {
        const url = URL.createObjectURL(f);
        photoUrlsRef.current.add(url);
        return {
          id: `${f.name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          url,
        };
      });
      setPhotos((prev) => [...prev, ...previews]);

      if (settings.engine === 'GEMINI' && !settings.geminiApiKey.trim()) {
        setErrorBanner(
          'Photo attached. Add your Google AI API key in Notebook Intake settings (tune icon) to auto-extract, or transcribe lines below.'
        );
        return;
      }
      if (settings.engine === 'PROXY' && !settings.proxyUrl.trim()) {
        setErrorBanner(
          'Photo attached. Configure the Sales Notebook Proxy URL (tune icon) to auto-extract, or transcribe lines below.'
        );
        return;
      }

      setBusyMessage(`Extracting ${files.length} notebook page${files.length > 1 ? 's' : ''}…`);
      try {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          setBusyMessage(`Reading ${f.name} (${i + 1}/${files.length})…`);
          const page = await extractNotebookPageFromPhoto(f, settings);
          const matched = matchNotebookRows(page.rows, activeCatalog);
          applyParsedPages(
            matched,
            page.invoiceDate,
            page.pageFlags.find((f) => f.code === 'DATE_PARSE_ISSUE'),
            page.sourceName,
            i > 0 || rows.length > 0
          );
        }
      } catch (err) {
        setErrorBanner((err as Error)?.message || 'Failed to extract notebook photo.');
      } finally {
        setBusyMessage(null);
        if (uploadInputRef.current) uploadInputRef.current.value = '';
        if (cameraInputRef.current) cameraInputRef.current.value = '';
      }
    },
    [activeCatalog, applyParsedPages, rows.length, settings]
  );

  const updateRow = useCallback(
    (rowId: string, updater: (r: MatchedNotebookRow) => MatchedNotebookRow) => {
      setRows((prev) => {
        const updated = prev.map((r) => (r.id === rowId ? updater(r) : r));
        return updated.map((r) => ({ ...r, flags: recomputeRowFlags(r, updated) }));
      });
    },
    []
  );

  const handlePickItemForRow = useCallback(
    (rowId: string, item: InventoryItem) => {
      updateRow(rowId, (r) => ({
        ...r,
        matchedItem: item,
        matchStatus: 'MATCHED',
        matchScore: 1,
        gstRate: item.gstRate,
        hsnSacCode: item.hsnSacCode || '',
        catalogUnit: item.unit,
        unit: item.unit,
      }));
      setPickingItemRowId(null);
      setItemSearch('');
    },
    [updateRow]
  );

  const handlePickParty = useCallback(
    (party: Party) => {
      const isWalkIn = party.id === SYSTEM_WALK_IN_PARTY_ID;
      setRows((prev) => {
        const updated = prev.map((r) => {
          if (pickingPartyRowId === 'ALL_WALK_IN') {
            if (!r.customerId || r.customerId === SYSTEM_WALK_IN_PARTY_ID) {
              return {
                ...r,
                customerId: isWalkIn ? undefined : party.id,
                customerName: isWalkIn ? undefined : party.name,
              };
            }
            return r;
          }
          if (r.id === pickingPartyRowId) {
            return {
              ...r,
              customerId: isWalkIn ? undefined : party.id,
              customerName: isWalkIn ? undefined : party.name,
            };
          }
          return r;
        });
        return updated.map((r) => ({ ...r, flags: recomputeRowFlags(r, updated) }));
      });
      setPickingPartyRowId(null);
    },
    [pickingPartyRowId]
  );

  const handleAddEmptyRow = useCallback(() => {
    setRows((prev) => {
      const newRow: MatchedNotebookRow = {
        id: `nb_row_${Date.now().toString(36)}`,
        lineNumber: prev.length + 1,
        rawText: 'Manual entry',
        quantity: 1,
        unit: 'PCS',
        itemText: '',
        rate: 0,
        lineTotal: 0,
        matchStatus: 'UNMATCHED',
        matchScore: 0,
        candidates: [],
        gstRate: 0,
        hsnSacCode: '',
        flags: [],
      };
      const next = [...prev, newRow];
      return next.map((r) => ({ ...r, flags: recomputeRowFlags(r, next) }));
    });
  }, []);

  const handleRemoveRow = useCallback((rowId: string) => {
    setRows((prev) => {
      const next = prev.filter((r) => r.id !== rowId);
      return next.map((r) => ({ ...r, flags: recomputeRowFlags(r, next) }));
    });
  }, []);

  const confirmGate = useMemo(() => canConfirmNotebookDrafts(rows), [rows]);

  const handleConfirmDrafts = useCallback(() => {
    if (!confirmGate.allowed) return;
    const drafts = buildDraftInvoicesFromGroups(groups, company, sourceNames);
    const next = saveConfirmedSalesDrafts(drafts);
    setSavedDrafts(next);
    showAppToast(
      `Saved ${drafts.length} draft invoice${drafts.length > 1 ? 's' : ''} (not posted to ledger).`
    );
    setActiveView('DRAFTS');
  }, [company, confirmGate.allowed, groups, sourceNames]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-on-surface/50 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Notebook Sales Intake"
    >
      <div className="bg-surface-container-lowest w-full max-w-4xl max-h-[92vh] rounded-2xl shadow-2xl border border-outline-variant/30 flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 py-3 border-b border-outline-variant/30 flex items-center gap-2 bg-surface-container-low/50 shrink-0">
          <div className="w-9 h-9 rounded-xl bg-secondary/15 text-secondary flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[20px]">photo_camera</span>
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-sm sm:text-base font-extrabold text-on-surface truncate">
              Notebook Sales Intake
            </h2>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
              Photo → Match Catalog → Review &amp; Group → Draft Invoices Only
            </p>
          </div>

          <div className="flex items-center gap-1 bg-surface-container rounded-lg p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setActiveView('INTAKE')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                activeView === 'INTAKE'
                  ? 'bg-secondary text-on-secondary shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Intake
            </button>
            <button
              type="button"
              onClick={() => setActiveView('DRAFTS')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                activeView === 'DRAFTS'
                  ? 'bg-secondary text-on-secondary shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Drafts ({savedDrafts.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsSettingsOpen((v) => !v)}
            className="h-8 w-8 rounded-full hover:bg-surface-container flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
            title="Sales Proxy Settings"
            aria-label="Sales Proxy Settings"
          >
            <span className="material-symbols-outlined text-[18px]">tune</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full hover:bg-surface-container flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
            title="Close"
            aria-label="Close"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </header>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-4 space-y-4">
          {/* Isolated Sales Extraction Settings */}
          {isSettingsOpen && (
            <section className="p-3 rounded-xl border border-outline-variant/40 bg-surface-container-low/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-on-surface">
                  Notebook Vision Engine (Device-Local)
                </span>
                <div className="flex items-center gap-1 bg-surface-container rounded-lg p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() =>
                      setSettings(saveSalesIntakeSettings({ engine: 'GEMINI' }))
                    }
                    className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                      settings.engine === 'GEMINI'
                        ? 'bg-secondary text-on-secondary shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Google Gemini (direct)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings(saveSalesIntakeSettings({ engine: 'PROXY' }))
                    }
                    className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                      settings.engine === 'PROXY'
                        ? 'bg-secondary text-on-secondary shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Custom proxy
                  </button>
                </div>
              </div>

              {settings.engine === 'GEMINI' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Google AI API Key
                    <div className="mt-1 flex items-center gap-1.5">
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={settings.geminiApiKey}
                        onChange={(e) =>
                          setSettings(
                            saveSalesIntakeSettings({ geminiApiKey: e.target.value })
                          )
                        }
                        placeholder="AIza… / AQ.… Google AI key"
                        className="flex-1 min-w-0 h-9 px-2.5 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
                      />
                      {settings.geminiApiKey && (
                        <button
                          type="button"
                          onClick={() =>
                            setSettings(saveSalesIntakeSettings({ geminiApiKey: '' }))
                          }
                          className="h-9 px-2.5 rounded-lg border border-outline-variant/40 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-surface-container cursor-pointer shrink-0"
                        >
                          Clear key
                        </button>
                      )}
                    </div>
                    <span className="block mt-1 text-[10px] font-normal text-slate-500">
                      Use a dedicated key restricted to the Generative Language API, with quotas. Stored only on this device; not synced or committed. Anyone with device access can read it.
                    </span>
                  </label>
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Gemini Model
                    <input
                      type="text"
                      value={settings.geminiModel}
                      onChange={(e) =>
                        setSettings(
                          saveSalesIntakeSettings({ geminiModel: e.target.value })
                        )
                      }
                      placeholder={GEMINI_DEFAULT_MODEL}
                      className="mt-1 w-full h-9 px-2.5 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
                    />
                    <span className="block mt-1 text-[10px] font-normal text-slate-500">
                      Use a vision-capable Gemini model available to your key.
                    </span>
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Proxy URL
                    <input
                      type="url"
                      value={settings.proxyUrl}
                      onChange={(e) =>
                        setSettings(saveSalesIntakeSettings({ proxyUrl: e.target.value }))
                      }
                      placeholder="https://sales-intake.yourdomain.com"
                      className="mt-1 w-full h-9 px-2.5 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
                    />
                  </label>
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Access Token
                    <input
                      type="password"
                      value={settings.token}
                      onChange={(e) =>
                        setSettings(saveSalesIntakeSettings({ token: e.target.value }))
                      }
                      placeholder="Bearer token"
                      className="mt-1 w-full h-9 px-2.5 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
                    />
                  </label>
                </div>
              )}
            </section>
          )}

          {activeView === 'DRAFTS' ? (
            <section className="space-y-3">
              {savedDrafts.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-dashed border-outline-variant/50 text-slate-500 text-xs">
                  No confirmed notebook drafts yet. Capture or parse a notebook page in the Intake tab.
                </div>
              ) : (
                savedDrafts.map((d) => (
                  <div
                    key={d.id}
                    className="p-3 rounded-xl border border-outline-variant/30 bg-surface-container-low/40 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-on-surface">
                          {d.partyName}
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                          DRAFT ONLY
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                        Date: {d.invoiceDate} • {d.rowCount} item{d.rowCount > 1 ? 's' : ''} •{' '}
                        <strong className="text-on-surface">{formatINR(d.totalAmount)}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          loadSalesDraftIntoInvoiceEditor(d);
                          onOpenDraftInEditor?.(d);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-secondary text-on-secondary text-xs font-bold cursor-pointer hover:bg-secondary/90"
                      >
                        Open in Invoice Editor
                      </button>
                      <button
                        type="button"
                        onClick={() => setSavedDrafts(removeConfirmedSalesDraft(d.id))}
                        className="px-2.5 py-1.5 rounded-lg border border-outline-variant/40 text-xs font-semibold text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          ) : (
            <>
              {/* Capture / Upload / Transcribe */}
              <section className="p-3 rounded-xl border border-outline-variant/30 bg-surface-container-low/30 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => handlePhotoFiles(e.target.files)}
                  />
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => handlePhotoFiles(e.target.files)}
                  />
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="h-9 px-3 rounded-xl bg-secondary text-on-secondary text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95"
                  >
                    <span className="material-symbols-outlined text-[16px]">photo_camera</span>
                    <span>Take Photo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="h-9 px-3 rounded-xl bg-surface-container text-on-surface text-xs font-bold border border-outline-variant/40 flex items-center gap-1.5 cursor-pointer active:scale-95"
                  >
                    <span className="material-symbols-outlined text-[16px]">upload_file</span>
                    <span>Upload Photos</span>
                  </button>
                  {busyMessage && (
                    <span className="text-xs font-semibold text-secondary animate-pulse">
                      {busyMessage}
                    </span>
                  )}
                </div>

                {photos.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {photos.map((p) => (
                      <div
                        key={p.id}
                        className="relative shrink-0 w-20 h-20 rounded-lg overflow-hidden border border-outline-variant/40"
                      >
                        <img
                          src={p.url}
                          alt={p.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Transcribed / Pasted Notebook Lines (offline fallback or manual edit)
                  </label>
                  <textarea
                    rows={4}
                    value={rawTextInput}
                    onChange={(e) => setRawTextInput(e.target.value)}
                    placeholder={`5/11/26\n1pc - Thinner 1L — 80\n1/2 - Sand paper — 25\n5kg - Putty — 100`}
                    className="w-full p-2.5 rounded-xl border border-outline-variant/40 bg-surface text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-secondary/50"
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleParseText}
                      className="h-8 px-3 rounded-lg bg-secondary/15 text-secondary text-xs font-bold hover:bg-secondary/25 cursor-pointer"
                    >
                      Parse &amp; Match Lines
                    </button>
                    <button
                      type="button"
                      onClick={handleAddEmptyRow}
                      className="h-8 px-3 rounded-lg border border-outline-variant/40 text-xs font-semibold text-on-surface hover:bg-surface-container cursor-pointer"
                    >
                      + Add Row
                    </button>
                  </div>
                </div>

                {errorBanner && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
                    {errorBanner}
                  </div>
                )}
              </section>

              {/* Review Rows */}
              {rows.length > 0 && (
                <section className="space-y-3">
                  {/* Date & Summary Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-surface-container-low border border-outline-variant/30">
                    <div className="flex items-center gap-2">
                      <label className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                        <span>Invoice Date:</span>
                        <input
                          type="date"
                          value={invoiceDate}
                          onChange={(e) => {
                            setInvoiceDate(e.target.value);
                            setDateIssue(null);
                          }}
                          className="h-8 px-2 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs font-semibold"
                        />
                      </label>
                      {dateIssue && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                          {dateIssue.message}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] font-bold">
                      {validationSummary.errors > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                          {validationSummary.errors} error{validationSummary.errors > 1 ? 's' : ''}
                        </span>
                      )}
                      {validationSummary.unmatched > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                          {validationSummary.unmatched} unmatched
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPickingPartyRowId('ALL_WALK_IN')}
                        className="px-2.5 py-1 rounded-lg bg-surface border border-outline-variant/40 text-on-surface hover:bg-surface-container cursor-pointer"
                      >
                        Assign Walk-in Rows to Party
                      </button>
                    </div>
                  </div>

                  {/* Row Cards */}
                  <div className="space-y-2">
                    {rows.map((row) => (
                      <div
                        key={row.id}
                        className="p-3 rounded-xl border border-outline-variant/30 bg-surface-container-lowest space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-surface-container text-slate-600">
                                #{row.lineNumber}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                  row.matchStatus === 'MATCHED'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : row.matchStatus === 'AMBIGUOUS'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {row.matchStatus === 'MATCHED'
                                  ? `Matched: ${row.matchedItem?.name}`
                                  : row.matchStatus === 'AMBIGUOUS'
                                  ? 'Ambiguous — Verify'
                                  : 'Unmatched'}
                              </span>
                              {row.matchedItem && (
                                <span className="text-[10px] text-slate-500 font-medium">
                                  HSN {row.hsnSacCode || '—'} • GST {row.gstRate}% • {row.unit}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">
                              Raw: <span className="font-mono">{row.rawText}</span>
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setItemSearch(row.itemText);
                                setPickingItemRowId(row.id);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-secondary/10 text-secondary text-[11px] font-bold hover:bg-secondary/20 cursor-pointer"
                            >
                              {row.matchedItem ? 'Change Item' : 'Pick Item'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPickingPartyRowId(row.id)}
                              className="px-2.5 py-1 rounded-lg bg-surface-container text-on-surface text-[11px] font-semibold border border-outline-variant/30 cursor-pointer"
                              title="Assign customer for grouping"
                            >
                              {row.customerName || SYSTEM_WALK_IN_PARTY_NAME}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                              aria-label="Remove row"
                            >
                              <span className="material-symbols-outlined text-[16px]">delete</span>
                            </button>
                          </div>
                        </div>

                        {/* Editable Fields */}
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                          <label className="text-[10px] font-semibold text-slate-500">
                            Qty ({row.unit})
                            <input
                              type="number"
                              step="any"
                              value={row.quantity || ''}
                              onChange={(e) => {
                                const q = parseFloat(e.target.value) || 0;
                                updateRow(row.id, (r) => ({
                                  ...r,
                                  quantity: q,
                                  lineTotal: round2(q * r.rate),
                                }));
                              }}
                              className="mt-0.5 w-full h-8 px-2 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs font-bold"
                            />
                          </label>
                          <label className="text-[10px] font-semibold text-slate-500">
                            Rate (₹)
                            <input
                              type="number"
                              step="any"
                              value={row.rate || ''}
                              onChange={(e) => {
                                const rate = parseFloat(e.target.value) || 0;
                                updateRow(row.id, (r) => ({
                                  ...r,
                                  rate,
                                  lineTotal: round2(r.quantity * rate),
                                }));
                              }}
                              className="mt-0.5 w-full h-8 px-2 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs font-bold"
                            />
                          </label>
                          <div className="text-[10px] font-semibold text-slate-500">
                            Line Total
                            <div className="mt-0.5 h-8 px-2 rounded-lg bg-surface-container-low flex items-center text-xs font-extrabold text-on-surface tabular-nums">
                              {formatINR(row.lineTotal)}
                            </div>
                          </div>
                          <label className="col-span-2 text-[10px] font-semibold text-slate-500">
                            Notes
                            <input
                              type="text"
                              value={row.notes || ''}
                              onChange={(e) =>
                                updateRow(row.id, (r) => ({ ...r, notes: e.target.value }))
                              }
                              placeholder="Optional row note..."
                              className="mt-0.5 w-full h-8 px-2 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
                            />
                          </label>
                        </div>

                        {/* Flags */}
                        {row.flags.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {row.flags.map((flag, fIdx) => (
                              <span
                                key={`${flag.code}_${fIdx}`}
                                className={`text-[10px] px-2 py-0.5 rounded-md font-semibold ${
                                  flag.severity === 'ERROR'
                                    ? 'bg-rose-100 text-rose-800'
                                    : flag.severity === 'WARNING'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-surface-container text-slate-600'
                                }`}
                              >
                                {flag.message}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Grouping Summary */}
                  <div className="p-3 rounded-xl border border-secondary/30 bg-secondary/5 space-y-2">
                    <div className="text-xs font-extrabold text-on-surface">
                      Draft Invoice Groups ({groups.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {groups.map((g) => (
                        <div
                          key={g.groupKey}
                          className="p-2.5 rounded-lg bg-surface-container-lowest border border-outline-variant/30 flex items-center justify-between text-xs"
                        >
                          <div>
                            <div className="font-bold text-on-surface">{g.partyName}</div>
                            <div className="text-[11px] text-slate-500">
                              {g.rows.length} row{g.rows.length > 1 ? 's' : ''} • {g.invoiceDate}
                            </div>
                          </div>
                          <div className="font-extrabold text-secondary tabular-nums">
                            {formatINR(g.subtotal)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {activeView === 'INTAKE' && (
          <footer className="px-4 py-3 border-t border-outline-variant/30 bg-surface-container-low/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] text-slate-600 dark:text-slate-400">
              {!confirmGate.allowed && rows.length > 0 ? (
                <span className="font-semibold text-amber-700 dark:text-amber-400">
                  {confirmGate.reason}
                </span>
              ) : (
                <>
                  Creates <strong>drafts only</strong> — no stock, ledger, or PouchDB writes.
                </>
              )}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-3.5 rounded-xl border border-outline-variant/40 text-xs font-bold text-on-surface cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!confirmGate.allowed}
                onClick={handleConfirmDrafts}
                className="h-9 px-4 rounded-xl bg-secondary text-on-secondary text-xs font-bold shadow-sm disabled:opacity-40 cursor-pointer"
              >
                Confirm &amp; Create {groups.length || ''} Draft{groups.length === 1 ? '' : 's'}
              </button>
            </div>
          </footer>
        )}
      </div>

      {/* Inline Searchable Item Picker */}
      {pickingItemRowId && (
        <div className="fixed inset-0 z-[60] bg-on-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface-container-lowest w-full max-w-md max-h-[80vh] rounded-2xl shadow-2xl border border-outline-variant/30 flex flex-col overflow-hidden">
            <div className="p-3 border-b border-outline-variant/30 flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search catalog items (any word order)..."
                className="flex-1 h-9 px-3 rounded-lg border border-outline-variant/40 bg-surface text-on-surface text-xs"
              />
              <button
                type="button"
                onClick={() => setPickingItemRowId(null)}
                className="h-8 px-2.5 rounded-lg text-xs font-bold text-slate-600 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredCatalog.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No matching catalog items found.
                </div>
              ) : (
                filteredCatalog.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handlePickItemForRow(pickingItemRowId, item)}
                    className="w-full text-left p-2.5 rounded-xl hover:bg-surface-container flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-on-surface truncate">
                        {item.name}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        HSN {item.hsnSacCode || '—'} • GST {item.gstRate}% • {item.unit}
                      </div>
                    </div>
                    <div className="text-xs font-bold text-secondary shrink-0">
                      {formatINR(item.salePrice)}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Party Picker */}
      {pickingPartyRowId && (
        <SelectPartyModal
          isOpen={true}
          mode="general"
          parties={parties}
          company={company}
          onSelectParty={handlePickParty}
          onClose={() => setPickingPartyRowId(null)}
        />
      )}
    </div>
  );
};
