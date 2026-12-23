import type { LanguageCode, SourceCitation } from '../types.ts';

// Representative sampling keeps start, middle, and end while shrinking network/prompt payload
export function sampleContext(text: string, maxChars = 12000): string {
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

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE_PREFIX = 'studyai_ai_cache:';
const MAX_MEM_ENTRIES = 80;
const memoryCache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

function simpleHash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

function makeCacheKey(url: string, body: unknown): string {
  const cleaned =
    body && typeof body === 'object'
      ? { ...(body as Record<string, unknown>), forceRegenerate: undefined }
      : body;
  return `${CACHE_PREFIX}${url}:${simpleHash(JSON.stringify(cleaned))}`;
}

function readCache<T>(key: string): T | undefined {
  const mem = memoryCache.get(key);
  if (mem) {
    if (Date.now() <= mem.expiresAt) {
      memoryCache.delete(key);
      memoryCache.set(key, mem);
      return mem.value as T;
    }
    memoryCache.delete(key);
  }
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (Date.now() <= parsed.expiresAt) {
      memoryCache.set(key, parsed);
      return parsed.value;
    }
    sessionStorage.removeItem(key);
  } catch {
    // Ignore storage quota/access errors
  }
  return undefined;
}

function writeCache<T>(key: string, value: T, ttlMs: number): void {
  const entry: CacheEntry<T> = { value, expiresAt: Date.now() + ttlMs };
  if (memoryCache.size >= MAX_MEM_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }
  memoryCache.set(key, entry);
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length < 250_000) {
      sessionStorage.setItem(key, serialized);
    }
  } catch {
    // Ignore sessionStorage quota limits
  }
}

export function invalidateAiCache(urlPrefix?: string): void {
  const target = urlPrefix ? `${CACHE_PREFIX}${urlPrefix}` : CACHE_PREFIX;
  for (const key of [...memoryCache.keys()]) {
    if (key.startsWith(target)) memoryCache.delete(key);
  }
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(target)) toRemove.push(k);
    }
    toRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore
  }
}

interface PostJsonOptions {
  cacheTtlMs?: number;
  forceRegenerate?: boolean;
  timeoutMs?: number;
  retries?: number;
  signal?: AbortSignal;
}

async function postJson<T>(url: string, body: unknown, opts: PostJsonOptions = {}): Promise<T> {
  const { cacheTtlMs = 0, forceRegenerate = false, timeoutMs = 45000, retries = 1, signal } = opts;
  const cacheKey = cacheTtlMs > 0 ? makeCacheKey(url, body) : '';

  if (cacheKey && !forceRegenerate) {
    const hit = readCache<T>(cacheKey);
    if (hit !== undefined) return hit;
  }

  // Deduplicate identical concurrent in-flight calls
  if (cacheKey && !forceRegenerate && inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey) as Promise<T>;
  }

  const execute = async (): Promise<T> => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timeoutId);
          throw new DOMException('Request cancelled.', 'AbortError');
        }
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const isRetryable = res.status === 502 || res.status === 503 || res.status === 504;
          const err = new Error(data.error || `Request failed (${res.status}).`);
          if (isRetryable && attempt < retries) {
            lastError = err;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw err;
        }
        if (cacheKey) {
          writeCache(cacheKey, data, cacheTtlMs);
        }
        return data as T;
      } catch (err) {
        lastError = err;
        if (signal?.aborted) {
          throw err;
        }
        if (attempt < retries && err instanceof TypeError) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new Error('Request timed out. Please try again.');
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Request failed.');
  };

  const promise = execute();
  if (cacheKey && !forceRegenerate) {
    inFlightRequests.set(cacheKey, promise);
    promise.finally(() => {
      inFlightRequests.delete(cacheKey);
    });
  }
  return promise;
}

