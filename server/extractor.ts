import mammoth from 'mammoth';
import JSZip from 'jszip';
import { extractText, getDocumentProxy } from 'unpdf';
import {
  DEFAULT_MODEL,
  FAST_MODEL,
  LruTtlCache,
  ai,
  embedTexts,
  ensureGeminiKey,
  hashBuffer,
  isModelAvailable,
  markModelFailure,
  withRetry,
} from './gemini.ts';

export interface ExtractedChunk {
  chunkIndex: number;
  pageNumber: number;
  chapter: string;
  text: string;
  embedding: number[];
}

export interface QualityReport {
  extractionMethod: 'native' | 'ocr_gemini' | 'mixed';
  pageCount: number;
  readablePages: number;
  emptyPages: number;
  duplicateChunks: number;
  wordCount: number;
  warnings: string[];
  score: 'high' | 'medium' | 'low';
}

export interface ExtractionResult {
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt';
  pageCount: number;
  wordCount: number;
  chapters: string[];
  topics: string[];
  excerpt: string;
  qualityReport: QualityReport;
  chunks: ExtractedChunk[];
  fullTextSample: string;
  embeddingsGenerated: boolean;
  contentHash?: string;
  cached?: boolean;
}

const extractionCache = new LruTtlCache<ExtractionResult>(25, 2 * 60 * 60 * 1000);

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function detectChaptersAndTopics(pages: string[]): { chapters: string[]; topics: string[] } {
  const chapters: string[] = [];
  const topics: string[] = [];
  const chapterRegex =
    /^(chapter\s+\d+[:.\-\s]*.*|unit\s+\d+[:.\-\s]*.*|section\s+\d+(\.\d+)?[:.\-\s]*.*|lesson\s+\d+[:.\-\s]*.*|module\s+\d+[:.\-\s]*.*|\d+\.\s+[A-Z][A-Za-z0-9\s,\-:&]{3,60})$/i;

  for (const page of pages) {
    const lines = page
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (line.length >= 4 && line.length <= 90) {
        if (chapterRegex.test(line)) {
          const clean = line.slice(0, 80);
          if (!chapters.includes(clean) && chapters.length < 25) {
            chapters.push(clean);
          }
        } else if (
          /^[A-Z][A-Za-z0-9\s\-]{3,45}:?$/.test(line) &&
          line.split(/\s+/).length <= 7 &&
          !line.endsWith('.') &&
          topics.length < 20
        ) {
          const cleanTopic = line.replace(/:$/, '').trim();
          if (cleanTopic.length >= 4 && !topics.includes(cleanTopic)) {
            topics.push(cleanTopic);
          }
        }
      }
    }
  }

  if (chapters.length === 0 && pages.length > 0) {
    chapters.push('Section 1: Overview');
  }
  return { chapters: chapters.slice(0, 20), topics: topics.slice(0, 18) };
}

function buildChunks(
  pages: string[],
  chapters: string[],
  maxChars = 1100,
  overlap = 120
): {
  chunks: Omit<ExtractedChunk, 'embedding'>[];
  duplicateCount: number;
} {
  const result: Omit<ExtractedChunk, 'embedding'>[] = [];
  const seenHashes = new Set<string>();
  let duplicateCount = 0;
  let currentChapter = chapters[0] ?? 'Section 1';
  const MAX_CHUNKS = 45;

  for (let pIdx = 0; pIdx < pages.length && result.length < MAX_CHUNKS; pIdx++) {
    const pageText = cleanText(pages[pIdx] ?? '');
    if (pageText.length < 20) continue;

    for (const ch of chapters) {
      if (pageText.toLowerCase().includes(ch.toLowerCase().slice(0, 24))) {
        currentChapter = ch;
        break;
      }
    }

    let cursor = 0;
    while (cursor < pageText.length && result.length < MAX_CHUNKS) {
      let end = Math.min(cursor + maxChars, pageText.length);
      if (end < pageText.length) {
        const paraBreak = pageText.lastIndexOf('\n\n', end);
        const sentenceBreak = pageText.lastIndexOf('. ', end);
        if (paraBreak > cursor + 280) {
          end = paraBreak;
        } else if (sentenceBreak > cursor + 280) {
          end = sentenceBreak + 1;
        }
      }
      const chunkText = cleanText(pageText.slice(cursor, end));
      if (chunkText.length >= 25) {
        const sig = chunkText.toLowerCase().replace(/\s+/g, '').slice(0, 160);
        if (seenHashes.has(sig)) {
          duplicateCount++;
        } else {
          seenHashes.add(sig);
          result.push({
            chunkIndex: result.length,
            pageNumber: pIdx + 1,
            chapter: currentChapter.slice(0, 140),
            text: chunkText.slice(0, 3500),
          });
        }
      }
      if (end >= pageText.length) break;
      cursor = Math.max(cursor + 1, end - overlap);
    }
  }

  return { chunks: result, duplicateCount };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function extractPptxPages(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = parseInt(a.match(/\d+/)?.[0] ?? '0', 10);
      const nb = parseInt(b.match(/\d+/)?.[0] ?? '0', 10);
      return na - nb;
    });

  // Decompress and parse all slides in parallel
  const pages = await Promise.all(
    slideFiles.map(async (slideName) => {
      const xml = await zip.files[slideName].async('text');
      const paragraphs = xml.split(/<\/a:p>/i);
      const lines: string[] = [];
      for (const para of paragraphs) {
        const matches = [...para.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)];
        const line = matches.map((m) => decodeXmlEntities(m[1])).join('').trim();
        if (line) lines.push(line);
      }
      return lines.join('\n');
    })
  );
  return pages;
}

