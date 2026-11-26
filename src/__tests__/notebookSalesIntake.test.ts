// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Capacitor, CapacitorHttp } from '@capacitor/core';

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      isNativePlatform: vi.fn(() => false),
    },
    CapacitorHttp: {
      request: vi.fn(),
    },
  };
});
import {
  parseNotebookPageText,
  parseNotebookDate,
  parseNotebookQuantityAndUnit,
  normalizeNotebookExtraction,
} from '../core/salesIntake/parser.ts';
import { matchNotebookItem, matchNotebookRows } from '../core/salesIntake/matcher.ts';
import {
  groupNotebookRows,
  buildDraftInvoicesFromGroups,
  canConfirmNotebookDrafts,
} from '../core/salesIntake/grouping.ts';
import {
  saveConfirmedSalesDrafts,
  getConfirmedSalesDrafts,
  clearConfirmedSalesDrafts,
  extractNotebookPageWithGemini,
  getSalesIntakeSettings,
  GEMINI_DEFAULT_MODEL,
  SalesIntakeError,
} from '../services/salesIntakeService.ts';
import { db } from '../services/db.ts';
import { SYSTEM_WALK_IN_PARTY_ID, SYSTEM_WALK_IN_PARTY_NAME } from '../core/utils/systemParties.ts';
import type { InventoryItem } from '../models/item.ts';
import type { Party } from '../models/party.ts';
import type { CompanyProfile } from '../models/company.ts';

const SAMPLE_NOTEBOOK_PAGE = `5/11/26
1. 1pc - Thinner 1L — 80
2. 1pc - Wood primer 1L — 270
3. 1pc - RO primer 500 — 120
4. 1pc - 3" Orson — 90
5. 1/2 - Sand paper — 25
6. 1pc - Thinner — 80
7. 1pc - Premium primer — 215
8. 1pc - Paint Stainer — 100
9. 5kg - Putty — 100
10. 1pc - Wood primer 500 — 145`;

const makeItem = (over: Partial<InventoryItem>): InventoryItem => ({
  id: 'item_1',
  name: 'Thinner 1L',
  hsnSacCode: '3814',
  category: 'Paints',
  unit: 'LTR',
  salePrice: 95,
  purchasePrice: 70,
  gstRate: 18,
  currentStock: 20,
  minStockAlert: 5,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
  ...over,
});

const SAMPLE_CATALOG: InventoryItem[] = [
  makeItem({ id: 'i_thinner_1l', name: 'Thinner 1L', hsnSacCode: '3814', unit: 'LTR', salePrice: 95, gstRate: 18 }),
  makeItem({ id: 'i_wp_1l', name: 'Wood Primer 1L', hsnSacCode: '3208', unit: 'PCS', salePrice: 300, gstRate: 18 }),
  makeItem({ id: 'i_wp_500', name: 'Wood Primer 500ml', hsnSacCode: '3208', unit: 'PCS', salePrice: 160, gstRate: 18 }),
  makeItem({ id: 'i_ro_500', name: 'RO Primer 500ml', hsnSacCode: '3208', unit: 'PCS', salePrice: 135, gstRate: 18 }),
  makeItem({ id: 'i_sandpaper', name: 'Sand Paper', hsnSacCode: '6805', unit: 'PCS', salePrice: 30, gstRate: 18 }),
  makeItem({ id: 'i_putty', name: 'Wall Putty', hsnSacCode: '3214', unit: 'KGS', salePrice: 120, gstRate: 18 }),
];

