import type { InventoryItem } from '../../models/item.ts';
import type { Party } from '../../models/party.ts';
import type { InvoiceDraft } from '../../services/draftService.ts';

export type NotebookFlagCode =
  | 'POSSIBLE_CORRECTION'
  | 'AMBIGUOUS_TEXT'
  | 'UNCERTAIN_SPELLING'
  | 'UNMATCHED_ITEM'
  | 'INVALID_QTY'
  | 'INVALID_RATE'
  | 'DATE_PARSE_ISSUE'
  | 'DUPLICATE_ROW'
  | 'MISSING_UNIT';

export type NotebookFlagSeverity = 'ERROR' | 'WARNING' | 'INFO';

export interface NotebookRowFlag {
  code: NotebookFlagCode;
  severity: NotebookFlagSeverity;
  message: string;
  note?: string;
}

export interface RawNotebookRow {
  lineNumber: number;
  rawText: string;
  qtyText?: string;
  quantity: number | null;
  unit?: string;
  itemText: string;
  sizeVariant?: string;
  rate: number | null;
  possibleCorrection?: string;
  ambiguous?: boolean;
  customerName?: string;
  notes?: string;
}

export interface NotebookPageExtraction {
  id: string;
  sourceName: string;
  rawDateText?: string;
  invoiceDate?: string;
  dateValid: boolean;
  customerName?: string;
  rows: RawNotebookRow[];
  pageFlags: NotebookRowFlag[];
}

export interface NotebookMatchCandidate {
  item: InventoryItem;
  score: number;
  reason: string;
}

export type NotebookMatchStatus = 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';

export interface MatchedNotebookRow {
  id: string;
  lineNumber: number;
  rawText: string;
  quantity: number;
  unit: string;
  notebookUnit?: string;
  itemText: string;
  sizeVariant?: string;
  rate: number;
  lineTotal: number;
  matchedItem?: InventoryItem;
  matchStatus: NotebookMatchStatus;
  matchScore: number;
  candidates: NotebookMatchCandidate[];
  gstRate: number;
  hsnSacCode: string;
  catalogUnit?: string;
  customerId?: string;
  customerName?: string;
  notes?: string;
  flags: NotebookRowFlag[];
}

export interface NotebookInvoiceGroup {
  groupKey: string;
  partyId: string;
  partyName: string;
  party?: Party;
  isWalkIn: boolean;
  invoiceDate: string;
  rows: MatchedNotebookRow[];
  subtotal: number;
  validationIssues: NotebookRowFlag[];
}

export interface SalesIntakeDraftInvoice {
  id: string;
  createdAt: string;
  invoiceDate: string;
  partyId: string;
  partyName: string;
  isWalkIn: boolean;
  draft: Omit<InvoiceDraft, 'updatedAt'>;
  totalAmount: number;
  rowCount: number;
  sourcePageNames: string[];
  notes?: string;
}

export type SalesIntakeEngine = 'GEMINI' | 'PROXY';

export interface SalesIntakeSettings {
  enabled: boolean;
  engine: SalesIntakeEngine;
  geminiApiKey: string;
  geminiModel: string;
  proxyUrl: string;
  token: string;
}
