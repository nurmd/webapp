import React, { useState, useEffect, useMemo } from 'react';
import {
  buildCollectionReminderMessage,
  CollectionsEntry,
  summarizeCollectionsQueue,
} from '../../core/accounting/collectionsQueue.ts';
import {
  clearSnooze,
  CollectionFollowupMap,
  getFollowup,
  isSnoozed,
  loadCollectionFollowups,
  saveCollectionFollowups,
  setFollowupNote,
  snoozeParty,
} from '../../core/utils/collectionFollowups.ts';
import { AgingBucket } from '../../core/accounting/aging.ts';
import { buildWhatsAppSendUrl } from '../../core/utils/whatsappIntent.ts';
import { formatINR } from '../../core/utils/formatters.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';

export interface CollectionsModalProps {
  isOpen: boolean;
  entries: CollectionsEntry[];
  companyName?: string;
  onClose: () => void;
}

const BUCKETS: AgingBucket[] = ['0-30', '31-60', '61-90', '90+'];

export const CollectionsModal: React.FC<CollectionsModalProps> = ({
  isOpen,
  entries,
  companyName,
  onClose,
}) => {
  const [followups, setFollowups] = useState<CollectionFollowupMap>({});
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [expandedPartyId, setExpandedPartyId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  useBackNavigation(
    () => {
      onClose();
      return true;
    },
    isOpen,
    25
  );

  useEffect(() => {
    if (!isOpen) return;
    setFollowups(loadCollectionFollowups());
    setShowSnoozed(false);
    setExpandedPartyId(null);
    setNoteDraft('');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const summary = useMemo(() => summarizeCollectionsQueue(entries), [entries]);

  const { visibleEntries, snoozedCount } = useMemo(() => {
    const now = new Date();
    let snoozed = 0;
    const visible: CollectionsEntry[] = [];
    for (const entry of entries) {
      const partySnoozed = isSnoozed(followups, entry.partyId, now);
      if (partySnoozed) snoozed += 1;
      if (!partySnoozed || showSnoozed) visible.push(entry);
    }
    return { visibleEntries: visible, snoozedCount: snoozed };
  }, [entries, followups, showSnoozed]);

  if (!isOpen) return null;

  const updateFollowups = (next: CollectionFollowupMap) => {
    setFollowups(next);
    saveCollectionFollowups(next);
  };

  const handleWhatsApp = (entry: CollectionsEntry) => {
    const text = buildCollectionReminderMessage(entry, companyName);
    const { url } = buildWhatsAppSendUrl({ phone: entry.phone, text });
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleToggleSnooze = (partyId: string) => {
    const currentlySnoozed = isSnoozed(followups, partyId);
    const next = currentlySnoozed
      ? clearSnooze(followups, partyId)
      : snoozeParty(followups, partyId, 7);
    updateFollowups(next);
  };

  const handleToggleNote = (partyId: string) => {
    if (expandedPartyId === partyId) {
      setExpandedPartyId(null);
      setNoteDraft('');
      return;
    }
    setExpandedPartyId(partyId);
    setNoteDraft(getFollowup(followups, partyId)?.note || '');
  };

  const handleSaveNote = (partyId: string) => {
    const next = setFollowupNote(followups, partyId, noteDraft);
    updateFollowups(next);
    setExpandedPartyId(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-on-surface/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Overdue Collections Queue"
        className="bg-surface-container-lowest rounded-2xl p-5 w-full max-w-2xl max-h-[85vh] shadow-xl border border-outline-variant/30 flex flex-col gap-3.5"
      >
        <div className="flex items-start justify-between gap-3 pb-2 border-b border-outline-variant/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-secondary/15 text-secondary flex items-center justify-center flex-shrink-0">
              <span className="material-symbols-outlined text-[18px]">payments</span>
            </div>
            <div className="min-w-0">
              <h3 className="font-headline-sm text-sm sm:text-base font-bold text-on-surface">
                Collections Queue
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                {summary.partyCount} part{summary.partyCount === 1 ? 'y' : 'ies'} · Total due{' '}
                <strong className="text-on-surface">{formatINR(summary.totalDue)}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center text-outline hover:text-on-surface cursor-pointer flex-shrink-0"
            title="Close"
            aria-label="Close collections queue"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* Aging Bucket Chips & Snooze Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {BUCKETS.map((bucket) => (
              <span
                key={bucket}
                className="px-2 py-1 rounded-full bg-surface-container-low border border-outline-variant/25 font-bold text-on-surface-variant"
              >
                {bucket}: {formatINR(summary.buckets[bucket])}
              </span>
            ))}
          </div>
          {snoozedCount > 0 && (
            <button
              type="button"
              data-testid="toggle-snoozed-btn"
              onClick={() => setShowSnoozed((prev) => !prev)}
              className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-surface-container text-on-surface hover:bg-surface-container-high cursor-pointer"
            >
              {showSnoozed ? `Hide snoozed (${snoozedCount})` : `Show snoozed (${snoozedCount})`}
            </button>
          )}
        </div>

        <div className="overflow-y-auto flex-1 flex flex-col gap-2.5 pr-0.5">
          {visibleEntries.length === 0 ? (
            <div className="py-10 text-center text-slate-600 dark:text-slate-300">
              <span className="material-symbols-outlined text-[32px] text-emerald-500 mb-1.5 block">
                task_alt
              </span>
              <p className="text-sm font-semibold text-on-surface">
                {snoozedCount > 0 ? 'All pending parties are snoozed' : 'No pending collections'}
              </p>
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const followup = getFollowup(followups, entry.partyId);
              const partySnoozed = isSnoozed(followups, entry.partyId);
              const isExpanded = expandedPartyId === entry.partyId;

              return (
                <div
                  key={entry.partyId}
                  data-testid={`collections-row-${entry.partyId}`}
                  className="p-3 rounded-xl border border-outline-variant/30 bg-surface-container-low/40 flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs sm:text-sm font-bold text-on-surface truncate">
                          {entry.partyName}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                            entry.bucket === '90+' || entry.bucket === '61-90'
                              ? 'bg-error/15 text-error'
                              : entry.bucket === '31-60'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-secondary/10 text-secondary'
                          }`}
                        >
                          {entry.bucket}d
                        </span>
                        {partySnoozed && (
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-surface-container text-outline">
                            Snoozed
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {entry.billCount} bill{entry.billCount > 1 ? 's' : ''} ·{' '}
                        {entry.oldestOverdueDays > 0
                          ? `${entry.oldestOverdueDays}d overdue`
                          : 'Current'}
                        {entry.phone ? ` · ${entry.phone}` : ''}
                      </p>
                      {followup?.note && !isExpanded && (
                        <p className="text-[11px] text-on-surface-variant italic mt-1 truncate">
                          Note: {followup.note}
                        </p>
                      )}
                    </div>
                    <span className="text-xs sm:text-sm font-extrabold text-secondary font-mono flex-shrink-0">
                      {formatINR(entry.totalDue)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-outline-variant/15">
                    <button
                      type="button"
                      onClick={() => handleWhatsApp(entry)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer active:scale-95"
                    >
                      <span className="material-symbols-outlined text-[14px]">chat</span>
                      <span>WhatsApp</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleSnooze(entry.partyId)}
                      className="px-2.5 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-high text-on-surface text-[11px] font-bold cursor-pointer active:scale-95"
                    >
                      {partySnoozed ? 'Unsnooze' : 'Snooze 7d'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleNote(entry.partyId)}
                      className="px-2.5 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-high text-on-surface text-[11px] font-bold cursor-pointer active:scale-95"
                    >
                      {isExpanded ? 'Hide note' : followup?.note ? 'Edit note' : 'Add note'}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        placeholder="Follow-up note (e.g. Promised Friday)"
                        aria-label={`Follow-up note for ${entry.partyName}`}
                        className="flex-1 px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container-lowest text-xs text-on-surface outline-none focus:border-secondary"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveNote(entry.partyId)}
                        className="px-3 py-1.5 rounded-lg bg-secondary text-on-secondary text-[11px] font-bold cursor-pointer active:scale-95"
                      >
                        Save
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="pt-2 border-t border-outline-variant/20 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface text-xs font-bold cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
