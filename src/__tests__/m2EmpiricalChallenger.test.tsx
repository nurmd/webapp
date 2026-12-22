import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

class MockStorage implements Storage {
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
    return Array.from(this.store.keys())[index] || null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const mockStorage = new MockStorage();
Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, writable: true, configurable: true });
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', { value: mockStorage, writable: true, configurable: true });
}

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(),
    deleteDoc: vi.fn(),
    getAllDocs: vi.fn(async () => []),
    getSyncState: vi.fn(() => ({ isSyncing: false, isOnline: true })),
    subscribeSync: vi.fn(() => () => {}),
    syncNow: vi.fn(),
    startSync: vi.fn(),
    stopSync: vi.fn(),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { HsnAutocompleteInput, loadHsnCatalog } from '../components/Common/HsnAutocompleteInput';
import { ItemFormModal } from '../components/Inventory/ItemFormModal.tsx';
import { CompanyProfile } from '../models/company.ts';
import { db } from '../services/db.ts';

const gstCompany: CompanyProfile = {
  id: 'COMP-GST',
  businessName: 'Apex Technologies Pvt Ltd',
  tradeName: 'Apex Tech',
  gstin: '27AABCU9603R1ZM',
  pan: 'AABCU9603R',
  phone: '9876543210',
  email: 'info@apex.com',
  address: '101 Tech Hub, Pune',
  pincode: '411037',
  stateCode: '27',
  isGstEnabled: true,
};

const legacyUndefCompany: CompanyProfile = {
  ...gstCompany,
  id: 'COMP-LEGACY',
  isGstEnabled: undefined,
};