async function extractViaGeminiOcr(buffer: Buffer, mimeType: string): Promise<string> {
  ensureGeminiKey();
  const base64 = buffer.toString('base64');
  const candidates = [FAST_MODEL, DEFAULT_MODEL].filter((m) => isModelAvailable(m));
  const models = candidates.length > 0 ? candidates : [FAST_MODEL, DEFAULT_MODEL];

  let lastError: unknown;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    try {
      const useThinking =
        modelName === FAST_MODEL ? undefined : { thinking_level: 'minimal' as const };
      const interaction = await withRetry(
        () =>
          ai.interactions.create({
            model: modelName,
            input: [
              {
                type: mimeType === 'application/pdf' ? 'document' : 'image',
                mime_type: mimeType,
                data: base64,
              },
              {
                type: 'text',
                text: 'Extract ALL readable text accurately from this document, preserving headings, chapters, formulas, bullet lists, and page breaks (separate pages with "--- PAGE ---"). Output only the extracted text.',
              },
            ],
            ...(useThinking ? { generation_config: useThinking } : {}),
            store: false,
          }),
        { retries: 1, timeoutMs: 45000 }
      );
      return interaction.output_text?.trim() ?? '';
    } catch (err) {
      lastError = err;
      markModelFailure(modelName, err);
      if (i >= models.length - 1) throw err;
    }
  }
  throw lastError ?? new Error('AI OCR failed.');
}

