import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';

export const DEFAULT_MODEL = 'gemini-helium';
export const FAST_MODEL = 'gemini-3.5-flash-lite';
export const PRIMARY_MODEL = FAST_MODEL;

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: {
      attempts: 1,
    },
  },
});

export const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: {
      attempts: 1,
    },
  },
});

export function hashKey(...parts: Array<string | number | boolean | undefined | null>): string {
  const h = crypto.createHash('sha256');
  for (const p of parts) {
    h.update(String(p ?? ''));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 32);
}

export function hashBuffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class LruTtlCache<T> {
  private map = new Map<string, CacheEntry<T>>();
  constructor(
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number
  ) {}

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key: string): void {
    this.map.delete(key);
  }
}

export const aiResponseCache = new LruTtlCache<unknown>(160, 30 * 60 * 1000);
export const ttsCache = new LruTtlCache<{ audioBase64: string; mimeType: string }>(
  40,
  2 * 60 * 60 * 1000
);
const embeddingCache = new LruTtlCache<number[]>(400, 60 * 60 * 1000);

// Circuit breaker to remember quota-exhausted / rate-limited models and skip them in 0ms
const modelCooldownUntil = new Map<string, number>();

export function isModelAvailable(model: string): boolean {
  const until = modelCooldownUntil.get(model);
  if (!until) return true;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(model);
    return true;
  }
  return false;
}

export function markModelFailure(model: string, error: unknown): void {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (isDailyQuotaError(error)) {
    // Daily free-tier limit: skip this model for 2 hours
    modelCooldownUntil.set(model, Date.now() + 2 * 60 * 60 * 1000);
  } else if (msg.includes('429') || msg.includes('resource_exhausted')) {
    // Per-minute rate limit: cool down for 2 minutes
    modelCooldownUntil.set(model, Date.now() + 2 * 60 * 1000);
  } else if (msg.includes('timed out') || msg.includes('503') || msg.includes('unavailable')) {
    // Transient outage: cool down for 30 seconds
    modelCooldownUntil.set(model, Date.now() + 30 * 1000);
  }
}

export function compactContext(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const headLen = Math.floor(maxChars * 0.42);
  const midLen = Math.floor(maxChars * 0.34);
  const tailLen = maxChars - headLen - midLen - 60;
  const snapEnd = (idx: number) => {
    const nl = clean.lastIndexOf('\n', idx);
    return nl > idx - 220 && nl > 0 ? nl : idx;
  };
  const snapStart = (idx: number) => {
    const nl = clean.indexOf('\n', idx);
    return nl !== -1 && nl < idx + 220 ? nl + 1 : idx;
  };
  const head = clean.slice(0, snapEnd(headLen)).trimEnd();
  const midRawStart = Math.max(head.length + 1, Math.floor((clean.length - midLen) / 2));
  const midStart = snapStart(midRawStart);
  const mid = clean.slice(midStart, snapEnd(midStart + midLen)).trim();
  const tailStart = tailLen > 0 ? snapStart(Math.max(midStart + mid.length, clean.length - tailLen)) : clean.length;
  const tail = tailStart < clean.length ? clean.slice(tailStart).trimStart() : '';
  return [head, mid, tail].filter(Boolean).join('\n\n[...middle sections omitted for length...]\n\n');
}

export interface RetryOptions {
  retries?: number;
  timeoutMs?: number;
  baseDelayMs?: number;
}

function isDailyQuotaError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('per day') ||
    msg.includes('daily') ||
    msg.includes('requests per day') ||
    msg.includes('free tier')
  );
}

function isTransientError(error: unknown): boolean {
  if (isDailyQuotaError(error)) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('500') ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('fetch failed') ||
    msg.includes('timed out')
  );
}

