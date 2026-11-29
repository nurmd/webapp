import React, { useEffect, useRef, useState } from 'react';
import { formatINR } from '../../core/utils/formatters.ts';
import { SavedDocument } from '../../services/saveConfirmation.ts';

const AUTO_DISMISS_MS = 1600;

export const SaveConfirmationOverlay: React.FC = () => {
  const [savedDoc, setSavedDoc] = useState<SavedDocument | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleSaved = (event: Event) => {
      const detail = (event as CustomEvent<SavedDocument>).detail;
      if (!detail?.kind) return;

      setSavedDoc(detail);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setSavedDoc(null);
        timerRef.current = null;
      }, AUTO_DISMISS_MS);
    };

    window.addEventListener('app_document_saved', handleSaved);
    return () => {
      window.removeEventListener('app_document_saved', handleSaved);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  if (!savedDoc) return null;

  const hasSecondary = Boolean(savedDoc.number) || typeof savedDoc.amount === 'number';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="save-confirmation-overlay"
      className="fixed top-16 pt-safe inset-x-0 z-[60] pointer-events-none flex justify-center px-4"
    >
      <div className="animate-save-confirm bg-neutral-900/95 backdrop-blur-md text-white border border-white/10 shadow-2xl rounded-full px-4 py-2.5 min-h-[44px] flex items-center gap-2 max-w-[92vw]">
        <span
          className="material-symbols-outlined text-[20px] text-emerald-400 shrink-0"
          aria-hidden="true"
        >
          check_circle
        </span>
        <span className="text-xs font-bold tracking-tight truncate">
          {savedDoc.kind} saved
        </span>
        {hasSecondary && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-white/75 font-tabular-data shrink-0">
            <span className="text-white/35" aria-hidden="true">·</span>
            {savedDoc.number && <span>#{savedDoc.number}</span>}
            {savedDoc.number && typeof savedDoc.amount === 'number' && (
              <span className="text-white/35" aria-hidden="true">·</span>
            )}
            {typeof savedDoc.amount === 'number' && <span>{formatINR(savedDoc.amount)}</span>}
          </span>
        )}
      </div>
    </div>
  );
};