const SAMPLE_PARTIES: Party[] = [
  {
    id: 'p_sharma',
    name: 'Sharma Hardware',
    type: 'CUSTOMER',
    phone: '9876543210',
    gstin: '18AABCU9603R1ZM',
    stateCode: '18',
    billingAddress: 'Guwahati',
    currentBalance: 0,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
];

const SAMPLE_COMPANY: CompanyProfile = {
  id: 'comp_1',
  businessName: 'Brahmaputra Hardware',
  gstin: '18ADHPL1415E1ZX',
  pan: 'ADHPL1415E',
  stateCode: '18',
  address: 'Guwahati',
  pincode: '781001',
  phone: '9999999999',
  email: 'test@example.com',
  invoicePrefix: 'INV/26-27/',
  isGstEnabled: true,
  isCompositionScheme: false,
};

describe('Notebook Sales Intake — Parser', () => {
  it('parses the 10-row sample notebook page with date 5/11/26', () => {
    const page = parseNotebookPageText(SAMPLE_NOTEBOOK_PAGE, 'page-1.jpg');

    expect(page.rawDateText).toBe('5/11/26');
    expect(page.invoiceDate).toBe('2026-11-05');
    expect(page.dateValid).toBe(true);
    expect(page.rows).toHaveLength(10);

    // Row 1: 1pc - Thinner 1L — 80
    expect(page.rows[0].quantity).toBe(1);
    expect(page.rows[0].unit).toBe('PCS');
    expect(page.rows[0].itemText).toBe('Thinner 1L');
    expect(page.rows[0].rate).toBe(80);
    expect(page.rows[0].rawText).toContain('Thinner 1L');

    // Row 2: 1pc - Wood primer 1L — 270
    expect(page.rows[1].rate).toBe(270);

    // Row 4: 1pc - 3" Orson — 90
    expect(page.rows[3].itemText).toBe('3" Orson');
    expect(page.rows[3].sizeVariant).toBe('3"');
    expect(page.rows[3].rate).toBe(90);

    // Row 5: 1/2 - Sand paper — 25
    expect(page.rows[4].quantity).toBe(0.5);
    expect(page.rows[4].itemText).toBe('Sand paper');
    expect(page.rows[4].rate).toBe(25);

    // Row 7: 1pc - Premium primer — 215
    expect(page.rows[6].itemText).toBe('Premium primer');
    expect(page.rows[6].rate).toBe(215);

    // Row 8: 1pc - Paint Stainer — 100
    expect(page.rows[7].itemText).toBe('Paint Stainer');
    expect(page.rows[7].rate).toBe(100);

    // Row 9: 5kg - Putty — 100
    expect(page.rows[8].quantity).toBe(5);
    expect(page.rows[8].unit).toBe('KGS');
    expect(page.rows[8].itemText).toBe('Putty');
    expect(page.rows[8].rate).toBe(100);
  });

  it('flags possible corrections and ambiguous rows without auto-applying corrections', () => {
    const ambiguousPage = parseNotebookPageText(`5/11/26
1. 1pc - Wood primer 1L — 270 (possible correction: underlined 20 near 270)
2. 1pc - 3" onson — 90 (ambiguous brand/spelling)`);
    const matched = matchNotebookRows(ambiguousPage.rows, SAMPLE_CATALOG);

    // Rate MUST stay 270 and emit POSSIBLE_CORRECTION
    expect(matched[0].rate).toBe(270);
    expect(matched[0].lineTotal).toBe(270);
    expect(matched[0].flags.some((f) => f.code === 'POSSIBLE_CORRECTION')).toBe(true);

    // Ambiguous row emits AMBIGUOUS_TEXT and stays unmatched
    expect(matched[1].flags.some((f) => f.code === 'AMBIGUOUS_TEXT')).toBe(true);
    expect(matched[1].matchStatus).toBe('UNMATCHED');
  });

  it('parses fractions, units, and invalid dates cleanly', () => {
    expect(parseNotebookQuantityAndUnit('1/2')).toEqual({ quantity: 0.5, unit: undefined });
    expect(parseNotebookQuantityAndUnit('5kg')).toEqual({ quantity: 5, unit: 'KGS' });
    expect(parseNotebookQuantityAndUnit('1 1/2 ltr')).toEqual({ quantity: 1.5, unit: 'LTR' });

    const badDate = parseNotebookDate('31/02/26');
    expect(badDate.valid).toBe(false);
    expect(badDate.issue?.code).toBe('DATE_PARSE_ISSUE');

    const normalized = normalizeNotebookExtraction({
      date: '5/11/26',
      rows: [
        {
          rawText: '1pc - Wood primer 1L — 270',
          qty: '1pc',
          item: 'Wood primer 1L',
          rate: 270,
          possibleCorrection: 'underlined 20 near 270',
        },
      ],
    });
    expect(normalized.invoiceDate).toBe('2026-11-05');
    expect(normalized.rows[0].rate).toBe(270);
    expect(normalized.rows[0].possibleCorrection).toBe('underlined 20 near 270');
  });
});

describe('Notebook Sales Intake — Matching', () => {
  it('lets catalog win for GST/HSN/unit and notebook rate win for pricing', () => {
    const page = parseNotebookPageText(SAMPLE_NOTEBOOK_PAGE);
    const matched = matchNotebookRows(page.rows, SAMPLE_CATALOG);

    // Row 1: Thinner 1L (catalog unit LTR, HSN 3814, GST 18%, catalog salePrice 95 vs notebook rate 80)
    const row1 = matched[0];
    expect(row1.matchStatus).toBe('MATCHED');
    expect(row1.matchedItem?.id).toBe('i_thinner_1l');
    expect(row1.gstRate).toBe(18);
    expect(row1.hsnSacCode).toBe('3814');
    expect(row1.unit).toBe('LTR'); // catalog unit wins
    expect(row1.rate).toBe(80); // notebook rate wins
    expect(row1.lineTotal).toBe(80);

    // Row 5: 1/2 - Sand paper — 25 -> lineTotal = 12.5
    const row5 = matched[4];
    expect(row5.matchStatus).toBe('MATCHED');
    expect(row5.matchedItem?.id).toBe('i_sandpaper');
    expect(row5.lineTotal).toBe(12.5);
  });

  it('distinguishes size variants (Wood primer 1L vs Wood primer 500)', () => {
    const m1L = matchNotebookItem(SAMPLE_CATALOG, {
      itemText: 'Wood primer 1L',
      sizeVariant: '1L',
    });
    expect(m1L.matchedItem?.id).toBe('i_wp_1l');

    const m500 = matchNotebookItem(SAMPLE_CATALOG, {
      itemText: 'Wood primer 500',
      sizeVariant: '500',
    });
    expect(m500.matchedItem?.id).toBe('i_wp_500');
  });
});

describe('Notebook Sales Intake — Grouping & Draft-Only Confirm', () => {
  beforeEach(() => {
    clearConfirmedSalesDrafts();
  });

  it('defaults unassigned rows to Walk-in Customer and supports named-customer grouping', () => {
    const page = parseNotebookPageText(SAMPLE_NOTEBOOK_PAGE);
    const matched = matchNotebookRows(page.rows, SAMPLE_CATALOG);

    // Default: all 10 rows in Walk-in Customer group
    const defaultGroups = groupNotebookRows(matched, SAMPLE_PARTIES, '2026-11-05', '18');
    expect(defaultGroups).toHaveLength(1);
    expect(defaultGroups[0].isWalkIn).toBe(true);
    expect(defaultGroups[0].partyId).toBe(SYSTEM_WALK_IN_PARTY_ID);
    expect(defaultGroups[0].partyName).toBe(SYSTEM_WALK_IN_PARTY_NAME);
    expect(defaultGroups[0].rows).toHaveLength(10);

    // Manual regroup: assign rows 0 and 1 to Sharma Hardware
    const regroupedRows = matched.map((r, i) =>
      i < 2 ? { ...r, customerId: 'p_sharma', customerName: 'Sharma Hardware' } : r
    );
    const splitGroups = groupNotebookRows(regroupedRows, SAMPLE_PARTIES, '2026-11-05', '18');
    expect(splitGroups).toHaveLength(2);
    expect(splitGroups[0].partyId).toBe('p_sharma');
    expect(splitGroups[0].rows).toHaveLength(2);
    expect(splitGroups[1].isWalkIn).toBe(true);
    expect(splitGroups[1].rows).toHaveLength(8);
  });

  it('creates draft-only invoices with zero DB writes before or on confirm', () => {
    const saveInvSpy = vi.spyOn(db, 'saveInvoice');
    const savePartySpy = vi.spyOn(db, 'saveParty');
    const saveItemSpy = vi.spyOn(db, 'saveItem');
    const saveVoucherSpy = vi.spyOn(db, 'saveVoucher');

    const page = parseNotebookPageText(SAMPLE_NOTEBOOK_PAGE);
    const matched = matchNotebookRows(page.rows, SAMPLE_CATALOG);
    const groups = groupNotebookRows(matched, SAMPLE_PARTIES, '2026-11-05', '18');
    const drafts = buildDraftInvoicesFromGroups(groups, SAMPLE_COMPANY, ['page-1.jpg']);

    expect(drafts).toHaveLength(1);
    expect(drafts[0].draft.invoiceDate).toBe('2026-11-05');
    expect(drafts[0].draft.rows).toHaveLength(10);
    expect(drafts[0].draft.rows[0].unitPrice).toBe(80); // notebook rate preserved
    expect(drafts[0].draft.rows[0].gstRate).toBe(18); // catalog GST preserved
    expect(drafts[0].draft.rows[0].hsnSacCode).toBe('3814'); // catalog HSN preserved

    saveConfirmedSalesDrafts(drafts);
    expect(getConfirmedSalesDrafts()).toHaveLength(1);

    expect(saveInvSpy).not.toHaveBeenCalled();
    expect(savePartySpy).not.toHaveBeenCalled();
    expect(saveItemSpy).not.toHaveBeenCalled();
    expect(saveVoucherSpy).not.toHaveBeenCalled();

    saveInvSpy.mockRestore();
    savePartySpy.mockRestore();
    saveItemSpy.mockRestore();
    saveVoucherSpy.mockRestore();
  });

  it('blocks draft confirmation when any row is unmatched/ambiguous or has invalid qty/rate', () => {
    expect(canConfirmNotebookDrafts([]).allowed).toBe(false);

    const page = parseNotebookPageText(SAMPLE_NOTEBOOK_PAGE);
    const matchedWithUnmatched = matchNotebookRows(page.rows, SAMPLE_CATALOG);
    const gateBlocked = canConfirmNotebookDrafts(matchedWithUnmatched);
    expect(gateBlocked.allowed).toBe(false);
    expect(gateBlocked.reason).toContain('Match all rows');

    const allMatched = matchedWithUnmatched.map((r) => ({
      ...r,
      matchStatus: 'MATCHED' as const,
      matchedItem: r.matchedItem || SAMPLE_CATALOG[0],
    }));
    expect(canConfirmNotebookDrafts(allMatched).allowed).toBe(true);

    const zeroRate = allMatched.map((r, i) => (i === 0 ? { ...r, rate: 0 } : r));
    expect(canConfirmNotebookDrafts(zeroRate).allowed).toBe(false);
  });
});

describe('Notebook Sales Intake — Gemini Direct Vision Engine', () => {
  const makeTestFile = (name = 'page.jpg', type = 'image/jpeg') =>
    new File([new Uint8Array([1, 2, 3, 4])], name, { type });

  beforeEach(() => {
    if (typeof globalThis.localStorage === 'undefined') {
      const store = new Map<string, string>();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, String(v)),
          removeItem: (k: string) => store.delete(k),
          clear: () => store.clear(),
        },
      });
    }
    globalThis.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('sends POST to :generateContent with x-goog-api-key header, inline image data, and json responseMimeType', async () => {
    const secretKey = 'AIzaTestSecretKey123';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"date":"5/11/26","customerName":null,"rows":[{"rawText":"1pc - Thinner 1L — 80","qty":"1pc","unit":"pc","item":"Thinner 1L","sizeVariant":"1L","rate":80}]}\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const result = await extractNotebookPageWithGemini(makeTestFile(), {
      enabled: true,
      engine: 'GEMINI',
      geminiApiKey: secretKey,
      geminiModel: GEMINI_DEFAULT_MODEL,
      proxyUrl: '',
      token: '',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toContain(`models/${GEMINI_DEFAULT_MODEL}:generateContent`);
    expect(String(calledUrl)).not.toContain(secretKey);

    const headers = calledInit?.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe(secretKey);

    const body = JSON.parse(String(calledInit?.body));
    expect(body.generationConfig.temperature).toBe(0);
    expect(body.generationConfig.mediaResolution).toBe('MEDIA_RESOLUTION_HIGH');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.contents[0].parts[1].inline_data.data).toBeTruthy();

    expect(result.invoiceDate).toBe('2026-11-05');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].itemText).toBe('Thinner 1L');
    expect(result.rows[0].rate).toBe(80);
  });

  it('throws NOT_CONFIGURED without calling fetch when Gemini key is missing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      extractNotebookPageWithGemini(makeTestFile(), {
        enabled: true,
        engine: 'GEMINI',
        geminiApiKey: '   ',
        geminiModel: GEMINI_DEFAULT_MODEL,
        proxyUrl: '',
        token: '',
      })
    ).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps 401 and 429 responses to UNAUTHORIZED / PROVIDER_ERROR without leaking the API key', async () => {
    const secretKey = 'AIzaNeverLeakMe';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('unauthorized', { status: 401 })
    );

    try {
      await extractNotebookPageWithGemini(makeTestFile(), {
        enabled: true,
        engine: 'GEMINI',
        geminiApiKey: secretKey,
        geminiModel: GEMINI_DEFAULT_MODEL,
        proxyUrl: '',
        token: '',
      });
      expect.fail('Expected 401 to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(SalesIntakeError);
      expect((err as SalesIntakeError).code).toBe('UNAUTHORIZED');
      expect((err as Error).message).not.toContain(secretKey);
    }

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('quota exceeded', { status: 429 })
    );
    const noSleep = vi.fn().mockResolvedValue(undefined);

    try {
      await extractNotebookPageWithGemini(
        makeTestFile(),
        {
          enabled: true,
          engine: 'GEMINI',
          geminiApiKey: secretKey,
          geminiModel: GEMINI_DEFAULT_MODEL,
          proxyUrl: '',
          token: '',
        },
        noSleep
      );
      expect.fail('Expected 429 to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(SalesIntakeError);
      expect((err as SalesIntakeError).code).toBe('PROVIDER_ERROR');
      expect((err as Error).message).not.toContain(secretKey);
    }
  });

  it('retries on 503 then succeeds', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        date: '5/11/26',
                        customerName: null,
                        rows: [
                          { rawText: '5kg - Putty — 100', qty: '5kg', unit: 'kg', item: 'Putty', rate: 100 },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const sleepSpy = vi.fn().mockResolvedValue(undefined);
    const result = await extractNotebookPageWithGemini(
      makeTestFile(),
      {
        enabled: true,
        engine: 'GEMINI',
        geminiApiKey: 'AIzaRetryKey',
        geminiModel: GEMINI_DEFAULT_MODEL,
        proxyUrl: '',
        token: '',
      },
      sleepSpy
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(sleepSpy).toHaveBeenCalledTimes(1);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].itemText).toBe('Putty');
  });

  it('maps 400 API_KEY_INVALID to friendly error without leaking the key', async () => {
    const secretKey = 'AIzaBadKey400';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: `API key not valid: ${secretKey}`,
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )
    );

    try {
      await extractNotebookPageWithGemini(makeTestFile(), {
        enabled: true,
        engine: 'GEMINI',
        geminiApiKey: secretKey,
        geminiModel: GEMINI_DEFAULT_MODEL,
        proxyUrl: '',
        token: '',
      });
      expect.fail('Expected 400 API_KEY_INVALID to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(SalesIntakeError);
      expect((err as SalesIntakeError).code).toBe('UNAUTHORIZED');
      expect((err as Error).message).toBe(
        'Google AI key is invalid. Check the key in settings.'
      );
      expect((err as Error).message).not.toContain(secretKey);
    }
  });

  it('uses CapacitorHttp.request instead of fetch on native platforms', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    vi.mocked(Capacitor.isNativePlatform).mockReturnValueOnce(true);
    const capHttpSpy = vi.mocked(CapacitorHttp.request).mockResolvedValueOnce({
      status: 200,
      headers: {},
      url: '',
      data: {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    date: '5/11/26',
                    customerName: null,
                    rows: [
                      { rawText: '1pc - Thinner 1L — 80', qty: '1pc', unit: 'pc', item: 'Thinner 1L', rate: 80 },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      },
    });

    const result = await extractNotebookPageWithGemini(makeTestFile(), {
      enabled: true,
      engine: 'GEMINI',
      geminiApiKey: 'AQ.NativeTestKey',
      geminiModel: GEMINI_DEFAULT_MODEL,
      proxyUrl: '',
      token: '',
    });

    expect(capHttpSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(capHttpSpy.mock.calls[0][0].headers?.['x-goog-api-key']).toBe('AQ.NativeTestKey');
    expect(result.rows[0].itemText).toBe('Thinner 1L');
  });

  it('migrates legacy proxy-only settings to default GEMINI engine and model', () => {
    localStorage.setItem(
      'gst_sales_intake_settings_v1',
      JSON.stringify({ enabled: true, proxyUrl: 'https://old.proxy', token: 'tok' })
    );

    const migrated = getSalesIntakeSettings();
    expect(migrated.engine).toBe('GEMINI');
    expect(migrated.geminiApiKey).toBe('');
    expect(migrated.geminiModel).toBe(GEMINI_DEFAULT_MODEL);
    expect(migrated.proxyUrl).toBe('https://old.proxy');
    expect(migrated.token).toBe('tok');
  });
});
