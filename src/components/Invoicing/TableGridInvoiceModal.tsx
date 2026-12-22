import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { CompanyProfile } from '../../models/company.ts';
import { Party } from '../../models/party.ts';
import { InventoryItem } from '../../models/item.ts';
import { Invoice, InvoiceItemEntry, InvoiceType, PaymentMode, PaymentStatus, PaymentSplit } from '../../models/invoice.ts';
import { normalizeInvoiceLineItem, RawLineItem, derivePaymentStatus } from '../../core/invoicing/lineItemEngine.ts';
import { generateInvoiceLineId } from '../../core/invoicing/invoiceProfitSnapshot.ts';
import { addDaysToISODate, todayLocalISODate } from '../../core/utils/localDate.ts';
import { SYSTEM_WALK_IN_PARTY_ID, SYSTEM_WALK_IN_PARTY_NAME } from '../../core/utils/systemParties.ts';
import { evaluateCreditLimit, formatCreditLimitMessage } from '../../core/parties/creditLimit.ts';
import { exclusiveFromInclusive, inclusiveFromExclusive } from '../../core/gst/pricing.ts';
import {
  parseSplitsFromInvoice,
  formatSplitNotes,
  stripGeneratedSplitNote,
} from '../../core/accounting/paymentSplitUtils.ts';
import { calculateInvoice } from '../../core/gst/calculator.ts';
import { validateSingleInvoice } from '../../core/gst/gstrValidator.ts';
import { amountInWords } from '../../core/utils/currencyWords.ts';
import { roundQuantity } from '../../core/utils/formatters.ts';
import { getPartyTotalBalanceDue } from '../../core/utils/upiAndShare.ts';
import { SelectPartyModal } from '../Parties/SelectPartyModal.tsx';
import { AddEditPartyModal } from '../Parties/AddEditPartyModal.tsx';
import { CameraBarcodeScannerModal } from '../Scanner/CameraBarcodeScannerModal.tsx';
import { WhatsAppShareModal } from '../Common/WhatsAppShareModal.tsx';

const ThermalPrintModal = React.lazy(() =>
  import('../Printing/ThermalPrintModal.tsx').then((m) => ({ default: m.ThermalPrintModal }))
);
import { audioService } from '../../services/barcodeService.ts';
import { InvoiceItemModal, InvoiceItemData } from './InvoiceItemModal.tsx';
import { findDuplicateParty } from '../../core/utils/entityUniqueness.ts';
import { db } from '../../services/db.ts';
import { useInvoices, useParties } from '../../core/store/useDataStore.ts';
import {
  generateNextInvoiceNumber,
  generateNextDocumentNumber,
  findConflictingInvoice,
} from '../../core/utils/invoiceNumber.ts';
import { useBackNavigation } from '../../core/utils/backNavigation.ts';
import { InvoiceHeaderMeta } from './components/InvoiceHeaderMeta.tsx';
import { InvoiceLineItemsGrid, GridRow } from './components/InvoiceLineItemsGrid.tsx';
import { DocumentTotalsSummary } from '../Common/Billing/DocumentTotalsSummary.tsx';
import { PaymentSettlementDock } from '../Common/Billing/PaymentSettlementDock.tsx';
import { InvoicePaymentModal } from './components/InvoicePaymentModal.tsx';
import { InvoiceActionDock } from './components/InvoiceActionDock.tsx';
import { InvoiceNumberDateModal } from './components/InvoiceNumberDateModal.tsx';
import { DueDatePresetModal } from '../Common/Billing/DueDatePresetModal.tsx';
import { BillDiscountModal } from '../Common/Billing/BillDiscountModal.tsx';
import { draftService, InvoiceDraft } from '../../services/draftService.ts';
import { getDefaultPaymentMode, SALES_PAYMENT_MODES } from '../../services/paymentSettingsService.ts';
import { showAppToast } from '../../services/toast.ts';
import { notifyDocumentSaved } from '../../services/saveConfirmation.ts';

export type { GridRow };

export const SPECIAL_INVOICE_TYPES: ReadonlyArray<InvoiceType> = [
  'SALES_ORDER',
  'ESTIMATE',
  'DELIVERY_CHALLAN',
  'CREDIT_NOTE',
  'DEBIT_NOTE',
];

export function isSpecialInvoiceType(invoiceType: InvoiceType): boolean {
  return SPECIAL_INVOICE_TYPES.includes(invoiceType);
}

interface TableGridInvoiceModalProps {
  company: CompanyProfile;
  parties: Party[];
  itemsCatalog: InventoryItem[];
  initialInvoice?: Invoice | null;
  initialParty?: Party | null;
  existingInvoices?: Invoice[];
  defaultInvoiceType?: InvoiceType;
  onClose: () => void;
  onSave: (invoice: Invoice, options?: { openPrint?: boolean; paymentChanged?: boolean; openPreview?: boolean }) => void;
  onAddNewParty?: () => void;
  onPartyCreated?: (party: Party) => void;
}

export function hasInvoicePaymentChanged(prev: Invoice, next: Invoice): boolean {
  if (Number((prev.paidAmount || 0).toFixed(2)) !== Number((next.paidAmount || 0).toFixed(2))) {
    return true;
  }
  if ((prev.paymentMode || '') !== (next.paymentMode || '')) {
    return true;
  }
  if (prev.date !== next.date) {
    return true;
  }

  const normalizeSplits = (splits?: PaymentSplit[]) =>
    (splits || []).map((s) => ({
      mode: s.mode || '',
      amount: Number((Number(s.amount) || 0).toFixed(2)),
      accountId: s.accountId || '',
      accountName: s.accountName || '',
    }));

  const prevSplitsSource =
    prev.paymentSplits && prev.paymentSplits.length > 0
      ? prev.paymentSplits
      : parseSplitsFromInvoice(prev, prev.grandTotal);
  const prevSplits = normalizeSplits(prevSplitsSource);
  const nextSplits = normalizeSplits(next.paymentSplits);

  if (prevSplits.length !== nextSplits.length) {
    return true;
  }
  return prevSplits.some((p, idx) => {
    const n = nextSplits[idx];
    return (
      p.mode !== n.mode ||
      p.amount !== n.amount ||
      p.accountId !== n.accountId ||
      p.accountName !== n.accountName
    );
  });
}

