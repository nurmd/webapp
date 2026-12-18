import React, { act, useState, useCallback, useRef, useMemo } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: new TestStorage(),
  writable: true,
  configurable: true,
});

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn().mockResolvedValue(undefined),
    deleteDoc: vi.fn().mockResolvedValue(undefined),
    getAllDocs: vi.fn().mockResolvedValue([]),
    getSyncState: vi.fn().mockReturnValue({ status: 'idle' }),
    syncNow: vi.fn().mockResolvedValue(undefined),
    startSync: vi.fn(),
    migrateFromLocalStorage: vi.fn().mockResolvedValue(undefined),
    subscribeDataChange: vi.fn().mockReturnValue(() => {}),
  },
}));

import { db } from '../services/db.ts';
import type { CompanyProfile } from '../models/company.ts';
import type { AppTab } from '../components/Shell/Drawer.tsx';
import { CashBankManagementView } from '../components/CashBank/CashBankManagementView.tsx';
import { BusinessReportsView } from '../components/Reports/BusinessReportsView.tsx';
import { PaymentTransactionsView } from '../components/Payments/PaymentTransactionsView.tsx';
import {
  initBackNavigation,
  resetBackNavigationForTesting,
} from '../core/utils/backNavigation.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockCompany: CompanyProfile = {
  id: 'COMP-ORIGIN',
  businessName: 'Sunrise Hardware',
  tradeName: 'Sunrise Hardware',
  gstin: '29ABCDE1234F1Z5',
  pan: 'ABCDE1234F',
  address: '123 Market Road',
  pincode: '560001',
  stateCode: '29',
  phone: '9876543210',
  email: 'test@example.com',
  invoicePrefix: 'INV-',
  isGstEnabled: true,
  isCompositionScheme: false,
};

/**
 * Mirrors App.tsx's single origin mechanism (`navigationOriginRef` +
 * `handleSelectTab` vs `handleCrossTabNavigate` + `handleOpenAccountStatement`
 * + `handleBackToOriginOrDefault`) wired to real views.
 */
const TestOriginShell: React.FC<{ initialTab?: AppTab }> = ({ initialTab = 'dashboard' }) => {
  const [activeTab, setActiveTab] = useState<AppTab>(initialTab);
  const activeTabRef = useRef<AppTab>(activeTab);
  activeTabRef.current = activeTab;
  const navigationOriginRef = useRef<AppTab | null>(null);
  const [reportsDeepLink, setReportsDeepLink] = useState<{
    report: 'bank_statement';
    accountId: string;
    datePreset: 'THIS_FY';
    returnTo: AppTab;
  } | null>(null);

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
    initBackNavigation(() => handleBackToOriginOrDefault('dashboard'));
  }, [handleBackToOriginOrDefault]);

  const navigateWithOrigin = useCallback((tab: AppTab, clearOrigin: boolean) => {
    const cur = activeTabRef.current;
    if (cur === 'reports' && tab !== 'reports') {
      setReportsDeepLink(null);
    }
    if (clearOrigin) {
      navigationOriginRef.current = null;
    } else if (tab !== cur) {
      navigationOriginRef.current = cur;
    }
    setActiveTab(tab);
  }, []);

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
    return () => handleBackToOriginOrDefault(targetTab);
  }, [reportsDeepLink, handleBackToOriginOrDefault]);

  return (
    <div>
      <div data-testid="active-tab">{activeTab}</div>
      <button type="button" data-testid="sidebar-cash-bank" onClick={() => handleSelectTab('cash_bank')}>
        Sidebar Nav
      </button>
      <button type="button" data-testid="reports-to-cash-bank" onClick={() => handleCrossTabNavigate('cash_bank')}>
        Reports Cross-Tab Cash &amp; Bank
      </button>
      <button type="button" data-testid="dashboard-quick-payment-in" onClick={() => handleCrossTabNavigate('payment_in')}>
        Quick Payment In
      </button>

      {activeTab === 'reports' && (
        <BusinessReportsView
          company={mockCompany}
          initialReportPage={reportsDeepLink?.report}
          initialAccountId={reportsDeepLink?.accountId}
          initialDatePreset={reportsDeepLink?.datePreset}
          onExitReport={handleExitReport}
          onNavigateTab={handleCrossTabNavigate}
        />
      )}

      {activeTab === 'cash_bank' && (
        <CashBankManagementView
          company={mockCompany}
          onSaveAccount={vi.fn()}
          onDeleteAccount={vi.fn()}
          onSaveTransaction={vi.fn()}
          onDeleteTransaction={vi.fn()}
          onNavigateTab={handleCrossTabNavigate}
          onBack={() => handleBackToOriginOrDefault('dashboard')}
          onOpenAccountStatement={handleOpenAccountStatement}
        />
      )}

      {activeTab === 'payment_in' && (
        <PaymentTransactionsView
          flow="IN"
          company={mockCompany}
          parties={[]}
          onSaveTransaction={vi.fn()}
          onDeleteTransaction={vi.fn()}
          onNavigateTab={handleCrossTabNavigate}
          onBack={() => handleBackToOriginOrDefault('dashboard')}
        />
      )}
    </div>
  );
};