export interface ExtractMaterialResponse {
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt';
  pageCount: number;
  wordCount: number;
  chapters: string[];
  topics: string[];
  excerpt: string;
  qualityReport: {
    extractionMethod: 'native' | 'ocr_gemini' | 'mixed';
    pageCount: number;
    readablePages: number;
    emptyPages: number;
    duplicateChunks: number;
    wordCount: number;
    warnings: string[];
    score: 'high' | 'medium' | 'low';
  };
  chunks: Array<{
    chunkIndex: number;
    pageNumber: number;
    chapter: string;
    text: string;
    embedding: number[];
  }>;
  fullTextSample: string;
  embeddingsGenerated: boolean;
  contentHash?: string;
  cached?: boolean;
}

// XHR-based extraction upload providing real byte-level upload progress and AbortSignal cancellation
export function extractMaterialFile(
  file: File,
  options?: {
    signal?: AbortSignal;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }
): Promise<ExtractMaterialResponse> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/materials/extract', true);
    xhr.timeout = 120000;

    const cleanup = () => {
      options?.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      xhr.abort();
      cleanup();
      reject(new DOMException('Upload cancelled.', 'AbortError'));
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        reject(new DOMException('Upload cancelled.', 'AbortError'));
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        options?.onUploadProgress?.(evt.loaded, evt.total);
      }
    };
    xhr.upload.onload = () => {
      options?.onUploadComplete?.();
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error while uploading document for processing.'));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Document processing timed out. Try splitting large files into smaller chapters.'));
    };
    xhr.onload = () => {
      cleanup();
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as unknown as ExtractMaterialResponse);
      } else {
        reject(new Error(typeof data.error === 'string' ? data.error : 'Document extraction failed.'));
      }
    };

    xhr.send(form);
  });
}

export async function embedSearchQuery(query: string): Promise<number[]> {
  const data = await postJson<{ embedding: number[] }>(
    '/api/materials/embed',
    { query },
    { cacheTtlMs: 30 * 60 * 1000, timeoutMs: 20000 }
  );
  return data.embedding ?? [];
}

export type AcademicNoteMode =
  | 'comprehensive'
  | 'exam_oriented'
  | 'quick_revision'
  | 'structured'
  | 'detailed'
  | 'revision'
  | 'exam_prep';

export async function generateSummary(
  payload: {
    title: string;
    context: string;
    summaryType: 'concise' | 'detailed' | 'chapter' | 'exam';
    difficulty: 'beginner' | 'intermediate' | 'advanced';
    length: 'short' | 'medium' | 'long';
    weakTopics?: string[];
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    headline: string;
    overview: string;
    keyPoints: string[];
    definitions: Array<{ term: string; definition: string }>;
    conclusions?: string[];
    revisionNotes: string[];
    examTips: string[];
    missingFromSource?: string[];
  }>('/api/ai/summarize', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateNotes(payload: {
  title: string;
  context: string;
  noteStyle: AcademicNoteMode;
  learningLevel?: 'beginner' | 'intermediate' | 'advanced';
  weakTopics?: string[];
  chapterLabel?: string;
  forceRegenerate?: boolean;
}) {
  return postJson<{ markdown: string; cached?: boolean }>('/api/ai/notes', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
  });
}

export async function streamNotes(
  payload: {
    title: string;
    context: string;
    noteStyle: AcademicNoteMode;
    learningLevel?: 'beginner' | 'intermediate' | 'advanced';
    weakTopics?: string[];
    chapterLabel?: string;
    forceRegenerate?: boolean;
  },
  callbacks: {
    onDelta?: (delta: string) => void;
    onDone?: (meta: { cached?: boolean; incomplete?: boolean }) => void;
  },
  signal?: AbortSignal
): Promise<string> {
  const cacheKey = makeCacheKey('/api/ai/notes', payload);
  if (!payload.forceRegenerate) {
    const cached = readCache<{ markdown: string }>(cacheKey);
    if (cached?.markdown) {
      callbacks.onDelta?.(cached.markdown);
      callbacks.onDone?.({ cached: true });
      return cached.markdown;
    }
  }

  const res = await fetch('/api/ai/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, stream: true }),
    signal,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Notes generation failed.');
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming response unavailable.');

  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let wasCached = false;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';

    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      const evt = JSON.parse(jsonStr) as
        | { type: 'delta'; text: string; cached?: boolean }
        | { type: 'done'; cached?: boolean; incomplete?: boolean }
        | { type: 'error'; error: string };
      if (evt.type === 'delta') {
        if (evt.cached) wasCached = true;
        fullText += evt.text;
        callbacks.onDelta?.(evt.text);
      } else if (evt.type === 'error') {
        throw new Error(evt.error);
      } else if (evt.type === 'done') {
        if (evt.cached) wasCached = true;
        if (!evt.incomplete && fullText.trim()) {
          writeCache(cacheKey, { markdown: fullText }, 60 * 60 * 1000);
        }
        callbacks.onDone?.({ cached: wasCached, incomplete: evt.incomplete });
      }
    }
  }

  return fullText;
}

