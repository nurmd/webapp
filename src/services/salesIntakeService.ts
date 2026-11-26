import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { normalizeNotebookExtraction } from '../core/salesIntake/parser.ts';
import type {
  NotebookPageExtraction,
  SalesIntakeDraftInvoice,
  SalesIntakeSettings,
} from '../core/salesIntake/types.ts';
import { draftService } from './draftService.ts';

const SETTINGS_KEY = 'gst_sales_intake_settings_v1';
const DRAFTS_KEY = 'gst_sales_intake_drafts_v1';
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_IMAGE_DIMENSION = 2048;
const JPEG_QUALITY = 0.9;
const MAX_GEMINI_RETRIES = 2;
const RETRY_DELAYS_MS = [1000, 3000];

export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash';
export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const SUPPORTED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const DEFAULT_SALES_INTAKE_SETTINGS: SalesIntakeSettings = {
  enabled: true,
  engine: 'GEMINI',
  geminiApiKey: '',
  geminiModel: GEMINI_DEFAULT_MODEL,
  proxyUrl: '',
  token: '',
};

const GEMINI_NOTEBOOK_PROMPT = [
  'You are transcribing a handwritten Indian retail/hardware sales notebook page into structured JSON.',
  'Rules:',
  '- Transcribe in reading order, one row per line; do not invent rows; do not merge rows; if a value is unreadable use null and set ambiguous=true.',
  '- Date at the top is Indian DD/MM/YY (e.g. "5/11/26" -> "5/11/26").',
  '- Rows follow `<qty><unit> - <item description> <size/variant> — <rate>` where `rate` is the per-unit rate (no line totals are written on the page).',
  '- Handle quantity forms such as `1pc`, `1/2`, `1 1/2`, `5kg`, `2ltr`, etc.',
  '- Preserve `rawText` verbatim for each row.',
  '- Never auto-apply corrections: if a rate or quantity is overwritten, underlined, or crossed out, keep the final written rate and describe the other number in `possibleCorrection`.',
  '- If handwriting or spelling is unclear, set `ambiguous: true` and keep `item` as written.',
  '- If no customer name is written on the page or row, return `customerName: null`.',
].join('\n');

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    date: { type: 'STRING', nullable: true },
    customerName: { type: 'STRING', nullable: true },
    rows: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          rawText: { type: 'STRING' },
          qty: { type: 'STRING' },
          unit: { type: 'STRING', nullable: true },
          item: { type: 'STRING' },
          sizeVariant: { type: 'STRING', nullable: true },
          rate: { type: 'NUMBER', nullable: true },
          possibleCorrection: { type: 'STRING', nullable: true },
          ambiguous: { type: 'BOOLEAN', nullable: true },
          notes: { type: 'STRING', nullable: true },
        },
        required: ['rawText', 'item'],
      },
    },
  },
  required: ['rows'],
};

export class SalesIntakeError extends Error {
  code:
    | 'NOT_CONFIGURED'
    | 'UNSUPPORTED_FILE'
    | 'FILE_TOO_LARGE'
    | 'NETWORK'
    | 'UNAUTHORIZED'
    | 'PROVIDER_ERROR'
    | 'BAD_RESPONSE';

  constructor(code: SalesIntakeError['code'], message: string) {
    super(message);
    this.name = 'SalesIntakeError';
    this.code = code;
  }
}

export function getSalesIntakeSettings(): SalesIntakeSettings {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { ...DEFAULT_SALES_INTAKE_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SALES_INTAKE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<SalesIntakeSettings>;
    const engine =
      parsed.engine === 'PROXY' || parsed.engine === 'GEMINI'
        ? parsed.engine
        : DEFAULT_SALES_INTAKE_SETTINGS.engine;
    return {
      ...DEFAULT_SALES_INTAKE_SETTINGS,
      ...parsed,
      engine,
      geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey : '',
      geminiModel:
        typeof parsed.geminiModel === 'string' && parsed.geminiModel.trim()
          ? parsed.geminiModel
          : GEMINI_DEFAULT_MODEL,
    };
  } catch {
    return { ...DEFAULT_SALES_INTAKE_SETTINGS };
  }
}

