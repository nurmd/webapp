import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { db } from './services/db.ts';
import { pouch } from './services/pouchdb.ts';
import { CompanyProfile } from './models/company.ts';
import { Party } from './models/party.ts';
import { InventoryItem, StockAdjustment } from './models/item.ts';
import { Invoice, PaymentSplit, PaymentMode, InvoiceType } from './models/invoice.ts';
import { PurchaseBill } from './models/purchase.ts';
import { Expense } from './models/expense.ts';
import { Voucher, PaymentAllocation, PaymentAllocationDocumentType } from './core/accounting/voucherTypes.ts';
import {
  createSalesInvoiceVoucher,
  createPurchaseInvoiceVoucher,
  createPaymentReceiptVoucher,
  createPaymentOutVoucher,
  createReversalVoucher,
  getLinkedPaymentCreatedAt,
} from './core/accounting/ledger.ts';
import {
  getOutstandingDocuments,
  allocateOldestFirst,
  validateInvoicePreSave,
  validatePurchasePreSave,
  resolveSourceVoucherSplits,
} from './core/accounting/paymentAllocation.ts';

import { Header } from './components/Shell/Header.tsx';
import { AppTab } from './components/Shell/Drawer.tsx';
import { BottomNav } from './components/Shell/BottomNav.tsx';
import { TabletSidebar } from './components/Shell/TabletSidebar.tsx';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts.ts';
const KeyboardShortcutHelpModal = React.lazy(() =>
  import('./components/Navigation/KeyboardShortcutHelpModal.tsx').then((m) => ({
    default: m.KeyboardShortcutHelpModal,
  }))
);
import {
  useCompany,
  useParties,
  useItems,
  useWalkInVirtualBalance,
} from './core/store/useDataStore.ts';

// Cold-Start Primary View (Statically imported for instant FCP)
import { DashboardView } from './components/Dashboard/DashboardView.tsx';

// Data models and utilities
import { findConflictingInvoice, getDocumentSeriesConfig, formatDocumentNumberPreview } from './core/utils/invoiceNumber.ts';
import { BankAccount, CashBankTransaction } from './models/bankAccount.ts';
import { rbac, UserProfile } from './services/rbac.ts';
import { runAccountAttributionMigration, ensurePrimaryBankDefault } from './services/db/accountAttributionMigration.ts';
import { runAllocationBalanceRepair } from './services/db/allocationBalanceRepair.ts';
import { runCreditInvoiceStaleTenderRepair } from './services/db/creditInvoiceStaleTenderRepair.ts';
import { runSplitAccountConsistencyRepair } from './services/db/splitAccountConsistencyRepair.ts';
import { updateService, AppReleaseInfo, CURRENT_APP_VERSION } from './services/updateService.ts';
import {
  shouldAutoPromptOta,
  writeNotifiedOtaVersion,
  writeSkippedOtaVersion,
  readSkippedOtaVersion,
} from './core/utils/otaPromptStorage.ts';
import { withWalkInCustomerBalance, isSystemParty } from './core/utils/systemParties.ts';
import { initBackNavigation, useBackNavigation } from './core/utils/backNavigation.ts';
import { isItemInBills, getActiveItems } from './core/utils/itemStatus.ts';
import {
  DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  getMarginAlertsAfterPurchase,
} from './core/inventory/marginAlerts.ts';
import { findDuplicateItem, findDuplicateParty } from './core/utils/entityUniqueness.ts';
import { SaveConfirmationOverlay } from './components/Common/SaveConfirmationOverlay.tsx';
import { notifyDocumentSaved } from './services/saveConfirmation.ts';

function getInvoiceKindLabel(invoiceType: InvoiceType): string {
  switch (invoiceType) {
    case 'CREDIT_NOTE':
      return 'Credit Note';
    case 'DEBIT_NOTE':
      return 'Debit Note';
    case 'SALES_ORDER':
      return 'Sales Order';
    case 'ESTIMATE':
      return 'Estimate';
    case 'DELIVERY_CHALLAN':
      return 'Delivery Challan';
    default:
      return 'Invoice';
  }
}

function getPurchaseKindLabel(purchaseType?: PurchaseBill['purchaseType']): string {
  switch (purchaseType) {
    case 'RETURN':
    case ('PURCHASE_RETURN' as PurchaseBill['purchaseType']):
      return 'Purchase Return';
    case 'PO':
      return 'Purchase Order';
    case 'CHALLAN':
      return 'Delivery Challan (inward)';
    default:
      return 'Purchase Bill';
  }
}
import { UnitConversionLockedError } from './models/item.ts';
import { ConfirmDeleteModal } from './components/Common/ConfirmDeleteModal.tsx';
import { todayLocalISODate } from './core/utils/localDate.ts';
import {
  findPartyDeleteBlock,
  findBankAccountDeleteBlock,
  describeDeleteBlock,
  EntityReferencedError,
} from './core/accounting/referenceGuards.ts';
import { StorageQuotaBanner } from './components/Common/StorageQuotaBanner.tsx';
import { preloadAllModalsOnIdle } from './core/utils/modalPreload.ts';
import { PaymentModalProvider } from './components/Payments/PaymentModalContext.tsx';


// Secondary Views (Dynamic Code-Splitting with named-export unwrapping)
const BusinessReportsView = React.lazy(() =>
  import('./components/Reports/BusinessReportsView.tsx').then((m) => ({ default: m.BusinessReportsView }))
);
const CompanySettingsView = React.lazy(() =>
  import('./components/Settings/CompanySettingsView.tsx').then((m) => ({ default: m.CompanySettingsView }))
);
const DaybookView = React.lazy(() =>
  import('./components/Reports/DaybookView.tsx').then((m) => ({ default: m.DaybookView }))
);
const ExpensesView = React.lazy(() =>
  import('./components/Expenses/ExpensesView.tsx').then((m) => ({ default: m.ExpensesView }))
);
const EmployeesView = React.lazy(() =>
  import('./components/Employees/EmployeesView.tsx').then((m) => ({ default: m.EmployeesView }))
);
const LoansView = React.lazy(() =>
  import('./components/Loans/LoansView.tsx').then((m) => ({ default: m.LoansView }))
);
const CashBankManagementView = React.lazy(() =>
  import('./components/CashBank/CashBankManagementView.tsx').then((m) => ({ default: m.CashBankManagementView }))
);
const PrintSettingsView = React.lazy(() =>
  import('./components/Settings/PrintSettingsView.tsx').then((m) => ({ default: m.PrintSettingsView }))
);
const PurchasesHubView = React.lazy(() =>
  import('./components/Purchases/PurchasesHubView.tsx').then((m) => ({ default: m.PurchasesHubView }))
);
const InventoryView = React.lazy(() =>
  import('./components/Inventory/InventoryView.tsx').then((m) => ({ default: m.InventoryView }))
);
const UnitsPricingView = React.lazy(() =>
  import('./components/Inventory/UnitsPricingView.tsx').then((m) => ({ default: m.UnitsPricingView }))
);
const PartiesView = React.lazy(() =>
  import('./components/Parties/PartiesView.tsx').then((m) => ({ default: m.PartiesView }))
);
const NavigationMenuHubView = React.lazy(() =>
  import('./components/Navigation/NavigationMenuHubView.tsx').then((m) => ({ default: m.NavigationMenuHubView }))
);
const SalesHubView = React.lazy(() =>
  import('./components/Sales/SalesHubView.tsx').then((m) => ({ default: m.SalesHubView }))
);
const QuickBillingView = React.lazy(() =>
  import('./components/POS/QuickBillingView.tsx').then((m) => ({ default: m.QuickBillingView }))
);
const QuotationsEstimatesView = React.lazy(() =>
  import('./components/Sales/QuotationsEstimatesView.tsx').then((m) => ({ default: m.QuotationsEstimatesView }))
);
const SalesOrdersView = React.lazy(() =>
  import('./components/Orders/SalesOrdersView.tsx').then((m) => ({ default: m.SalesOrdersView }))
);
const DeliveryChallansView = React.lazy(() =>
  import('./components/Challans/DeliveryChallansView.tsx').then((m) => ({ default: m.DeliveryChallansView }))
);
const SalesReturnsView = React.lazy(() =>
  import('./components/Returns/SalesReturnsView.tsx').then((m) => ({ default: m.SalesReturnsView }))
);
const PurchaseOrdersView = React.lazy(() =>
  import('./components/Orders/PurchaseOrdersView.tsx').then((m) => ({ default: m.PurchaseOrdersView }))
);
const PurchaseChallansView = React.lazy(() =>
  import('./components/Purchases/PurchaseChallansView.tsx').then((m) => ({ default: m.PurchaseChallansView }))
);
const PurchaseReturnsView = React.lazy(() =>
  import('./components/Returns/PurchaseReturnsView.tsx').then((m) => ({ default: m.PurchaseReturnsView }))
);
const PaymentTransactionsView = React.lazy(() =>
  import('./components/Payments/PaymentTransactionsView.tsx').then((m) => ({ default: m.PaymentTransactionsView }))
);

// Heavy Modals (Dynamic Code-Splitting with named-export unwrapping)
const TableGridInvoiceModal = React.lazy(() =>
  import('./components/Invoicing/TableGridInvoiceModal.tsx').then((m) => ({ default: m.TableGridInvoiceModal }))
);
const TableGridPurchaseModal = React.lazy(() =>
  import('./components/Purchases/TableGridPurchaseModal.tsx').then((m) => ({ default: m.TableGridPurchaseModal }))
);
const ThermalPrintModal = React.lazy(() =>
  import('./components/Printing/ThermalPrintModal.tsx').then((m) => ({ default: m.ThermalPrintModal }))
);
const RoleSwitchModal = React.lazy(() =>
  import('./components/Auth/RoleSwitchModal.tsx').then((m) => ({ default: m.RoleSwitchModal }))
);
const CreateInvoiceModal = React.lazy(() =>
  import('./components/Invoicing/CreateInvoiceModal.tsx').then((m) => ({ default: m.CreateInvoiceModal }))
);
const InvoicePreviewModal = React.lazy(() =>
  import('./components/Invoicing/InvoicePreviewModal.tsx').then((m) => ({ default: m.InvoicePreviewModal }))
);
const SimplifiedInvoiceModal = React.lazy(() =>
  import('./components/Invoicing/SimplifiedInvoiceModal.tsx').then((m) => ({ default: m.SimplifiedInvoiceModal }))
);
const AppUpdateModal = React.lazy(() =>
  import('./components/Update/AppUpdateModal.tsx').then((m) => ({ default: m.AppUpdateModal }))
);
const AppUpdatePrompt = React.lazy(() =>
  import('./components/Update/AppUpdatePrompt.tsx').then((m) => ({ default: m.AppUpdatePrompt }))
);