describe('EMPIRICAL CHALLENGER: Milestone 2 Stress Test Suite', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockStorage.clear();
    db.saveCompany(gstCompany);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  describe('1. Dynamic Import Lifecycle & Query Performance Benchmark', () => {
    it('EMP-01: Cold render of HsnAutocompleteInput does not trigger catalog resolution or listbox display', async () => {
      await act(async () => {
        root.render(
          <HsnAutocompleteInput
            value=""
            onChange={() => {}}
            isGstEnabled={true}
          />
        );
      });

      const input = container.querySelector('input') as HTMLInputElement;
      expect(input).not.toBeNull();
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('ul[role="listbox"]')).toBeNull();
    });

    it('EMP-03: Stress input resilience - Handles special characters, unicode, regex symbols, and long strings safely', async () => {
      const searchFn = await loadHsnCatalog();
      const adversarialInputs = [
        '',
        ' ',
        '   ',
        '\\\\',
        '[][]{}()',
        '.*+?^$|',
        '(.*)',
        '<script>alert(1)</script>',
        "' OR '1'='1",
        'हिंदी',
        '💻',
        'A'.repeat(500),
        '9'.repeat(500),
      ];

      for (const input of adversarialInputs) {
        expect(() => {
          const results = searchFn(input, 15);
          expect(Array.isArray(results)).toBe(true);
        }).not.toThrow();
      }
    });
  });

  describe('3. Dynamic Mode Toggling & Legacy Compatibility', () => {
    it('EMP-TOG-01: Legacy company without isGstEnabled flag defaults to active GST', async () => {
      db.saveCompany(legacyUndefCompany);

      await act(async () => {
        root.render(
          <HsnAutocompleteInput
            value="8471"
            onChange={() => {}}
          />
        );
      });

      // When isGstEnabled is undefined, Indian GST default applies (isGstEnabled !== false => true)
      const input = container.querySelector('input');
      expect(input).not.toBeNull();
    });

    it('EMP-TOG-02: Dynamic toggle: Prop transitioning from true to false instantly unmounts without error', async () => {
      const isGst = true;

      const TestWrapper = ({ gst }: { gst: boolean }) => (
        <HsnAutocompleteInput
          value="8471"
          onChange={() => {}}
          isGstEnabled={gst}
        />
      );

      await act(async () => {
        root.render(<TestWrapper gst={true} />);
      });
      expect(container.querySelector('input')).not.toBeNull();

      // Transition to false
      await act(async () => {
        root.render(<TestWrapper gst={false} />);
      });
      expect(container.querySelector('input')).toBeNull();
      expect(container.children.length).toBe(0);

      // Transition back to true
      await act(async () => {
        root.render(<TestWrapper gst={true} />);
      });
      expect(container.querySelector('input')).not.toBeNull();
    });

    it('EMP-SAN-01: Data sanitization invariant - Submitting forms with isGstActive=false produces empty hsnSacCode', async () => {
      let savedItem: any = null;

      await act(async () => {
        root.render(
          <ItemFormModal
            isOpen={true}
            isGstActive={false}
            editingItem={null}
            onClose={() => {}}
            onSaveItem={(item) => {
              savedItem = item;
            }}
          />
        );
      });

      const nameInput = container.querySelector('input[placeholder*="Basmati Rice"]') as HTMLInputElement;
      const form = container.querySelector('form') as HTMLFormElement;

      await act(async () => {
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        nativeSetter?.call(nameInput, 'Cotton Seed Oil');
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        nameInput.dispatchEvent(new Event('change', { bubbles: true }));
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      expect(savedItem).not.toBeNull();
      expect(savedItem.hsnSacCode).toBe('');
      expect(savedItem.name).toBe('Cotton Seed Oil');
    });
  });

  describe('4. Bundle Size & Chunk Isolation Verification', () => {
    it('EMP-BUN-01: vendor-hsn-*.js exists as an isolated chunk and is separated from main entry chunk', async () => {
      const fs = await import('fs');
      const path = await import('path');

      const assetsDir = path.resolve(process.cwd(), 'dist/assets');
      expect(fs.existsSync(assetsDir)).toBe(true);

      const files = fs.readdirSync(assetsDir);

      // Find vendor-hsn chunk
      const hsnChunkFile = files.find((f) => f.startsWith('vendor-hsn-') && f.endsWith('.js'));
      expect(hsnChunkFile).toBeDefined();

      const hsnChunkPath = path.join(assetsDir, hsnChunkFile!);
      const hsnStats = fs.statSync(hsnChunkPath);
      const hsnSizeKb = hsnStats.size / 1024;
      console.log(`[EMPIRICAL BUNDLE] vendor-hsn chunk: ${hsnChunkFile} (${hsnSizeKb.toFixed(2)} kB)`);
      // 448 kB catalog
      expect(hsnSizeKb).toBeGreaterThan(400);
      expect(hsnSizeKb).toBeLessThan(500);

      // Find HsnAutocompleteInput chunk
      const inputChunkFile = files.find((f) => f.startsWith('HsnAutocompleteInput-') && f.endsWith('.js'));
      expect(inputChunkFile).toBeDefined();

      const inputChunkPath = path.join(assetsDir, inputChunkFile!);
      const inputStats = fs.statSync(inputChunkPath);
      const inputSizeKb = inputStats.size / 1024;
      console.log(`[EMPIRICAL BUNDLE] HsnAutocompleteInput chunk: ${inputChunkFile} (${inputSizeKb.toFixed(2)} kB)`);
      expect(inputSizeKb).toBeLessThan(15);

      // Find main index chunk
      const indexChunkFile = files.find((f) => f.startsWith('index-') && f.endsWith('.js'));
      expect(indexChunkFile).toBeDefined();

      const indexChunkPath = path.join(assetsDir, indexChunkFile!);
      const indexStats = fs.statSync(indexChunkPath);
      const indexSizeKb = indexStats.size / 1024;
      console.log(`[EMPIRICAL BUNDLE] Main index chunk: ${indexChunkFile} (${indexSizeKb.toFixed(2)} kB)`);
      // Main entry chunk is well below 475 kB target (bumped from 465 to accommodate the
      // IndexedDB wedge-recovery path and bounded write-queue drain).
      // Bumped 470 -> 475 by the Dashboard OTA notification card (2026-11).
      // Bumped 475 -> 495 by the global keyboard shortcuts + help modal (2026-11).
      // Bumped 495 -> 510 for nav merge + employees module growth (2026-12).
      // Bumped 510 -> 530 for loans & advances module growth (2026-12).
      // Bumped 530 -> 540 for Sprint 4 audit coverage + local date helpers (2026-12).
      // Bumped 540 -> 550 for account attribution migration and primary bank self-heal (2026-12).
      // Bumped 550 -> 560 for the three-way conflict merge engine (2026-12).
      // Bumped 560 -> 570 for split/pool receipt matching, passbook anchoring, the credit-edit repair and converted-bill price updates (2026-12-20).
      // Bumped 570 -> 580 for immutable invoice cost/profit snapshots, canonical stock valuation, and Cash & Bank virtual account visibility (2026-12-22).
      expect(indexSizeKb).toBeLessThan(580);

      // Verify that the 5,000 HSN codes are NOT bundled into index chunk
      const indexContent = fs.readFileSync(indexChunkPath, 'utf-8');
      const hsnContent = fs.readFileSync(hsnChunkPath, 'utf-8');

      // The HSN chunk contains raw HSN entries; the index chunk must not
      expect(hsnContent).toContain('84713010');
      expect(indexContent).not.toContain('84713010');
      expect(hsnContent).toContain('sub-notebook computers');
      expect(indexContent).not.toContain('sub-notebook computers');
    });
  });
});