export function saveSalesIntakeSettings(
  patch: Partial<SalesIntakeSettings>
): SalesIntakeSettings {
  const next = { ...getSalesIntakeSettings(), ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Best-effort settings persistence
  }
  return next;
}

function base64FromBytes(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as number[]
    );
  }
  return btoa(binary);
}

function validateImageFile(file: File): void {
  if (!SUPPORTED_IMAGE_MIME.has(file.type)) {
    throw new SalesIntakeError(
      'UNSUPPORTED_FILE',
      `${file.name}: only JPG, PNG, or WEBP photos are supported.`
    );
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new SalesIntakeError(
      'FILE_TOO_LARGE',
      `${file.name} exceeds 12 MB. Please compress or crop the photo.`
    );
  }
}

/**
 * Downscales large images client-side (max 2048px, JPEG 0.9) when canvas is available.
 * Falls back to raw file bytes in headless/SSR/test environments.
 */
async function prepareImageBase64(
  file: File
): Promise<{ mimeType: string; dataBase64: string }> {
  if (
    typeof document !== 'undefined' &&
    typeof createImageBitmap === 'function'
  ) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(
        1,
        MAX_IMAGE_DIMENSION / Math.max(bitmap.width, bitmap.height, 1)
      );
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close?.();
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY)
        );
        if (blob) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          return { mimeType: 'image/jpeg', dataBase64: base64FromBytes(bytes) };
        }
      }
      bitmap.close?.();
    } catch {
      // Fall back to raw bytes
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    mimeType: file.type || 'image/jpeg',
    dataBase64: base64FromBytes(bytes),
  };
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function redactKey(text: string, apiKey: string): string {
  if (!apiKey) return text;
  return text.split(apiKey).join('[REDACTED]');
}

function parseRetryAfterMs(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, 30_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? Math.min(diff, 30_000) : 0;
  }
  return null;
}

interface TransportResponse {
  status: number;
  retryAfter?: string | null;
  data: unknown;
}

async function sendGeminiRequest(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>
): Promise<TransportResponse> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url,
      method: 'POST',
      headers,
      data: body,
      connectTimeout: REQUEST_TIMEOUT_MS,
      readTimeout: REQUEST_TIMEOUT_MS,
    });
    const retryAfter =
      res.headers?.['retry-after'] ?? res.headers?.['Retry-After'] ?? null;
    let parsedData: unknown = res.data;
    if (typeof res.data === 'string') {
      try {
        parsedData = JSON.parse(res.data);
      } catch {
        parsedData = res.data;
      }
    }
    return { status: res.status, retryAfter, data: parsedData };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const retryAfter = response.headers.get('retry-after');
    let data: unknown = null;
    const text = await response.text().catch(() => '');
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, retryAfter, data };
  } finally {
    clearTimeout(timer);
  }
}