// Zero-CLS Suspense Fallbacks
const ViewLoadingSkeleton: React.FC = () => (
  <div className="w-full max-w-7xl mx-auto p-4 md:p-6 space-y-6 animate-pulse">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-2">
        <div className="h-7 w-48 bg-surface-container-high rounded-lg" />
        <div className="h-4 w-72 bg-surface-container rounded" />
      </div>
      <div className="flex gap-2">
        <div className="h-10 w-28 bg-surface-container-high rounded-xl" />
        <div className="h-10 w-32 bg-surface-container-high rounded-xl" />
      </div>
    </div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="h-24 bg-surface-container-lowest rounded-2xl p-4 border border-outline-variant/30 space-y-3">
          <div className="h-4 w-20 bg-surface-container rounded" />
          <div className="h-6 w-28 bg-surface-container-high rounded" />
        </div>
      ))}
    </div>
    <div className="h-80 bg-surface-container-lowest rounded-2xl p-6 border border-outline-variant/30 space-y-4">
      <div className="h-6 w-36 bg-surface-container rounded" />
      <div className="space-y-3 pt-2">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-10 w-full bg-surface-container-low rounded-lg" />
        ))}
      </div>
    </div>
  </div>
);

const ModalLoadingFallback: React.FC<{ title?: string }> = ({ title = 'Loading...' }) => (
  <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
    <div className="bg-surface-container-lowest text-on-surface rounded-2xl p-6 shadow-2xl border border-outline-variant/40 flex flex-col items-center gap-3 max-w-xs w-full">
      <div className="w-9 h-9 border-3 border-secondary/30 border-t-secondary rounded-full animate-spin" />
      <p className="text-sm font-semibold text-on-surface">{title}</p>
      <p className="text-xs text-on-surface-variant">Preparing interface...</p>
    </div>
  </div>
);