export const TableGridInvoiceModal: React.FC<TableGridInvoiceModalProps> = ({
  company,
  parties,
  itemsCatalog,
  initialInvoice,
  initialParty,
  existingInvoices,
  defaultInvoiceType,
  onClose,
  onSave,
  onAddNewParty,
  onPartyCreated,
}) => {
  const storeInvoices = useInvoices();
  const storeParties = useParties();

  // Draft state for new invoice restoration
  const initialDraft = useMemo(
    () => (!initialInvoice ? draftService.getInvoiceDraft(defaultInvoiceType) : null),
    [initialInvoice, defaultInvoiceType]
  );
  const [hasRestoredDraft, setHasRestoredDraft] = useState<boolean>(() => Boolean(initialDraft));

  // Parties synchronized with direct additions
  const [localParties, setLocalParties] = useState<Party[]>(parties);
  useEffect(() => {
    setLocalParties(parties);
    if (selectedParty?.id) {
      const fresh = parties.find((p) => p.id === selectedParty.id) || db.getParties().find((p) => p.id === selectedParty.id);
      if (fresh) {
        setSelectedParty(fresh);
      }
    }
  }, [parties]);

  const [isAddPartyModalOpen, setIsAddPartyModalOpen] = useState(false);

  // Items catalog synchronized with direct additions
  const [catalog, setCatalog] = useState<InventoryItem[]>(itemsCatalog);
  useEffect(() => {
    setCatalog(itemsCatalog);
  }, [itemsCatalog]);

  const handleItemCreated = (newItem: InventoryItem) => {
    setCatalog((prev) => [newItem, ...prev.filter((i) => i.id !== newItem.id)]);
  };

  const handlePartyCreated = (newParty: Party) => {
    const existing = findDuplicateParty(newParty.name, db.getParties());
    const partyToUse = existing || newParty;
    if (!existing) {
      db.saveParty(newParty);
      notifyDocumentSaved({ kind: 'Party' });
      setLocalParties((prev) => [newParty, ...prev.filter((p) => p.id !== newParty.id)]);
    }
    setSelectedParty(partyToUse);
    setPosStateCode(partyToUse.stateCode);
    if (!shippingAddress && partyToUse.shippingAddress) {
      setShippingAddress(partyToUse.shippingAddress);
    }
    if (!shippingPincode && partyToUse.pincode) {
      setShippingPincode(partyToUse.pincode);
    }
    setIsAddPartyModalOpen(false);
    setIsPartyModalOpen(false);
    onPartyCreated?.(partyToUse);
  };

  // All invoices in database for uniqueness verification
  const allInvoices = useMemo(() => {
    return existingInvoices && existingInvoices.length > 0 ? existingInvoices : storeInvoices;
  }, [existingInvoices, storeInvoices]);

  // Party selection
  const [selectedParty, setSelectedParty] = useState<Party | null>(() => {
    if (initialInvoice) {
      const dbParties = storeParties;
      const allKnownParties = [...parties, ...dbParties.filter((dp) => !parties.some((p) => p.id === dp.id))];
      const found = allKnownParties.find(
        (p) =>
          (initialInvoice.partyId && p.id === initialInvoice.partyId) ||
          (p.name && initialInvoice.partyName && p.name.trim().toLowerCase() === initialInvoice.partyName.trim().toLowerCase())
      );
      if (found) return found;
      return {
        id: initialInvoice.partyId || 'CUSTOM_PARTY',
        name: initialInvoice.partyName,
        gstin: initialInvoice.partyGstin,
        phone: '',
        email: '',
        billingAddress: initialInvoice.partyAddress,
        stateCode: initialInvoice.partyStateCode,
        type: 'CUSTOMER',
        currentBalance: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    if (initialParty) {
      const dbParty = initialParty.id ? storeParties.find((p) => p.id === initialParty.id) : null;
      return dbParty || initialParty;
    }
    if (initialDraft?.selectedParty) {
      return initialDraft.selectedParty;
    }
    return null;
  });

  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);

  // Invoice numbers & dates (Sequential & Guaranteed Unique)
  const [invoiceNumber, setInvoiceNumber] = useState<string>(() => {
    if (initialInvoice?.invoiceNumber) return initialInvoice.invoiceNumber;
    const invs = existingInvoices && existingInvoices.length > 0 ? existingInvoices : storeInvoices;
    if (initialDraft?.invoiceNumber && !findConflictingInvoice(initialDraft.invoiceNumber, undefined, invs)) {
      return initialDraft.invoiceNumber;
    }
    const docSeries: any =
      defaultInvoiceType === 'ESTIMATE'
        ? 'ESTIMATE'
        : defaultInvoiceType === 'SALES_ORDER'
        ? 'SALES_ORDER'
        : defaultInvoiceType === 'DELIVERY_CHALLAN'
        ? 'DELIVERY_CHALLAN'
        : defaultInvoiceType === 'CREDIT_NOTE'
        ? 'CREDIT_NOTE'
        : defaultInvoiceType === 'DEBIT_NOTE'
        ? 'DEBIT_NOTE'
        : 'SALES_INVOICE';
    return generateNextDocumentNumber(docSeries, company, invs);
  });
  const [isInvoiceNumberModalOpen, setIsInvoiceNumberModalOpen] = useState(false);
  const [invoiceConflictError, setInvoiceConflictError] = useState<string | null>(null);

  // Real-time conflict checks against all invoices
  const currentConflict = useMemo(() => {
    return findConflictingInvoice(invoiceNumber, initialInvoice?.id, allInvoices);
  }, [invoiceNumber, initialInvoice, allInvoices]);

  const [invoiceDate, setInvoiceDate] = useState<string>(
    initialInvoice ? initialInvoice.date : (initialDraft?.invoiceDate || todayLocalISODate())
  );
  const isDefaultDC = (initialInvoice?.invoiceType || initialDraft?.manualInvoiceType || defaultInvoiceType) === 'DELIVERY_CHALLAN';
  const [dueDate, setDueDate] = useState<string>(
    initialInvoice?.dueDate ||
      initialDraft?.dueDate ||
      (() => {
        const todayStr = todayLocalISODate();
        if (isDefaultDC) {
          return todayStr;
        }
        const offset = typeof db.getDefaultDueDays === 'function' ? db.getDefaultDueDays() : 15;
        return addDaysToISODate(todayStr, offset);
      })()
  );
  const [isDueDateModalOpen, setIsDueDateModalOpen] = useState(false);

  // Place of supply
  const isGstActive = company.isGstEnabled !== false;
  const [posStateCode, setPosStateCode] = useState<string>(
    initialInvoice?.placeOfSupplyStateCode || initialDraft?.posStateCode || selectedParty?.stateCode || company.stateCode
  );

  // Invoice Type manual override state (null defaults to auto-detected)
  const [manualInvoiceType, setManualInvoiceType] = useState<InvoiceType | null>(
    () => initialInvoice?.invoiceType || initialDraft?.manualInvoiceType || defaultInvoiceType || null
  );

  // Reverse Charge Mechanism (RCM) state
  const [isRcm, setIsRcm] = useState<boolean>(
    () => Boolean(initialInvoice?.isRcm ?? initialDraft?.isRcm)
  );

  // Overall Discount & Shipping
  const [overallDiscountPercent, setOverallDiscountPercent] = useState<number>(initialDraft?.overallDiscountPercent || 0);
  const [shippingAmount, setShippingAmount] = useState<number>(initialInvoice?.shippingAmount || initialDraft?.shippingAmount || 0);
  const [shippingAddress, setShippingAddress] = useState<string>(() => initialInvoice?.shippingAddress || initialDraft?.shippingAddress || '');
  const [shippingPincode, setShippingPincode] = useState<string>(() => initialInvoice?.shippingPincode || initialDraft?.shippingPincode || '');
  const [isExtraDiscountModalOpen, setIsExtraDiscountModalOpen] = useState(false);

  // Credit Note / Return References
  const [originalInvoiceId, setOriginalInvoiceId] = useState<string>(
    () => initialInvoice?.originalInvoiceId || (initialDraft as any)?.originalInvoiceId || ''
  );
  const [originalInvoiceNumber, setOriginalInvoiceNumber] = useState<string>(
    () => initialInvoice?.originalInvoiceNumber || initialDraft?.originalInvoiceNumber || ''
  );
  const [originalInvoiceDate, setOriginalInvoiceDate] = useState<string>(
    () => initialInvoice?.originalInvoiceDate || initialDraft?.originalInvoiceDate || ''
  );
  const [returnReason, setReturnReason] = useState<string>(
    () => initialInvoice?.returnReason || initialDraft?.returnReason || '01-Sales Return'
  );

  // Eligible parent sales invoices for credit notes (excluding non-sales docs, cancelled, and different parties)
  const parentInvoiceOptions = useMemo(() => {
    const invs = existingInvoices && existingInvoices.length > 0 ? existingInvoices : storeInvoices;
    return invs
      .filter((inv) => {
        if (initialInvoice && inv.id === initialInvoice.id) return false;
        if (inv.isCancelled) return false;
        const nonSalesTypes = ['CREDIT_NOTE', 'DEBIT_NOTE', 'ESTIMATE', 'SALES_ORDER', 'DELIVERY_CHALLAN'];
        if (inv.invoiceType && nonSalesTypes.includes(inv.invoiceType)) return false;
        if (selectedParty && inv.partyId !== selectedParty.id) return false;
        return true;
      })
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        partyName: inv.partyName,
        date: inv.date,
        balanceAmount: typeof inv.balanceAmount === 'number' ? inv.balanceAmount : inv.grandTotal,
      }));
  }, [existingInvoices, initialInvoice, selectedParty, storeInvoices]);

  const handleParentInvoiceChange = (invoiceId: string) => {
    if (!invoiceId) {
      setOriginalInvoiceId('');
      setOriginalInvoiceNumber('');
      setOriginalInvoiceDate('');
      return;
    }
    const invs = existingInvoices && existingInvoices.length > 0 ? existingInvoices : db.getInvoices();
    const chosen = invs.find((i) => i.id === invoiceId);
    if (!chosen) return;

    setOriginalInvoiceId(chosen.id);
    setOriginalInvoiceNumber(chosen.invoiceNumber);
    setOriginalInvoiceDate(chosen.date);

    if (!selectedParty && chosen.partyId) {
      const allKnownParties = [...parties, ...localParties, ...db.getParties()];
      const partyMatch = allKnownParties.find((p) => p.id === chosen.partyId);
      if (partyMatch) {
        setSelectedParty(partyMatch);
        setPosStateCode(partyMatch.stateCode);
        if (!shippingAddress && partyMatch.shippingAddress) {
          setShippingAddress(partyMatch.shippingAddress);
        }
        if (!shippingPincode && partyMatch.pincode) {
          setShippingPincode(partyMatch.pincode);
        }
      }
    }
  };

  // Clear parent link if selected party changes to a different party
  useEffect(() => {
    if (originalInvoiceId && selectedParty?.id) {
      const invs = existingInvoices && existingInvoices.length > 0 ? existingInvoices : db.getInvoices();
      const linked = invs.find((i) => i.id === originalInvoiceId);
      if (linked && linked.partyId && linked.partyId !== selectedParty.id) {
        setOriginalInvoiceId('');
        setOriginalInvoiceNumber('');
        setOriginalInvoiceDate('');
      }
    }
  }, [selectedParty?.id, originalInvoiceId, existingInvoices]);

  // Delivery Challan & Transportation fields
  const [consigneeName, setConsigneeName] = useState<string>(
    () => initialInvoice?.consigneeName || (initialDraft as any)?.consigneeName || ''
  );
  const [vehicleNumber, setVehicleNumber] = useState<string>(
    () => initialInvoice?.vehicleNumber || (initialDraft as any)?.vehicleNumber || ''
  );
  const [transporterName, setTransporterName] = useState<string>(
    () => initialInvoice?.transporterName || (initialDraft as any)?.transporterName || ''
  );
  const [transporterId, setTransporterId] = useState<string>(
    () => initialInvoice?.transporterId || (initialDraft as any)?.transporterId || ''
  );
  const [ewayBillNumber, setEwayBillNumber] = useState<string>(
    () => initialInvoice?.ewayBillNumber || (initialDraft as any)?.ewayBillNumber || ''
  );
  const [challanStatus, setChallanStatus] = useState<'DRAFT' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED'>(
    () => initialInvoice?.challanStatus || (initialDraft as any)?.challanStatus || 'DISPATCHED'
  );
  const [challanType, setChallanType] = useState<'SUPPLY_ON_APPROVAL' | 'JOB_WORK' | 'FOR_REMOVAL' | 'OTHERS'>(
    () => initialInvoice?.challanType || (initialDraft as any)?.challanType || 'FOR_REMOVAL'
  );

  // Scanner modal
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  // Preview & Payment Modals
  const [previewInvoiceData, setPreviewInvoiceData] = useState<Invoice | null>(null);
  const [whatsAppInvoiceData, setWhatsAppInvoiceData] = useState<Invoice | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);

  // Detailed Tax info modal
  const [isTaxDetailsOpen, setIsTaxDetailsOpen] = useState(false);

  // Dedicated Add/Edit Item Modal State
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);

  // Sub-modal back navigation (priority 20 closes inner modals before main invoice modal)
  const isAnySubModalOpen =
    isItemModalOpen ||
    isAddPartyModalOpen ||
    isPartyModalOpen ||
    isScannerOpen ||
    isPaymentModalOpen ||
    !!previewInvoiceData ||
    !!whatsAppInvoiceData ||
    isInvoiceNumberModalOpen ||
    isDueDateModalOpen ||
    isExtraDiscountModalOpen ||
    isTaxDetailsOpen;

  useBackNavigation(() => {
    if (isPaymentModalOpen) {
      setIsPaymentModalOpen(false);
      return true;
    }
    if (isItemModalOpen) {
      setIsItemModalOpen(false);
      setEditingRowIndex(null);
      return true;
    }
    if (isAddPartyModalOpen) {
      setIsAddPartyModalOpen(false);
      return true;
    }
    if (isPartyModalOpen) {
      setIsPartyModalOpen(false);
      return true;
    }
    if (isScannerOpen) {
      setIsScannerOpen(false);
      return true;
    }
    if (previewInvoiceData) {
      setPreviewInvoiceData(null);
      return true;
    }
    if (whatsAppInvoiceData) {
      setWhatsAppInvoiceData(null);
      return true;
    }
    if (isInvoiceNumberModalOpen) {
      setIsInvoiceNumberModalOpen(false);
      return true;
    }
    if (isDueDateModalOpen) {
      setIsDueDateModalOpen(false);
      return true;
    }
    if (isExtraDiscountModalOpen) {
      setIsExtraDiscountModalOpen(false);
      return true;
    }
    if (isTaxDetailsOpen) {
      setIsTaxDetailsOpen(false);
      return true;
    }
    return false;
  }, isAnySubModalOpen, 20);

  const handleOpenAddItem = useCallback(() => {
    setEditingRowIndex(null);
    setIsItemModalOpen(true);
  }, []);

  const handleOpenEditItem = (index: number) => {
    setEditingRowIndex(index);
    setIsItemModalOpen(true);
  };

  const handleSaveItemModal = (itemData: GridRow | InvoiceItemData) => {
    const mode = (!isGstActive || company.isCompositionScheme) ? 'EXCLUSIVE' : (itemData.priceMode ?? 'EXCLUSIVE');
    let excl = Number(itemData.unitPrice) || 0;
    const gst = isGstActive && !company.isCompositionScheme ? (Number((itemData as any).gstRate) || 0) : 0;
    let incl = itemData.unitPriceInclusive !== undefined ? Number(itemData.unitPriceInclusive) : undefined;

    if (!isGstActive || company.isCompositionScheme) {
      incl = excl;
    } else if (mode === 'EXCLUSIVE') {
      incl = inclusiveFromExclusive(excl, gst);
    } else {
      if (incl === undefined || !Number.isFinite(incl) || incl <= 0) {
        incl = inclusiveFromExclusive(excl, gst);
      }
      excl = exclusiveFromInclusive(incl, gst);
    }

    const existingRowId =
      editingRowIndex !== null && editingRowIndex >= 0 && editingRowIndex < rows.length
        ? rows[editingRowIndex].id
        : undefined;
    const cleanedRow: GridRow = {
      ...itemData,
      id: (itemData as GridRow).id || existingRowId || generateInvoiceLineId(),
      quantity: roundQuantity(Number(itemData.quantity) || 0, 4),
      unitPrice: excl,
      unitPriceInclusive: incl,
      priceMode: mode,
      cessRate: itemData.cessRate ?? 0,
    };
    if (editingRowIndex !== null && editingRowIndex >= 0 && editingRowIndex < rows.length) {
      const updated = [...rows];
      updated[editingRowIndex] = cleanedRow;
      setRows(updated);
    } else {
      setRows([...rows, cleanedRow]);
    }
    setEditingRowIndex(null);
  };

  const handleDeleteItemModal = () => {
    if (editingRowIndex !== null && editingRowIndex >= 0 && editingRowIndex < rows.length) {
      setRows(rows.filter((_, idx) => idx !== editingRowIndex));
    }
    setEditingRowIndex(null);
  };

  // Grid rows
  const [rows, setRows] = useState<GridRow[]>(() => {
    if (initialInvoice && initialInvoice.items.length > 0) {
      return initialInvoice.items.map((it) => {
        const mode = it.priceMode ?? 'EXCLUSIVE';
        const gst = it.gstRate ?? 18;
        const excl = it.unitPrice || 0;
        const storedIncl = Number(it.unitPriceInclusive);
        const incl =
          mode === 'INCLUSIVE'
            ? (Number.isFinite(storedIncl) && storedIncl > 0
                ? storedIncl
                : inclusiveFromExclusive(excl, gst))
            : inclusiveFromExclusive(excl, gst);
        return {
          id: it.id,
          itemId: it.itemId,
          name: it.name,
          description: it.description || '',
          hsnSacCode: it.hsnSacCode,
          quantity: it.quantity,
          unit: it.unit,
          subUnit: it.subUnit,
          subUnitQuantity: it.subUnitQuantity,
          priceTier: it.priceTier,
          unitPrice: excl,
          unitPriceInclusive: incl,
          priceMode: mode,
          cessRate: it.cessRate ?? 0,
          mrp: it.mrp,
          discountPercent: it.discountPercent || 0,
          discountAmount: it.discountAmount,
          gstRate: it.gstRate,
          ...(it.purchasePrice !== undefined ? { purchasePrice: it.purchasePrice } : {}),
          ...(it.purchasePriceUnit !== undefined ? { purchasePriceUnit: it.purchasePriceUnit } : {}),
          ...(it.unitCost !== undefined ? { unitCost: it.unitCost } : {}),
          ...(it.lineCogs !== undefined ? { lineCogs: it.lineCogs } : {}),
          ...(it.lineProfit !== undefined ? { lineProfit: it.lineProfit } : {}),
        };
      });
    }
    if (initialDraft?.rows && initialDraft.rows.length > 0) {
      return initialDraft.rows.map((r: any) => {
        const mode = (!isGstActive || company.isCompositionScheme) ? 'EXCLUSIVE' : (r.priceMode ?? 'EXCLUSIVE');
        const gst = isGstActive && !company.isCompositionScheme ? (Number(r.gstRate) || 0) : 0;
        let excl = Number(r.unitPrice) || 0;
        let incl = Number(r.unitPriceInclusive);
        if (!isGstActive || company.isCompositionScheme) {
          incl = excl;
        } else if (mode === 'EXCLUSIVE') {
          incl = inclusiveFromExclusive(excl, gst);
        } else {
          if (!Number.isFinite(incl) || incl <= 0) {
            incl = inclusiveFromExclusive(excl, gst);
          }
          excl = exclusiveFromInclusive(incl, gst);
        }
        return {
          ...r,
          unitPrice: excl,
          unitPriceInclusive: incl,
          priceMode: mode,
          cessRate: Number(r.cessRate) || 0,
        };
      });
    }
    return [];
  });

  // Calculate taxes and items
  const calcInputs = useMemo(() => {
    return rows.map((r) => {
      const itemDisc = Number(r.discountPercent) || 0;
      const combinedDisc = overallDiscountPercent > 0
        ? Number((100 * (1 - (1 - itemDisc / 100) * (1 - overallDiscountPercent / 100))).toFixed(4))
        : itemDisc;

      return {
        quantity: Number(r.quantity) || 0,
        unitPrice: Number(r.unitPrice) || 0,
        unitPriceInclusive: Number(r.unitPriceInclusive) || 0,
        priceMode: r.priceMode ?? 'EXCLUSIVE',
        discountPercent: combinedDisc,
        discountAmount: overallDiscountPercent > 0 ? undefined : r.discountAmount,
        gstRate: isGstActive && !company.isCompositionScheme ? (Number(r.gstRate) || 0) : 0,
        cessPercent: isGstActive && !company.isCompositionScheme ? (Number(r.cessRate) || 0) : 0,
      };
    });
  }, [rows, isGstActive, company.isCompositionScheme, overallDiscountPercent]);

  const calcSummary = useMemo(() => {
    return calculateInvoice(company.stateCode, posStateCode, calcInputs);
  }, [company.stateCode, posStateCode, calcInputs]);

  // Taxable base before overall discount (for discount conversion & calculation)
  const preOverallDiscountTaxableAmount = useMemo(() => {
    return rows.reduce((sum, r) => {
      const activeRate = r.priceMode === 'INCLUSIVE' && r.unitPriceInclusive !== undefined
        ? Number(r.unitPriceInclusive) || 0
        : Number(r.unitPrice) || 0;
      const gross = (Number(r.quantity) || 0) * activeRate;
      const itemDisc = r.discountAmount && r.discountAmount > 0 ? r.discountAmount : (gross * (Number(r.discountPercent) || 0)) / 100;
      return sum + (gross - itemDisc);
    }, 0);
  }, [rows]);

  // Overall discount deduction amount
  const overallDiscountAmount = useMemo(() => {
    if (overallDiscountPercent <= 0) return 0;
    return Number(((preOverallDiscountTaxableAmount * overallDiscountPercent) / 100).toFixed(2));
  }, [preOverallDiscountTaxableAmount, overallDiscountPercent]);

  const finalGrandTotal = useMemo(() => {
    const preRound = calcSummary.netAmount + (Number(shippingAmount) || 0);
    return Math.max(0, Math.round(preRound));
  }, [calcSummary.netAmount, shippingAmount]);

  const finalRoundOff = useMemo(() => {
    const preRound = calcSummary.netAmount + (Number(shippingAmount) || 0);
    return Number((finalGrandTotal - preRound).toFixed(2));
  }, [calcSummary.netAmount, shippingAmount, finalGrandTotal]);

  // Memoized auto-detected type: B2B if party has 15-char GSTIN, B2CL if inter-state unregistered > ₹2.5L, else B2CS
  const autoDetectedInvoiceType = useMemo<InvoiceType>(() => {
    if (!isGstActive || company.isCompositionScheme) return 'B2CS';
    const isB2B = Boolean(selectedParty?.gstin && selectedParty.gstin.trim().length === 15);
    if (isB2B) return 'B2B';
    if (!calcSummary.isIntraState && finalGrandTotal > 250000) {
      return 'B2CL';
    }
    return 'B2CS';
  }, [isGstActive, company.isCompositionScheme, selectedParty?.gstin, calcSummary.isIntraState, finalGrandTotal]);

  const effectiveInvoiceType = manualInvoiceType || autoDetectedInvoiceType;
  const isSpecialDoc = isSpecialInvoiceType(effectiveInvoiceType);

  const [paymentSplits, setPaymentSplits] = useState<PaymentSplit[]>(() => {
    if (initialInvoice) return parseSplitsFromInvoice(initialInvoice, finalGrandTotal);
    return [{ id: '1', mode: getDefaultPaymentMode(), amount: 0 }];
  });

  const totalPaid = useMemo(() => {
    return paymentSplits.reduce((sum, s) => {
      if (s.mode === 'CREDIT') return sum;
      return sum + (Number(s.amount) || 0);
    }, 0);
  }, [paymentSplits]);

  const balanceDue = useMemo(() => {
    return Math.max(0, Number((finalGrandTotal - totalPaid).toFixed(2)));
  }, [finalGrandTotal, totalPaid]);

  const autoPaymentStatus: PaymentStatus = useMemo(() => {
    return derivePaymentStatus(finalGrandTotal, totalPaid);
  }, [finalGrandTotal, totalPaid]);

  const [allowOverLimit, setAllowOverLimit] = useState(false);

  useEffect(() => {
    setAllowOverLimit(false);
  }, [selectedParty?.id]);

  const creditLimitEval = useMemo(
    () =>
      evaluateCreditLimit({
        partyId: selectedParty?.id,
        creditLimit: selectedParty?.creditLimit,
        currentBalance: selectedParty?.currentBalance || 0,
        balanceDue: isSpecialDoc ? 0 : balanceDue,
        existingBillBalance: initialInvoice?.balanceAmount || 0,
      }),
    [
      selectedParty?.id,
      selectedParty?.creditLimit,
      selectedParty?.currentBalance,
      isSpecialDoc,
      balanceDue,
      initialInvoice?.balanceAmount,
    ]
  );

  const creditLimitMessage = useMemo(
    () => formatCreditLimitMessage(creditLimitEval, selectedParty?.name),
    [creditLimitEval, selectedParty?.name]
  );

  const handleAddSplitMode = () => {
    const existingModes = new Set(paymentSplits.map((s) => s.mode));
    const candidateModes: PaymentMode[] = ['NET_BANKING', 'UPI', 'CASH', 'CARD', 'CHEQUE'];
    const nextMode = candidateModes.find((m) => !existingModes.has(m)) || 'NET_BANKING';

    const currentNonCreditTotal = paymentSplits.reduce(
      (acc, s) => (s.mode === 'CREDIT' ? acc : acc + (Number(s.amount) || 0)),
      0
    );
    const remaining = Math.max(0, Number((finalGrandTotal - currentNonCreditTotal).toFixed(2)));

    if (paymentSplits.length === 1 && paymentSplits[0].mode === 'CREDIT') {
      setPaymentSplits([
        { id: '1', mode: 'NET_BANKING', amount: 0 },
        { id: String(Date.now()), mode: 'CREDIT', amount: 0 },
      ]);
      return;
    }

    setPaymentSplits([
      ...paymentSplits,
      {
        id: String(Date.now()),
        mode: nextMode,
        amount: remaining,
      },
    ]);
  };

  const handleUpdateSplitMode = (id: string, newMode: PaymentMode) => {
    if (newMode === 'SPLIT') {
      handleAddSplitMode();
      return;
    }
    setPaymentSplits((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        if (newMode === 'CREDIT') {
          return { ...s, mode: newMode, amount: 0 };
        }
        return { ...s, mode: newMode };
      })
    );
  };

  const handleUpdateSplitAmount = (id: string, newAmount: number) => {
    setPaymentSplits((prev) =>
      prev.map((s) => (s.id === id ? { ...s, amount: Math.max(0, newAmount) } : s))
    );
  };

  const handleUpdateSplitAccount = (id: string, accountId: string, accountName: string) => {
    setPaymentSplits((prev) =>
      prev.map((s) => (s.id === id ? { ...s, accountId, accountName } : s))
    );
  };

  const handleRemoveSplit = (id: string) => {
    const updated = paymentSplits.filter((s) => s.id !== id);
    if (updated.length === 0) {
      setPaymentSplits([{ id: String(Date.now()), mode: getDefaultPaymentMode(), amount: 0 }]);
      return;
    }
    setPaymentSplits(updated);
  };

  // Barcode scan handler
  const handleBarcodeScanned = (scannedCode: string) => {
    const code = scannedCode.trim().toLowerCase();
    const words = code.split(/\s+/).filter(Boolean);
    const found =
      itemsCatalog.find(
        (it) =>
          (it.barcode && it.barcode.toLowerCase() === code) ||
          (it.sku && it.sku.toLowerCase() === code) ||
          it.name.toLowerCase() === code
      ) ||
      itemsCatalog.find(
        (it) =>
          it.name.toLowerCase().includes(code) ||
          (it.barcode && it.barcode.toLowerCase().includes(code)) ||
          (it.sku && it.sku.toLowerCase().includes(code))
      ) ||
      (words.length > 1
        ? itemsCatalog.find((it) =>
            words.every(
              (w) =>
                it.name.toLowerCase().includes(w) ||
                (it.barcode && it.barcode.toLowerCase().includes(w)) ||
                (it.sku && it.sku.toLowerCase().includes(w))
            )
          )
        : undefined);

    if (found) {
      audioService.playScanSuccess();
      const existingIdx = rows.findIndex((r) => r.itemId === found.id);
      if (existingIdx !== -1) {
        const updated = [...rows];
        updated[existingIdx] = {
          ...updated[existingIdx],
          quantity: updated[existingIdx].quantity + 1,
        };
        setRows(updated);
      } else {
        const tier = found.defaultPriceTier || 'RETAIL';
        let tierPrice = found.salePrice || 0;
        if (tier === 'SEMI_WHOLESALE' && found.semiWholesalePrice && found.semiWholesalePrice > 0) {
          tierPrice = found.semiWholesalePrice;
        } else if (tier === 'WHOLESALE' && found.wholesalePrice && found.wholesalePrice > 0) {
          tierPrice = found.wholesalePrice;
        }

        const mode = found.salePriceMode ?? 'EXCLUSIVE';
        const gst = found.gstRate ?? 18;
        let excl = tierPrice;
        let incl = (mode === 'INCLUSIVE' && found.salePriceInclusive !== undefined && tier === 'RETAIL')
          ? found.salePriceInclusive
          : inclusiveFromExclusive(excl, gst);
        if (mode === 'INCLUSIVE') {
          if (tier === 'RETAIL' && found.salePriceInclusive !== undefined) {
            incl = found.salePriceInclusive;
          } else {
            incl = tierPrice;
          }
          excl = exclusiveFromInclusive(incl, gst);
        }
        setRows([
          ...rows,
          {
            id: generateInvoiceLineId(),
            itemId: found.id,
            name: found.name,
            description: '',
            hsnSacCode: isGstActive ? (found.hsnSacCode || '998313') : '',
            quantity: 1,
            unit: found.unit || 'PCS',
            subUnit: found.subUnit,
            subUnitQuantity: found.subUnit && found.subUnitFactor ? 1 * found.subUnitFactor : undefined,
            priceTier: tier,
            unitPrice: excl,
            unitPriceInclusive: incl,
            priceMode: mode,
            cessRate: isGstActive ? (found.cessRate ?? 0) : 0,
            mrp: found.mrp || found.salePrice,
            discountPercent: 0,
            gstRate: found.gstRate ?? 18,
          },
        ]);
      }
      setIsScannerOpen(false);
    } else {
      alert(`No product found in catalog matching barcode: ${scannedCode}`);
    }
  };

  // Compile full invoice object
  const constructInvoiceObject = (paymentOverride?: {
    paymentMode: PaymentMode;
    paymentStatus: PaymentStatus;
    paidAmount: number;
    balanceAmount: number;
    paymentSplits: PaymentSplit[];
    paymentNotes?: string;
  }): Invoice => {
    const invoiceItems: InvoiceItemEntry[] = rows.map((r, idx) => {
      const calcItem = calcSummary.items[idx];
      const item = normalizeInvoiceLineItem(r as RawLineItem, calcItem, { isGstActive, isComposition: !!company.isCompositionScheme }, idx);
      if (isGstActive && !item.hsnSacCode) item.hsnSacCode = '998313';
      return item;
    });

    const hasPaymentOverride = paymentOverride !== undefined;
    let resolvedPaymentMode: PaymentMode;
    let autoPaymentStatus: PaymentStatus;
    let totalPaid: number;
    let balanceDue: number;
    let savedSplits: PaymentSplit[] | undefined;
    let finalNotes: string | undefined;

    if (hasPaymentOverride) {
      resolvedPaymentMode = paymentOverride.paymentMode;
      autoPaymentStatus = paymentOverride.paymentStatus;
      totalPaid = paymentOverride.paidAmount;
      balanceDue = paymentOverride.balanceAmount;
      savedSplits = paymentOverride.paymentSplits;
      finalNotes = paymentOverride.paymentNotes || initialInvoice?.notes;
    } else if (initialInvoice) {
      // Editing existing invoice without payment override: preserve existing payment state
      totalPaid = typeof initialInvoice.paidAmount === 'number'
        ? initialInvoice.paidAmount
        : (initialInvoice.paymentStatus === 'PAID' ? initialInvoice.grandTotal : 0);
      balanceDue = Number(Math.max(0, finalGrandTotal - totalPaid).toFixed(2));
      autoPaymentStatus = balanceDue <= 0.01
        ? 'PAID'
        : (totalPaid > 0 ? 'PARTIAL' : 'UNPAID');
      resolvedPaymentMode = initialInvoice.paymentMode || (autoPaymentStatus === 'UNPAID' ? 'CREDIT' : 'CASH');
      savedSplits = initialInvoice.paymentSplits && initialInvoice.paymentSplits.length > 0
        ? initialInvoice.paymentSplits
        : (totalPaid === 0 ? [{ id: 'split-credit', mode: 'CREDIT', amount: finalGrandTotal }] : undefined);
      finalNotes = initialInvoice.notes;
    } else {
      // New invoice without payment override: default to unpaid/CREDIT
      resolvedPaymentMode = 'CREDIT';
      autoPaymentStatus = 'UNPAID';
      totalPaid = 0;
      balanceDue = finalGrandTotal;
      savedSplits = [{ id: 'split-credit', mode: 'CREDIT', amount: finalGrandTotal }];
      finalNotes = undefined;
    }

    const isSpecialDocForSave = isSpecialInvoiceType(effectiveInvoiceType);
    const resolvedInvoiceType = (company.isCompositionScheme && !isSpecialDocForSave) ? 'B2CS' : effectiveInvoiceType;

    return {
      id: initialInvoice ? initialInvoice.id : `INV-${Date.now()}`,
      invoiceNumber: invoiceNumber.trim(),
      invoiceType: resolvedInvoiceType,
      isRcm: isRcm,
      isGstInvoice: isGstActive,
      date: invoiceDate,
      dueDate: dueDate || undefined,
      partyId: selectedParty?.id || SYSTEM_WALK_IN_PARTY_ID,
      partyName: selectedParty?.name || SYSTEM_WALK_IN_PARTY_NAME,
      partyPhone: selectedParty?.phone || undefined,
      partyGstin: isGstActive ? selectedParty?.gstin : undefined,
      partyAddress: selectedParty?.billingAddress || 'Local Counter',
      partyPincode: selectedParty?.pincode,
      shippingAddress: shippingAddress.trim() || undefined,
      shippingPincode: shippingPincode.trim() || undefined,
      partyStateCode: posStateCode,
      placeOfSupplyStateCode: posStateCode,
      isIntraState: calcSummary.isIntraState,
      items: invoiceItems,
      totalGrossAmount: calcSummary.totalGrossAmount,
      totalDiscount: calcSummary.totalDiscount,
      totalTaxableAmount: calcSummary.totalTaxableAmount,
      totalCgst: isGstActive ? calcSummary.totalCgst : 0,
      totalSgst: isGstActive ? calcSummary.totalSgst : 0,
      totalUtgst: isGstActive ? (calcSummary.totalUtgst || 0) : 0,
      isUtgst: isGstActive ? Boolean(calcSummary.isUtgst) : false,
      totalIgst: isGstActive ? calcSummary.totalIgst : 0,
      totalCess: isGstActive ? calcSummary.totalCess : 0,
      totalTax: isGstActive ? calcSummary.totalTax : 0,
      roundOff: finalRoundOff,
      shippingAmount: Number(shippingAmount) || 0,
      grandTotal: finalGrandTotal,
      amountInWords: amountInWords(finalGrandTotal),
      paymentMode: resolvedPaymentMode,
      paymentStatus: autoPaymentStatus,
      paidAmount: totalPaid,
      balanceAmount: balanceDue,
      paymentSplits: savedSplits,
      notes: finalNotes,
      originalInvoiceId: (effectiveInvoiceType === 'CREDIT_NOTE' || effectiveInvoiceType === 'DEBIT_NOTE')
        ? (originalInvoiceId || undefined)
        : undefined,
      originalInvoiceNumber: (effectiveInvoiceType === 'CREDIT_NOTE' || effectiveInvoiceType === 'DEBIT_NOTE')
        ? (originalInvoiceNumber.trim() || undefined)
        : undefined,
      originalInvoiceDate: (effectiveInvoiceType === 'CREDIT_NOTE' || effectiveInvoiceType === 'DEBIT_NOTE')
        ? (originalInvoiceDate || undefined)
        : undefined,
      noteType: effectiveInvoiceType === 'CREDIT_NOTE' ? 'C' : effectiveInvoiceType === 'DEBIT_NOTE' ? 'D' : undefined,
      returnReason: (effectiveInvoiceType === 'CREDIT_NOTE' || effectiveInvoiceType === 'DEBIT_NOTE')
        ? returnReason
        : undefined,
      orderStatus: effectiveInvoiceType === 'SALES_ORDER'
        ? (initialInvoice?.orderStatus || 'PENDING')
        : undefined,
      challanStatus: effectiveInvoiceType === 'DELIVERY_CHALLAN'
        ? (challanStatus || initialInvoice?.challanStatus || 'DISPATCHED')
        : undefined,
      challanType: effectiveInvoiceType === 'DELIVERY_CHALLAN'
        ? (challanType || initialInvoice?.challanType || 'FOR_REMOVAL')
        : undefined,
      consigneeName: consigneeName.trim() || undefined,
      vehicleNumber: vehicleNumber.trim() || undefined,
      transporterName: transporterName.trim() || undefined,
      transporterId: transporterId.trim() || undefined,
      ewayBillNumber: ewayBillNumber.trim() || undefined,
      createdAt: initialInvoice ? initialInvoice.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  };

  const validateInvoice = useCallback((): boolean => {
    if (rows.length === 0) {
      alert('Please add at least one line item to the invoice.');
      return false;
    }
    const hasEmpty = rows.some((r) => !r.name.trim());
    if (hasEmpty) {
      alert('Please provide item names for all line items.');
      return false;
    }

    const trimmedNumber = invoiceNumber.trim();
    if (!trimmedNumber) {
      setInvoiceConflictError('Please enter a valid invoice number.');
      setIsInvoiceNumberModalOpen(true);
      return false;
    }

    const conflict = findConflictingInvoice(trimmedNumber, initialInvoice?.id, allInvoices);
    if (conflict) {
      const errMsg = `Cannot issue invoice: Invoice number "${trimmedNumber}" already exists for ${conflict.partyName || 'Customer'} (${conflict.date || 'prior bill'}). Only unique invoice numbers are allowed under GST compliance.`;
      setInvoiceConflictError(errMsg);
      setIsInvoiceNumberModalOpen(true);
      return false;
    }

    // Statutory GST Pre-Save Validation Gate
    const draftInvoice = constructInvoiceObject();
    const gstCheck = validateSingleInvoice(draftInvoice, company.stateCode, isGstActive);
    if (!gstCheck.isValid && gstCheck.errors.length > 0) {
      alert(`GST Compliance Alert:\n• ${gstCheck.errors.join('\n• ')}`);
      return false;
    }

    return true;
  }, [rows, invoiceNumber, initialInvoice, allInvoices, constructInvoiceObject, company.stateCode, isGstActive]);

  // Auto-save draft on invoice edits when creating a new invoice
  useEffect(() => {
    if (initialInvoice) return;
    draftService.saveInvoiceDraft({
      invoiceNumber,
      invoiceDate,
      dueDate,
      selectedParty,
      posStateCode,
      manualInvoiceType,
      isRcm,
      overallDiscountPercent,
      shippingAmount,
      shippingAddress,
      shippingPincode,
      rows,
      originalInvoiceId,
      originalInvoiceNumber,
      originalInvoiceDate,
      returnReason,
      orderStatus: effectiveInvoiceType === 'SALES_ORDER' ? 'PENDING' : undefined,
      challanStatus: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanStatus : undefined,
      challanType: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanType : undefined,
      consigneeName,
      vehicleNumber,
      transporterName,
      transporterId,
      ewayBillNumber,
    }, effectiveInvoiceType);
  }, [
    initialInvoice,
    invoiceNumber,
    invoiceDate,
    dueDate,
    selectedParty,
    posStateCode,
    manualInvoiceType,
    isRcm,
    overallDiscountPercent,
    shippingAmount,
    shippingAddress,
    shippingPincode,
    rows,
    originalInvoiceId,
    originalInvoiceNumber,
    originalInvoiceDate,
    returnReason,
    effectiveInvoiceType,
    challanStatus,
    challanType,
    consigneeName,
    vehicleNumber,
    transporterName,
    transporterId,
    ewayBillNumber,
  ]);

  // Safe close handler saving draft if unsaved progress exists
  const handleClose = useCallback(() => {
    if (!initialInvoice) {
      const draftData = {
        invoiceNumber,
        invoiceDate,
        dueDate,
        selectedParty,
        posStateCode,
        manualInvoiceType,
        isRcm,
        overallDiscountPercent,
        shippingAmount,
        shippingAddress,
        shippingPincode,
        rows,
        originalInvoiceId,
        originalInvoiceNumber,
        originalInvoiceDate,
        returnReason,
        orderStatus: effectiveInvoiceType === 'SALES_ORDER' ? 'PENDING' : undefined,
        challanStatus: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanStatus : undefined,
        challanType: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanType : undefined,
        consigneeName,
        vehicleNumber,
        transporterName,
        transporterId,
        ewayBillNumber,
      };
      if (draftService.isInvoiceDraftNotEmpty(draftData)) {
        draftService.saveInvoiceDraft(draftData, effectiveInvoiceType);
        showAppToast('Progress saved as draft');
      }
    }
    onClose();
  }, [
    initialInvoice,
    invoiceNumber,
    invoiceDate,
    dueDate,
    selectedParty,
    posStateCode,
    manualInvoiceType,
    isRcm,
    overallDiscountPercent,
    shippingAmount,
    shippingAddress,
    shippingPincode,
    rows,
    originalInvoiceId,
    originalInvoiceNumber,
    originalInvoiceDate,
    returnReason,
    effectiveInvoiceType,
    onClose,
  ]);

  // Manual save draft handler
  const handleSaveDraft = useCallback(() => {
    const draftData = {
      invoiceNumber,
      invoiceDate,
      dueDate,
      selectedParty,
      posStateCode,
      manualInvoiceType,
      isRcm,
      overallDiscountPercent,
      shippingAmount,
      shippingAddress,
      shippingPincode,
      rows,
      originalInvoiceId,
      originalInvoiceNumber,
      originalInvoiceDate,
      returnReason,
      orderStatus: effectiveInvoiceType === 'SALES_ORDER' ? 'PENDING' : undefined,
      challanStatus: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanStatus : undefined,
      challanType: effectiveInvoiceType === 'DELIVERY_CHALLAN' ? challanType : undefined,
      consigneeName,
      vehicleNumber,
      transporterName,
      transporterId,
      ewayBillNumber,
    };
    draftService.saveInvoiceDraft(draftData, effectiveInvoiceType);
    showAppToast('Progress saved as draft');
  }, [
    invoiceNumber,
    invoiceDate,
    dueDate,
    selectedParty,
    posStateCode,
    manualInvoiceType,
    isRcm,
    overallDiscountPercent,
    shippingAmount,
    shippingAddress,
    shippingPincode,
    rows,
    originalInvoiceId,
    originalInvoiceNumber,
    originalInvoiceDate,
    returnReason,
    effectiveInvoiceType,
    challanStatus,
    challanType,
    consigneeName,
    vehicleNumber,
    transporterName,
    transporterId,
    ewayBillNumber,
  ]);

  // Discard draft and reset form
  const handleDiscardDraft = useCallback(() => {
    draftService.clearInvoiceDraft(effectiveInvoiceType);
    setRows([]);
    if (!initialParty) {
      setSelectedParty(null);
    }
    setShippingAmount(0);
    setShippingAddress('');
    setShippingPincode('');
    setConsigneeName('');
    setVehicleNumber('');
    setTransporterName('');
    setTransporterId('');
    setEwayBillNumber('');
    setChallanStatus('DISPATCHED');
    setChallanType('FOR_REMOVAL');
    setOverallDiscountPercent(0);
    setOriginalInvoiceNumber('');
    setOriginalInvoiceDate('');
    setReturnReason('01-Sales Return');
    setHasRestoredDraft(false);
    showAppToast('Draft discarded');
  }, [initialParty, effectiveInvoiceType]);

  // Restore draft from storage
  const handleRestoreDraft = useCallback(() => {
    const draft = draftService.getInvoiceDraft(effectiveInvoiceType) as any;
    if (!draft) {
      showAppToast('No saved draft found');
      return;
    }
    if (draft.selectedParty) setSelectedParty(draft.selectedParty);
    if (draft.posStateCode) setPosStateCode(draft.posStateCode);
    if (draft.manualInvoiceType) setManualInvoiceType(draft.manualInvoiceType);
    if (typeof draft.isRcm === 'boolean') setIsRcm(draft.isRcm);
    if (typeof draft.overallDiscountPercent === 'number') setOverallDiscountPercent(draft.overallDiscountPercent);
    if (typeof draft.shippingAmount === 'number') setShippingAmount(draft.shippingAmount);
    if (draft.shippingAddress) setShippingAddress(draft.shippingAddress);
    if (draft.shippingPincode) setShippingPincode(draft.shippingPincode);
    if (draft.consigneeName) setConsigneeName(draft.consigneeName);
    if (draft.vehicleNumber) setVehicleNumber(draft.vehicleNumber);
    if (draft.transporterName) setTransporterName(draft.transporterName);
    if (draft.transporterId) setTransporterId(draft.transporterId);
    if (draft.ewayBillNumber) setEwayBillNumber(draft.ewayBillNumber);
    if (draft.challanStatus) setChallanStatus(draft.challanStatus);
    if (draft.challanType) setChallanType(draft.challanType);
    if (draft.originalInvoiceId) setOriginalInvoiceId(draft.originalInvoiceId);
    if (draft.originalInvoiceNumber) setOriginalInvoiceNumber(draft.originalInvoiceNumber);
    if (draft.originalInvoiceDate) setOriginalInvoiceDate(draft.originalInvoiceDate);
    if (draft.returnReason) setReturnReason(draft.returnReason);
    if (draft.rows && draft.rows.length > 0) {
      setRows(
        draft.rows.map((r: any) => {
          const mode = (!isGstActive || company.isCompositionScheme) ? 'EXCLUSIVE' : (r.priceMode ?? 'EXCLUSIVE');
          const gst = isGstActive && !company.isCompositionScheme ? (Number(r.gstRate) || 0) : 0;
          let excl = Number(r.unitPrice) || 0;
          let incl = Number(r.unitPriceInclusive);
          if (!isGstActive || company.isCompositionScheme) {
            incl = excl;
          } else if (mode === 'EXCLUSIVE') {
            incl = inclusiveFromExclusive(excl, gst);
          } else {
            if (!Number.isFinite(incl) || incl <= 0) {
              incl = inclusiveFromExclusive(excl, gst);
            }
            excl = exclusiveFromInclusive(incl, gst);
          }
          return {
            ...r,
            unitPrice: excl,
            unitPriceInclusive: incl,
            priceMode: mode,
            cessRate: Number(r.cessRate) || 0,
          };
        })
      );
    }
    setHasRestoredDraft(true);
    showAppToast('Draft restored');
  }, [effectiveInvoiceType]);

  // "Save & Print" from Action Dock: saves bill as UNPAID and triggers print
  const handleSaveAndPrint = useCallback(() => {
    if (!validateInvoice()) return;
    const unpaidInvoice = constructInvoiceObject();
    if (!initialInvoice) {
      draftService.clearInvoiceDraft(effectiveInvoiceType);
    }
    onSave(unpaidInvoice, { openPrint: true });
    setPreviewInvoiceData(unpaidInvoice);
  }, [validateInvoice, constructInvoiceObject, onSave, initialInvoice, effectiveInvoiceType]);

  const buildPaymentOverride = useCallback(() => {
    const nonCreditSplits = paymentSplits.filter((s) => s.mode !== 'CREDIT' && (Number(s.amount) || 0) > 0);
    let resolvedPaymentMode: PaymentMode;
    if (autoPaymentStatus === 'UNPAID' || nonCreditSplits.length === 0) {
      resolvedPaymentMode = 'CREDIT';
    } else if (nonCreditSplits.length === 1 && balanceDue <= 0.01) {
      resolvedPaymentMode = nonCreditSplits[0].mode;
    } else {
      resolvedPaymentMode = 'SPLIT';
    }

    const savedSplits: PaymentSplit[] =
      autoPaymentStatus === 'UNPAID'
        ? [{ id: 'split-credit', mode: 'CREDIT', amount: balanceDue }]
        : paymentSplits.map((s) => ({
            id: s.id,
            mode: s.mode,
            amount: s.mode === 'CREDIT' ? balanceDue : Number(s.amount) || 0,
            accountId: s.accountId,
            accountName: s.accountName,
            reference: s.reference || s.referenceNo,
            referenceNo: s.referenceNo || s.reference,
          }));

    const isMultiTender = nonCreditSplits.length > 1;
    const splitNote = isMultiTender ? formatSplitNotes(paymentSplits, balanceDue) : '';
    const paymentNotes =
      autoPaymentStatus === 'UNPAID'
        ? stripGeneratedSplitNote(initialInvoice?.notes)
        : splitNote || initialInvoice?.notes;

    return {
      paymentMode: resolvedPaymentMode,
      paymentStatus: autoPaymentStatus,
      paidAmount: totalPaid,
      balanceAmount: balanceDue,
      paymentSplits: savedSplits,
      paymentNotes,
    };
  }, [paymentSplits, autoPaymentStatus, balanceDue, totalPaid, initialInvoice?.notes]);

  // "Save Invoice" from Action Dock: saves bill with inline payment settlement (or default unpaid for special docs)
  const handleSaveInvoiceDirect = useCallback(() => {
    if (!validateInvoice()) return;
    if (!isSpecialDoc && creditLimitEval.status === 'BLOCK' && !allowOverLimit) {
      window.alert(creditLimitMessage || 'Credit limit exceeded.');
      return;
    }
    const savedInvoice = isSpecialDoc
      ? constructInvoiceObject()
      : constructInvoiceObject(buildPaymentOverride());
    if (!initialInvoice) {
      draftService.clearInvoiceDraft(effectiveInvoiceType);
    }
    const paymentChanged = Boolean(
      initialInvoice && hasInvoicePaymentChanged(initialInvoice, savedInvoice)
    );
    onSave(savedInvoice, paymentChanged ? { paymentChanged: true } : undefined);
  }, [
    validateInvoice,
    isSpecialDoc,
    creditLimitEval.status,
    allowOverLimit,
    creditLimitMessage,
    constructInvoiceObject,
    buildPaymentOverride,
    onSave,
    initialInvoice,
    effectiveInvoiceType,
  ]);

  // "Pay & Save" from Action Dock: opens Payment Modal (special docs only)
  const handleOpenPaymentModal = useCallback(() => {
    if (!isSpecialDoc) return;
    if (!validateInvoice()) return;
    setIsPaymentModalOpen(true);
  }, [isSpecialDoc, validateInvoice]);

  // Confirm payment callback from InvoicePaymentModal
  const handleConfirmPayment = useCallback(
    (
      paymentData: {
        paymentMode: PaymentMode;
        paymentStatus: PaymentStatus;
        paidAmount: number;
        balanceAmount: number;
        paymentSplits: PaymentSplit[];
        paymentNotes?: string;
      },
      andPrint = false
    ) => {
      const paidInvoice = constructInvoiceObject(paymentData);
      if (!initialInvoice) {
        draftService.clearInvoiceDraft(effectiveInvoiceType);
      }
      setIsPaymentModalOpen(false);
      onSave(paidInvoice, { openPrint: andPrint, paymentChanged: true });
      if (andPrint) {
        setPreviewInvoiceData(paidInvoice);
      }
    },
    [constructInvoiceObject, onSave, initialInvoice, effectiveInvoiceType]
  );

  // Global POS Keyboard Shortcuts (F2: Scanner, F8: Add Item, F9: Save, F10: Pay & Save, F12: Party Selector)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isAnySubModalOpen) return;
      if (e.key === 'F2') {
        e.preventDefault();
        setIsScannerOpen(true);
      } else if (e.key === 'F8') {
        e.preventDefault();
        handleOpenAddItem();
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleSaveInvoiceDirect();
      } else if (e.key === 'F10') {
        e.preventDefault();
        handleOpenPaymentModal();
      } else if (e.key === 'F12') {
        e.preventDefault();
        setIsPartyModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAnySubModalOpen, handleOpenAddItem, handleSaveInvoiceDirect, handleOpenPaymentModal]);

  const whatsAppPartyTotalDue = useMemo(() => {
    if (!whatsAppInvoiceData) return undefined;
    const found = parties.find(
      (p) =>
        (whatsAppInvoiceData.partyId && p.id === whatsAppInvoiceData.partyId) ||
        (p.name && p.name.trim().toLowerCase() === (whatsAppInvoiceData.partyName || '').trim().toLowerCase())
    );
    return getPartyTotalBalanceDue(found) ?? whatsAppInvoiceData.balanceAmount;
  }, [whatsAppInvoiceData, parties]);

  return (
    <div className="fixed inset-0 z-50 bg-surface flex flex-col min-h-screen overflow-x-hidden antialiased">
      {/* Main Full-Width Scrollable Workstation */}
      <main className="flex-1 flex flex-col relative w-full pt-14 pb-36 sm:pb-32 bg-surface overflow-y-auto">
        <div className="px-3 sm:px-6 py-3 flex flex-col gap-3 w-full">
          <InvoiceHeaderMeta
            onClose={handleClose}
            initialInvoice={initialInvoice}
            invoiceNumber={invoiceNumber}
            invoiceDate={invoiceDate}
            dueDate={dueDate}
            posStateCode={posStateCode}
            isGstActive={isGstActive}
            isIntraState={calcSummary.isIntraState}
            selectedParty={selectedParty}
            currentConflict={currentConflict || null}
            invoiceConflictError={invoiceConflictError}
            allInvoices={allInvoices}
            invoiceType={effectiveInvoiceType}
            autoDetectedInvoiceType={autoDetectedInvoiceType}
            isManualTypeOverride={Boolean(manualInvoiceType)}
            onInvoiceTypeChange={(val) => {
              setManualInvoiceType(val);
              if (val === 'DELIVERY_CHALLAN') {
                setDueDate(todayLocalISODate());
              }
            }}
            isRcm={isRcm}
            onRcmChange={setIsRcm}
            isCompositionScheme={company.isCompositionScheme}
            shippingAddress={shippingAddress}
            shippingPincode={shippingPincode}
            onShippingAddressChange={setShippingAddress}
            onShippingPincodeChange={setShippingPincode}
            onSelectPartyClick={() => setIsPartyModalOpen(true)}
            onClearParty={() => {
              setSelectedParty(null);
              setShippingAddress('');
              setShippingPincode('');
            }}
            onAddPartyClick={() => setIsAddPartyModalOpen(true)}
            onOpenInvoiceNumberModal={() => setIsInvoiceNumberModalOpen(true)}
            onOpenDueDateModal={() => setIsDueDateModalOpen(true)}
            onAutoFixConflict={(newNum) => {
              setInvoiceNumber(newNum);
              setInvoiceConflictError(null);
            }}
            parentInvoiceOptions={parentInvoiceOptions}
            originalInvoiceId={originalInvoiceId}
            onParentInvoiceChange={handleParentInvoiceChange}
            originalInvoiceNumber={originalInvoiceNumber}
            onOriginalInvoiceNumberChange={setOriginalInvoiceNumber}
            originalInvoiceDate={originalInvoiceDate}
            onOriginalInvoiceDateChange={setOriginalInvoiceDate}
            returnReason={returnReason}
            onReturnReasonChange={setReturnReason}
            orderStatus={initialInvoice?.orderStatus || 'PENDING'}
            challanStatus={challanStatus}
            onChallanStatusChange={setChallanStatus}
            challanType={challanType}
            onChallanTypeChange={setChallanType}
            consigneeName={consigneeName}
            onConsigneeNameChange={setConsigneeName}
            vehicleNumber={vehicleNumber}
            onVehicleNumberChange={setVehicleNumber}
            transporterName={transporterName}
            onTransporterNameChange={setTransporterName}
            transporterId={transporterId}
            onTransporterIdChange={setTransporterId}
            ewayBillNumber={ewayBillNumber}
            onEwayBillNumberChange={setEwayBillNumber}
            hasRestoredDraft={hasRestoredDraft}
            hasDraftInStorage={!initialInvoice && draftService.hasInvoiceDraft(effectiveInvoiceType)}
            onSaveDraft={!initialInvoice ? handleSaveDraft : undefined}
            onRestoreDraft={!initialInvoice ? handleRestoreDraft : undefined}
            onDiscardDraft={!initialInvoice ? handleDiscardDraft : undefined}
          />

          <InvoiceLineItemsGrid
            rows={rows}
            calcItems={calcSummary.items}
            isGstActive={isGstActive}
            onAddItem={handleOpenAddItem}
            onEditItem={handleOpenEditItem}
            onOpenScanner={() => setIsScannerOpen(true)}
          />

          <DocumentTotalsSummary
            title="Invoice Summary"
            totalGrossAmount={calcSummary.totalGrossAmount}
            totalTax={calcSummary.totalTax}
            totalCgst={calcSummary.totalCgst}
            totalSgst={calcSummary.totalSgst}
            totalUtgst={calcSummary.totalUtgst}
            totalIgst={calcSummary.totalIgst}
            totalCess={isGstActive ? calcSummary.totalCess : 0}
            totalTaxableAmount={calcSummary.totalTaxableAmount}
            isIntraState={calcSummary.isIntraState}
            isGstActive={isGstActive}
            roundOff={finalRoundOff}
            shippingAmount={shippingAmount}
            onChangeShipping={setShippingAmount}
            overallDiscountAmount={overallDiscountAmount}
            overallDiscountPercent={overallDiscountPercent}
            onOpenDiscountModal={() => setIsExtraDiscountModalOpen(true)}
            onRemoveDiscount={() => setOverallDiscountPercent(0)}
            isTaxDetailsOpen={isTaxDetailsOpen}
            onToggleTaxDetails={() => setIsTaxDetailsOpen(!isTaxDetailsOpen)}
            totalUnits={Number(rows.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0).toFixed(4))}
            finalGrandTotal={finalGrandTotal}
            accentColor="secondary"
          />

          {!isSpecialDoc && (
            <PaymentSettlementDock
              paymentSplits={paymentSplits}
              autoPaymentStatus={autoPaymentStatus}
              balanceDue={balanceDue}
              onUpdateSplitMode={handleUpdateSplitMode}
              onUpdateSplitAmount={handleUpdateSplitAmount}
              onUpdateSplitAccount={handleUpdateSplitAccount}
              onAddSplitMode={handleAddSplitMode}
              onRemoveSplit={handleRemoveSplit}
              paymentModes={SALES_PAYMENT_MODES}
            />
          )}

          {!isSpecialDoc && creditLimitEval.status !== 'OK' && creditLimitMessage && (
            <div
              data-testid="credit-limit-alert"
              role="alert"
              className={`p-3 rounded-xl border text-xs flex flex-col gap-2 ${
                creditLimitEval.status === 'BLOCK'
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-900 dark:text-rose-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
              }`}
            >
              <div className="flex items-start gap-2">
                <span
                  className={`material-symbols-outlined text-[18px] flex-shrink-0 ${
                    creditLimitEval.status === 'BLOCK'
                      ? 'text-error'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {creditLimitEval.status === 'BLOCK' ? 'block' : 'warning'}
                </span>
                <span className="font-semibold leading-snug">{creditLimitMessage}</span>
              </div>
              {creditLimitEval.status === 'BLOCK' && (
                <label className="inline-flex items-center gap-2 cursor-pointer font-bold select-none pt-1 border-t border-rose-500/20">
                  <input
                    type="checkbox"
                    checked={allowOverLimit}
                    onChange={(e) => setAllowOverLimit(e.target.checked)}
                    className="w-4 h-4 rounded accent-error cursor-pointer"
                  />
                  <span>Allow over-limit sale</span>
                </label>
              )}
            </div>
          )}

          <div className="h-28 sm:h-32" aria-hidden="true" />
        </div>
      </main>

      <InvoiceActionDock
        finalGrandTotal={finalGrandTotal}
        onSaveAndPrint={isSpecialDoc ? handleSaveAndPrint : undefined}
        onSaveInvoice={handleSaveInvoiceDirect}
        onPayAndSave={isSpecialDoc ? handleOpenPaymentModal : undefined}
        hidePrintAndPay={!isSpecialDoc}
        invoiceType={effectiveInvoiceType}
      />

      {/* Select Party Modal */}
      {isPartyModalOpen && (
        <SelectPartyModal
          parties={localParties}
          onSelectParty={(p) => {
            const fresh = (p.id ? db.getParties().find((item) => item.id === p.id) : null) || p;
            setSelectedParty(fresh);
            setPosStateCode(fresh.stateCode);
            if (!shippingAddress && fresh.shippingAddress) {
              setShippingAddress(fresh.shippingAddress);
            }
            if (!shippingPincode && fresh.pincode) {
              setShippingPincode(fresh.pincode);
            }
            setIsPartyModalOpen(false);
          }}
          onClose={() => setIsPartyModalOpen(false)}
          onAddNewParty={() => {
            setIsPartyModalOpen(false);
            setIsAddPartyModalOpen(true);
          }}
        />
      )}

      {/* Add New Customer Modal directly in Invoice workflow */}
      {isAddPartyModalOpen && (
        <AddEditPartyModal
          isOpen={isAddPartyModalOpen}
          onClose={() => setIsAddPartyModalOpen(false)}
          editingParty={null}
          initialType="CUSTOMER"
          parties={localParties}
          onSave={handlePartyCreated}
        />
      )}

      {/* Camera Barcode Scanner Modal */}
      <CameraBarcodeScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={handleBarcodeScanned}
      />

      {/* Payment Settlement Modal (special docs only) */}
      {isPaymentModalOpen && isSpecialDoc && (
        <InvoicePaymentModal
          isOpen={isPaymentModalOpen && isSpecialDoc}
          onClose={() => setIsPaymentModalOpen(false)}
          finalGrandTotal={finalGrandTotal}
          invoiceNumber={invoiceNumber}
          partyName={selectedParty?.name || 'Cash Customer'}
          initialSplits={initialInvoice ? parseSplitsFromInvoice(initialInvoice, finalGrandTotal) : undefined}
          onConfirmPayment={handleConfirmPayment}
        />
      )}

      {/* Thermal POS Receipt Print Modal */}
      {previewInvoiceData && (
        <React.Suspense fallback={null}>
          <ThermalPrintModal
            invoice={previewInvoiceData}
            company={company}
            onClose={() => setPreviewInvoiceData(null)}
          />
        </React.Suspense>
      )}

      {/* WhatsApp Share Modal */}
      {whatsAppInvoiceData && (
        <WhatsAppShareModal
          isOpen={true}
          invoice={whatsAppInvoiceData}
          company={company}
          onClose={() => {
            setWhatsAppInvoiceData(null);
            onClose();
          }}
          initialBalance={whatsAppInvoiceData.balanceAmount}
          initialTotalBalanceDue={whatsAppPartyTotalDue}
          onPrint={() => setPreviewInvoiceData(whatsAppInvoiceData)}
        />
      )}

      {/* Edit Invoice Number Dialog */}
      <InvoiceNumberDateModal
        isOpen={isInvoiceNumberModalOpen}
        invoiceNumber={invoiceNumber}
        invoiceDate={invoiceDate}
        posStateCode={posStateCode}
        allInvoices={allInvoices}
        initialInvoiceId={initialInvoice?.id}
        onApply={({ invoiceNumber: newNum, invoiceDate: newDate, posStateCode: newPos }) => {
          setInvoiceNumber(newNum);
          setInvoiceDate(newDate);
          setPosStateCode(newPos);
          setInvoiceConflictError(null);
        }}
        onClose={() => setIsInvoiceNumberModalOpen(false)}
      />

      {/* Due Date Presets Dialog */}
      <DueDatePresetModal
        isOpen={isDueDateModalOpen}
        baseDate={invoiceDate}
        currentDueDate={dueDate}
        onSelectDueDate={setDueDate}
        onClose={() => setIsDueDateModalOpen(false)}
        accentColor="secondary"
      />

      {/* Extra Discount Modal */}
      <BillDiscountModal
        isOpen={isExtraDiscountModalOpen}
        overallDiscountPercent={overallDiscountPercent}
        overallDiscountAmount={overallDiscountAmount}
        taxableBaseAmount={preOverallDiscountTaxableAmount}
        onApplyDiscountPercent={setOverallDiscountPercent}
        onClose={() => setIsExtraDiscountModalOpen(false)}
      />

      {/* Add / Edit Bill Item Modal */}
      <InvoiceItemModal
        isOpen={isItemModalOpen}
        onClose={() => {
          setIsItemModalOpen(false);
          setEditingRowIndex(null);
        }}
        initialItem={
          editingRowIndex !== null && editingRowIndex >= 0 && editingRowIndex < rows.length
            ? rows[editingRowIndex]
            : null
        }
        onSaveItem={handleSaveItemModal}
        onDeleteItem={editingRowIndex !== null ? handleDeleteItemModal : undefined}
        itemsCatalog={catalog}
        onItemCreated={handleItemCreated}
        isIntraState={calcSummary.isIntraState}
        isGstActive={isGstActive}
      />
    </div>
  );
};
