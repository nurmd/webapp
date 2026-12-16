import {
  DatabaseBackupBundle,
  DatabaseBackupData,
  DatabaseBackupCounts,
  computeBackupChecksum,
  generateBackupFilename,
  validateBackupBundle,
} from '../../core/backup/backupEngine.ts';
import { pouch } from '../pouchdb.ts';
import { auditTrail, AuditRecord } from '../auditTrail.ts';
import { redactSyncUrl } from '../../core/utils/syncUrl.ts';
import { UnitSetting } from './unitSettings.ts';
import { STORAGE_KEYS } from './storageEngine.ts';
import { InvoicePurchaseStorage } from './invoicePurchaseStorage.ts';
import packageJson from '../../../package.json';

const APP_VERSION = packageJson.version;

/**
 * Database Backup and Disaster Recovery domain storage.
 * Handles cryptographic checksum verification, full database bundling,
 * JSON export/download, and REPLACE/MERGE restore modes with memory cache invalidation.
 */
export class BackupRestoreStorage extends InvoicePurchaseStorage {
  createDatabaseBackup(overrides?: { auditLogs?: AuditRecord[] }): DatabaseBackupBundle {
    const company = this.getCompany();
    const settings = this.getSettings();
    const invoices = this.getInvoices();
    const purchases = this.getPurchases();
    const items = this.getItems();
    const parties = this.getParties();
    const vouchers = this.getVouchers();
    const expenses = this.getExpenses();
    const adjustments = this.getStockAdjustments();
    const bankAccounts = this.getBankAccounts();
    const cashBankTransactions = this.getCashBankTransactions();
    const auditLogs = overrides?.auditLogs
      ?? (typeof auditTrail?.getRecordsSync === 'function'
        ? auditTrail.getRecordsSync()
        : (typeof localStorage !== 'undefined'
            ? JSON.parse(localStorage.getItem('gst_audit_logs') || '[]')
            : []));
    const categories = this.getCategories();
    const partyGroups = this.getPartyGroups();
    const partyCategories = this.getPartyCategories();
    const employees = this.getEmployees();
    const employeeAttendance = this.getAttendance();
    const employeeLedger = this.getEmployeeLedger();
    const salaryPayments = this.getSalaryPayments();
    const loans = this.getLoans();
    const loanTransactions = this.getLoanTransactions();
    const units = this.getUnits();
    const allowNegativeStock = this.getAllowNegativeStock();
    const hideBuyPrices = !this.getBuyPriceVisibility();
    const rawSyncRemoteUrl = typeof pouch?.getStoredRemoteUrl === 'function'
      ? pouch.getStoredRemoteUrl()
      : '';
    const syncRemoteUrl = rawSyncRemoteUrl ? redactSyncUrl(rawSyncRemoteUrl) : '';

    const counts: DatabaseBackupCounts = {
      invoices: invoices.length,
      purchases: purchases.length,
      items: items.length,
      parties: parties.length,
      vouchers: vouchers.length,
      expenses: expenses.length,
      stockAdjustments: adjustments.length,
      bankAccounts: bankAccounts.length,
      cashBankTransactions: cashBankTransactions.length,
      auditLogs: auditLogs.length,
      categories: categories.length,
      partyGroups: partyGroups.length,
      partyCategories: partyCategories.length,
      employees: employees.length,
      employeeAttendance: employeeAttendance.length,
      employeeLedger: employeeLedger.length,
      salaryPayments: salaryPayments.length,
      loans: loans.length,
      loanTransactions: loanTransactions.length,
      units: units.length,
    };

    const data: DatabaseBackupData = {
      company,
      settings,
      invoices,
      purchases,
      items,
      parties,
      vouchers,
      expenses,
      adjustments,
      bankAccounts,
      cashBankTransactions,
      categories,
      partyGroups,
      partyCategories,
      employees,
      employeeAttendance,
      employeeLedger,
      salaryPayments,
      loans,
      loanTransactions,
      units,
      auditLogs,
      allowNegativeStock,
      hideBuyPrices,
      syncRemoteUrl: syncRemoteUrl || undefined,
    };

    const checksum = computeBackupChecksum(data);
    const totalSalesAmount = invoices.reduce((sum, inv) => sum + (inv.grandTotal || 0), 0);
    const totalPurchasesAmount = purchases.reduce((sum, p) => sum + (p.grandTotal || 0), 0);

    return {
      format: 'GST_BILLING_BACKUP',
      version: 1,
      appName: 'GST Billing & Accounting',
      appVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
      checksum,
      counts,
      metadata: {
        businessName: company.businessName,
        tradeName: company.tradeName,
        gstin: company.gstin,
        phone: company.phone,
        email: company.email,
        totalSalesAmount,
        totalPurchasesAmount,
      },
      data,
    };
  }