function buildModelOrder(preferredModel: string): string[] {
  const alt = preferredModel === FAST_MODEL ? DEFAULT_MODEL : FAST_MODEL;
  const candidates = [preferredModel, alt];
  const available = candidates.filter((m) => isModelAvailable(m));
  if (available.length > 0) return available;
  // If both cooled down, still try FAST_MODEL first
  return [FAST_MODEL, DEFAULT_MODEL];
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const { retries = 2, timeoutMs = 45000, baseDelayMs = 450 } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
      });
      return await Promise.race([fn(), timeoutPromise]);
    } catch (err) {
      lastError = err;
      if (attempt >= retries || !isTransientError(err)) {
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, delay));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastError;
}

export function ensureGeminiKey(): void {
  if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please set it in Settings > Secrets and try again.'
    );
  }
}

export function formatGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Invalid or unauthorized Gemini API key. Please check Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Please wait a moment and try again.',
    };
  }
  if (raw.includes('timed out')) {
    return {
      status: 504,
      message: 'The AI service took too long to respond. Please try again with shorter content.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      message: 'Requested Gemini model endpoint was unavailable. Please retry.',
    };
  }
  if (raw.includes('GEMINI_API_KEY is not configured')) {
    return { status: 503, message: raw };
  }
  return { status: 500, message: raw || 'An unexpected AI processing error occurred.' };
}

export interface StructuredGenOptions {
  model?: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium';
  timeoutMs?: number;
  retries?: number;
}

export async function generateStructuredJson<T>(
  prompt: string,
  schema: Record<string, unknown>,
  systemInstruction?: string,
  thinkingOrOpts: 'minimal' | 'low' | 'medium' | StructuredGenOptions = 'minimal'
): Promise<T> {
  ensureGeminiKey();
  const opts: StructuredGenOptions =
    typeof thinkingOrOpts === 'string' ? { thinkingLevel: thinkingOrOpts } : thinkingOrOpts;
  const preferredModel = opts.model ?? PRIMARY_MODEL;
  const thinkingLevel = opts.thinkingLevel ?? 'minimal';
  const timeoutMs = opts.timeoutMs ?? 25000;
  const retries = opts.retries ?? 1;

  const invoke = async (modelName: string) => {
    const useThinking =
      modelName === FAST_MODEL && thinkingLevel === 'minimal'
        ? undefined
        : { thinking_level: thinkingLevel };
    return withRetry(
      () =>
        ai.interactions.create({
          model: modelName,
          input: prompt,
          system_instruction: systemInstruction,
          ...(useThinking ? { generation_config: useThinking } : {}),
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema,
          },
          store: false,
        }),
      { retries, timeoutMs }
    );
  };

  const models = buildModelOrder(preferredModel);
  let interaction;
  let lastError: unknown;

  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    try {
      interaction = await invoke(modelName);
      break;
    } catch (err) {
      lastError = err;
      markModelFailure(modelName, err);
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        i < models.length - 1 &&
        (isDailyQuotaError(err) ||
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('503') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('INVALID_ARGUMENT') ||
          msg.includes('thinking_level') ||
          msg.includes('timed out'));
      if (!canFallback) {
        throw err;
      }
    }
  }

  if (!interaction) {
    throw lastError ?? new Error('The AI service failed to respond. Please try again.');
  }

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('The AI service returned an empty response. Please try again.');
  }
  try {
    return JSON.parse(rawText) as T;
  } catch {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned) as T;
  }
}

export async function createInteractionStreamWithFallback(params: {
  model?: string;
  input: string;
  systemInstruction?: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium';
}) {
  ensureGeminiKey();
  const preferredModel = params.model ?? PRIMARY_MODEL;
  const run = (modelName: string) => {
    const useThinking =
      modelName === FAST_MODEL && (params.thinkingLevel ?? 'minimal') === 'minimal'
        ? undefined
        : { thinking_level: params.thinkingLevel ?? 'minimal' };
    return ai.interactions.create({
      model: modelName,
      input: params.input,
      system_instruction: params.systemInstruction,
      ...(useThinking ? { generation_config: useThinking } : {}),
      stream: true,
      store: false,
    });
  };

  const models = buildModelOrder(preferredModel);
  let lastError: unknown;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    try {
      return await run(modelName);
    } catch (err) {
      lastError = err;
      markModelFailure(modelName, err);
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        i < models.length - 1 &&
        (isDailyQuotaError(err) ||
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('503') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('thinking_level'));
      if (!canFallback) {
        throw err;
      }
    }
  }
  throw lastError ?? new Error('Unable to start AI stream.');
}