describe('Cross-tab back navigation respects origin tab', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    db.clearMemoryCache();
    resetBackNavigationForTesting();
    db.saveBankAccount({
      id: 'ACC_BANK_1',
      accountName: 'HDFC Bank',
      accountType: 'BANK',
      openingBalance: 10000,
      isDefault: true,
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    resetBackNavigationForTesting();
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    db.clearMemoryCache();
    vi.restoreAllMocks();
  });

  const getActiveTab = () => container.querySelector('[data-testid="active-tab"]')?.textContent;

  it('Reports -> Cash & Bank Accounts link -> back -> Reports tab', async () => {
    await act(async () => {
      root.render(<TestOriginShell initialTab="reports" />);
    });
    expect(getActiveTab()).toBe('reports');

    const cashBankLink = container.querySelector('[data-testid="reports-to-cash-bank"]') as HTMLButtonElement;
    expect(cashBankLink).not.toBeNull();

    await act(async () => {
      cashBankLink.click();
    });
    expect(getActiveTab()).toBe('cash_bank');

    const backBtn = container.querySelector('button[aria-label="Back to Dashboard"]') as HTMLButtonElement;
    await act(async () => {
      backBtn.click();
    });
    expect(getActiveTab()).toBe('reports');
  });

  it('Cash & Bank -> statement -> back -> Cash & Bank (both arrow and Android hardware back)', async () => {
    await act(async () => {
      root.render(<TestOriginShell initialTab="cash_bank" />);
    });
    expect(getActiveTab()).toBe('cash_bank');

    const stmtBtn = container.querySelector('[data-testid="account-statement-ACC_BANK_1"]') as HTMLButtonElement;
    expect(stmtBtn).not.toBeNull();

    await act(async () => {
      stmtBtn.click();
    });
    expect(getActiveTab()).toBe('reports');
    expect(container.textContent).toContain('Bank Statement');

    // Back arrow returns to Cash & Bank
    const backBtn = container.querySelector('button[aria-label="Back to Reports Hub"]') as HTMLButtonElement;
    await act(async () => {
      backBtn.click();
    });
    expect(getActiveTab()).toBe('cash_bank');

    // Open statement again and test Android hardware back
    const stmtBtn2 = container.querySelector('[data-testid="account-statement-ACC_BANK_1"]') as HTMLButtonElement;
    await act(async () => {
      stmtBtn2.click();
    });
    expect(getActiveTab()).toBe('reports');

    await act(async () => {
      expect((window as any).__handleAndroidBack()).toBe(true);
    });
    expect(getActiveTab()).toBe('cash_bank');
  });

  it('Dashboard quick action -> target tab -> back -> Dashboard', async () => {
    await act(async () => {
      root.render(<TestOriginShell initialTab="dashboard" />);
    });

    const quickBtn = container.querySelector('[data-testid="dashboard-quick-payment-in"]') as HTMLButtonElement;
    await act(async () => {
      quickBtn.click();
    });
    expect(getActiveTab()).toBe('payment_in');

    const backBtn = container.querySelector('button[aria-label="Back to dashboard"]') as HTMLButtonElement;
    await act(async () => {
      backBtn.click();
    });
    expect(getActiveTab()).toBe('dashboard');
  });

  it('Plain sidebar navigation is unaffected and clears any remembered origin', async () => {
    await act(async () => {
      root.render(<TestOriginShell initialTab="reports" />);
    });

    // Cross-tab to payment_in first (sets origin = reports), then use sidebar to switch to cash_bank (clears origin)
    const quickBtn = container.querySelector('[data-testid="dashboard-quick-payment-in"]') as HTMLButtonElement;
    await act(async () => {
      quickBtn.click();
    });
    expect(getActiveTab()).toBe('payment_in');

    const sidebarBtn = container.querySelector('[data-testid="sidebar-cash-bank"]') as HTMLButtonElement;
    await act(async () => {
      sidebarBtn.click();
    });
    expect(getActiveTab()).toBe('cash_bank');

    // Back from sidebar-navigated Cash & Bank falls back to dashboard, not reports
    const backBtn = container.querySelector('button[aria-label="Back to Dashboard"]') as HTMLButtonElement;
    await act(async () => {
      backBtn.click();
    });
    expect(getActiveTab()).toBe('dashboard');
  });
});
