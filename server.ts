import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { z } from 'zod';
import {
  FAST_MODEL,
  aiResponseCache,
  audioAi,
  compactContext,
  cosineSimilarity,
  createInteractionStreamWithFallback,
  createInteractionTextWithFallback,
  embedTexts,
  ensureGeminiKey,
  formatGeminiError,
  generateStructuredJson,
  hashKey,
  keywordScore,
  ttsCache,
  withRetry,
} from './server/gemini.ts';
import { processStudyFile } from './server/extractor.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
// Lightweight built-in gzip compression for JSON payloads >= 2 KB (cuts RAG/chunk transfer size ~70%)
app.use((req, res, next) => {
  const accept = String(req.headers['accept-encoding'] || '');
  if (!accept.includes('gzip')) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.headersSent) return origJson(body);
    const jsonStr = JSON.stringify(body);
    if (!jsonStr || jsonStr.length < 2048) {
      return origJson(body);
    }
    try {
      const compressed = zlib.gzipSync(Buffer.from(jsonStr));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
      return res;
    } catch {
      return origJson(body);
    }
  }) as express.Response['json'];
  next();
});
app.use(express.json({ limit: '12mb' }));

// File upload handler (memory storage, strict allowlist & 20MB cap)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = (file.originalname.split('.').pop() ?? '').toLowerCase();
    const allowed = ['pdf', 'docx', 'pptx', 'txt', 'png', 'jpg', 'jpeg', 'webp'];
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file format. Upload PDF, DOCX, PPTX, TXT, or an image.'));
    }
  },
});

const ChunkSchema = z.object({
  id: z.string().optional(),
  materialId: z.string().optional(),
  materialTitle: z.string().optional(),
  pageNumber: z.number().optional(),
  chapter: z.string().optional(),
  text: z.string().max(4500),
  embedding: z.array(z.number()).max(1024).optional(),
});

// Helper: rank candidate chunks by cosine similarity + keyword boost
// Skips expensive query embedding call when <= 3 chunks exist or no embeddings are stored.
async function rankChunks(query: string, chunks: z.infer<typeof ChunkSchema>[], topK = 6) {
  if (!chunks.length) return [];
  if (chunks.length <= 3) {
    return chunks.map((c) => ({ ...c, score: Math.max(0.5, keywordScore(query, c.text)) }));
  }

  let queryVec: number[] = [];
  const hasEmbeddings = chunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0);
  if (hasEmbeddings && process.env.GEMINI_API_KEY) {
    try {
      const vecs = await embedTexts([query]);
      queryVec = vecs[0] ?? [];
    } catch {
      queryVec = [];
    }
  }
  const scored = chunks.map((c) => {
    const vecSim =
      queryVec.length && c.embedding?.length ? cosineSimilarity(queryVec, c.embedding) : 0;
    const kwSim = keywordScore(query, c.text);
    const score = queryVec.length && c.embedding?.length ? vecSim * 0.72 + kwSim * 0.28 : kwSim;
    return { ...c, score };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .filter((c) => c.score > 0.05 || !hasEmbeddings);
}

// Helper: server-side LRU+TTL response caching with explicit forceRegenerate bypass
async function sendCachedJson<T>(
  res: express.Response,
  cacheKey: string,
  forceRegenerate: boolean,
  ttlMs: number,
  compute: () => Promise<T>
): Promise<void> {
  if (!forceRegenerate) {
    const hit = aiResponseCache.get(cacheKey) as T | undefined;
    if (hit !== undefined) {
      res.setHeader('X-Cache', 'HIT');
      res.json(hit);
      return;
    }
  }
  const data = await compute();
  aiResponseCache.set(cacheKey, data, ttlMs);
  res.setHeader('X-Cache', 'MISS');
  res.json(data);
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
});