export async function createInteractionTextWithFallback(params: {
  model?: string;
  input: string;
  systemInstruction?: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium';
  timeoutMs?: number;
}) {
  ensureGeminiKey();
  const preferredModel = params.model ?? PRIMARY_MODEL;
  const run = (modelName: string) => {
    const useThinking =
      modelName === FAST_MODEL && (params.thinkingLevel ?? 'minimal') === 'minimal'
        ? undefined
        : { thinking_level: params.thinkingLevel ?? 'minimal' };
    return withRetry(
      () =>
        ai.interactions.create({
          model: modelName,
          input: params.input,
          system_instruction: params.systemInstruction,
          ...(useThinking ? { generation_config: useThinking } : {}),
          store: false,
        }),
      { retries: 1, timeoutMs: params.timeoutMs ?? 25000 }
    );
  };

  const models = buildModelOrder(preferredModel);
  let lastError: unknown;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    try {
      return await run(modelName);
    } catch (err) {
      lastError = err;
      markModelFailure(modelName, err);
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        i < models.length - 1 &&
        (isDailyQuotaError(err) ||
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('503') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('thinking_level') ||
          msg.includes('timed out'));
      if (!canFallback) {
        throw err;
      }
    }
  }
  throw lastError ?? new Error('Unable to generate AI text.');
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  ensureGeminiKey();
  if (texts.length === 0) return [];

  const normalized = texts.map((t) => t.slice(0, 3500));
  const results: number[][] = new Array(normalized.length);
  const uncached: Array<{ index: number; text: string; key: string }> = [];

  for (let i = 0; i < normalized.length; i++) {
    const key = hashKey('emb256', normalized[i]);
    const hit = embeddingCache.get(key);
    if (hit) {
      results[i] = hit;
    } else {
      uncached.push({ index: i, text: normalized[i], key });
    }
  }

  if (uncached.length === 0) {
    return results;
  }

  const batchSize = 20;
  const batches: Array<typeof uncached> = [];
  for (let i = 0; i < uncached.length; i += batchSize) {
    batches.push(uncached.slice(i, i + batchSize));
  }

  const runBatch = async (batch: typeof uncached) => {
    const response = await withRetry(
      () =>
        ai.models.embedContent({
          model: 'gemini-embedding-2',
          contents: batch.map((b) => b.text),
          config: {
            outputDimensionality: 256,
          },
        }),
      { retries: 2, timeoutMs: 25000 }
    );
    const embeddings = response.embeddings ?? [];
    for (let j = 0; j < batch.length; j++) {
      const vals = embeddings[j]?.values;
      if (Array.isArray(vals) && vals.length > 0) {
        const rounded = vals.slice(0, 256).map((v) => Math.round(v * 10000) / 10000);
        embeddingCache.set(batch[j].key, rounded);
        results[batch[j].index] = rounded;
      } else {
        results[batch[j].index] = [];
      }
    }
  };

  // Run up to 4 embedding batches concurrently
  const concurrency = 4;
  for (let i = 0; i < batches.length; i += concurrency) {
    await Promise.all(batches.slice(i, i + concurrency).map(runBatch));
  }

  return results;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

export function keywordScore(query: string, text: string): number {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097f\u0c00-\u0c7f]+/)
    .filter((w) => w.length > 2);
  if (words.length === 0) return 0;
  const hay = text.toLowerCase();
  let hits = 0;
  for (const w of words) {
    if (hay.includes(w)) hits++;
  }
  return hits / words.length;
}