export async function generateMindMap(
  payload: {
    title: string;
    context: string;
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    centralTopic: string;
    overview: string;
    branches: Array<{
      id: string;
      label: string;
      summary: string;
      color?: string;
      children: Array<{ label: string; detail: string }>;
    }>;
  }>('/api/ai/mindmap', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateImportantQuestions(
  payload: {
    title: string;
    context: string;
    count: number;
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    questions: Array<{
      type: 'short' | 'long' | 'conceptual' | 'application';
      difficulty: 'easy' | 'medium' | 'hard';
      marks: number;
      topic: string;
      question: string;
      modelAnswer: string;
    }>;
  }>('/api/ai/questions', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateFlashcardsApi(
  payload: {
    subject: string;
    context: string;
    count: number;
    focusTopics?: string[];
    existingQuestions?: string[];
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    cards: Array<{
      topic: string;
      question: string;
      answer: string;
      explanation: string;
      difficulty: 'easy' | 'medium' | 'hard';
    }>;
  }>('/api/ai/flashcards', payload, {
    cacheTtlMs: 30 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateQuizApi(
  payload: {
    subject: string;
    title: string;
    context: string;
    count: number;
    difficulty: 'easy' | 'medium' | 'hard' | 'mixed';
    questionTypes: Array<'mcq' | 'true_false' | 'short_answer'>;
    weakTopics?: string[];
  },
  signal?: AbortSignal
) {
  return postJson<{
    questions: Array<{
      id: string;
      type: 'mcq' | 'true_false' | 'short_answer';
      topic: string;
      difficulty: 'easy' | 'medium' | 'hard';
      question: string;
      options: string[];
      correctAnswer: string;
      explanation: string;
    }>;
  }>('/api/ai/quiz', payload, { timeoutMs: 35000, signal });
}

export async function evaluateShortAnswer(payload: {
  question: string;
  expectedAnswer: string;
  studentAnswer: string;
}) {
  return postJson<{ isCorrect: boolean; score: number; feedback: string }>(
    '/api/ai/evaluate-short-answer',
    payload,
    { cacheTtlMs: 60 * 60 * 1000, timeoutMs: 25000 }
  );
}

export async function evaluateFeynman(
  payload: {
    topic: string;
    explanation: string;
    context?: string;
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    accuracyScore: number;
    clarityScore: number;
    strengths: string[];
    missingConcepts: string[];
    misconceptions: string[];
    improvedExplanation: string;
    nextTip: string;
  }>('/api/ai/feynman', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function analyzeExamPaper(
  payload: {
    title: string;
    context: string;
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    summary: string;
    repeatedTopics: Array<{
      topic: string;
      frequency: string;
      priority: 'high' | 'medium' | 'low';
      pattern: string;
    }>;
    questionPatterns: string[];
    inferredPredictions?: string[];
    revisionChecklist: string[];
  }>('/api/ai/exam-paper-analyze', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateStudyPlan(
  payload: {
    examDate: string;
    subjects: string[];
    chapters?: string[];
    dailyHours: number;
    prepLevel: 'beginner' | 'intermediate' | 'advanced';
    weakTopics?: string[];
    startDate?: string;
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    strategy: string;
    sessions: Array<{
      title: string;
      subject: string;
      topic: string;
      date: string;
      startTime: string;
      durationMinutes: number;
      priority: 'low' | 'medium' | 'high';
      sessionType: 'study' | 'revision' | 'quiz' | 'flashcards' | 'exam_prep';
      notes: string;
    }>;
  }>('/api/ai/study-plan', payload, {
    cacheTtlMs: 30 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function generateLearningPathApi(
  payload: {
    subject: string;
    topics: string[];
    weakTopics?: string[];
    masteredTopics?: string[];
    forceRegenerate?: boolean;
  },
  signal?: AbortSignal
) {
  return postJson<{
    title: string;
    steps: Array<{
      order: number;
      topic: string;
      prerequisite: string;
      estimatedMinutes: number;
      focus: string;
      status: 'upcoming' | 'recommended' | 'completed';
    }>;
  }>('/api/ai/learning-path', payload, {
    cacheTtlMs: 60 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    signal,
  });
}

export async function fetchRecommendation(payload: {
  materialsCount: number;
  quizzesCount: number;
  dueFlashcards: number;
  weakTopics: string[];
  upcomingSessions: string[];
  examDate?: string;
  subjects: string[];
  forceRegenerate?: boolean;
}) {
  return postJson<{
    headline: string;
    reason: string;
    actionLabel: string;
    targetSection: 'materials' | 'studio' | 'flashcards' | 'quizzes' | 'planner' | 'analytics';
    tips: string[];
  }>('/api/ai/recommendations', payload, {
    cacheTtlMs: 15 * 60 * 1000,
    forceRegenerate: payload.forceRegenerate,
    timeoutMs: 25000,
  });
}

export async function transcribeAudio(payload: {
  audioBase64: string;
  mimeType: string;
  language?: LanguageCode;
}) {
  return postJson<{ text: string }>('/api/voice/transcribe', payload, { timeoutMs: 35000 });
}

export async function synthesizeSpeech(payload: {
  text: string;
  language: LanguageCode;
  voice?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
}) {
  return postJson<{ audioBase64: string; mimeType: string }>('/api/voice/tts', payload, {
    cacheTtlMs: 2 * 60 * 60 * 1000,
    timeoutMs: 40000,
  });
}

export async function streamTutorChat(
  payload: {
    question: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    chunks: Array<{
      materialTitle?: string;
      pageNumber?: number;
      chapter?: string;
      text: string;
      embedding?: number[];
    }>;
    level: 'beginner' | 'intermediate' | 'advanced' | 'eli10';
    style: 'standard' | 'step_by_step' | 'analogy' | 'compare';
    language: LanguageCode;
    weakTopics?: string[];
    learningGoal?: string;
  },
  callbacks: {
    onSources?: (sources: SourceCitation[]) => void;
    onDelta?: (delta: string) => void;
    onDone?: () => void;
  },
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch('/api/ai/tutor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, stream: true }),
    signal,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'AI Tutor request failed.');
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming response unavailable.');

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';

    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      const evt = JSON.parse(jsonStr) as
        | { type: 'sources'; sources: SourceCitation[] }
        | { type: 'delta'; text: string }
        | { type: 'done' }
        | { type: 'error'; error: string };
      if (evt.type === 'sources') callbacks.onSources?.(evt.sources);
      else if (evt.type === 'delta') callbacks.onDelta?.(evt.text);
      else if (evt.type === 'error') throw new Error(evt.error);
      else if (evt.type === 'done') callbacks.onDone?.();
    }
  }
}