// 1. Document Extraction + Content-Hash Reuse + Quality Check + Parallel Gemini Embeddings
app.post('/api/materials/extract', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please attach a study file (PDF, DOCX, PPTX, TXT, or image).' });
      return;
    }
    const result = await processStudyFile(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype
    );
    res.setHeader('X-Cache', result.cached ? 'HIT' : 'MISS');
    res.json(result);
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 2. Embed text query for RAG search (cached in server/gemini.ts)
app.post('/api/materials/embed', async (req, res) => {
  try {
    const parsed = z.object({ query: z.string().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid search query.' });
      return;
    }
    const [embedding] = await embedTexts([parsed.data.query]);
    res.json({ embedding: embedding ?? [] });
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 3. Semantic RAG retrieval endpoint
app.post('/api/rag/retrieve', async (req, res) => {
  try {
    const parsed = z
      .object({
        query: z.string().min(1).max(1500),
        chunks: z.array(ChunkSchema).max(250),
        topK: z.number().min(1).max(12).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid RAG retrieval request.' });
      return;
    }
    const ranked = await rankChunks(parsed.data.query, parsed.data.chunks, parsed.data.topK ?? 6);
    res.json({ results: ranked });
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 4. AI Summarizer (cached + adaptive thinking level)
app.post('/api/ai/summarize', async (req, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().max(200),
        context: z.string().min(15).max(40000),
        summaryType: z.enum(['concise', 'detailed', 'chapter', 'exam']).default('concise'),
        difficulty: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
        length: z.enum(['short', 'medium', 'long']).default('medium'),
        weakTopics: z.array(z.string().max(120)).max(10).optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide study content (at least 15 characters) to summarize.' });
      return;
    }
    const {
      title,
      context,
      summaryType,
      difficulty,
      length,
      weakTopics = [],
      forceRegenerate = false,
    } = parsed.data;
    const compact = compactContext(context, 16000);
    const cacheKey = hashKey(
      'summarize_v2',
      title,
      compact,
      summaryType,
      difficulty,
      length,
      weakTopics.join('|')
    );

    const schema = {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        overview: { type: 'string' },
        keyPoints: { type: 'array', items: { type: 'string' } },
        definitions: {
          type: 'array',
          items: {
            type: 'object',
            properties: { term: { type: 'string' }, definition: { type: 'string' } },
            required: ['term', 'definition'],
          },
        },
        conclusions: { type: 'array', items: { type: 'string' } },
        revisionNotes: { type: 'array', items: { type: 'string' } },
        examTips: { type: 'array', items: { type: 'string' } },
        missingFromSource: { type: 'array', items: { type: 'string' } },
      },
      required: ['headline', 'overview', 'keyPoints', 'definitions', 'revisionNotes', 'examTips'],
    };

    const focusNote = weakTopics.length
      ? `Give extra clarity to these weak topics if present in the source: ${weakTopics.join(', ')}.`
      : '';

    await sendCachedJson(res, cacheKey, forceRegenerate, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Create an accurate ${length}, ${summaryType} academic summary at a ${difficulty} level for "${title}".
Preserve every essential concept, key definition, formula, and conclusion from the source without filler.
When source passages include [p.X] or chapter labels, reference them accurately. Never invent page numbers or facts not in the source.
List any important prerequisite or topic explicitly referenced as missing in "missingFromSource" (empty array if complete).
${focusNote}

SOURCE:
${compact}`,
        schema,
        'You are StudyAI, an expert academic summarizer. Be crisp, faithful to the source, well-structured, and exam-focused. Never invent citations or unsupported claims.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 5. AI Personal Tutor (SSE Streaming + RAG citations + trimmed history + Multilingual + ELI10)
app.post('/api/ai/tutor', async (req, res) => {
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) clientClosed = true;
  });

  try {
    ensureGeminiKey();
    const parsed = z
      .object({
        question: z.string().min(1).max(3000),
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) }))
          .max(10)
          .optional(),
        chunks: z.array(ChunkSchema).max(200).optional(),
        level: z.enum(['beginner', 'intermediate', 'advanced', 'eli10']).default('intermediate'),
        style: z.enum(['standard', 'step_by_step', 'analogy', 'compare']).default('standard'),
        language: z.enum(['en', 'hi', 'te']).default('en'),
        weakTopics: z.array(z.string().max(120)).max(10).optional(),
        learningGoal: z.string().max(240).optional(),
        stream: z.boolean().default(true),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid question for the AI Tutor.' });
      return;
    }

    const {
      question,
      history = [],
      chunks = [],
      level,
      style,
      language,
      weakTopics = [],
      learningGoal = '',
      stream,
    } = parsed.data;
    const relevant = await rankChunks(question, chunks, 5);
    const citations = relevant.map((r, i) => ({
      index: i + 1,
      materialTitle: r.materialTitle ?? 'Uploaded Material',
      pageNumber: r.pageNumber ?? 1,
      chapter: r.chapter ?? 'Section',
      snippet: r.text.slice(0, 220),
    }));

    const contextBlock =
      relevant.length > 0
        ? relevant
            .map(
              (r, i) =>
                `[Source ${i + 1}: ${r.materialTitle ?? 'Material'}, p.${r.pageNumber ?? 1}${
                  r.chapter ? ` — ${r.chapter}` : ''
                }]\n${r.text}`
            )
            .join('\n\n')
        : 'NO_UPLOADED_MATERIAL_MATCHED';

    const languageName =
      language === 'hi' ? 'Hindi (हिन्दी)' : language === 'te' ? 'Telugu (తెలుగు)' : 'English';
    const levelInstruction =
      level === 'eli10'
        ? 'Explain like I am 10 years old using vivid everyday analogies and super simple language.'
        : `Tailor depth, examples, and vocabulary for a ${level} student.`;
    const styleInstruction =
      style === 'step_by_step'
        ? 'Break the explanation into clear numbered steps with a quick recap at the end.'
        : style === 'analogy'
        ? 'Lead with a memorable real-world analogy, then connect each piece directly to the concept.'
        : style === 'compare'
        ? 'Present comparisons and contrasts clearly using a crisp Markdown table or structured bullet points.'
        : 'Give a direct, clear, conversational explanation tailored to the student’s exact question, with a concrete example when helpful.';

    const personalizationLine = [
      weakTopics.length ? `Student's current weak topics: ${weakTopics.join(', ')}.` : '',
      learningGoal ? `Student's study goal: ${learningGoal}.` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const systemInstruction = `You are StudyAI, a warm, sharp, conversational personal AI Tutor (think the clarity of a great teacher combined with natural AI assistant dialogue).
Respond primarily in ${languageName}. If the student writes in Telugu, Hindi, or English, respond naturally in that same language.
${levelInstruction}
${styleInstruction}
${personalizationLine}
Answer the student's actual question directly — never reply with generic templates or repetitive boilerplate.
Maintain conversation continuity with prior turns when resolving pronouns or follow-up questions.
When source excerpts are provided, ground claims in them and cite inline like [Source 1] or [Source 2].
Clearly distinguish source facts from extra explanatory examples (label extra examples briefly as "General example:").
If the answer is NOT in the uploaded material, state plainly that your uploaded notes do not cover that point before providing a helpful general explanation. Never invent page numbers or source citations.`;

    // Trim conversation history to last 6 turns (~1200 chars each) for continuity without bloat
    const recentHistory = history
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Student' : 'StudyAI'}: ${m.text.slice(0, 1200)}`)
      .join('\n\n');

    const prompt = `${recentHistory ? `RECENT CONVERSATION:\n${recentHistory}\n\n` : ''}STUDY MATERIAL EXCERPTS:\n${contextBlock}\n\nSTUDENT QUESTION:\n${question}`;
    const thinkingLevel = 'minimal';
    const preferredModel = FAST_MODEL;

    if (stream) {
      // Open stream BEFORE flushing SSE headers so 429/auth errors return proper HTTP JSON errors
      const eventStream = await createInteractionStreamWithFallback({
        model: preferredModel,
        input: prompt,
        systemInstruction,
        thinkingLevel,
      });

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      res.write(`data: ${JSON.stringify({ type: 'sources', sources: citations })}\n\n`);

      let completed = false;
      for await (const event of eventStream) {
        if (clientClosed) break;
        if (
          event.event_type === 'step.delta' &&
          event.delta.type === 'text' &&
          event.delta.text
        ) {
          res.write(`data: ${JSON.stringify({ type: 'delta', text: event.delta.text })}\n\n`);
        } else if (event.event_type === 'interaction.completed') {
          completed = true;
        }
      }
      if (!completed && !clientClosed) {
        res.write(
          `data: ${JSON.stringify({ type: 'done', incomplete: true })}\n\n`
        );
        res.end();
      } else if (!clientClosed) {
        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        res.end();
      }
    } else {
      const interaction = await createInteractionTextWithFallback({
        model: preferredModel,
        input: prompt,
        systemInstruction,
        thinkingLevel,
        timeoutMs: 40000,
      });
      res.json({ text: interaction.output_text ?? '', sources: citations });
    }
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    } else if (!clientClosed) {
      res.write(`data: ${JSON.stringify({ type: 'error', error: message })}\n\n`);
      res.end();
    }
  }
});

// 6. Voice Transcription (Gemini 3.5 Transcribe via v1beta audioAi)
app.post('/api/voice/transcribe', async (req, res) => {
  try {
    ensureGeminiKey();
    const parsed = z
      .object({
        audioBase64: z.string().min(10).max(12_000_000),
        mimeType: z.string().default('audio/webm'),
        language: z.enum(['en', 'hi', 'te']).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'No audio recording was received.' });
      return;
    }

    const langHint =
      parsed.data.language === 'hi'
        ? 'The speaker may be speaking Hindi or English.'
        : parsed.data.language === 'te'
        ? 'The speaker may be speaking Telugu or English.'
        : 'Transcribe accurately in the spoken language (English, Hindi, or Telugu).';

    const interaction = await withRetry(
      () =>
        audioAi.interactions.create({
          model: 'gemini-3.5-transcribe',
          input: [
            {
              type: 'audio',
              data: parsed.data.audioBase64,
              mime_type: parsed.data.mimeType,
            },
            {
              type: 'text',
              text: `${langHint} Output only the exact transcribed words.`,
            },
          ],
          store: false,
        }),
      { retries: 1, timeoutMs: 30000 }
    );

    res.json({ text: (interaction.output_text ?? '').trim() });
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 7. Voice Text-to-Speech (Gemini 3.8 Flash Lite TTS -> cached WAV base64)
app.post('/api/voice/tts', async (req, res) => {
  try {
    ensureGeminiKey();
    const parsed = z
      .object({
        text: z.string().min(1).max(3000),
        language: z.enum(['en', 'hi', 'te']).default('en'),
        voice: z.enum(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']).default('Kore'),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide text to speak.' });
      return;
    }

    const plain = parsed.data.text
      .replace(/\[Source\s+\d+\]/gi, '')
      .replace(/[#*_`>~]/g, '')
      .replace(/\n{2,}/g, '. ')
      .slice(0, 1800)
      .trim();

    const cacheKey = hashKey('tts', plain, parsed.data.language, parsed.data.voice);
    const cached = ttsCache.get(cacheKey);
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      res.json(cached);
      return;
    }

    const langCode =
      parsed.data.language === 'hi' ? 'hi-IN' : parsed.data.language === 'te' ? 'te-IN' : 'en-US';

    const interaction = await withRetry(
      () =>
        audioAi.interactions.create({
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text: plain,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: 'Warm, clear, encouraging personal tutor speaking at a comfortable study pace',
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [
              {
                language: langCode,
                voice: parsed.data.voice,
              },
            ],
          },
          store: false,
        }),
      { retries: 1, timeoutMs: 35000 }
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error('Speech synthesis did not return audio data.');
    }
    const payload = {
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    };
    ttsCache.set(cacheKey, payload);
    res.setHeader('X-Cache', 'MISS');
    res.json(payload);
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 8. AI Notes Generator (SSE Streaming + server TTL cache)
app.post('/api/ai/notes', async (req, res) => {
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) clientClosed = true;
  });

  try {
    const parsed = z
      .object({
        title: z.string().max(200),
        context: z.string().min(15).max(40000),
        noteStyle: z
          .enum([
            'comprehensive',
            'exam_oriented',
            'quick_revision',
            'structured',
            'detailed',
            'revision',
            'exam_prep',
          ])
          .default('comprehensive'),
        learningLevel: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
        weakTopics: z.array(z.string().max(120)).max(10).optional(),
        chapterLabel: z.string().max(160).optional(),
        stream: z.boolean().optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide study material text to generate notes.' });
      return;
    }

    ensureGeminiKey();
    const {
      title,
      context,
      noteStyle,
      learningLevel = 'intermediate',
      weakTopics = [],
      chapterLabel = '',
      stream = false,
      forceRegenerate = false,
    } = parsed.data;

    // Normalize legacy noteStyle aliases into the 3 professional academic modes
    const mode: 'comprehensive' | 'exam_oriented' | 'quick_revision' =
      noteStyle === 'exam_oriented' || noteStyle === 'exam_prep'
        ? 'exam_oriented'
        : noteStyle === 'quick_revision' || noteStyle === 'revision'
        ? 'quick_revision'
        : 'comprehensive';

    const maxChars = mode === 'comprehensive' ? 24000 : mode === 'exam_oriented' ? 20000 : 16000;
    const compact = compactContext(context, maxChars);
    const cacheKey = hashKey(
      'notes_v2',
      title,
      compact,
      mode,
      learningLevel,
      chapterLabel,
      weakTopics.join('|')
    );
    const cachedMarkdown = !forceRegenerate
      ? (aiResponseCache.get(cacheKey) as { markdown: string } | undefined)?.markdown
      : undefined;

    if (cachedMarkdown !== undefined) {
      res.setHeader('X-Cache', 'HIT');
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        res.write(`data: ${JSON.stringify({ type: 'delta', text: cachedMarkdown, cached: true })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'done', cached: true })}\n\n`);
        res.end();
      } else {
        res.json({ markdown: cachedMarkdown, cached: true });
      }
      return;
    }

    const modeInstructions =
      mode === 'comprehensive'
        ? `MODE: COMPREHENSIVE ACADEMIC NOTES (teach the entire topic thoroughly from first principles without omitting key concepts).
Include ALL applicable sections below using clean Markdown headings (skip a section ONLY if truly absent from the source — e.g., skip Formulas if there are no equations, and mention briefly if a requested detail isn't in the source):
1. # Chapter Title${chapterLabel ? ` (${chapterLabel})` : ''}
2. ## Introduction (clear overview of why the topic matters)
3. ## Learning Objectives (bulleted "After studying this, you can...")
4. ## Core Concepts & Detailed Explanations (organized with clear main headings & subheadings, preserving page/chapter tags like [p.X] wherever present in the source)
5. ## Important Definitions (bold term + crisp, accurate definition)
6. ## Key Points & Takeaways (scannable bullets)
7. ## Worked Examples / Relevant Applications (label any clarifying example outside the text as *Additional explanation:*)
8. ## Formulas & Equations (include variable definitions and what each formula computes, if present)
9. ## Comparison Table (clean Markdown table contrasting key terms, methods, or categories whenever applicable)
10. ## Step-by-Step Processes (numbered workflows/algorithms/derivations when applicable)
11. ## Important Facts & Common Pitfalls
12. ## Exam-Oriented Questions (short, conceptual & application questions with concise answer cues)
13. ## Quick Revision Summary (tight takeaway block at the end)`
        : mode === 'exam_oriented'
        ? `MODE: EXAM-ORIENTED NOTES (high-yield academic preparation focused on scoring well in exams).
Include these sections in crisp Markdown:
1. # Exam-Prep Notes: Title${chapterLabel ? ` — ${chapterLabel}` : ''}
2. ## High-Yield Topics & Core Concepts (citing [p.X] / chapters where provided)
3. ## Must-Know Definitions & Key Terms (bold term + exact exam-ready definition)
4. ## Important Formulas, Rules & Equations (with symbol explanations, if present)
5. ## Key Comparisons & Differences (Markdown table whenever concepts can be contrasted)
6. ## Step-by-Step Methods / Processes (exam-scoring steps)
7. ## Potential Examination Questions & Structured Answers (include 2-mark short, 5-mark conceptual, and application/long-answer prompts with bulleted scoring points — clearly labeled as practice questions derived from the material)
8. ## Last-Minute Exam Checklist & Common Mistakes`
        : `MODE: QUICK REVISION NOTES (ultra-scannable rapid review WITHOUT dropping essential definitions, formulas, or core facts).
Include these compact sections in Markdown:
1. # Quick Revision: Title${chapterLabel ? ` — ${chapterLabel}` : ''}
2. ## Core Snapshot (2-3 sentence essence)
3. ## Essential Definitions (concise bold-term bullets)
4. ## Must-Know Formulas & Key Facts (compact bullets / mini table)
5. ## Key Comparisons (compact Markdown table if relevant)
6. ## Critical Steps / Takeaways (numbered bullets)
7. ## 5-Point Rapid Recall Check (quick self-test prompts with short answers)`;

    const weakHint = weakTopics.length
      ? `STUDENT FOCUS: Emphasize clarity and worked points for these weaker topics if they appear in the source: ${weakTopics.join(', ')}.`
      : '';

    const prompt = `Prepare professional, teacher-grade academic study notes in clean Markdown for "${title}" tailored to a ${learningLevel} student.
${modeInstructions}
${weakHint}

STRICT GROUNDING RULES:
- Base notes faithfully on the SOURCE below. Do not omit essential concepts or substitute filler paragraphs.
- Preserve [p.X] page numbers and chapter labels ONLY when they actually appear in the source text. NEVER invent page numbers, citations, quotes, or author names.
- Clearly distinguish facts from the source vs. any brief clarifying note you add (*Additional explanation:*).
- If important context seems missing from the source excerpt, add a single short line under a "Source Note" saying what is not covered.
- Avoid fluff, repetition, and generic motivational filler. Use Markdown tables, bold keywords, and numbered steps wherever they genuinely improve comprehension.

SOURCE:
${compact}`;

    const systemInstruction =
      'You are StudyAI Master Educator — a top university professor and note-taking expert. Write crystal-clear, beautifully structured, student-friendly academic notes in Markdown. Never invent citations or pad notes with fluff.';
    const thinkingLevel = 'minimal';
    const preferredModel = FAST_MODEL;

    if (stream) {
      // Open stream BEFORE flushing SSE headers so errors surface immediately as HTTP JSON
      const eventStream = await createInteractionStreamWithFallback({
        model: preferredModel,
        input: prompt,
        systemInstruction,
        thinkingLevel,
      });

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Cache', 'MISS');
      res.flushHeaders?.();

      let full = '';
      let completed = false;
      for await (const event of eventStream) {
        if (clientClosed) break;
        if (
          event.event_type === 'step.delta' &&
          event.delta.type === 'text' &&
          event.delta.text
        ) {
          full += event.delta.text;
          res.write(`data: ${JSON.stringify({ type: 'delta', text: event.delta.text })}\n\n`);
        } else if (
          event.event_type === 'interaction.completed' &&
          event.interaction?.status === 'completed'
        ) {
          completed = true;
        }
      }

      // If the upstream SSE stream terminated prematurely without interaction.completed,
      // seamlessly request the continuation so notes are never cut off mid-sentence.
      if (!completed && !clientClosed && full.trim().length > 0) {
        try {
          const cont = await createInteractionTextWithFallback({
            model: preferredModel,
            input: `You were writing academic notes and the stream cut off mid-way. Continue seamlessly from the EXACT next character without repeating anything already written, and finish all remaining sections cleanly.\n\nORIGINAL INSTRUCTIONS:\n${prompt}\n\nALREADY WRITTEN (DO NOT REPEAT):\n${full.slice(-2000)}`,
            systemInstruction,
            thinkingLevel,
            timeoutMs: 40000,
          });
          const extra = cont.output_text ?? '';
          if (extra.trim()) {
            const sep = !full.endsWith(' ') && !full.endsWith('\n') && !extra.startsWith(' ') && !extra.startsWith('\n') && !/^[.,:;!?)]/.test(extra) ? ' ' : '';
            const addition = `${sep}${extra}`;
            full += addition;
            completed = true;
            res.write(`data: ${JSON.stringify({ type: 'delta', text: addition })}\n\n`);
          }
        } catch {
          // Leave completed=false so partial notes are still shown to the user without caching them
        }
      }

      // Only cache complete notes responses (never cache truncated partial streams)
      if (completed && full.trim() && !clientClosed) {
        aiResponseCache.set(cacheKey, { markdown: full }, 60 * 60 * 1000);
      }
      if (!clientClosed) {
        res.write(`data: ${JSON.stringify({ type: 'done', incomplete: !completed })}\n\n`);
        res.end();
      }
      return;
    }

    const interaction = await createInteractionTextWithFallback({
      model: preferredModel,
      input: prompt,
      systemInstruction,
      thinkingLevel,
      timeoutMs: 45000,
    });

    const payload = { markdown: interaction.output_text ?? '' };
    if (payload.markdown.trim()) {
      aiResponseCache.set(cacheKey, payload, 60 * 60 * 1000);
    }
    res.setHeader('X-Cache', 'MISS');
    res.json(payload);
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    } else if (!clientClosed) {
      res.write(`data: ${JSON.stringify({ type: 'error', error: message })}\n\n`);
      res.end();
    }
  }
});

// 9. AI Mind Map Generator (cached + minimal thinking)
app.post('/api/ai/mindmap', async (req, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().max(200),
        context: z.string().min(15).max(40000),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide material content to build a mind map.' });
      return;
    }
    const { title, context, forceRegenerate = false } = parsed.data;
    const compact = compactContext(context, 12000);
    const cacheKey = hashKey('mindmap', title, compact);

    const schema = {
      type: 'object',
      properties: {
        centralTopic: { type: 'string' },
        overview: { type: 'string' },
        branches: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              summary: { type: 'string' },
              color: { type: 'string' },
              children: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    detail: { type: 'string' },
                  },
                  required: ['label', 'detail'],
                },
              },
            },
            required: ['id', 'label', 'summary', 'children'],
          },
        },
      },
      required: ['centralTopic', 'overview', 'branches'],
    };

    await sendCachedJson(res, cacheKey, forceRegenerate, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Convert "${title}" into a logical, hierarchical interactive mind map with 4 to 6 primary branches and 2 to 4 subtopics each.
Organize concepts from foundational to applied with concise, non-redundant labels and meaningful explanations strictly grounded in the source.

SOURCE:
${compact}`,
        schema,
        'You are StudyAI Mind Map Designer. Build clear parent-child concept hierarchies and logical connections grounded in the source.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 10. Important Question Generator (cached)
app.post('/api/ai/questions', async (req, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().max(200),
        context: z.string().min(15).max(40000),
        count: z.number().min(3).max(20).default(8),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide material content to generate exam questions.' });
      return;
    }
    const { title, context, count, forceRegenerate = false } = parsed.data;
    const compact = compactContext(context, 14000);
    const cacheKey = hashKey('questions', title, compact, count);

    const schema = {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['short', 'long', 'conceptual', 'application'] },
              difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
              marks: { type: 'integer' },
              topic: { type: 'string' },
              question: { type: 'string' },
              modelAnswer: { type: 'string' },
            },
            required: ['type', 'difficulty', 'marks', 'topic', 'question', 'modelAnswer'],
          },
        },
      },
      required: ['questions'],
    };

    await sendCachedJson(res, cacheKey, forceRegenerate, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Generate ${count} distinct, high-value examination questions (balanced mix of short-answer, long-answer, conceptual, and application-based) from "${title}".
Avoid repetitive or trivial questions. Every modelAnswer must be structured, accurate, and grounded in the source material. Never invent page references.

SOURCE:
${compact}`,
        schema,
        'You are StudyAI Exam Coach. Produce realistic, curriculum-aligned examination questions with accurate model answers grounded in the source.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 11. Flashcard Generator (cached + minimal thinking)
app.post('/api/ai/flashcards', async (req, res) => {
  try {
    const parsed = z
      .object({
        subject: z.string().min(1).max(80),
        context: z.string().min(10).max(40000),
        count: z.number().min(3).max(20).default(8),
        focusTopics: z.array(z.string()).max(10).optional(),
        existingQuestions: z.array(z.string().max(240)).max(25).optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide study material or topic description to generate flashcards.' });
      return;
    }
    const {
      subject,
      context,
      count,
      focusTopics = [],
      existingQuestions = [],
      forceRegenerate = false,
    } = parsed.data;
    const compact = compactContext(context, 14000);
    const cacheKey = hashKey(
      'flashcards_v2',
      subject,
      compact,
      count,
      focusTopics.join('|'),
      existingQuestions.slice(0, 10).join('|')
    );

    const schema = {
      type: 'object',
      properties: {
        cards: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              topic: { type: 'string' },
              question: { type: 'string' },
              answer: { type: 'string' },
              explanation: { type: 'string' },
              difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
            },
            required: ['topic', 'question', 'answer', 'explanation', 'difficulty'],
          },
        },
      },
      required: ['cards'],
    };

    const focusHint = focusTopics.length
      ? `Prioritize these weak topics where relevant to the source: ${focusTopics.join(', ')}.`
      : '';
    const dedupHint = existingQuestions.length
      ? `Avoid duplicating these existing flashcards: ${existingQuestions.slice(0, 12).join(' | ')}.`
      : '';

    await sendCachedJson(res, cacheKey, forceRegenerate, 30 * 60 * 1000, () =>
      generateStructuredJson(
        `Generate ${count} distinct, high-yield active-recall flashcards for subject "${subject}".
Focus on core concepts, definitions, formulas, cause-effect relationships, and distinctions. Avoid trivial, vague, or duplicate cards.
${focusHint}
${dedupHint}

SOURCE:
${compact}`,
        schema,
        'You are StudyAI Flashcard Designer. Every card must test one meaningful concept with a sharp question, exact concise answer, and memorable explanation grounded in the source.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 12. Quiz Generator (kept fresh for retakes; adaptive thinking level for speed)
app.post('/api/ai/quiz', async (req, res) => {
  try {
    const parsed = z
      .object({
        subject: z.string().min(1).max(80),
        title: z.string().max(200),
        context: z.string().min(10).max(40000),
        count: z.number().min(3).max(20).default(6),
        difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).default('mixed'),
        questionTypes: z
          .array(z.enum(['mcq', 'true_false', 'short_answer']))
          .min(1)
          .default(['mcq', 'true_false']),
        weakTopics: z.array(z.string()).max(10).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide valid quiz configuration and study content.' });
      return;
    }

    const schema = {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              type: { type: 'string', enum: ['mcq', 'true_false', 'short_answer'] },
              topic: { type: 'string' },
              difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
              question: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              correctAnswer: { type: 'string' },
              explanation: { type: 'string' },
            },
            required: ['id', 'type', 'topic', 'difficulty', 'question', 'options', 'correctAnswer', 'explanation'],
          },
        },
      },
      required: ['questions'],
    };

    const weakHint = parsed.data.weakTopics?.length
      ? `Emphasize these weak topics where present in the source: ${parsed.data.weakTopics.join(', ')}.`
      : '';
    const compact = compactContext(parsed.data.context, 14000);

    const data = await generateStructuredJson(
      `Generate a ${parsed.data.count}-question ${parsed.data.difficulty} quiz titled "${parsed.data.title}" for subject "${parsed.data.subject}".
Question types to include: ${parsed.data.questionTypes.join(', ')}.
${weakHint}
QUALITY RULES:
- Every question must test a DISTINCT concept grounded in the source (no repetitive or ambiguous wording).
- mcq: 4 distinct, plausible options; correctAnswer MUST match the exact text of one option.
- true_false: options ["True", "False"]; correctAnswer "True" or "False".
- short_answer: options []; concise reference correctAnswer.
- Provide a clear explanation showing why the correct answer is right (and why a key distractor is wrong for MCQs when helpful).
- For "mixed" difficulty, include a fair blend of easy, medium, and hard items.

SOURCE:
${compact}`,
      schema,
      'You are StudyAI Assessment Engine. Create unambiguous, source-grounded questions with exact answer keys and helpful explanations.',
      { model: FAST_MODEL, thinkingLevel: 'minimal' }
    );
    res.json(data);
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 13. Evaluate short-answer response semantically (fast model + cached)
app.post('/api/ai/evaluate-short-answer', async (req, res) => {
  try {
    const parsed = z
      .object({
        question: z.string().max(1000),
        expectedAnswer: z.string().max(2000),
        studentAnswer: z.string().max(2000),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid short-answer evaluation input.' });
      return;
    }
    const cacheKey = hashKey(
      'eval',
      parsed.data.question,
      parsed.data.expectedAnswer,
      parsed.data.studentAnswer.trim().toLowerCase()
    );

    const schema = {
      type: 'object',
      properties: {
        isCorrect: { type: 'boolean' },
        score: { type: 'number' },
        feedback: { type: 'string' },
      },
      required: ['isCorrect', 'score', 'feedback'],
    };

    await sendCachedJson(res, cacheKey, false, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Evaluate the student's short answer.\nQuestion: ${parsed.data.question}\nReference Answer: ${parsed.data.expectedAnswer}\nStudent Answer: ${parsed.data.studentAnswer}\nScore 0 to 1 (isCorrect true if >= 0.7). Give concise, constructive feedback.`,
        schema,
        'You are a fair academic grader.',
        { model: FAST_MODEL, thinkingLevel: 'minimal', timeoutMs: 20000 }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 14. Feynman Learning Mode Evaluator (cached)
app.post('/api/ai/feynman', async (req, res) => {
  try {
    const parsed = z
      .object({
        topic: z.string().min(2).max(200),
        explanation: z.string().min(10).max(6000),
        context: z.string().max(20000).optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Write a short explanation of the concept to evaluate.' });
      return;
    }
    const { topic, explanation, context, forceRegenerate = false } = parsed.data;
    const compact = context ? compactContext(context, 8000) : '';
    const cacheKey = hashKey('feynman', topic, explanation, compact);

    const schema = {
      type: 'object',
      properties: {
        accuracyScore: { type: 'integer' },
        clarityScore: { type: 'integer' },
        strengths: { type: 'array', items: { type: 'string' } },
        missingConcepts: { type: 'array', items: { type: 'string' } },
        misconceptions: { type: 'array', items: { type: 'string' } },
        improvedExplanation: { type: 'string' },
        nextTip: { type: 'string' },
      },
      required: [
        'accuracyScore',
        'clarityScore',
        'strengths',
        'missingConcepts',
        'misconceptions',
        'improvedExplanation',
        'nextTip',
      ],
    };

    await sendCachedJson(res, cacheKey, forceRegenerate, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Evaluate this student's Feynman-style explanation of "${topic}":\n\n"${explanation}"\n\n${
          compact ? `REFERENCE MATERIAL:\n${compact}` : ''
        }`,
        schema,
        'You are StudyAI Feynman Coach. Encourage clarity, catch subtle misconceptions kindly, and provide an exemplary simple explanation.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 15. Exam Paper Analyzer (cached)
app.post('/api/ai/exam-paper-analyze', async (req, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().max(200),
        context: z.string().min(20).max(40000),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide previous question paper text to analyze.' });
      return;
    }
    const { title, context, forceRegenerate = false } = parsed.data;
    const compact = compactContext(context, 18000);
    const cacheKey = hashKey('exam-paper_v2', title, compact);

    const schema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        repeatedTopics: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              topic: { type: 'string' },
              frequency: { type: 'string' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'] },
              pattern: { type: 'string' },
            },
            required: ['topic', 'frequency', 'priority', 'pattern'],
          },
        },
        questionPatterns: { type: 'array', items: { type: 'string' } },
        inferredPredictions: { type: 'array', items: { type: 'string' } },
        revisionChecklist: { type: 'array', items: { type: 'string' } },
      },
      required: ['summary', 'repeatedTopics', 'questionPatterns', 'revisionChecklist'],
    };

    await sendCachedJson(res, cacheKey, forceRegenerate, 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Analyze this uploaded exam paper "${title}".
STRICTLY distinguish OBSERVED evidence from INFERRED predictions:
- "repeatedTopics": topics ACTUALLY appearing in the provided paper, with observed count/frequency (do not invent past-year counts not in the text).
- "questionPatterns": structural question styles directly observed in this paper (e.g., derivations, case studies, definitions).
- "inferredPredictions": clearly hedged study predictions/likely follow-up areas based on the observed syllabus weight (never claim certainty).
- "revisionChecklist": prioritized actionable revision steps.

PAPER:
${compact}`,
        schema,
        'You are StudyAI Exam Pattern Strategist. Clearly separate directly observed patterns from inferred predictions, and never fabricate statistics or frequencies not supported by the uploaded paper.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 16. Smart Study Planner Generator (cached + minimal thinking)
app.post('/api/ai/study-plan', async (req, res) => {
  try {
    const parsed = z
      .object({
        examDate: z.string().min(4).max(30),
        subjects: z.array(z.string().min(1).max(80)).min(1).max(12),
        chapters: z.array(z.string().max(120)).max(40).optional(),
        dailyHours: z.number().min(0.5).max(14),
        prepLevel: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
        weakTopics: z.array(z.string().max(120)).max(15).optional(),
        startDate: z.string().optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide an exam date, at least one subject, and daily hours.' });
      return;
    }

    const start = parsed.data.startDate || new Date().toISOString().slice(0, 10);
    const cacheKey = hashKey(
      'study-plan',
      start,
      parsed.data.examDate,
      parsed.data.subjects.join('|'),
      (parsed.data.chapters ?? []).join('|'),
      parsed.data.dailyHours,
      parsed.data.prepLevel,
      (parsed.data.weakTopics ?? []).join('|')
    );

    const schema = {
      type: 'object',
      properties: {
        strategy: { type: 'string' },
        sessions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              subject: { type: 'string' },
              topic: { type: 'string' },
              date: { type: 'string' },
              startTime: { type: 'string' },
              durationMinutes: { type: 'integer' },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] },
              sessionType: {
                type: 'string',
                enum: ['study', 'revision', 'quiz', 'flashcards', 'exam_prep'],
              },
              notes: { type: 'string' },
            },
            required: [
              'title',
              'subject',
              'topic',
              'date',
              'startTime',
              'durationMinutes',
              'priority',
              'sessionType',
              'notes',
            ],
          },
        },
      },
      required: ['strategy', 'sessions'],
    };

    const startMs = Date.parse(`${start}T12:00:00Z`);
    const examMs = Date.parse(`${parsed.data.examDate}T12:00:00Z`);
    const daysUntilExam =
      Number.isFinite(startMs) && Number.isFinite(examMs)
        ? Math.max(1, Math.min(7, Math.round((examMs - startMs) / 86400000) + 1))
        : 7;

    await sendCachedJson(res, cacheKey, Boolean(parsed.data.forceRegenerate), 30 * 60 * 1000, () =>
      generateStructuredJson(
        `Create a realistic ${daysUntilExam}-day adaptive study schedule starting on ${start} for an exam on ${parsed.data.examDate}.
Subjects: ${parsed.data.subjects.join(', ')}
Chapters/Topics: ${(parsed.data.chapters ?? []).join(', ') || 'General syllabus'}
Weak Topics (allocate extra priority & earlier review): ${(parsed.data.weakTopics ?? []).join(', ') || 'None identified yet'}
Available hours/day: ${parsed.data.dailyHours} (total session durations on any single day must NOT exceed ${Math.round(parsed.data.dailyHours * 60)} minutes)
Current level: ${parsed.data.prepLevel}
Generate realistic, spaced-repetition study blocks using YYYY-MM-DD dates from ${start} through the earlier of +${daysUntilExam - 1} days or ${parsed.data.examDate}. Balance learning, flashcards, revision, and practice quizzes (with exam_prep closer to the exam date).`,
        schema,
        'You are StudyAI Study Scheduler. Design sustainable, deadline-aware, prioritized schedules without overloading any single day.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 17. AI Learning Path Generator (cached + minimal thinking + mastery-aware)
app.post('/api/ai/learning-path', async (req, res) => {
  try {
    const parsed = z
      .object({
        subject: z.string().min(1).max(80),
        topics: z.array(z.string().max(140)).min(1).max(30),
        weakTopics: z.array(z.string().max(140)).max(20).optional(),
        masteredTopics: z.array(z.string().max(140)).max(20).optional(),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a subject and at least one topic.' });
      return;
    }

    const cacheKey = hashKey(
      'learning-path_v2',
      parsed.data.subject,
      parsed.data.topics.join('|'),
      (parsed.data.weakTopics ?? []).join('|'),
      (parsed.data.masteredTopics ?? []).join('|')
    );

    const schema = {
      type: 'object',
      properties: {
        title: { type: 'string' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              order: { type: 'integer' },
              topic: { type: 'string' },
              prerequisite: { type: 'string' },
              estimatedMinutes: { type: 'integer' },
              focus: { type: 'string' },
              status: { type: 'string', enum: ['upcoming', 'recommended', 'completed'] },
            },
            required: ['order', 'topic', 'prerequisite', 'estimatedMinutes', 'focus', 'status'],
          },
        },
      },
      required: ['title', 'steps'],
    };

    await sendCachedJson(res, cacheKey, Boolean(parsed.data.forceRegenerate), 60 * 60 * 1000, () =>
      generateStructuredJson(
        `Organize these "${parsed.data.subject}" topics into a logical prerequisite-first learning path: ${parsed.data.topics.join(', ')}.
Weak topics (prioritize and give deeper focus): ${(parsed.data.weakTopics ?? []).join(', ') || 'none'}.
Already mastered topics (mark status "completed" with short recap minutes): ${(parsed.data.masteredTopics ?? []).join(', ') || 'none'}.
Mark the highest-priority non-mastered step as "recommended" and remaining non-mastered steps as "upcoming".`,
        schema,
        'You are StudyAI Curriculum Architect. Sequence topics from foundational prerequisites to advanced concepts, adapting realistically to student mastery.',
        { model: FAST_MODEL, thinkingLevel: 'minimal' }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// 18. Personalized Recommendations ("What should I study next?") (fast model + cached)
app.post('/api/ai/recommendations', async (req, res) => {
  try {
    const parsed = z
      .object({
        materialsCount: z.number(),
        quizzesCount: z.number(),
        dueFlashcards: z.number(),
        weakTopics: z.array(z.string()).max(10),
        upcomingSessions: z.array(z.string()).max(10),
        examDate: z.string().optional(),
        subjects: z.array(z.string()).max(10),
        forceRegenerate: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid recommendation payload.' });
      return;
    }

    const { forceRegenerate = false, ...snapshot } = parsed.data;
    const cacheKey = hashKey('recommendations', JSON.stringify(snapshot));

    const schema = {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        reason: { type: 'string' },
        actionLabel: { type: 'string' },
        targetSection: {
          type: 'string',
          enum: ['materials', 'studio', 'flashcards', 'quizzes', 'planner', 'analytics'],
        },
        tips: { type: 'array', items: { type: 'string' } },
      },
      required: ['headline', 'reason', 'actionLabel', 'targetSection', 'tips'],
    };

    await sendCachedJson(res, cacheKey, forceRegenerate, 15 * 60 * 1000, () =>
      generateStructuredJson(
        `Given this real student snapshot, recommend the single best next study action.\nSnapshot: ${JSON.stringify(snapshot)}`,
        schema,
        'You are StudyAI Adaptive Mentor. Give one crisp, specific, actionable next step based ONLY on the supplied stats.',
        { model: FAST_MODEL, thinkingLevel: 'minimal', timeoutMs: 20000 }
      )
    );
  } catch (err) {
    const { status, message } = formatGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// Error handler for Multer / JSON errors
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(400).json({ error: err.message || 'Request validation error.' });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { maxAge: '7d', index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyAI server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StudyAI server:', err);
  process.exit(1);
});