export function reconcileInvoiceSourceVoucher(params: {
  newInvoice: Invoice;
  existingSourceVoucher: Voucher;
  otherActiveLinked: Voucher[];
  otherAllocatedTotal: number;
  isSpecialDocument: boolean;
  isUnpaidOrCancelled: boolean;
}): void {
  const {
    newInvoice,
    existingSourceVoucher,
    otherActiveLinked,
    otherAllocatedTotal,
    isSpecialDocument,
    isUnpaidOrCancelled,
  } = params;

  if (!isSpecialDocument && existingSourceVoucher && otherActiveLinked.length === 0) {
    const newSourceAmount = Number(((newInvoice.paidAmount || 0) - otherAllocatedTotal).toFixed(2));
    if (isUnpaidOrCancelled || newSourceAmount <= 0) {
      const rev = createReversalVoucher({
        originalVoucher: existingSourceVoucher,
        reason: `Reversal of source receipt #${existingSourceVoucher.voucherNumber} for invoice #${newInvoice.invoiceNumber}`,
      });
      db.saveVoucher(rev);
      db.saveVoucher({
        ...existingSourceVoucher,
        isReversed: true,
        reversalVoucherId: rev.id,
      });
    } else {
      const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
        newSourceAmount,
        newInvoice.paymentSplits,
        newInvoice.paymentMode
      );

      const updatedSourceVoucher = createPaymentReceiptVoucher({
        voucherId: existingSourceVoucher.id,
        receiptNumber: existingSourceVoucher.voucherNumber.replace(/^VCH-RCPT-/, ''),
        date: newInvoice.date,
        customerName: newInvoice.partyName,
        customerId: newInvoice.partyId || 'ACC_CASH',
        amount: newSourceAmount,
        paymentMode: sourceMode,
        paymentSplits: sourceSplits,
        narration: `Upfront payment received for Invoice #${newInvoice.invoiceNumber}`,
      });

      const entriesSignature = (entries: Voucher['entries']) =>
        entries
          .filter((e) => e.debit > 0 && e.accountId !== 'ACC_EXPENSE_DISCOUNT')
          .map((e) => `${e.accountId}|${Number(e.debit).toFixed(2)}|${e.narration || ''}`)
          .join(';');

      const paymentDetailsChanged =
        newSourceAmount !== existingSourceVoucher.totalAmount ||
        newInvoice.date !== existingSourceVoucher.date ||
        newInvoice.partyId !== existingSourceVoucher.partyId ||
        entriesSignature(updatedSourceVoucher.entries) !== entriesSignature(existingSourceVoucher.entries);

      if (paymentDetailsChanged) {
        updatedSourceVoucher.createdAt = existingSourceVoucher.createdAt;
        updatedSourceVoucher.partyId = newInvoice.partyId;
        updatedSourceVoucher.partyName = newInvoice.partyName;
        updatedSourceVoucher.sourceDocumentType = 'INVOICE';
        updatedSourceVoucher.sourceDocumentId = newInvoice.id;
        updatedSourceVoucher.sourceDocumentNumber = newInvoice.invoiceNumber;
        updatedSourceVoucher.allocationMode = 'SOURCE_DOCUMENT';
        updatedSourceVoucher.paymentAllocations = [
          {
            documentType: 'INVOICE',
            documentId: newInvoice.id,
            documentNumber: newInvoice.invoiceNumber,
            amount: newSourceAmount,
            date: newInvoice.date,
          },
        ];

        db.savePaymentVoucher(updatedSourceVoucher, { skipDocumentUpdate: true });
      }
    }
  }
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [activeUser, setActiveUser] = useState<UserProfile>(rbac.getActiveUser());
  const [isRoleSwitchOpen, setIsRoleSwitchOpen] = useState(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isUpdatePromptOpen, setIsUpdatePromptOpen] = useState(false);

  // Dynamic OTA Update & Notification State
  const [hasUpdate, setHasUpdate] = useState<boolean>(false);
  const [latestRelease, setLatestRelease] = useState<AppReleaseInfo | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [isUpdateBannerDismissed, setIsUpdateBannerDismissed] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // React 18 Granular External Store Subscriptions (Shell-level only: Phase 2.5)
  const company = useCompany();
  const rawParties = useParties();
  const items = useItems();
  const walkInBalance = useWalkInVirtualBalance();

  const parties = useMemo(
    () => withWalkInCustomerBalance(rawParties, company.stateCode, walkInBalance),
    [rawParties, company.stateCode, walkInBalance]
  );

  // Modals state
  const [showShortcutHelp, setShowShortcutHelp] = useState(false);
  const [isStandardInvoiceOpen, setIsStandardInvoiceOpen] = useState(false);
  const [isTableGridInvoiceOpen, setIsTableGridInvoiceOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const [selectedPartyForInvoice, setSelectedPartyForInvoice] = useState<Party | null>(null);
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [printInvoice, setPrintInvoice] = useState<Invoice | null>(null);
  const [fullA4Invoice, setFullA4Invoice] = useState<Invoice | null>(null);
  const [isTableGridPurchaseOpen, setIsTableGridPurchaseOpen] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<PurchaseBill | null>(null);
  const [selectedSupplierForPurchase, setSelectedSupplierForPurchase] = useState<Party | null>(null);
  const [invoiceModalDefaultType, setInvoiceModalDefaultType] = useState<InvoiceType | undefined>(undefined);
  const [purchaseModalDefaultType, setPurchaseModalDefaultType] = useState<'BILL' | 'PO' | 'RETURN' | 'CHALLAN' | undefined>(undefined);

  // Declarative Confirm Delete Modal State
  const [deleteConfirmation, setDeleteConfirmation] = useState<{
    isOpen: boolean;
    title: string;
    description?: string;
    blockedReason?: string;
    recordName?: string;
    confirmText?: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    onConfirm: () => {},
  });

  // Dedicated Party View Navigation State (Customers vs Suppliers & Status Filter)
  const [partiesSegment, setPartiesSegment] = useState<'CUSTOMERS' | 'SUPPLIERS'>('CUSTOMERS');
  const [partiesFilter, setPartiesFilter] = useState<'ALL' | 'OVERDUE' | 'SETTLED'>('ALL');

  const handleNavigateToParties = useCallback((
    segment: 'CUSTOMERS' | 'SUPPLIERS' = 'CUSTOMERS',
    filter: 'ALL' | 'OVERDUE' | 'SETTLED' = 'ALL'
  ) => {
    setPartiesSegment(segment);
    setPartiesFilter(filter);
    setActiveTab((prevTab) => {
      if (prevTab !== 'parties') {
        previousTabRef.current = prevTab;
      }
      return 'parties';
    });
  }, []);

  // Stable refresh callback for child view onRefresh prop compatibility
  const refreshData = useCallback(() => {
    db.notifyListeners();
  }, []);

  const activeTabRef = React.useRef(activeTab);
  activeTabRef.current = activeTab;
  const previousTabRef = React.useRef<AppTab>('dashboard');
  const navigationOriginRef = React.useRef<AppTab | null>(null);
  const hasSyncedPartyBalances = React.useRef(false);

  const handleBackToOriginOrDefault = useCallback((fallbackTab: AppTab = 'dashboard'): boolean => {
    const origin = navigationOriginRef.current;
    navigationOriginRef.current = null;
    setReportsDeepLink(null);
    if (origin && origin !== activeTabRef.current) {
      setActiveTab(origin);
      return true;
    }
    if (activeTabRef.current !== fallbackTab) {
      setActiveTab(fallbackTab);
      return true;
    }
    return false;
  }, []);

  React.useEffect(() => {
    rbac.migrateLegacyPins().catch((err) => {
      console.error('Failed to migrate legacy PINs:', err);
    });
    try {
      runAccountAttributionMigration();
      ensurePrimaryBankDefault();
      runAllocationBalanceRepair();
      runCreditInvoiceStaleTenderRepair();
      runSplitAccountConsistencyRepair();
    } catch (err) {
      console.warn('Failed to run account attribution migration on startup:', err);
    }
    if (!hasSyncedPartyBalances.current) {
      hasSyncedPartyBalances.current = true;
      try {
        db.syncAllPartyBalances();
      } catch (err) {
        console.warn('Failed to sync party balances on startup:', err);
      }
    }
    preloadAllModalsOnIdle();
    initBackNavigation(() => handleBackToOriginOrDefault('dashboard'));
  }, [handleBackToOriginOrDefault]);

  // System Back Navigation for Modals and Tabs with explicit priorities
  useBackNavigation(() => {
    setIsStandardInvoiceOpen(false);
    return true;
  }, isStandardInvoiceOpen, 10);

  useBackNavigation(() => {
    setIsTableGridInvoiceOpen(false);
    setEditingInvoice(null);
    return true;
  }, isTableGridInvoiceOpen, 10);

  useBackNavigation(() => {
    setIsTableGridPurchaseOpen(false);
    setSelectedSupplierForPurchase(null);
    return true;
  }, isTableGridPurchaseOpen, 10);

  useBackNavigation(() => {
    setPreviewInvoice(null);
    return true;
  }, !!previewInvoice, 25);

  useBackNavigation(() => {
    setPrintInvoice(null);
    return true;
  }, !!printInvoice, 25);

  useBackNavigation(() => {
    setFullA4Invoice(null);
    return true;
  }, !!fullA4Invoice, 25);

  useBackNavigation(() => {
    setIsRoleSwitchOpen(false);
    return true;
  }, isRoleSwitchOpen, 25);

  useBackNavigation(() => {
    setIsUpdateModalOpen(false);
    return true;
  }, isUpdateModalOpen, 25);

  // Quick Billing POS: navigate to parent sales hub or dashboard on back
  useBackNavigation(() => {
    const fallbackTab = previousTabRef.current === 'sales' ? 'sales' : 'dashboard';
    setActiveTab(fallbackTab);
    return true;
  }, activeTab === 'pos', 10);

  React.useEffect(() => {
    // Gracefully dismiss splashscreen overlay after initial render & fonts are fully ready
    let isCancelled = false;
    let fadeTimer: NodeJS.Timeout | number;

    const dismissSplash = () => {
      if (isCancelled) return;
      const splash = document.getElementById('app-splash');
      if (splash && !splash.classList.contains('fade-out')) {
        splash.classList.add('fade-out');
        fadeTimer = setTimeout(() => {
          splash.remove();
        }, 400);
      }
    };

    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts.ready) {
      Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]).then(() => {
        requestAnimationFrame(() => {
          setTimeout(dismissSplash, 60);
        });
      }).catch(dismissSplash);
    } else {
      fadeTimer = setTimeout(dismissSplash, 600);
    }

    return () => {
      isCancelled = true;
      if (fadeTimer) clearTimeout(fadeTimer);
    };
  }, []);

  // Background silent OTA / PWA update check on mount & listen for Service Worker updates
  React.useEffect(() => {
    const unsubPwa = updateService.onPwaUpdate((info) => {
      setHasUpdate(true);
      setLatestRelease(info);
      showToast(`PWA update available from GitHub (v${info.version})!`);
    });

    updateService
      .checkForUpdates()
      .then((res) => {
        if (res.hasUpdate && res.latestRelease) {
          const detectedVersion = res.latestRelease.version;
          if (shouldAutoPromptOta(detectedVersion, { currentVersion: CURRENT_APP_VERSION })) {
            writeNotifiedOtaVersion(detectedVersion);
            setHasUpdate(true);
            setLatestRelease(res.latestRelease);
            setIsUpdatePromptOpen(true);
          } else {
            const skipped = readSkippedOtaVersion();
            const isSkipped = skipped && detectedVersion.replace(/^v/i, '') === skipped.replace(/^v/i, '');
            if (!isSkipped) {
              setHasUpdate(true);
              setLatestRelease(res.latestRelease);
            }
          }
        }
      })
      .catch(() => {});

    return () => {
      unsubPwa();
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3500);
  }, []);

  React.useEffect(() => {
    const handleToastEvent = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      if (customEvent.detail) {
        showToast(customEvent.detail);
      }
    };
    window.addEventListener('app_show_toast', handleToastEvent);
    return () => {
      window.removeEventListener('app_show_toast', handleToastEvent);
    };
  }, [showToast]);

  const handleCheckUpdate = useCallback(async (explicit: boolean = true) => {
    if (hasUpdate && latestRelease) {
      setIsUpdateModalOpen(true);
      return;
    }

    setIsCheckingUpdate(true);
    try {
      const res = await updateService.checkForUpdates();
      if (res.hasUpdate && res.latestRelease) {
        setHasUpdate(true);
        setLatestRelease(res.latestRelease);
        setIsUpdateModalOpen(true);
      } else if (res.error) {
        if (explicit) {
          showToast(`Update check failed: ${res.error}`);
        }
      } else {
        setHasUpdate(false);
        if (explicit) {
          showToast(`You are on the latest version (v${CURRENT_APP_VERSION}).`);
        }
      }
    } catch (_err) {
      if (explicit) {
        showToast('Unable to check for updates. Please verify your network connection.');
      }
    } finally {
      setIsCheckingUpdate(false);
    }
  }, [hasUpdate, latestRelease, showToast]);

  const handleCheckUpdateFromChrome = useCallback(() => {
    handleCheckUpdate(true);
  }, [handleCheckUpdate]);

  const handlePromptUpdateNow = useCallback(() => {
    setIsUpdatePromptOpen(false);
    setIsUpdateModalOpen(true);
  }, []);

  const handlePromptLater = useCallback(() => {
    setIsUpdatePromptOpen(false);
    if (latestRelease) {
      showToast(`Update available (v${latestRelease.version})`);
    }
  }, [latestRelease, showToast]);

  const handlePromptSkip = useCallback((version: string) => {
    setIsUpdatePromptOpen(false);
    writeSkippedOtaVersion(version);
    setHasUpdate(false);
    setToastMessage((cur) => (cur?.includes('Update') || cur?.includes(version) ? null : cur));
  }, []);

  const handleOpenUpdateFromDashboard = useCallback(() => {
    setIsUpdateModalOpen(true);
  }, []);

  const handleDismissUpdateBanner = useCallback(() => {
    setIsUpdateBannerDismissed(true);
  }, []);

  const handleSaveInvoice = useCallback((
    newInvoice: Invoice,
    options?: { openPreview?: boolean; openPrint?: boolean; paymentChanged?: boolean }
  ) => {
    // Enforce uniqueness of invoice number under GST compliance
    const conflict = findConflictingInvoice(newInvoice.invoiceNumber, newInvoice.id, db.getInvoices());
    if (conflict) {
      showToast(`Conflict: Invoice #${newInvoice.invoiceNumber} already exists for ${conflict.partyName} (${conflict.date}). Only unique numbers allowed.`);
      return;
    }

    // Reject if new grand total is less than the total amount currently allocated to the invoice
    const allActiveLinkedVouchers = db.getVouchers().filter(
      (v) =>
        !v.isCancelled &&
        !v.isReversed &&
        v.paymentAllocations?.some((a) => a.documentType === 'INVOICE' && a.documentId === newInvoice.id)
    );
    const totalAllocatedAmount = Number(
      allActiveLinkedVouchers
        .reduce((sum, v) => {
          const vAllocSum = (v.paymentAllocations || [])
            .filter((x) => x.documentType === 'INVOICE' && x.documentId === newInvoice.id)
            .reduce((aSum, a) => aSum + (Number(a.amount) || 0), 0);
          return sum + vAllocSum;
        }, 0)
        .toFixed(2)
    );
    if (newInvoice.grandTotal < totalAllocatedAmount - 0.01) {
      showToast(`Cannot reduce invoice grand total (₹${newInvoice.grandTotal.toFixed(2)}) below total linked payment allocations (₹${totalAllocatedAmount.toFixed(2)}). Unlink or adjust payments first.`);
      return;
    }

    const validation = validateInvoicePreSave({
      newInvoice,
      existingInvoices: db.getInvoices(),
      vouchers: db.getVouchers(),
    });
    if (!validation.valid) {
      showToast(validation.error || 'Cannot save invoice: conflicting payment allocations.');
      return;
    }

    const { isNew: isNewInvoice, existingSourceVoucher, existingRefundVoucher, otherActiveLinked, otherAllocatedTotal } = validation;

    // Detect a real party change against stored invoice and reassign linked payment vouchers
    const storedInvoice = db.getInvoices().find((i) => i.id === newInvoice.id);
    let partyMovedWithPayments = false;
    if (storedInvoice && storedInvoice.partyId !== newInvoice.partyId) {
      try {
        const reassignedCount = db.reassignLinkedPaymentParty(newInvoice.id, newInvoice.partyId || 'ACC_CASH', newInvoice.partyName || 'Retail Customer');
        if (reassignedCount > 0) {
          partyMovedWithPayments = true;
        }
      } catch (err: any) {
        showToast(err.message || 'Cannot change party on invoice with linked payments.');
        return;
      }
    }

    const isSpecialDocument =
      newInvoice.invoiceType === 'CREDIT_NOTE' ||
      newInvoice.invoiceType === 'DEBIT_NOTE';
    const isOrderOrEstimate =
      newInvoice.invoiceType === 'ESTIMATE' ||
      newInvoice.invoiceType === 'SALES_ORDER' ||
      newInvoice.invoiceType === 'DELIVERY_CHALLAN';
    const isCredit = newInvoice.paymentMode === 'CREDIT';
    const isUnpaidOrCancelled = isSpecialDocument || isOrderOrEstimate || newInvoice.isCancelled || (newInvoice.paidAmount || 0) <= 0 || isCredit;

    try {
      db.saveInvoice(newInvoice);
      notifyDocumentSaved({
        kind: getInvoiceKindLabel(newInvoice.invoiceType),
        number: newInvoice.invoiceNumber,
        amount: newInvoice.grandTotal,
      });
    } catch (err: any) {
      showToast(err.message || 'Cannot save invoice.');
      return;
    }

    // Use the settlement-normalized persisted invoice so edits to CREDIT never leak stale tenders into VCH-SAL
    const savedInvoice = db.getInvoices().find((i) => i.id === newInvoice.id) || newInvoice;

    // Auto-create Double-Entry Accounting Voucher for Sales (only for taxable sales, not quotes or orders)
    const existingVoucher = db.getVouchers().find(
      (v) =>
        !v.isReversed &&
        !v.isCancelled &&
        v.voucherType === 'SALES' &&
        !v.voucherNumber.startsWith('VCH-REV-') &&
        (v.referenceNo === savedInvoice.invoiceNumber || v.voucherNumber === `VCH-SAL-${savedInvoice.invoiceNumber}`)
    );

    if (!isOrderOrEstimate && !savedInvoice.isCancelled) {
      const voucher = createSalesInvoiceVoucher({
        id: existingVoucher?.id,
        invoiceNumber: savedInvoice.invoiceNumber,
        date: savedInvoice.date,
        customerName: savedInvoice.partyName,
        customerId: savedInvoice.partyId || 'ACC_CASH',
        taxableAmount: savedInvoice.totalTaxableAmount,
        cgstAmount: savedInvoice.totalCgst,
        sgstAmount: savedInvoice.totalSgst,
        igstAmount: savedInvoice.totalIgst,
        cessAmount: savedInvoice.totalCess,
        grandTotal: savedInvoice.grandTotal,
        isCashSale: savedInvoice.paymentMode === 'CASH',
        roundOff: savedInvoice.roundOff,
        paymentSplits: savedInvoice.paymentSplits,
      });
      db.saveVoucher(voucher);
    } else if (existingVoucher) {
      // Document was converted/edited to an estimate/order or cancelled: reverse any existing active voucher
      const rev = createReversalVoucher({
        originalVoucher: existingVoucher,
        reason: `Reversal of Sales Voucher #${existingVoucher.voucherNumber} for non-taxable/cancelled document`,
      });
      db.saveVoucher(rev);
      db.saveVoucher({
        ...existingVoucher,
        isReversed: true,
        reversalVoucherId: rev.id,
      });
    }

    if (isNewInvoice) {
      // On NEW document creation: create exactly one source voucher if paidAmount > 0
      if (!isUnpaidOrCancelled) {
        const sourceAmount = Number((newInvoice.paidAmount || 0).toFixed(2));
        const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
          sourceAmount,
          newInvoice.paymentSplits,
          newInvoice.paymentMode
        );

        const receiptVoucher = createPaymentReceiptVoucher({
          receiptNumber: `INV-${newInvoice.invoiceNumber}`,
          date: newInvoice.date,
          customerName: newInvoice.partyName,
          customerId: newInvoice.partyId || 'ACC_CASH',
          amount: sourceAmount,
          paymentMode: sourceMode,
          paymentSplits: sourceSplits,
          narration: `Upfront payment received for Invoice #${newInvoice.invoiceNumber}`,
        });

        receiptVoucher.createdAt = getLinkedPaymentCreatedAt(savedInvoice.createdAt);
        receiptVoucher.partyId = newInvoice.partyId;
        receiptVoucher.partyName = newInvoice.partyName;
        receiptVoucher.sourceDocumentType = 'INVOICE';
        receiptVoucher.sourceDocumentId = newInvoice.id;
        receiptVoucher.sourceDocumentNumber = newInvoice.invoiceNumber;
        receiptVoucher.allocationMode = 'SOURCE_DOCUMENT';
        receiptVoucher.paymentAllocations = [
          {
            documentType: 'INVOICE',
            documentId: newInvoice.id,
            documentNumber: newInvoice.invoiceNumber,
            amount: sourceAmount,
            date: newInvoice.date,
          },
        ];

        // Save voucher with skipDocumentUpdate since newInvoice already holds the paidAmount/balance
        db.savePaymentVoucher(receiptVoucher, { skipDocumentUpdate: true });
      } else if (isSpecialDocument && newInvoice.invoiceType === 'CREDIT_NOTE' && !newInvoice.originalInvoiceId && (newInvoice.paidAmount || 0) > 0) {
        // Sales Return (Credit Note) / Purchase Return (Debit Note) refund:
        // record the refund payment so it appears in the cash/bank book and party passbook.
        const refundAmount = Number((newInvoice.paidAmount || 0).toFixed(2));
        const paymentVoucher = createPaymentOutVoucher({
            voucherNumber: `CN-${newInvoice.invoiceNumber}`,
            date: newInvoice.date,
            supplierName: newInvoice.partyName,
            supplierId: newInvoice.partyId || 'ACC_CASH',
            amount: refundAmount,
            paymentMode: newInvoice.paymentMode && newInvoice.paymentMode !== 'CREDIT' ? newInvoice.paymentMode : 'CASH',
            narration: `Refund disbursed for Sales Return #${newInvoice.invoiceNumber}`,
          });
          paymentVoucher.createdAt = getLinkedPaymentCreatedAt(savedInvoice.createdAt);
          paymentVoucher.partyId = newInvoice.partyId;
          paymentVoucher.partyName = newInvoice.partyName;
          paymentVoucher.sourceDocumentType = 'CREDIT_NOTE';
          paymentVoucher.sourceDocumentId = newInvoice.id;
          paymentVoucher.sourceDocumentNumber = newInvoice.invoiceNumber;
          paymentVoucher.allocationMode = 'SOURCE_DOCUMENT';
          paymentVoucher.paymentAllocations = [
            {
              documentType: 'CREDIT_NOTE',
              documentId: newInvoice.id,
              documentNumber: newInvoice.invoiceNumber,
              amount: refundAmount,
              date: newInvoice.date,
            },
          ];
          db.savePaymentVoucher(paymentVoucher, { skipDocumentUpdate: true });
        }
    } else {
      // On EDITING an existing document:
      // Status change: Cancellation or conversion to estimate/order reverses the source voucher
      if (isOrderOrEstimate || newInvoice.isCancelled) {
        if (existingSourceVoucher && !existingSourceVoucher.isReversed) {
          const rev = createReversalVoucher({
            originalVoucher: existingSourceVoucher,
            reason: `Reversal of source receipt #${existingSourceVoucher.voucherNumber} for non-taxable/cancelled document`,
          });
          db.saveVoucher(rev);
          db.saveVoucher({
            ...existingSourceVoucher,
            isReversed: true,
            reversalVoucherId: rev.id,
          });
        }
        if (existingRefundVoucher && !existingRefundVoucher.isReversed) {
          const rev = createReversalVoucher({
            originalVoucher: existingRefundVoucher,
            reason: `Reversal of refund payment #${existingRefundVoucher.voucherNumber} for cancelled credit note #${newInvoice.invoiceNumber}`,
          });
          db.saveVoucher(rev);
          db.saveVoucher({
            ...existingRefundVoucher,
            isReversed: true,
            reversalVoucherId: rev.id,
          });
        }
      } else if (options?.paymentChanged) {
        // Only reconcile/create/update/reverse source vouchers when paymentChanged is true
        if (existingSourceVoucher) {
          reconcileInvoiceSourceVoucher({
            newInvoice: savedInvoice,
            existingSourceVoucher,
            otherActiveLinked,
            otherAllocatedTotal,
            isSpecialDocument,
            isUnpaidOrCancelled,
          });
        }
      }
      // If !options?.paymentChanged and not cancelled/order: plain save leaves linked vouchers untouched
    }

    if (savedInvoice.partyId) {
      db.recalculatePartyBalance(savedInvoice.partyId);
    }
    if (partyMovedWithPayments) {
      showToast(`Invoice party updated to ${savedInvoice.partyName} and linked payments reassigned.`);
    }
    setIsStandardInvoiceOpen(false);
    setIsTableGridInvoiceOpen(false);
    setEditingInvoice(null);
    if (options?.openPrint) {
      setPrintInvoice(savedInvoice);
    }
    if (options?.openPreview !== false) {
      setPreviewInvoice(savedInvoice);
    }
  }, [showToast]);

  const handleEditInvoice = useCallback((inv: Invoice) => {
    setEditingInvoice(inv);
    setSelectedPartyForInvoice(null);
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleCreateInvoiceForParty = useCallback((party: Party) => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(party);
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleCreatePurchaseForParty = useCallback((party: Party) => {
    setEditingPurchase(null);
    setSelectedSupplierForPurchase(party);
    setPurchaseModalDefaultType(undefined);
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleCreateGRNForParty = useCallback((party: Party) => {
    setEditingPurchase(null);
    setSelectedSupplierForPurchase(party);
    setPurchaseModalDefaultType('CHALLAN');
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleEditPurchase = useCallback((bill: PurchaseBill) => {
    setEditingPurchase(bill);
    setSelectedSupplierForPurchase(null);
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleOpenNewInvoice = useCallback(() => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(null);
    setInvoiceModalDefaultType(undefined);
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleOpenNewQuotation = useCallback(() => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(null);
    setInvoiceModalDefaultType('ESTIMATE');
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleOpenNewSalesOrder = useCallback(() => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(null);
    setInvoiceModalDefaultType('SALES_ORDER');
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleOpenNewDeliveryChallan = useCallback(() => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(null);
    setInvoiceModalDefaultType('DELIVERY_CHALLAN');
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleOpenNewSalesReturn = useCallback(() => {
    setEditingInvoice(null);
    setSelectedPartyForInvoice(null);
    setInvoiceModalDefaultType('CREDIT_NOTE');
    setIsTableGridInvoiceOpen(true);
  }, []);

  const handleOpenNewPurchaseOrder = useCallback(() => {
    setEditingPurchase(null);
    setSelectedSupplierForPurchase(null);
    setPurchaseModalDefaultType('PO');
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleOpenNewPurchaseReturn = useCallback(() => {
    setEditingPurchase(null);
    setSelectedSupplierForPurchase(null);
    setPurchaseModalDefaultType('RETURN');
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleOpenNewPurchaseChallan = useCallback(() => {
    setEditingPurchase(null);
    setSelectedSupplierForPurchase(null);
    setPurchaseModalDefaultType('CHALLAN');
    setIsTableGridPurchaseOpen(true);
  }, []);

  const handleSavePurchase = useCallback((newBill: PurchaseBill) => {
    const validation = validatePurchasePreSave({
      newBill,
      existingPurchases: db.getPurchases(),
      vouchers: db.getVouchers(),
    });
    if (!validation.valid) {
      const msg = validation.error || 'Cannot save purchase bill: conflicting payment allocations.';
      showToast(msg);
      alert(msg);
      return;
    }

    const { isNew: isNewBill, existingSourceVoucher: existingSourcePaymentVoucher, otherActiveLinked, otherAllocatedTotal } = validation;

    const isPurchaseReturn =
      newBill.purchaseType === 'RETURN' ||
      (newBill.purchaseType as string) === 'PURCHASE_RETURN';
    const isPurchaseOrder = newBill.purchaseType === 'PO';
    const isPurchaseChallan = newBill.purchaseType === 'CHALLAN';
    const isPurCredit = newBill.paymentMode === 'CREDIT';
    const isPurUnpaidOrCancelled = isPurchaseReturn || isPurchaseOrder || isPurchaseChallan || newBill.isCancelled || (newBill.paidAmount || 0) <= 0 || isPurCredit;

    const itemsBeforePurchase = db.getItems();
    db.savePurchase(newBill);
    notifyDocumentSaved({
      kind: getPurchaseKindLabel(newBill.purchaseType),
      number: newBill.billNumber,
      amount: newBill.grandTotal,
    });
    const postPurchaseMarginAlerts = getMarginAlertsAfterPurchase(
      itemsBeforePurchase,
      db.getItems(),
      DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT
    );
    if (postPurchaseMarginAlerts.length > 0) {
      showToast(
        `Margin alert: ${postPurchaseMarginAlerts.length} item(s) now below ${DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT}% margin`
      );
    }

    // Auto-create Double-Entry Accounting Voucher for Purchase (only for inward bills, not purchase orders or challans)
    const existingVoucher = db.getVouchers().find(
      (v) =>
        !v.isReversed &&
        !v.isCancelled &&
        v.voucherType === 'PURCHASE' &&
        !v.voucherNumber.startsWith('VCH-REV-') &&
        !v.voucherNumber.startsWith('VCH-RCM-') &&
        (v.referenceNo === newBill.billNumber || v.voucherNumber === `VCH-PUR-${newBill.billNumber}`)
    );

    if (!isPurchaseOrder && !isPurchaseChallan && !newBill.isCancelled) {
      const voucher = createPurchaseInvoiceVoucher({
        id: existingVoucher?.id,
        billNumber: newBill.billNumber,
        date: newBill.date,
        supplierName: newBill.supplierName,
        supplierId: newBill.supplierId,
        taxableAmount: newBill.totalTaxableAmount,
        cgstAmount: newBill.totalCgst,
        sgstAmount: newBill.totalSgst,
        igstAmount: newBill.totalIgst,
        cessAmount: newBill.totalCess,
        grandTotal: newBill.grandTotal,
        isCashPurchase: newBill.paymentMode === 'CASH',
        roundOff: newBill.roundOff,
        paymentSplits: newBill.paymentSplits,
      });
      db.saveVoucher(voucher);
    } else if (existingVoucher) {
      // Document was converted/edited to a PO or cancelled: reverse any existing active voucher
      const rev = createReversalVoucher({
        originalVoucher: existingVoucher,
        reason: `Reversal of Purchase Voucher #${existingVoucher.voucherNumber} for non-inward/cancelled bill`,
      });
      db.saveVoucher(rev);
      db.saveVoucher({
        ...existingVoucher,
        isReversed: true,
        reversalVoucherId: rev.id,
      });
    }

    if (isNewBill) {
      // On NEW bill creation: create exactly one source voucher if paidAmount > 0
      if (!isPurUnpaidOrCancelled) {
        const sourceAmount = Number((newBill.paidAmount || 0).toFixed(2));
        const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
          sourceAmount,
          newBill.paymentSplits,
          newBill.paymentMode
        );

        const rawReceiptNum = `PUR-${newBill.billNumber}`;
        const paymentVoucher = createPaymentOutVoucher({
          receiptNumber: rawReceiptNum,
          date: newBill.date,
          supplierName: newBill.supplierName,
          supplierId: newBill.supplierId || 'ACC_CASH',
          amount: sourceAmount,
          paymentMode: sourceMode,
          paymentSplits: sourceSplits,
          narration: `Upfront payment made for Bill #${newBill.billNumber}`,
        });

        paymentVoucher.createdAt = getLinkedPaymentCreatedAt(newBill.createdAt);
        paymentVoucher.partyId = newBill.supplierId;
        paymentVoucher.partyName = newBill.supplierName;
        paymentVoucher.sourceDocumentType = 'PURCHASE';
        paymentVoucher.sourceDocumentId = newBill.id;
        paymentVoucher.sourceDocumentNumber = newBill.billNumber;
        paymentVoucher.allocationMode = 'SOURCE_DOCUMENT';
        paymentVoucher.paymentAllocations = [
          {
            documentType: 'PURCHASE',
            documentId: newBill.id,
            documentNumber: newBill.billNumber,
            amount: sourceAmount,
            date: newBill.date,
          },
        ];

        db.savePaymentVoucher(paymentVoucher, { skipDocumentUpdate: true });
      }
    } else {
      // On EDITING an existing bill:
      // Purchase returns do not create or update source vouchers.
      // When other active payment vouchers exist, do not rebuild source voucher with document paymentSplits.
      if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length === 0) {
        const newSourceAmount = Number(((newBill.paidAmount || 0) - otherAllocatedTotal).toFixed(2));
        if (isPurUnpaidOrCancelled || newSourceAmount <= 0) {
          const rev = createReversalVoucher({
            originalVoucher: existingSourcePaymentVoucher,
            reason: `Reversal of source payment #${existingSourcePaymentVoucher.voucherNumber} for bill #${newBill.billNumber}`,
          });
          db.saveVoucher(rev);
          db.saveVoucher({
            ...existingSourcePaymentVoucher,
            isReversed: true,
            reversalVoucherId: rev.id,
          });
        } else if (newSourceAmount !== existingSourcePaymentVoucher.totalAmount || newBill.date !== existingSourcePaymentVoucher.date || newBill.supplierId !== existingSourcePaymentVoucher.partyId) {
          const { paymentSplits: sourceSplits, paymentMode: sourceMode } = resolveSourceVoucherSplits(
            newSourceAmount,
            newBill.paymentSplits,
            newBill.paymentMode
          );

          const rawNum = existingSourcePaymentVoucher.voucherNumber.replace(/^VCH-PYMT-/, '');
          const updatedVoucher = createPaymentOutVoucher({
            voucherId: existingSourcePaymentVoucher.id,
            receiptNumber: rawNum,
            date: newBill.date,
            supplierName: newBill.supplierName,
            supplierId: newBill.supplierId || 'ACC_CASH',
            amount: newSourceAmount,
            paymentMode: sourceMode,
            paymentSplits: sourceSplits,
            narration: `Upfront payment made for Bill #${newBill.billNumber}`,
          });

          updatedVoucher.createdAt = existingSourcePaymentVoucher.createdAt;
          updatedVoucher.partyId = newBill.supplierId;
          updatedVoucher.partyName = newBill.supplierName;
          updatedVoucher.sourceDocumentType = 'PURCHASE';
          updatedVoucher.sourceDocumentId = newBill.id;
          updatedVoucher.sourceDocumentNumber = newBill.billNumber;
          updatedVoucher.allocationMode = 'SOURCE_DOCUMENT';
          updatedVoucher.paymentAllocations = [
            {
              documentType: 'PURCHASE',
              documentId: newBill.id,
              documentNumber: newBill.billNumber,
              amount: newSourceAmount,
              date: newBill.date,
            },
          ];

          db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
        }
      } else if (!isPurchaseReturn && existingSourcePaymentVoucher && otherActiveLinked.length > 0) {
        // When other vouchers are also linked:
        // Update the source voucher's date (and narration if applicable) without recreating entries or changing the allocation amount
        if (newBill.date !== existingSourcePaymentVoucher.date) {
          const updatedVoucher: Voucher = {
            ...existingSourcePaymentVoucher,
            date: newBill.date,
            paymentAllocations: (existingSourcePaymentVoucher.paymentAllocations || []).map((a) =>
              a.documentId === newBill.id ? { ...a, date: newBill.date } : { ...a }
            ),
          };
          db.savePaymentVoucher(updatedVoucher, { skipDocumentUpdate: true });
        }
      }
    }

    if (newBill.supplierId) {
      db.recalculatePartyBalance(newBill.supplierId);
    }
  }, [showToast]);

  const handleDeleteInvoice = useCallback((id: string) => {
    if (!rbac.canDeleteInvoice(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete invoices. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const inv = db.getInvoices().find((i) => i.id === id);
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Invoice?',
      recordName: inv ? `Invoice #${inv.invoiceNumber}` : undefined,
      description: 'Are you sure you want to delete this invoice? This will restore inventory stock and recalculate party balance.',
      confirmText: 'Delete Invoice',
      onConfirm: () => {
        try {
          db.deleteInvoice(id);
          if (inv?.partyId) {
            db.recalculatePartyBalance(inv.partyId);
          }
        } catch (err: any) {
          alert(err.message || 'Cannot delete invoice.');
        }
      },
    });
  }, [activeUser.role]);

  const handleDeletePurchase = useCallback((id: string) => {
    if (!rbac.canDeletePurchase(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete purchase bills. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const bill = db.getPurchases().find((b) => b.id === id);
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Purchase Bill?',
      recordName: bill ? `Bill #${bill.billNumber}` : undefined,
      description: 'Are you sure you want to delete this purchase bill? This will revert inventory stock and recalculate party balance.',
      confirmText: 'Delete Purchase',
      onConfirm: () => {
        try {
          db.deletePurchase(id);
          if (bill?.supplierId) {
            db.recalculatePartyBalance(bill.supplierId);
          }
        } catch (err: any) {
          alert(err.message || 'Cannot delete purchase bill.');
        }
      },
    });
  }, [activeUser.role]);

  const handleSaveExpense = useCallback((newExpense: Expense) => {
    db.saveExpense(newExpense);
    notifyDocumentSaved({ kind: 'Expense', amount: newExpense.amount });
  }, []);

  const handleDeleteExpense = useCallback((id: string) => {
    if (!rbac.canDeleteExpense(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete expense vouchers. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const exp = db.getExpenses().find((e) => e.id === id);
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Expense Voucher?',
      recordName: exp ? `${exp.category}: ₹${exp.amount.toFixed(2)}` : undefined,
      description: 'Are you sure you want to delete this expense voucher? This action cannot be undone.',
      confirmText: 'Delete Expense',
      onConfirm: () => {
        db.deleteExpense(id);
      },
    });
  }, [activeUser.role]);

  const handleSaveParty = useCallback((party: Party) => {
    const dup = findDuplicateParty(party.name, db.getParties(), party.id);
    if (dup) {
      showToast('A party with this name already exists');
      return;
    }
    db.saveParty(party);
    notifyDocumentSaved({ kind: 'Party' });
  }, [showToast]);

  const handleRecordPartyPayment = useCallback((
    party: Party,
    amount: number,
    paymentMode: string,
    notes: string,
    paymentType?: 'IN' | 'OUT',
    paymentSplits?: PaymentSplit[],
    discount: number = 0,
    bankAccountId?: string,
    allocations?: PaymentAllocation[],
    allocationMode?: 'MANUAL' | 'AUTO_FIFO' | 'UNALLOCATED' | 'SOURCE_DOCUMENT',
    paymentDate?: string
  ) => {
    const isPaymentIn = paymentType ? paymentType === 'IN' : party.type === 'CUSTOMER';
    const disc = Number((discount || 0).toFixed(2));
    const totalSettled = Number((amount + disc).toFixed(2));
    const dateStr = paymentDate || todayLocalISODate();
    const docId = Date.now().toString().slice(-6);
    const bankAcc = bankAccountId ? db.getBankAccounts().find((a) => a.id === bankAccountId) : undefined;

    const receiptConfig = getDocumentSeriesConfig(company, 'PAYMENT_RECEIPT');
    const paymentConfig = getDocumentSeriesConfig(company, 'PAYMENT_VOUCHER');
    const voucherDate = new Date(dateStr);
    const receiptNumber = formatDocumentNumberPreview(receiptConfig, parseInt(docId, 10) || 1, voucherDate);
    const paymentNumber = formatDocumentNumberPreview(paymentConfig, parseInt(docId, 10) || 1, voucherDate);

    let resolvedAllocations = allocations;
    let resolvedMode = allocationMode;

    if (resolvedAllocations === undefined && resolvedMode === undefined) {
      // Legacy programmatic call without allocation params defaults to deterministic FIFO auto-allocation
      const outstanding = getOutstandingDocuments({
        partyId: party.id,
        partyName: party.name,
        documentType: isPaymentIn ? 'INVOICE' : 'PURCHASE',
        invoices: db.getInvoices(),
        purchases: db.getPurchases(),
        parties: db.getParties(),
        vouchers: db.getVouchers(),
      });
      resolvedAllocations = allocateOldestFirst(outstanding, totalSettled);
      resolvedMode = resolvedAllocations.length > 0 ? 'AUTO_FIFO' : 'UNALLOCATED';
    } else if (resolvedMode === 'UNALLOCATED' || (!resolvedAllocations || resolvedAllocations.length === 0)) {
      resolvedAllocations = [];
      resolvedMode = 'UNALLOCATED';
    }

    try {
      if (isPaymentIn) {
        const voucher = createPaymentReceiptVoucher({
          receiptNumber: receiptNumber,
          date: dateStr,
          customerName: party.name,
          customerId: party.id,
          amount,
          discount: disc,
          paymentMode,
          bankAccountId,
          bankAccountName: bankAcc?.accountName,
          paymentSplits,
          narration: notes || `Payment received from ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
        });

        voucher.partyId = party.id;
        voucher.partyName = party.name;
        voucher.paymentAllocations = resolvedAllocations;
        voucher.allocationMode = resolvedMode;

        db.savePaymentVoucher(voucher);
        notifyDocumentSaved({ kind: 'Payment Receipt', number: receiptNumber, amount });
      } else {
        const voucher = createPaymentOutVoucher({
          voucherNumber: paymentNumber,
          date: dateStr,
          supplierName: party.name,
          supplierId: party.id,
          amount,
          discount: disc,
          paymentMode,
          bankAccountId,
          bankAccountName: bankAcc?.accountName,
          paymentSplits,
          narration: notes || `Payment disbursed to ${party.name}${disc > 0 ? ` (Discount: ₹${disc.toFixed(2)})` : ''}`,
        });

        voucher.partyId = party.id;
        voucher.partyName = party.name;
        voucher.paymentAllocations = resolvedAllocations;
        voucher.allocationMode = resolvedMode;

        db.savePaymentVoucher(voucher);
        notifyDocumentSaved({ kind: 'Payment Voucher', number: paymentNumber, amount });
      }
      return true;
    } catch (err: any) {
      showToast(err.message || 'Cannot save payment voucher.');
      return false;
    }
  }, []);

  const handleDeleteParty = useCallback((id: string) => {
    if (isSystemParty(id)) {
      alert('System party cannot be deleted.');
      return;
    }
    if (!rbac.canDeleteParty(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete customer/supplier accounts. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const party = db.getParties().find((p) => p.id === id);
    const block = findPartyDeleteBlock(party || { id, name: id }, {
      invoices: db.getInvoices(),
      purchases: db.getPurchases(),
      vouchers: db.getVouchers(),
      loans: db.getLoans(),
      cashBankTxns: db.getCashBankTransactions(),
    });
    if (block) {
      setDeleteConfirmation({
        isOpen: true,
        title: 'Cannot delete party',
        recordName: party ? party.name : undefined,
        blockedReason: describeDeleteBlock(block),
        onConfirm: () => {},
      });
      return;
    }
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Party Account?',
      recordName: party ? party.name : undefined,
      description: 'Are you sure you want to delete this party? This removes them from your active contacts list.',
      confirmText: 'Delete Party',
      blockedReason: undefined,
      onConfirm: () => {
        try {
          db.deleteParty(id);
        } catch (err) {
          if (err instanceof EntityReferencedError) {
            showToast(err.message);
            return;
          }
          throw err;
        }
      },
    });
  }, [activeUser.role, showToast]);

  const activeItems = React.useMemo(() => getActiveItems(items), [items]);

  const handleSaveItem = useCallback((item: InventoryItem) => {
    const dup = findDuplicateItem(item.name, db.getItems(), item.id);
    if (dup) {
      showToast('An item with this name already exists in inventory');
      return false;
    }
    try {
      db.saveItem(item);
      notifyDocumentSaved({ kind: 'Item' });
      return true;
    } catch (err) {
      if (err instanceof UnitConversionLockedError) {
        showToast(err.message);
        return false;
      }
      throw err;
    }
  }, [showToast]);

  const handleDeleteItem = useCallback((id: string) => {
    if (!rbac.canDeleteItem(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete inventory items. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    if (isItemInBills(id, db.getInvoices(), db.getPurchases())) {
      showToast('Cannot delete: This item exists in bills. You can disable it instead.');
      return;
    }
    const item = db.getItems().find((it) => it.id === id);
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Inventory Item?',
      recordName: item ? item.name : undefined,
      description: 'Are you sure you want to delete this item? This action cannot be undone.',
      confirmText: 'Delete Item',
      onConfirm: () => {
        db.deleteItem(id);
      },
    });
  }, [activeUser.role, showToast]);

  const handleSaveAdjustment = useCallback((adj: StockAdjustment) => {
    db.saveStockAdjustment(adj);
    notifyDocumentSaved({ kind: 'Stock Adjustment' });
  }, []);

  const handleSaveCompany = useCallback((updated: CompanyProfile) => {
    if (!rbac.canEditCompanySettings(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can edit company profile and settings. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    db.saveCompany(updated);
    notifyDocumentSaved({ kind: 'Company Profile' });
  }, [activeUser.role]);

  const handleSaveBankAccount = useCallback((account: BankAccount) => {
    db.saveBankAccount(account);
    notifyDocumentSaved({ kind: 'Bank Account' });
  }, []);

  const handleDeleteBankAccount = useCallback((id: string) => {
    if (!rbac.canDeleteBankAccount(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete bank accounts. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const acc = db.getBankAccounts().find((a) => a.id === id);
    const block = findBankAccountDeleteBlock(acc || { id, accountName: id }, {
      cashBankTxns: db.getCashBankTransactions(),
      expenses: db.getExpenses(),
      purchases: db.getPurchases(),
      invoices: db.getInvoices(),
      vouchers: db.getVouchers(),
      loans: db.getLoans(),
      loanTransactions: db.getLoanTransactions(),
      salaryPayments: db.getSalaryPayments(),
    });
    if (block) {
      setDeleteConfirmation({
        isOpen: true,
        title: 'Cannot delete bank account',
        recordName: acc ? `${acc.accountName} (${acc.accountNumber})` : undefined,
        blockedReason: describeDeleteBlock(block),
        onConfirm: () => {},
      });
      return;
    }
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Bank Account?',
      recordName: acc ? `${acc.accountName} (${acc.accountNumber})` : undefined,
      description: 'Are you sure you want to delete this bank account? This action cannot be undone.',
      confirmText: 'Delete Account',
      blockedReason: undefined,
      onConfirm: () => {
        try {
          db.deleteBankAccount(id);
        } catch (err) {
          if (err instanceof EntityReferencedError) {
            showToast(err.message);
            return;
          }
          throw err;
        }
      },
    });
  }, [activeUser.role, showToast]);

  const handleSaveCashBankTxn = useCallback((txn: CashBankTransaction) => {
    db.saveCashBankTransaction(txn);
    notifyDocumentSaved({ kind: 'Cash/Bank Transaction', amount: txn.amount });
  }, []);

  const handleDeleteCashBankTxn = useCallback((id: string) => {
    if (!rbac.canDeleteCashBankTxn(activeUser.role)) {
      alert('Permission Denied: Only Business Owners can delete cash/bank transactions. Please switch user role.');
      setIsRoleSwitchOpen(true);
      return;
    }
    const txn = db.getCashBankTransactions().find((t) => t.id === id);
    setDeleteConfirmation({
      isOpen: true,
      title: 'Delete Cash/Bank Transaction?',
      recordName: txn ? `${txn.type}: ₹${txn.amount.toFixed(2)}` : undefined,
      description: 'Are you sure you want to delete this transaction? This action cannot be undone.',
      confirmText: 'Delete Transaction',
      onConfirm: () => {
        db.deleteCashBankTransaction(id);
      },
    });
  }, [activeUser.role]);

  const handleUnlinkPaymentAllocation = useCallback(
    (voucherId: string, documentType: PaymentAllocationDocumentType, documentId: string) => {
      try {
        db.unlinkPaymentAllocation(voucherId, documentType, documentId);
        const docLabel = documentType === 'INVOICE' ? 'invoice' : documentType === 'CREDIT_NOTE' ? 'credit note' : documentType === 'DEBIT_NOTE' ? 'debit note' : 'purchase bill';
        showToast(`Payment allocation for ${docLabel} unlinked.`);
      } catch (err: any) {
        showToast(err.message || 'Failed to unlink payment allocation.');
      }
    },
    [showToast]
  );

  useEffect(() => {
    const mainEl = document.getElementById('main-content-scroll');
    if (mainEl) {
      mainEl.scrollTop = 0;
    }
  }, [activeTab]);

  const [reportsDeepLink, setReportsDeepLink] = useState<{
    report: 'bank_statement';
    accountId: string;
    datePreset: 'THIS_FY';
    returnTo: AppTab;
  } | null>(null);

  // Clear reports deep link on every exit path (including global Android back navigation)
  useEffect(() => {
    if (activeTab !== 'reports' && reportsDeepLink !== null) {
      setReportsDeepLink(null);
    }
  }, [activeTab, reportsDeepLink]);

  const navigateWithOrigin = useCallback((tab: AppTab, clearOrigin: boolean) => {
    if (!rbac.canAccessTab(tab, activeUser.role)) {
      setIsRoleSwitchOpen(true);
      return;
    }
    const curTab = activeTabRef.current;
    if (curTab === 'reports' && tab !== 'reports') {
      setReportsDeepLink(null);
    }
    if (clearOrigin) {
      navigationOriginRef.current = null;
    } else if (tab !== curTab) {
      navigationOriginRef.current = curTab;
    }
    if (tab !== curTab) {
      previousTabRef.current = curTab;
    }
    setActiveTab(tab);
  }, [activeUser.role]);

  const handleSelectTab = useCallback((tab: AppTab) => {
    navigateWithOrigin(tab, true);
  }, [navigateWithOrigin]);

  const handleCrossTabNavigate = useCallback((tab: AppTab) => {
    navigateWithOrigin(tab, false);
  }, [navigateWithOrigin]);

  const handleOpenAccountStatement = useCallback((accountId: string) => {
    setReportsDeepLink({
      report: 'bank_statement',
      accountId,
      datePreset: 'THIS_FY',
      returnTo: activeTabRef.current,
    });
    navigateWithOrigin('reports', false);
  }, [navigateWithOrigin]);

  const handleExitReport = useMemo(() => {
    if (!reportsDeepLink) return undefined;
    const targetTab = reportsDeepLink.returnTo;
    return () => {
      handleBackToOriginOrDefault(targetTab);
    };
  }, [reportsDeepLink, handleBackToOriginOrDefault]);

  // Navigation Chrome Callbacks
  const handleOpenMore = useCallback(() => handleSelectTab('menu'), [handleSelectTab]);
  const handleOpenSettings = useCallback(() => handleSelectTab('settings'), [handleSelectTab]);
  const handleOpenRoleSwitch = useCallback(() => setIsRoleSwitchOpen(true), []);
  const handleCloseRoleSwitch = useCallback(() => setIsRoleSwitchOpen(false), []);
  const handleOpenShortcuts = useCallback(() => setShowShortcutHelp(true), []);
  const handleCloseShortcuts = useCallback(() => setShowShortcutHelp(false), []);
  const handleSearchClick = useCallback(() => handleSelectTab('menu'), [handleSelectTab]);
  const handleBarcodeClick = useCallback(() => handleSelectTab('pos'), [handleSelectTab]);
  const handleDashboardQuickPos = useCallback(() => {
    previousTabRef.current = 'dashboard';
    setActiveTab('pos');
  }, [setActiveTab]);
  const handleSalesQuickPos = useCallback(() => {
    previousTabRef.current = 'sales';
    setActiveTab('pos');
  }, [setActiveTab]);
  const handleOpenStandardInvoice = useCallback(() => {
    setIsStandardInvoiceOpen(true);
  }, []);
  const handleOpenTableGridInvoice = useCallback(() => {
    setEditingInvoice(null);
    setInvoiceModalDefaultType(undefined);
    setIsTableGridInvoiceOpen(true);
  }, []);
  const handleScanBarcodeClick = useCallback(() => {
    handleSelectTab('pos');
  }, [handleSelectTab]);
  const handleInventoryOpenSettings = useCallback((tab?: 'profile' | 'items' | 'general' | 'print' | 'audit') => {
    handleSelectTab('settings');
    if (tab) {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('switch_settings_tab', { detail: tab }));
      }, 50);
    }
  }, [handleSelectTab]);
  const handlePosCompleteSale = useCallback((inv: Invoice) => {
    handleSaveInvoice(inv, { openPreview: false });
  }, [handleSaveInvoice]);
  const handlePrintSettingsBack = useCallback(() => {
    setActiveTab('settings');
  }, [setActiveTab]);

  // Global Keyboard Shortcuts for Tab Navigation & Help Overlay
  const isAnyModalOpen = Boolean(
    isStandardInvoiceOpen ||
    isTableGridInvoiceOpen ||
    isTableGridPurchaseOpen ||
    editingInvoice ||
    editingPurchase ||
    previewInvoice ||
    printInvoice ||
    fullA4Invoice ||
    deleteConfirmation.isOpen ||
    isRoleSwitchOpen ||
    isUpdatePromptOpen ||
    isUpdateModalOpen
  );

  useKeyboardShortcuts({
    onNavigateTab: handleSelectTab,
    showHelp: showShortcutHelp,
    setShowHelp: setShowShortcutHelp,
    enabled: !isAnyModalOpen,
  });

  return (
    <PaymentModalProvider
      onRecordPartyPayment={handleRecordPartyPayment}
      parties={parties}
      onRefresh={refreshData}
    >
      <div className="h-screen h-[100dvh] bg-surface font-body-md text-on-surface antialiased flex flex-row overflow-hidden selection:bg-secondary-fixed selection:text-on-secondary-fixed">
      {/* Tablet / Desktop Persistent Sidebar Navigation */}
      <TabletSidebar
        activeTab={activeTab}
        company={company}
        activeUser={activeUser}
        onSelectTab={handleSelectTab}
        onOpenRoleSwitch={handleOpenRoleSwitch}
        onCheckUpdate={handleCheckUpdateFromChrome}
        hasUpdate={hasUpdate}
        latestVersion={latestRelease?.version}
        onOpenShortcuts={handleOpenShortcuts}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top App Header - Detached & Pinned at Top */}
        <div className="flex-shrink-0 z-30">
          <Header
            company={company}
            activeUser={activeUser}
            onOpenMore={handleOpenMore}
            onOpenSettings={handleOpenSettings}
            onNewInvoice={handleOpenNewInvoice}
            onSearchClick={handleSearchClick}
            onBarcodeClick={handleBarcodeClick}
            onProfileClick={handleOpenRoleSwitch}
            hasUpdate={hasUpdate}
          />
        </div>

        {/* Storage Quota Warning Banner - Detached outside scroll container */}
        <StorageQuotaBanner />

        {/* Main Working Screen Area - Rendered strictly below topbar with independent scroll containment */}
        <main id="main-content-scroll" className="flex-1 min-h-0 w-full overflow-y-auto pb-24 md:pb-8 overscroll-contain">
          <React.Suspense fallback={<ViewLoadingSkeleton />}>
        {activeTab === 'dashboard' && (
          <DashboardView
            company={company}
            items={activeItems}
            parties={parties}
            updateInfo={hasUpdate && !isUpdateBannerDismissed ? latestRelease : null}
            onOpenUpdate={handleOpenUpdateFromDashboard}
            onDismissUpdate={handleDismissUpdateBanner}
            onNewInvoice={handleOpenNewInvoice}
            onQuickPos={handleDashboardQuickPos}
            onViewInvoice={setPreviewInvoice}
            onPrintInvoice={setPrintInvoice}
            onEditInvoice={handleEditInvoice}
            onEditPurchase={handleEditPurchase}
            onRecordPartyPayment={handleRecordPartyPayment}
            onSaveParty={handleSaveParty}
            onRefresh={refreshData}
            onNavigateTab={handleCrossTabNavigate}
            onNavigateToParties={handleNavigateToParties}
          />
        )}

        {activeTab === 'pos' && (
          <QuickBillingView
            company={company}
            items={activeItems}
            parties={parties}
            onCompleteSale={handlePosCompleteSale}
            onViewInvoice={setPreviewInvoice}
          />
        )}

        {activeTab === 'sales' && (
          <SalesHubView
            company={company}
            onOpenStandardInvoice={handleOpenStandardInvoice}
            onOpenTableGridInvoice={handleOpenTableGridInvoice}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onDeleteInvoice={handleDeleteInvoice}
            onQuickPos={handleSalesQuickPos}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'payment_in' && (
          <PaymentTransactionsView
            flow="IN"
            company={company}
            parties={parties}
            onSaveTransaction={handleSaveCashBankTxn}
            onDeleteTransaction={handleDeleteCashBankTxn}
            onNavigateTab={handleCrossTabNavigate}
            onBack={() => handleBackToOriginOrDefault('dashboard')}
            onViewInvoice={setPreviewInvoice}
            onViewPurchase={handleEditPurchase}
            onRecordPartyPayment={handleRecordPartyPayment}
            onUnlinkAllocation={handleUnlinkPaymentAllocation}
          />
        )}

        {activeTab === 'quotations' && (
          <QuotationsEstimatesView
            company={company}
            onNewQuotation={handleOpenNewQuotation}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onDeleteInvoice={handleDeleteInvoice}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'sales_orders' && (
          <SalesOrdersView
            company={company}
            onNewSalesOrder={handleOpenNewSalesOrder}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onDeleteInvoice={handleDeleteInvoice}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'delivery_challans' && (
          <DeliveryChallansView
            company={company}
            onNewDeliveryChallan={handleOpenNewDeliveryChallan}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onDeleteInvoice={handleDeleteInvoice}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'sales_returns' && (
          <SalesReturnsView
            company={company}
            onNewSalesReturn={handleOpenNewSalesReturn}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onDeleteInvoice={handleDeleteInvoice}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'purchases' && (
          <PurchasesHubView
            parties={parties}
            company={company}
            itemsCatalog={activeItems}
            onSavePurchase={handleSavePurchase}
            onDeletePurchase={handleDeletePurchase}
            onEditPurchase={handleEditPurchase}
          />
        )}

        {activeTab === 'payment_out' && (
          <PaymentTransactionsView
            flow="OUT"
            company={company}
            parties={parties}
            onSaveTransaction={handleSaveCashBankTxn}
            onDeleteTransaction={handleDeleteCashBankTxn}
            onNavigateTab={handleCrossTabNavigate}
            onBack={() => handleBackToOriginOrDefault('dashboard')}
            onViewInvoice={setPreviewInvoice}
            onViewPurchase={handleEditPurchase}
            onRecordPartyPayment={handleRecordPartyPayment}
            onUnlinkAllocation={handleUnlinkPaymentAllocation}
          />
        )}

        {activeTab === 'purchase_orders' && (
          <PurchaseOrdersView
            company={company}
            onNewPurchaseOrder={handleOpenNewPurchaseOrder}
            onViewPurchase={handleEditPurchase}
            onEditPurchase={handleEditPurchase}
            onDeletePurchase={handleDeletePurchase}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'purchase_challans' && (
          <PurchaseChallansView
            company={company}
            onNewPurchaseChallan={handleOpenNewPurchaseChallan}
            onViewPurchase={handleEditPurchase}
            onEditPurchase={handleEditPurchase}
            onDeletePurchase={handleDeletePurchase}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'purchase_returns' && (
          <PurchaseReturnsView
            company={company}
            onNewPurchaseReturn={handleOpenNewPurchaseReturn}
            onViewPurchase={handleEditPurchase}
            onEditPurchase={handleEditPurchase}
            onDeletePurchase={handleDeletePurchase}
          />
        )}

        {activeTab === 'expenses' && (
          <ExpensesView
            onSaveExpense={handleSaveExpense}
            onDeleteExpense={handleDeleteExpense}
          />
        )}

        {activeTab === 'employees' && <EmployeesView />}

        {activeTab === 'loans' && <LoansView />}

        {activeTab === 'inventory' && (
          <InventoryView
            items={items}
            onSaveItem={handleSaveItem}
            onDeleteItem={handleDeleteItem}
            onSaveAdjustment={handleSaveAdjustment}
            onScanBarcodeClick={handleScanBarcodeClick}
            onViewInvoice={setPreviewInvoice}
            onOpenSettings={handleInventoryOpenSettings}
          />
        )}

        {activeTab === 'units_pricing' && (
          <UnitsPricingView
            items={items}
            onSaveItem={handleSaveItem}
            onOpenSettings={handleInventoryOpenSettings}
            isGstActive={company.isGstEnabled !== false}
          />
        )}

        {activeTab === 'parties' && (
          <PartiesView
            parties={parties}
            initialSegment={partiesSegment}
            initialStatusFilter={partiesFilter}
            onSaveParty={handleSaveParty}
            onDeleteParty={handleDeleteParty}
            onRecordPartyPayment={handleRecordPartyPayment}
            onViewInvoice={setPreviewInvoice}
            onEditInvoice={handleEditInvoice}
            onEditPurchase={handleEditPurchase}
            onCreateInvoice={handleCreateInvoiceForParty}
            onCreatePurchase={handleCreatePurchaseForParty}
            onCreateGRN={handleCreateGRNForParty}
            onRefresh={refreshData}
          />
        )}

        {activeTab === 'accounting' && (
          <DaybookView />
        )}

        {activeTab === 'cash_bank' && (
          <CashBankManagementView
            company={company}
            parties={parties}
            onViewInvoice={setPreviewInvoice}
            onViewPurchase={handleEditPurchase}
            onSaveAccount={handleSaveBankAccount}
            onDeleteAccount={handleDeleteBankAccount}
            onSaveTransaction={handleSaveCashBankTxn}
            onDeleteTransaction={handleDeleteCashBankTxn}
            onNavigateTab={handleCrossTabNavigate}
            onBack={() => handleBackToOriginOrDefault('dashboard')}
            onOpenAccountStatement={handleOpenAccountStatement}
            onUnlinkAllocation={handleUnlinkPaymentAllocation}
          />
        )}

        {activeTab === 'reports' && (
          <BusinessReportsView
            company={company}
            items={items}
            parties={parties}
            initialReportPage={reportsDeepLink?.report}
            initialAccountId={reportsDeepLink?.accountId}
            initialDatePreset={reportsDeepLink?.datePreset}
            onExitReport={handleExitReport}
            onSaveTransaction={handleSaveCashBankTxn}
            onDeleteTransaction={handleDeleteCashBankTxn}
            onNavigateTab={handleCrossTabNavigate}
            onViewInvoice={setPreviewInvoice}
            onViewPurchase={handleEditPurchase}
          />
        )}

        {activeTab === 'settings' && (
          <CompanySettingsView
            company={company}
            onSave={handleSaveCompany}
          />
        )}

        {activeTab === 'print_settings' && (
          <PrintSettingsView
            company={company}
            onBack={handlePrintSettingsBack}
          />
        )}

        {activeTab === 'menu' && (
          <NavigationMenuHubView
            company={company}
            parties={parties}
            items={items}
            onNavigate={handleSelectTab}
            onNavigateToParties={handleNavigateToParties}
            onOpenRoleSwitch={handleOpenRoleSwitch}
            onCheckUpdate={handleCheckUpdateFromChrome}
            hasUpdate={hasUpdate}
            latestVersion={latestRelease?.version}
            isCheckingUpdate={isCheckingUpdate}
          />
        )}
          </React.Suspense>
      </main>
      </div>

      {/* Modern Touch Bottom Navigation */}
      <BottomNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onNewInvoice={handleOpenNewInvoice}
      />

      {/* Modals */}
      {isStandardInvoiceOpen && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Standard Invoice..." />}>
          <CreateInvoiceModal
            company={company}
            parties={parties}
            itemsCatalog={activeItems}
            onClose={() => setIsStandardInvoiceOpen(false)}
            onSave={handleSaveInvoice}
          />
        </React.Suspense>
      )}

      {isTableGridInvoiceOpen && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Invoice Editor..." />}>
          <TableGridInvoiceModal
            company={company}
            parties={parties}
            itemsCatalog={activeItems}
            initialInvoice={editingInvoice}
            initialParty={selectedPartyForInvoice}
            defaultInvoiceType={invoiceModalDefaultType}
            onClose={() => {
              setIsTableGridInvoiceOpen(false);
              setEditingInvoice(null);
              setSelectedPartyForInvoice(null);
              setInvoiceModalDefaultType(undefined);
            }}
            onSave={(inv, opts) => {
              handleSaveInvoice(inv, opts);
              setInvoiceModalDefaultType(undefined);
            }}
            onAddNewParty={() => setActiveTab('parties')}
            onPartyCreated={handleSaveParty}
          />
        </React.Suspense>
      )}

      {isTableGridPurchaseOpen && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Purchase Entry..." />}>
          <TableGridPurchaseModal
            company={company}
            parties={parties}
            itemsCatalog={activeItems}
            initialBill={editingPurchase}
            initialSupplier={selectedSupplierForPurchase}
            defaultPurchaseType={purchaseModalDefaultType}
            onClose={() => {
              setIsTableGridPurchaseOpen(false);
              setEditingPurchase(null);
              setSelectedSupplierForPurchase(null);
              setPurchaseModalDefaultType(undefined);
            }}
            onSave={(bill) => {
              handleSavePurchase(bill);
              setIsTableGridPurchaseOpen(false);
              setEditingPurchase(null);
              setSelectedSupplierForPurchase(null);
              setPurchaseModalDefaultType(undefined);
            }}
            onAddNewParty={() => setActiveTab('parties')}
            onPartyCreated={handleSaveParty}
          />
        </React.Suspense>
      )}

      {/* Simplified Mobile Invoice Preview Modal (Home transactions, Invoice Save, etc.) */}
      {previewInvoice && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Invoice Preview..." />}>
          <SimplifiedInvoiceModal
            invoice={previewInvoice}
            company={company}
            onClose={() => setPreviewInvoice(null)}
            onEditInvoice={(inv) => {
              setPreviewInvoice(null);
              handleEditInvoice(inv);
            }}
            onDeleteInvoice={(id) => {
              setPreviewInvoice(null);
              handleDeleteInvoice(id);
            }}
            onPrintInvoice={(inv) => {
              setPrintInvoice(inv);
            }}
          />
        </React.Suspense>
      )}

      {/* Thermal POS Receipt Print Modal */}
      {printInvoice && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Print Dialog..." />}>
          <ThermalPrintModal
            invoice={printInvoice}
            company={company}
            onClose={() => setPrintInvoice(null)}
            onPrintA4={(inv) => {
              setFullA4Invoice(inv);
            }}
          />
        </React.Suspense>
      )}

      {/* Full A4 / PDF Laser Invoice Preview Modal */}
      {fullA4Invoice && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading A4 Invoice Preview..." />}>
          <InvoicePreviewModal
            invoice={fullA4Invoice}
            company={company}
            onClose={() => setFullA4Invoice(null)}
            initialViewMode="A4"
          />
        </React.Suspense>
      )}

      {/* Global Declarative Confirm Delete Modal */}
      <ConfirmDeleteModal
        isOpen={deleteConfirmation.isOpen}
        title={deleteConfirmation.title}
        recordName={deleteConfirmation.recordName}
        description={deleteConfirmation.description}
        blockedReason={deleteConfirmation.blockedReason}
        confirmText={deleteConfirmation.confirmText || 'Delete'}
        onConfirm={deleteConfirmation.onConfirm}
        onClose={() => setDeleteConfirmation((prev) => ({ ...prev, isOpen: false }))}
      />

      {/* 4-Digit PIN Security Role Switch Modal */}
      {isRoleSwitchOpen && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Security Verification..." />}>
          <RoleSwitchModal
            isOpen={isRoleSwitchOpen}
            onClose={() => setIsRoleSwitchOpen(false)}
            onRoleChanged={(newUser) => {
              setActiveUser(newUser);
              if (!rbac.canAccessTab(activeTab, newUser.role)) {
                setActiveTab('dashboard');
              }
            }}
          />
        </React.Suspense>
      )}

      {/* App Auto-Update Prompt Overlay */}
      {isUpdatePromptOpen && (
        <React.Suspense fallback={null}>
          <AppUpdatePrompt
            isOpen={isUpdatePromptOpen}
            releaseInfo={latestRelease}
            onUpdateNow={handlePromptUpdateNow}
            onLater={handlePromptLater}
            onSkip={handlePromptSkip}
            onClose={handlePromptLater}
          />
        </React.Suspense>
      )}

      {/* App Auto-Update Modal */}
      {isUpdateModalOpen && (
        <React.Suspense fallback={<ModalLoadingFallback title="Loading Update Details..." />}>
          <AppUpdateModal
            isOpen={isUpdateModalOpen}
            releaseInfo={latestRelease}
            onClose={() => setIsUpdateModalOpen(false)}
          />
        </React.Suspense>
      )}

      {/* Global Keyboard Shortcut Help Modal */}
      {showShortcutHelp && (
        <React.Suspense fallback={null}>
          <KeyboardShortcutHelpModal
            isOpen={showShortcutHelp}
            onClose={handleCloseShortcuts}
            onSelectTab={handleSelectTab}
          />
        </React.Suspense>
      )}

      {/* Save Confirmation Overlay */}
      <SaveConfirmationOverlay />

      {/* Floating Status Toast Notification */}
      {toastMessage && (
        <div
          onClick={() => {
            if (hasUpdate) setIsUpdateModalOpen(true);
          }}
          className={`fixed bottom-20 left-1/2 -translate-x-1/2 z-50 bg-neutral-900/95 text-white text-xs font-semibold px-4 py-2.5 rounded-full shadow-2xl border border-white/10 flex items-center gap-2 max-w-[90vw] animate-bounce-once ${
            hasUpdate ? 'cursor-pointer hover:bg-neutral-800 ring-2 ring-secondary/50' : ''
          }`}
        >
          <span className="material-symbols-outlined text-[18px] text-secondary">
            {hasUpdate ? 'cloud_download' : 'info'}
          </span>
          <span className="truncate">{toastMessage}</span>
          {hasUpdate && (
            <span className="bg-secondary text-on-secondary text-[10px] px-2 py-0.5 rounded-full font-bold ml-1">
              Update
            </span>
          )}
        </div>
      )}
    </div>
    </PaymentModalProvider>
  );
};