export async function processStudyFile(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ExtractionResult> {
  const contentHash = hashBuffer(buffer);
  const cached = extractionCache.get(contentHash);
  if (cached) {
    return { ...cached, cached: true };
  }

  const ext = (fileName.split('.').pop() ?? '').toLowerCase();
  const warnings: string[] = [];
  let pages: string[] = [];
  let fileType: 'pdf' | 'docx' | 'pptx' | 'txt' = 'txt';
  let extractionMethod: 'native' | 'ocr_gemini' | 'mixed' = 'native';

  if (ext === 'pdf' || mimeType === 'application/pdf') {
    fileType = 'pdf';
    try {
      const uint8 = new Uint8Array(buffer);
      const docProxy = await getDocumentProxy(uint8);
      const { text } = await extractText(docProxy, { mergePages: false });
      pages = Array.isArray(text) ? text.map((t) => cleanText(t)) : [cleanText(String(text ?? ''))];
      const totalChars = pages.reduce((acc, p) => acc + p.length, 0);

      if (totalChars < 80 && buffer.length <= 12 * 1024 * 1024) {
        try {
          const ocrText = await extractViaGeminiOcr(buffer, 'application/pdf');
          if (ocrText.length > 40) {
            pages = ocrText
              .split(/---\s*PAGE\s*---/i)
              .map((p) => cleanText(p))
              .filter(Boolean);
            extractionMethod = 'ocr_gemini';
            warnings.push('Scanned PDF detected — text was extracted using AI OCR.');
          } else {
            warnings.push('Very little readable text was detected in this PDF.');
          }
        } catch (ocrErr) {
          warnings.push(
            `Scanned PDF OCR unavailable: ${ocrErr instanceof Error ? ocrErr.message : 'unknown error'}`
          );
        }
      }
    } catch (pdfErr) {
      if (buffer.length <= 12 * 1024 * 1024) {
        const ocrText = await extractViaGeminiOcr(buffer, 'application/pdf');
        pages = ocrText
          .split(/---\s*PAGE\s*---/i)
          .map((p) => cleanText(p))
          .filter(Boolean);
        extractionMethod = 'ocr_gemini';
        warnings.push('Native PDF parser failed; fell back to AI OCR extraction.');
      } else {
        throw new Error(
          `Could not parse PDF: ${pdfErr instanceof Error ? pdfErr.message : 'corrupted file'}`
        );
      }
    }
  } else if (ext === 'docx' || mimeType.includes('wordprocessingml')) {
    fileType = 'docx';
    const res = await mammoth.extractRawText({ buffer });
    const full = cleanText(res.value);
    pages = full ? full.split(/\n{3,}/).map((p) => cleanText(p)).filter(Boolean) : [];
    if (pages.length === 1 && pages[0].length > 3500) {
      const splitPages: string[] = [];
      for (let i = 0; i < pages[0].length; i += 2800) {
        splitPages.push(pages[0].slice(i, i + 2800));
      }
      pages = splitPages;
    }
    if (res.messages?.length) {
      warnings.push(`DOCX parser noted ${res.messages.length} formatting hint(s).`);
    }
  } else if (ext === 'pptx' || mimeType.includes('presentationml')) {
    fileType = 'pptx';
    pages = await extractPptxPages(buffer);
    if (pages.length === 0) {
      warnings.push('No slides with extractable text were found in this PPTX file.');
    }
  } else if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || mimeType.startsWith('image/')) {
    fileType = 'pdf';
    const imgMime = mimeType.startsWith('image/')
      ? mimeType
      : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const ocrText = await extractViaGeminiOcr(buffer, imgMime);
    pages = ocrText ? [cleanText(ocrText)] : [];
    extractionMethod = 'ocr_gemini';
    warnings.push('Image study note extracted via AI OCR.');
  } else {
    fileType = 'txt';
    const raw = cleanText(buffer.toString('utf8'));
    if (raw) {
      const splitPages: string[] = [];
      for (let i = 0; i < raw.length; i += 2800) {
        splitPages.push(raw.slice(i, i + 2800));
      }
      pages = splitPages;
    }
  }

  const pageCount = Math.max(pages.length, 1);
  const emptyPages = pages.filter((p) => p.trim().length < 15).length;
  const readablePages = Math.max(0, pages.length - emptyPages);
  const combinedText = cleanText(pages.join('\n\n'));
  const wordCount = combinedText ? combinedText.split(/\s+/).length : 0;

  if (emptyPages > 0) {
    warnings.push(`${emptyPages} page(s)/slide(s) contained little or no extractable text.`);
  }
  if (wordCount === 0) {
    warnings.push('No readable words could be extracted. Verify the file is not encrypted or blank.');
  }

  const { chapters, topics } = detectChaptersAndTopics(pages);
  const { chunks: rawChunks, duplicateCount } = buildChunks(pages, chapters);
  if (duplicateCount > 0) {
    warnings.push(`${duplicateCount} duplicate passage(s) were deduplicated automatically.`);
  }

  let embeddingsGenerated = false;
  let vectors: number[][] = [];
  if (rawChunks.length > 0 && process.env.GEMINI_API_KEY) {
    try {
      vectors = await embedTexts(rawChunks.map((c) => c.text));
      embeddingsGenerated = vectors.some((v) => v.length > 0);
    } catch (embErr) {
      warnings.push(
        `Embeddings skipped (${embErr instanceof Error ? embErr.message : 'unavailable'}). Keyword RAG remains active.`
      );
    }
  }

  const chunks: ExtractedChunk[] = rawChunks.map((c, idx) => ({
    ...c,
    embedding: vectors[idx] ?? [],
  }));

  const qualityScore: 'high' | 'medium' | 'low' =
    wordCount >= 100 && emptyPages / pageCount < 0.35
      ? 'high'
      : wordCount >= 20
      ? 'medium'
      : 'low';

  const result: ExtractionResult = {
    fileType,
    pageCount,
    wordCount,
    chapters,
    topics,
    excerpt: combinedText.slice(0, 1200),
    qualityReport: {
      extractionMethod,
      pageCount,
      readablePages,
      emptyPages,
      duplicateChunks: duplicateCount,
      wordCount,
      warnings,
      score: qualityScore,
    },
    chunks,
    fullTextSample: combinedText.slice(0, 12000),
    embeddingsGenerated,
    contentHash,
    cached: false,
  };

  if (wordCount > 0) {
    extractionCache.set(contentHash, result);
  }
  return result;
}
