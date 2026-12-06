import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BottomNav } from '../components/Shell/BottomNav.tsx';
import { resetBackNavigationForTesting } from '../core/utils/backNavigation.ts';

describe('BottomNav Restock Badge & Accessibility Suite', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    resetBackNavigationForTesting();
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
  });

  it('does not render any restock badge on the Items tab', () => {
    act(() => {
      root.render(
        <BottomNav
          activeTab="dashboard"
          onSelectTab={vi.fn()}
          onNewInvoice={vi.fn()}
        />
      );
    });

    const badge = container.querySelector('[data-testid="bottom-nav-restock-badge"]');
    expect(badge).toBeNull();

    const itemsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Items')
    );
    expect(itemsBtn).toBeDefined();
    expect(itemsBtn?.getAttribute('aria-label')).toBe('Items');
  });

  it('invokes onSelectTab with inventory when Items button is clicked', () => {
    const onSelectTab = vi.fn();

    act(() => {
      root.render(
        <BottomNav
          activeTab="dashboard"
          onSelectTab={onSelectTab}
          onNewInvoice={vi.fn()}
        />
      );
    });

    const itemsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Items')
    );
    expect(itemsBtn).toBeDefined();

    act(() => {
      itemsBtn?.click();
    });

    expect(onSelectTab).toHaveBeenCalledWith('inventory');
  });

  it('marks More tab active when activeTab is settings or print_settings', () => {
    for (const activeTab of ['settings', 'print_settings'] as const) {
      act(() => {
        root.render(
          <BottomNav
            activeTab={activeTab}
            onSelectTab={vi.fn()}
            onNewInvoice={vi.fn()}
          />
        );
      });

      const moreBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('More')
      );
      expect(moreBtn).toBeDefined();
      expect(moreBtn?.className).toContain('text-emerald-700');
    }
  });
});