function mapGeminiHttpError(
  status: number,
  data: unknown,
  apiKey: string
): SalesIntakeError {
  const errObj =
    data && typeof data === 'object' && 'error' in data
      ? (data as { error?: { message?: string; details?: Array<{ reason?: string }> } }).error
      : undefined;
  const rawMessage =
    typeof errObj?.message === 'string'
      ? errObj.message.trim()
      : typeof data === 'string'
      ? data.trim()
      : '';
  const reasons = Array.isArray(errObj?.details)
    ? errObj.details.map((d) => d?.reason || '').join(' ')
    : '';
  const combined = `${rawMessage} ${reasons}`;

  if (status === 400) {
    if (/API_KEY_INVALID/i.test(combined)) {
      return new SalesIntakeError(
        'UNAUTHORIZED',
        'Google AI key is invalid. Check the key in settings.'
      );
    }
    const safeMsg = redactKey(rawMessage, apiKey);
    return new SalesIntakeError(
      'PROVIDER_ERROR',
      safeMsg || 'Invalid Gemini request. Check your Notebook Intake settings.'
    );
  }
  if (status === 401) {
    return new SalesIntakeError(
      'UNAUTHORIZED',
      'Google AI key is invalid. Check the key in settings.'
    );
  }
  if (status === 403) {
    return new SalesIntakeError(
      'UNAUTHORIZED',
      'Key lacks access to the Gemini API. Restrict/enable the Generative Language API for this key.'
    );
  }
  if (status === 404) {
    return new SalesIntakeError(
      'PROVIDER_ERROR',
      `Model not found for this key — set a vision model available to your key (e.g. ${GEMINI_DEFAULT_MODEL}).`
    );
  }
  if (status === 429) {
    return new SalesIntakeError(
      'PROVIDER_ERROR',
      "Google AI quota/rate limit reached. Wait and retry, or check your key's quota."
    );
  }
  if (status === 503) {
    return new SalesIntakeError(
      'PROVIDER_ERROR',
      'Google AI is busy right now. Try again in a moment.'
    );
  }
  return new SalesIntakeError('PROVIDER_ERROR', `Google AI service error (${status}).`);
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Direct Google Gemini vision extraction using user-supplied device-local API key.
 * Uses CapacitorHttp on native platforms to avoid WebView CORS issues, and fetch on web.
 * Retries on HTTP 429 and 5xx with exponential backoff (respecting Retry-After).
 * Never logs or includes the API key in URLs or error messages.
 */
export async function extractNotebookPageWithGemini(
  file: File,
  settings: SalesIntakeSettings = getSalesIntakeSettings(),
  sleepFn: (ms: number) => Promise<void> = defaultSleep
): Promise<NotebookPageExtraction> {
  validateImageFile(file);

  const apiKey = (settings.geminiApiKey || '').trim();
  if (!apiKey) {
    throw new SalesIntakeError(
      'NOT_CONFIGURED',
      'Add your Google AI API key in Notebook Intake settings (tune icon).'
    );
  }

  const model = (settings.geminiModel || GEMINI_DEFAULT_MODEL).trim() || GEMINI_DEFAULT_MODEL;
  const { mimeType, dataBase64 } = await prepareImageBase64(file);

  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
  const body = {
    contents: [
      {
        parts: [
          { text: GEMINI_NOTEBOOK_PROMPT },
          { inline_data: { mime_type: mimeType, data: dataBase64 } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      responseMimeType: 'application/json',
      responseSchema: GEMINI_RESPONSE_SCHEMA,
    },
  };

  let lastRes: TransportResponse | null = null;

  for (let attempt = 0; attempt <= MAX_GEMINI_RETRIES; attempt++) {
    try {
      const res = await sendGeminiRequest(url, headers, body);
      lastRes = res;

      if (res.status >= 200 && res.status < 300) {
        const json = res.data as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };
        const parts = json?.candidates?.[0]?.content?.parts;
        const rawText = Array.isArray(parts)
          ? parts.map((p) => p?.text || '').join('').trim()
          : '';

        if (!rawText) {
          throw new SalesIntakeError(
            'BAD_RESPONSE',
            'Google AI returned an empty extraction result.'
          );
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(stripJsonFences(rawText));
        } catch {
          throw new SalesIntakeError(
            'BAD_RESPONSE',
            'Google AI returned non-JSON output for the notebook page.'
          );
        }

        return normalizeNotebookExtraction(parsed, file.name);
      }

      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < MAX_GEMINI_RETRIES) {
        const retryAfterMs = parseRetryAfterMs(res.retryAfter);
        const waitMs =
          retryAfterMs !== null ? retryAfterMs : RETRY_DELAYS_MS[attempt] ?? 3000;
        await sleepFn(waitMs);
        continue;
      }

      throw mapGeminiHttpError(res.status, res.data, apiKey);
    } catch (err) {
      if (err instanceof SalesIntakeError) throw err;
      if ((err as Error)?.name === 'AbortError') {
        throw new SalesIntakeError('NETWORK', 'Notebook extraction timed out.');
      }
      throw new SalesIntakeError(
        'NETWORK',
        'Could not reach Google AI from this device. Check internet, or use the proxy engine in settings.'
      );
    }
  }

  throw mapGeminiHttpError(lastRes?.status ?? 503, lastRes?.data, apiKey);
}

/**
 * Fallback proxy extraction for custom self-hosted endpoints.
 */
async function extractNotebookPageWithProxy(
  file: File,
  settings: SalesIntakeSettings
): Promise<NotebookPageExtraction> {
  validateImageFile(file);

  const baseUrl = settings.proxyUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new SalesIntakeError(
      'NOT_CONFIGURED',
      'Set the Sales Notebook Proxy URL in settings, or switch engine to Google Gemini.'
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.token.trim()) {
      headers.Authorization = `Bearer ${settings.token.trim()}`;
    }

    const response = await fetch(`${baseUrl}/extract-sales-notebook`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        dataBase64: base64FromBytes(bytes),
      }),
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403) {
      throw new SalesIntakeError('UNAUTHORIZED', 'Sales intake proxy rejected the access token.');
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new SalesIntakeError(
        'PROVIDER_ERROR',
        `Extraction failed (${response.status})${text ? `: ${text}` : ''}`
      );
    }

    const payload = (await response.json()) as { data?: unknown };
    if (!payload || payload.data === undefined) {
      throw new SalesIntakeError('BAD_RESPONSE', 'Sales intake proxy returned an empty payload.');
    }

    return normalizeNotebookExtraction(payload.data, file.name);
  } catch (err) {
    if (err instanceof SalesIntakeError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      throw new SalesIntakeError('NETWORK', 'Notebook extraction timed out.');
    }
    throw new SalesIntakeError(
      'NETWORK',
      `Could not reach sales intake proxy. ${(err as Error)?.message || ''}`.trim()
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dispatches notebook photo extraction to either Google Gemini (direct) or custom proxy.
 * Never mutates PouchDB/CouchDB or app ledger state.
 */
export async function extractNotebookPageFromPhoto(
  file: File,
  settings: SalesIntakeSettings = getSalesIntakeSettings()
): Promise<NotebookPageExtraction> {
  validateImageFile(file);
  if (settings.engine === 'PROXY') {
    return extractNotebookPageWithProxy(file, settings);
  }
  if (settings.engine === 'GEMINI') {
    return extractNotebookPageWithGemini(file, settings);
  }
  throw new SalesIntakeError(
    'NOT_CONFIGURED',
    'Select a valid extraction engine in Notebook Intake settings.'
  );
}

let memoryDraftsFallback: SalesIntakeDraftInvoice[] = [];

export function getConfirmedSalesDrafts(): SalesIntakeDraftInvoice[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return memoryDraftsFallback;
  }
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    if (!raw) return memoryDraftsFallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : memoryDraftsFallback;
  } catch {
    return memoryDraftsFallback;
  }
}