  async createDatabaseBackupAsync(): Promise<DatabaseBackupBundle> {
    let fullAuditLogs: AuditRecord[] | undefined;
    if (typeof auditTrail?.getAuditTrail === 'function') {
      try {
        fullAuditLogs = await auditTrail.getAuditTrail({});
      } catch (err) {
        console.warn('createDatabaseBackupAsync: auditTrail.getAuditTrail failed', err);
      }
    } else if (typeof auditTrail?.ensureLoaded === 'function') {
      try {
        await auditTrail.ensureLoaded();
      } catch (err) {
        console.warn('createDatabaseBackupAsync: auditTrail.ensureLoaded failed', err);
      }
    }
    return this.createDatabaseBackup(fullAuditLogs ? { auditLogs: fullAuditLogs } : undefined);
  }

  serializeDatabaseBackup(customBundle?: DatabaseBackupBundle): {
    bundle: DatabaseBackupBundle;
    filename: string;
    jsonStr: string;
  } {
    const bundle = customBundle || this.createDatabaseBackup();
    const filename = generateBackupFilename(bundle.metadata?.businessName || bundle.data?.company?.businessName);
    const jsonStr = JSON.stringify(bundle, null, 2);
    return { bundle, filename, jsonStr };
  }

  downloadDatabaseBackup(customBundle?: DatabaseBackupBundle): { success: boolean; filename: string; reason?: string } {
    const { filename, jsonStr } = this.serializeDatabaseBackup(customBundle);

    if (typeof window !== 'undefined' && (window as Window & { AndroidBridge?: unknown }).AndroidBridge) {
      return { success: false, filename, reason: 'ANDROID_FILE_PICKER_REQUIRED' };
    }

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return { success: true, filename };
    }