export function saveConfirmedSalesDrafts(
  newDrafts: SalesIntakeDraftInvoice[]
): SalesIntakeDraftInvoice[] {
  const existing = getConfirmedSalesDrafts();
  const merged = [...newDrafts, ...existing];
  memoryDraftsFallback = merged;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(merged));
    }
  } catch {
    // Best-effort draft storage
  }
  return merged;
}

export function removeConfirmedSalesDraft(draftId: string): SalesIntakeDraftInvoice[] {
  const next = getConfirmedSalesDrafts().filter((d) => d.id !== draftId);
  memoryDraftsFallback = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(next));
    }
  } catch {
    // Best-effort
  }
  return next;
}

export function clearConfirmedSalesDrafts(): void {
  memoryDraftsFallback = [];
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(DRAFTS_KEY);
  } catch {
    // Best-effort
  }
}

/**
 * Loads a confirmed notebook draft into the app's existing invoice draft slot
 * (`draftService`) so the user can review and post it in `TableGridInvoiceModal`.
 * Still performs NO DB/ledger/stock writes.
 */
export function loadSalesDraftIntoInvoiceEditor(draftInvoice: SalesIntakeDraftInvoice): void {
  draftService.saveInvoiceDraft(draftInvoice.draft, draftInvoice.draft.manualInvoiceType);
}