    return { success: false, filename, reason: 'DOM_UNAVAILABLE' };
  }

  async restoreDatabaseBackup(
    bundle: DatabaseBackupBundle,
    mode: 'REPLACE' | 'MERGE' = 'REPLACE'
  ): Promise<{ success: boolean; mode: 'REPLACE' | 'MERGE'; restoredCounts: Record<string, number> }> {
    const validation = validateBackupBundle(bundle);
    if (!validation.isValid || !validation.bundle) {
      throw new Error(validation.error || 'Invalid backup bundle');
    }

    const { data } = validation.bundle;

    // Snapshot pre-restore state for atomic rollback on any failure
    const snapshot = {
      company: this.getCompany(),
      settings: this.getSettings(),
      allowNegativeStock: this.getAllowNegativeStock(),
      buyPriceVisibility: this.getBuyPriceVisibility(),
      invoices: this.getInvoices(),
      purchases: this.getPurchases(),
      items: this.getItems(),
      parties: this.getParties(),
      vouchers: this.getVouchers(),
      expenses: this.getExpenses(),
      adjustments: this.getStockAdjustments(),
      bankAccounts: this.getBankAccounts(),
      cashBankTxns: this.getCashBankTransactions(),
      categories: this.getCategories(),
      partyGroups: this.getPartyGroups(),
      partyCategories: this.getPartyCategories(),
      employees: this.getEmployees(),
      employeeAttendance: this.getAttendance(),
      employeeLedger: this.getEmployeeLedger(),
      salaryPayments: this.getSalaryPayments(),
      loans: this.getLoans(),
      loanTransactions: this.getLoanTransactions(),
      units: this.getUnits(),
    };

    // Helper for merging or replacing arrays by ID.
    // In REPLACE mode: if incoming is omitted or undefined (e.g. partial backup),
    // preserve current snapshot rather than wiping the collection with an empty array.
    const mergeCollection = <T extends { id: string }>(current: T[], incoming?: T[]): T[] => {
      if (incoming === undefined || !Array.isArray(incoming)) {
        return current;
      }
      if (mode === 'REPLACE') return incoming;
      const map = new Map<string, T>();
      current.forEach((item) => map.set(item.id, item));
      incoming.forEach((item) => map.set(item.id, item));
      return Array.from(map.values());
    };

    // Strict PouchDB write and delete helpers with fallbacks for testing environments
    const putStrict = async <T extends { id?: string; code?: string }>(type: string, doc: T): Promise<void> => {
      if (typeof pouch.putDocStrict === 'function') {
        await pouch.putDocStrict(type, doc);
      } else {
        await pouch.putDoc(type, doc);
      }
    };

    const deleteStrict = async (type: string, id: string): Promise<void> => {
      if (typeof pouch.deleteDocStrict === 'function') {
        await pouch.deleteDocStrict(type, id);
      } else {
        await pouch.deleteDoc(type, id);
      }
    };

    // 1. Company Profile & Settings
    const finalCompany = (mode === 'REPLACE' || !snapshot.company.gstin) && data.company
      ? data.company
      : snapshot.company;

    let finalSettings = snapshot.settings;
    if (data.settings) {
      const {
        printingSettings: _p1,
        printerWidth: _p2,
        printerType: _p3,
        bluetoothPrinterAddress: _p4,
        showBuyPricesGlobally: _p5,
        ...syncable
      } = data.settings as unknown as Record<string, unknown>;
      finalSettings = {
        ...snapshot.settings,
        ...(syncable as Record<string, unknown>),
        company: finalCompany,
        updatedAt: new Date().toISOString(),
      };
    }

    // 2. Collections
    const finalInvoices = mergeCollection(snapshot.invoices, data.invoices);
    const finalPurchases = mergeCollection(snapshot.purchases, data.purchases);
    const finalItems = mergeCollection(snapshot.items, data.items);
    const finalParties = mergeCollection(snapshot.parties, data.parties);
    const finalVouchers = mergeCollection(snapshot.vouchers, data.vouchers);
    const finalExpenses = mergeCollection(snapshot.expenses, data.expenses);
    const finalAdjustments = mergeCollection(snapshot.adjustments, data.adjustments);
    const finalBankAccounts = mergeCollection(snapshot.bankAccounts, data.bankAccounts);
    const finalCashBankTxns = mergeCollection(snapshot.cashBankTxns, data.cashBankTransactions);
    const finalCategories = Array.isArray(data.categories)
      ? mergeCollection(snapshot.categories, (data.categories as { id: string }[]))
      : snapshot.categories;
    const finalPartyGroups = Array.isArray(data.partyGroups)
      ? (mode === 'REPLACE' ? data.partyGroups : mergeCollection(snapshot.partyGroups, data.partyGroups))
      : snapshot.partyGroups;
    const finalPartyCategories = Array.isArray(data.partyCategories)
      ? (mode === 'REPLACE' ? data.partyCategories : mergeCollection(snapshot.partyCategories, data.partyCategories))
      : snapshot.partyCategories;
    const finalEmployees = mergeCollection(snapshot.employees, data.employees || (mode === 'REPLACE' ? [] : undefined));
    const finalEmployeeAttendance = mergeCollection(snapshot.employeeAttendance, data.employeeAttendance || (mode === 'REPLACE' ? [] : undefined));
    const finalEmployeeLedger = mergeCollection(snapshot.employeeLedger, data.employeeLedger || (mode === 'REPLACE' ? [] : undefined));
    const finalSalaryPayments = mergeCollection(snapshot.salaryPayments, data.salaryPayments || (mode === 'REPLACE' ? [] : undefined));
    const finalLoans = mergeCollection(snapshot.loans, data.loans || (mode === 'REPLACE' ? [] : undefined));
    const finalLoanTransactions = mergeCollection(snapshot.loanTransactions, data.loanTransactions || (mode === 'REPLACE' ? [] : undefined));
    const finalUnits: UnitSetting[] = (() => {
      if (!Array.isArray(data.units) || data.units.length === 0) {
        return snapshot.units;
      }
      if (mode === 'REPLACE') {
        return data.units;
      }
      const map = new Map<string, UnitSetting>();
      snapshot.units.forEach((u) => map.set(u.id || u.code, u));
      data.units.forEach((u) => map.set(u.id || u.code, u));
      return Array.from(map.values());
    })();

    const collections: { type: string; items: { id?: string; code?: string }[]; storageKey: string }[] = [
      { type: 'invoice', items: finalInvoices, storageKey: STORAGE_KEYS.INVOICES },
      { type: 'purchase', items: finalPurchases, storageKey: STORAGE_KEYS.PURCHASES },
      { type: 'item', items: finalItems, storageKey: STORAGE_KEYS.ITEMS },
      { type: 'party', items: finalParties, storageKey: STORAGE_KEYS.PARTIES },
      { type: 'voucher', items: finalVouchers, storageKey: STORAGE_KEYS.VOUCHERS },
      { type: 'expense', items: finalExpenses, storageKey: STORAGE_KEYS.EXPENSES },
      { type: 'adjustment', items: finalAdjustments, storageKey: STORAGE_KEYS.ADJUSTMENTS },
      { type: 'bank_account', items: finalBankAccounts, storageKey: STORAGE_KEYS.BANK_ACCOUNTS },
      { type: 'cash_bank_txn', items: finalCashBankTxns, storageKey: STORAGE_KEYS.CASH_BANK_TXNS },
      { type: 'party_group', items: finalPartyGroups, storageKey: STORAGE_KEYS.PARTY_GROUPS },
      { type: 'party_category', items: finalPartyCategories, storageKey: STORAGE_KEYS.PARTY_CATEGORIES },
      { type: 'employee', items: finalEmployees, storageKey: STORAGE_KEYS.EMPLOYEES },
      { type: 'employee_attendance', items: finalEmployeeAttendance, storageKey: STORAGE_KEYS.EMPLOYEE_ATTENDANCE },
      { type: 'employee_ledger', items: finalEmployeeLedger, storageKey: STORAGE_KEYS.EMPLOYEE_LEDGER },
      { type: 'salary_payment', items: finalSalaryPayments, storageKey: STORAGE_KEYS.SALARY_PAYMENTS },
      { type: 'loan', items: finalLoans, storageKey: STORAGE_KEYS.LOANS },
      { type: 'loan_txn', items: finalLoanTransactions, storageKey: STORAGE_KEYS.LOAN_TXNS },
      { type: 'unit', items: finalUnits.map((u) => ({ ...u, id: u.id || u.code })), storageKey: STORAGE_KEYS.UNITS },
    ];

    try {
      // 3. PouchDB operations
      for (const col of collections) {
        if (mode === 'REPLACE') {
          // Read existing docs in PouchDB and strict-delete any not present in incoming array
          const existingDocs = await pouch.getAllDocs<{ id: string }>(col.type);
          const targetIds = new Set(col.items.map((it) => it.id));
          const staleDocs = (existingDocs || []).filter((d) => d && d.id && !targetIds.has(d.id));
          await Promise.all(staleDocs.map((doc) => deleteStrict(col.type, doc.id)));
        }

        // Strict-put all target items
        await Promise.all(col.items.map((item) => putStrict(col.type, item)));
      }

      // Persist Company & Settings to PouchDB directly without unawaited side-effects
      if (finalCompany) {
        await putStrict('company', { ...finalCompany, id: finalCompany.id || 'COMP-001' });
      }
      if (finalSettings) {
        await putStrict('settings', { ...finalSettings, id: finalSettings.id || 'app_settings' });
      }

      // 4. Commit to local storage state
      this.set(STORAGE_KEYS.COMPANY, finalCompany);
      this.set(STORAGE_KEYS.SETTINGS, finalSettings);
      this.set(STORAGE_KEYS.INVOICES, finalInvoices);
      this.set(STORAGE_KEYS.PURCHASES, finalPurchases);
      this.set(STORAGE_KEYS.ITEMS, finalItems);
      this.set(STORAGE_KEYS.PARTIES, finalParties);
      this.set(STORAGE_KEYS.VOUCHERS, finalVouchers);
      this.set(STORAGE_KEYS.EXPENSES, finalExpenses);
      this.set(STORAGE_KEYS.ADJUSTMENTS, finalAdjustments);
      this.set(STORAGE_KEYS.BANK_ACCOUNTS, finalBankAccounts);
      this.set(STORAGE_KEYS.CASH_BANK_TXNS, finalCashBankTxns);
      this.set(STORAGE_KEYS.EMPLOYEES, finalEmployees);
      this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, finalEmployeeAttendance);
      this.set(STORAGE_KEYS.EMPLOYEE_LEDGER, finalEmployeeLedger);
      this.set(STORAGE_KEYS.SALARY_PAYMENTS, finalSalaryPayments);
      this.set(STORAGE_KEYS.LOANS, finalLoans);
      this.set(STORAGE_KEYS.LOAN_TXNS, finalLoanTransactions);
      if (Array.isArray(data.units) && data.units.length > 0) {
        this.setUnits(finalUnits);
      }
      if (Array.isArray(finalCategories)) {
        this.set(STORAGE_KEYS.CATEGORIES, finalCategories);
      }
      if (Array.isArray(finalPartyGroups)) {
        this.set(STORAGE_KEYS.PARTY_GROUPS, finalPartyGroups);
      }
      if (Array.isArray(finalPartyCategories)) {
        this.set(STORAGE_KEYS.PARTY_CATEGORIES, finalPartyCategories);
      }
      if (data.allowNegativeStock !== undefined) {
        try {
          localStorage.setItem('gst_allow_negative_stock', data.allowNegativeStock.toString());
        } catch {}
      }
      if (data.hideBuyPrices !== undefined) {
        try {
          localStorage.setItem('gst_hide_buy_prices', data.hideBuyPrices.toString());
        } catch {}
      }

      if (mode === 'REPLACE') {
        this.clearMemoryCache();
      }
    } catch (err) {
      // Rollback on any write failure: restore localStorage state
      this.set(STORAGE_KEYS.COMPANY, snapshot.company);
      this.set(STORAGE_KEYS.SETTINGS, snapshot.settings);
      this.set(STORAGE_KEYS.INVOICES, snapshot.invoices);
      this.set(STORAGE_KEYS.PURCHASES, snapshot.purchases);
      this.set(STORAGE_KEYS.ITEMS, snapshot.items);
      this.set(STORAGE_KEYS.PARTIES, snapshot.parties);
      this.set(STORAGE_KEYS.VOUCHERS, snapshot.vouchers);
      this.set(STORAGE_KEYS.EXPENSES, snapshot.expenses);
      this.set(STORAGE_KEYS.ADJUSTMENTS, snapshot.adjustments);
      this.set(STORAGE_KEYS.BANK_ACCOUNTS, snapshot.bankAccounts);
      this.set(STORAGE_KEYS.CASH_BANK_TXNS, snapshot.cashBankTxns);
      this.set(STORAGE_KEYS.CATEGORIES, snapshot.categories);
      this.set(STORAGE_KEYS.PARTY_GROUPS, snapshot.partyGroups);
      this.set(STORAGE_KEYS.PARTY_CATEGORIES, snapshot.partyCategories);
      this.set(STORAGE_KEYS.EMPLOYEES, snapshot.employees);
      this.set(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, snapshot.employeeAttendance);
      this.set(STORAGE_KEYS.EMPLOYEE_LEDGER, snapshot.employeeLedger);
      this.set(STORAGE_KEYS.SALARY_PAYMENTS, snapshot.salaryPayments);
      this.set(STORAGE_KEYS.LOANS, snapshot.loans);
      this.set(STORAGE_KEYS.LOAN_TXNS, snapshot.loanTransactions);
      this.setUnits(snapshot.units);
      if (snapshot.allowNegativeStock !== undefined) {
        try {
          localStorage.setItem('gst_allow_negative_stock', snapshot.allowNegativeStock.toString());
        } catch {}
      }
      if (snapshot.buyPriceVisibility !== undefined) {
        try {
          localStorage.setItem('gst_hide_buy_prices', (!snapshot.buyPriceVisibility).toString());
        } catch {}
      }

      // Reconcile PouchDB back to exact snapshot state
      const snapshotCollections: { type: string; items: { id?: string; code?: string }[] }[] = [
        { type: 'invoice', items: snapshot.invoices },
        { type: 'purchase', items: snapshot.purchases },
        { type: 'item', items: snapshot.items },
        { type: 'party', items: snapshot.parties },
        { type: 'voucher', items: snapshot.vouchers },
        { type: 'expense', items: snapshot.expenses },
        { type: 'adjustment', items: snapshot.adjustments },
        { type: 'bank_account', items: snapshot.bankAccounts },
        { type: 'cash_bank_txn', items: snapshot.cashBankTxns },
        { type: 'party_group', items: snapshot.partyGroups },
        { type: 'party_category', items: snapshot.partyCategories },
        { type: 'employee', items: snapshot.employees },
        { type: 'employee_attendance', items: snapshot.employeeAttendance },
        { type: 'employee_ledger', items: snapshot.employeeLedger },
        { type: 'salary_payment', items: snapshot.salaryPayments },
        { type: 'loan', items: snapshot.loans },
        { type: 'loan_txn', items: snapshot.loanTransactions },
        { type: 'unit', items: snapshot.units.map((u) => ({ ...u, id: u.id || u.code })) },
      ];

      try {
        for (const col of snapshotCollections) {
          const liveDocs = await pouch.getAllDocs<{ id: string }>(col.type);
          const snapshotIds = new Set(col.items.map((it) => it.id));
          const foreignDocs = (liveDocs || []).filter((d) => d && d.id && !snapshotIds.has(d.id));
          await Promise.all(foreignDocs.map((d) => deleteStrict(col.type, d.id)));
          await Promise.all(col.items.map((item) => putStrict(col.type, item)));
        }

        if (snapshot.company) {
          await putStrict('company', { ...snapshot.company, id: snapshot.company.id || 'COMP-001' });
        }
        if (snapshot.settings) {
          await putStrict('settings', { ...snapshot.settings, id: snapshot.settings.id || 'app_settings' });
        }
      } catch (rollbackErr) {
        console.warn('PouchDB rollback encountered error while reconciling to snapshot:', rollbackErr);
      }

      this.clearMemoryCache();
      this.notifyListeners();
      throw err;
    }

    // 5. Restoring data must never silently open or adopt a cloud replication channel.

    // 6. Append restore event to device's immutable audit trail (without overwriting device trail)
    try {
      const auditUser = this.getAuditUser();
      auditTrail
        .logEvent({
          userId: auditUser.userId,
          userName: auditUser.userName,
          userRole: auditUser.userRole,
          actionType: 'SETTINGS_UPDATE',
          documentId: 'backup_restore',
          documentType: 'SETTINGS',
          summary: `Database restored from backup (${mode} mode, created ${validation.bundle.createdAt})`,
          newSnapshot: {
            mode,
            sourceAppVersion: validation.bundle.appVersion,
            sourceCreatedAt: validation.bundle.createdAt,
            counts: validation.bundle.counts,
          },
        })
        .catch((auditErr) => {
          console.warn('Audit trail logging failed during restore:', auditErr);
        });
    } catch (auditErr) {
      console.warn('Audit trail logging failed during restore:', auditErr);
    }

    // 7. Notify React components & Global listeners
    this.notifyListeners();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('app_db_restored', {
          detail: { mode, counts: validation.bundle.counts },
        })
      );
    }

    return {
      success: true,
      mode,
      restoredCounts: {
        invoices: finalInvoices.length,
        purchases: finalPurchases.length,
        items: finalItems.length,
        parties: finalParties.length,
        vouchers: finalVouchers.length,
        expenses: finalExpenses.length,
        adjustments: finalAdjustments.length,
        bankAccounts: finalBankAccounts.length,
        cashBankTransactions: finalCashBankTxns.length,
        partyGroups: finalPartyGroups.length,
        partyCategories: finalPartyCategories.length,
        employees: finalEmployees.length,
        employeeAttendance: finalEmployeeAttendance.length,
        employeeLedger: finalEmployeeLedger.length,
        salaryPayments: finalSalaryPayments.length,
        loans: finalLoans.length,
        loanTransactions: finalLoanTransactions.length,
        units: finalUnits.length,
      },
    };
  }
}
