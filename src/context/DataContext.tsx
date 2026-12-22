import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  getDownloadURL,
  ref as storageRef,
  uploadBytesResumable,
  type UploadTask,
} from 'firebase/storage';
import { db, handleFirestoreError, OperationType, storage } from '../lib/firebase.ts';
import { cosineSimilarity, makeSafeId, toTopicDocId } from '../lib/utils.ts';
import { embedSearchQuery, extractMaterialFile, invalidateAiCache } from '../lib/api.ts';
import { useAuth } from './AuthContext.tsx';
import type {
  DocumentChunk,
  Flashcard,
  LearningPath,
  NotificationItem,
  QuizRecord,
  StudyArtifact,
  StudyMaterial,
  StudySession,
  TopicMastery,
} from '../types.ts';

export type UploadJobStatus = 'uploading' | 'extracting' | 'indexing' | 'done' | 'error' | 'cancelled';

export interface UploadJob {
  id: string;
  fileName: string;
  subject: string;
  fileSize: number;
  bytesTransferred: number;
  totalBytes: number;
  uploadPercent: number | null; // Real byte-level transfer percentage (0-100), null once transfer finishes
  status: UploadJobStatus;
  stageLabel: string;
  message?: string;
  error?: string;
  cached?: boolean;
  materialId?: string;
}

interface DataContextValue {
  loading: boolean;
  materials: StudyMaterial[];
  artifacts: StudyArtifact[];
  flashcards: Flashcard[];
  quizzes: QuizRecord[];
  sessions: StudySession[];
  topicMastery: TopicMastery[];
  learningPaths: LearningPath[];
  notifications: NotificationItem[];
  uploadJobs: UploadJob[];
  startMaterialUpload: (file: File, subject: string) => { started: boolean; error?: string };
  cancelMaterialUpload: (jobId: string) => void;
  dismissUploadJob: (jobId: string) => void;
  refreshAll: () => Promise<void>;
  loadMaterialChunks: (materialId: string) => Promise<DocumentChunk[]>;
  searchRagChunks: (queryText: string, materialId?: string, topK?: number) => Promise<DocumentChunk[]>;
  createNotification: (title: string, message: string, category?: NotificationItem['category']) => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  recordTopicPerformance: (params: {
    subject: string;
    topic: string;
    quizCorrect?: number;
    quizTotal?: number;
    flashcardQuality?: number;
  }) => Promise<void>;
  saveMaterialRecord: (
    material: Omit<StudyMaterial, 'id' | 'ownerId'>,
    chunks: Array<{
      chunkIndex: number;
      pageNumber: number;
      chapter: string;
      text: string;
      embedding: number[];
    }>,
    customId?: string
  ) => Promise<string>;
  renameMaterial: (id: string, title: string, subject: string) => Promise<void>;
  deleteMaterial: (id: string) => Promise<void>;
  saveArtifact: (artifact: Omit<StudyArtifact, 'id' | 'ownerId'>) => Promise<string>;
  updateArtifact: (id: string, patch: Partial<StudyArtifact>) => Promise<void>;
  deleteArtifact: (id: string) => Promise<void>;
  saveFlashcard: (card: Omit<Flashcard, 'id' | 'ownerId'>) => Promise<string>;
  saveFlashcardsBatch: (cards: Array<Omit<Flashcard, 'id' | 'ownerId'>>) => Promise<void>;
  updateFlashcard: (id: string, patch: Partial<Flashcard>) => Promise<void>;
  deleteFlashcard: (id: string) => Promise<void>;
  saveQuiz: (quiz: Omit<QuizRecord, 'id' | 'ownerId'>, customId?: string) => Promise<string>;
  completeQuiz: (id: string, patch: Partial<QuizRecord>) => Promise<void>;
  saveStudySession: (session: Omit<StudySession, 'id' | 'ownerId'>) => Promise<string>;
  saveStudySessionsBatch: (items: Array<Omit<StudySession, 'id' | 'ownerId'>>) => Promise<void>;
  updateStudySession: (id: string, patch: Partial<StudySession>) => Promise<void>;
  deleteStudySession: (id: string) => Promise<void>;
  saveLearningPath: (pathItem: Omit<LearningPath, 'id' | 'ownerId'>) => Promise<string>;
  updateLearningPath: (id: string, patch: Partial<LearningPath>) => Promise<void>;
  deleteLearningPath: (id: string) => Promise<void>;
}

const DataContext = createContext<DataContextValue | null>(null);

const ALLOWED_EXTENSIONS = new Set(['pdf', 'docx', 'pptx', 'txt', 'png', 'jpg', 'jpeg', 'webp']);

export function DataProvider({ children }: { children: React.ReactNode }) {
  const { user, authReady } = useAuth();
  const [loading, setLoading] = useState(false);
  const [materials, setMaterials] = useState<StudyMaterial[]>([]);
  const [artifacts, setArtifacts] = useState<StudyArtifact[]>([]);
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
  const [quizzes, setQuizzes] = useState<QuizRecord[]>([]);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [topicMastery, setTopicMastery] = useState<TopicMastery[]>([]);
  const [learningPaths, setLearningPaths] = useState<LearningPath[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [uploadJobs, setUploadJobs] = useState<UploadJob[]>([]);

  // Refs avoid stale closures and unstable callback identities
  const chunkCacheRef = useRef<Record<string, DocumentChunk[]>>({});
  const inFlightChunksRef = useRef<Map<string, Promise<DocumentChunk[]>>>(new Map());
  const materialsRef = useRef<StudyMaterial[]>([]);
  materialsRef.current = materials;
  const topicMasteryRef = useRef<TopicMastery[]>([]);
  topicMasteryRef.current = topicMastery;
  const topicWriteQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const activeUploadHandlesRef = useRef<
    Map<string, { abort: AbortController; storageTask: UploadTask | null; sig: string }>
  >(new Map());

  const uid = user?.uid;
  const canQuery = Boolean(authReady && uid);
  const canWrite = Boolean(authReady && uid && user?.emailVerified);

  const loadScopedCollection = useCallback(
    async <T extends { id: string }>(subCol: string, maxDocs = 100): Promise<T[]> => {
      if (!uid) return [];
      const path = `users/${uid}/${subCol}`;
      try {
        const q = query(collection(db, 'users', uid, subCol), where('ownerId', '==', uid), limit(maxDocs));
        const snap = await getDocs(q);
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<T, 'id'>) } as T));
      } catch (err) {
        console.error(`Failed loading ${path}:`, err);
        return [];
      }
    },
    [uid]
  );

  const refreshAll = useCallback(async () => {
    if (!canQuery || !uid) return;
    setLoading(true);
    try {
      const [mats, arts, cards, qzs, sess, mastery, paths, notifs] = await Promise.all([
        loadScopedCollection<StudyMaterial>('materials', 80),
        loadScopedCollection<StudyArtifact>('artifacts', 80),
        loadScopedCollection<Flashcard>('flashcards', 150),
        loadScopedCollection<QuizRecord>('quizzes', 80),
        loadScopedCollection<StudySession>('studySessions', 120),
        loadScopedCollection<TopicMastery>('topicMastery', 100),
        loadScopedCollection<LearningPath>('learningPaths', 40),
        loadScopedCollection<NotificationItem>('notifications', 40),
      ]);
      const byTimeDesc = <T extends { createdAt?: unknown; updatedAt?: unknown }>(list: T[]) =>
        [...list].sort((a, b) => {
          const getMs = (v: unknown) => {
            if (
              v &&
              typeof v === 'object' &&
              'toMillis' in v &&
              typeof (v as { toMillis: () => number }).toMillis === 'function'
            ) {
              return (v as { toMillis: () => number }).toMillis();
            }
            return 0;
          };
          return (getMs(b.createdAt) || getMs(b.updatedAt)) - (getMs(a.createdAt) || getMs(a.updatedAt));
        });

      const sortedMastery = [...mastery].sort((a, b) => a.masteryScore - b.masteryScore);
      topicMasteryRef.current = sortedMastery;
      setMaterials(byTimeDesc(mats));
      setArtifacts(byTimeDesc(arts));
      setFlashcards(byTimeDesc(cards));
      setQuizzes(byTimeDesc(qzs));
      setSessions([...sess].sort((a, b) => (a.date || '').localeCompare(b.date || '')));
      setTopicMastery(sortedMastery);
      setLearningPaths(byTimeDesc(paths));
      setNotifications(byTimeDesc(notifs));
    } finally {
      setLoading(false);
    }
  }, [canQuery, uid, loadScopedCollection]);

  useEffect(() => {
    if (!canQuery) {
      // Cancel any running uploads if user signs out
      for (const handle of activeUploadHandlesRef.current.values()) {
        handle.abort.abort();
        try {
          handle.storageTask?.cancel();
        } catch {
          // Ignore
        }
      }
      activeUploadHandlesRef.current.clear();
      chunkCacheRef.current = {};
      inFlightChunksRef.current.clear();
      topicMasteryRef.current = [];
      setMaterials([]);
      setArtifacts([]);
      setFlashcards([]);
      setQuizzes([]);
      setSessions([]);
      setTopicMastery([]);
      setLearningPaths([]);
      setNotifications([]);
      setUploadJobs([]);
      return;
    }
    void refreshAll();
  }, [canQuery, refreshAll]);

  const requireVerifiedUid = useCallback((): string => {
    if (!uid) throw new Error('Please sign in to save your study data.');
    if (!user?.emailVerified) {
      throw new Error('Please verify your email address (or sign in with Google) before saving changes.');
    }
    return uid;
  }, [uid, user?.emailVerified]);

  const createNotification = useCallback(
    async (title: string, message: string, category: NotificationItem['category'] = 'recommendation') => {
      if (!canWrite || !uid) return;
      const id = makeSafeId('ntf');
      const path = `users/${uid}/notifications/${id}`;
      try {
        await setDoc(doc(db, 'users', uid, 'notifications', id), {
          ownerId: uid,
          title: title.slice(0, 140),
          message: message.slice(0, 500),
          category,
          read: false,
          createdAt: serverTimestamp(),
        });
        setNotifications((prev) => [
          { id, ownerId: uid, title, message, category, read: false, createdAt: new Date().toISOString() },
          ...prev,
        ]);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [canWrite, uid]
  );

  // Optimistic notification read update
  const markNotificationRead = useCallback(
    async (id: string) => {
      if (!canWrite || !uid) return;
      const path = `users/${uid}/notifications/${id}`;
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
      try {
        await updateDoc(doc(db, 'users', uid, 'notifications', id), { read: true });
      } catch (err) {
        setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: false } : n)));
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [canWrite, uid]
  );

  // Stable chunk loader with ref cache + in-flight deduplication
  const loadMaterialChunks = useCallback(
    async (materialId: string): Promise<DocumentChunk[]> => {
      if (!uid) return [];
      const cached = chunkCacheRef.current[materialId];
      if (cached) return cached;

      const existing = inFlightChunksRef.current.get(materialId);
      if (existing) return existing;

      const path = `users/${uid}/materials/${materialId}/chunks`;
      const promise = (async () => {
        try {
          const q = query(
            collection(db, 'users', uid, 'materials', materialId, 'chunks'),
            where('ownerId', '==', uid),
            limit(60)
          );
          const snap = await getDocs(q);
          const matTitle = materialsRef.current.find((m) => m.id === materialId)?.title ?? 'Material';
          const rows = snap.docs
            .map((d) => ({ id: d.id, materialTitle: matTitle, ...(d.data() as Omit<DocumentChunk, 'id'>) }))
            .sort((a, b) => a.chunkIndex - b.chunkIndex);
          chunkCacheRef.current[materialId] = rows;
          return rows;
        } catch (err) {
          console.error(`Failed loading chunks ${path}:`, err);
          return [];
        } finally {
          inFlightChunksRef.current.delete(materialId);
        }
      })();

      inFlightChunksRef.current.set(materialId, promise);
      return promise;
    },
    [uid]
  );

  const searchRagChunks = useCallback(
    async (queryText: string, materialId?: string, topK = 6): Promise<DocumentChunk[]> => {
      if (!uid) return [];
      const targetMaterials = materialId
        ? materialsRef.current.filter((m) => m.id === materialId)
        : materialsRef.current.slice(0, 6);
      const chunkGroups = await Promise.all(targetMaterials.map((m) => loadMaterialChunks(m.id)));
      const allChunks = chunkGroups.flat();
      if (allChunks.length === 0) return [];

      let queryVec: number[] = [];
      const hasEmbeddings =
        allChunks.length > 3 && allChunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0);
      if (hasEmbeddings) {
        try {
          queryVec = await embedSearchQuery(queryText);
        } catch {
          queryVec = [];
        }
      }

      const words = queryText
        .toLowerCase()
        .split(/[^a-z0-9\u0900-\u097f\u0c00-\u0c7f]+/)
        .filter((w) => w.length > 2);

      const scored = allChunks.map((c) => {
        const vecSim =
          queryVec.length && c.embedding?.length ? cosineSimilarity(queryVec, c.embedding) : 0;
        const hay = c.text.toLowerCase();
        const kwSim = words.length ? words.filter((w) => hay.includes(w)).length / words.length : 0;
        const score = queryVec.length && c.embedding?.length ? vecSim * 0.72 + kwSim * 0.28 : kwSim;
        return { chunk: c, score };
      });

      return scored
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map((s) => s.chunk);
    },
    [uid, loadMaterialChunks]
  );

  const saveMaterialRecord = useCallback(
    async (
      material: Omit<StudyMaterial, 'id' | 'ownerId'>,
      chunks: Array<{
        chunkIndex: number;
        pageNumber: number;
        chapter: string;
        text: string;
        embedding: number[];
      }>,
      customId?: string
    ): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = customId || makeSafeId('mat');
      const path = `users/${ownerId}/materials/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'materials', id), {
          ownerId,
          title: material.title.slice(0, 200),
          fileName: material.fileName.slice(0, 240),
          fileType: material.fileType,
          fileSize: material.fileSize ?? 0,
          subject: material.subject.slice(0, 80),
          storagePath: (material.storagePath ?? '').slice(0, 500),
          downloadUrl: (material.downloadUrl ?? '').slice(0, 2000),
          status: material.status,
          wordCount: material.wordCount ?? 0,
          pageCount: material.pageCount ?? 1,
          chunkCount: chunks.length,
          chapters: (material.chapters ?? []).slice(0, 100),
          topics: (material.topics ?? []).slice(0, 100),
          qualityReport: material.qualityReport ?? {},
          excerpt: (material.excerpt ?? '').slice(0, 2000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Commit all chunk batches concurrently for much faster indexing
        const cachedChunks: DocumentChunk[] = [];
        const batchCommits: Promise<void>[] = [];
        for (let i = 0; i < chunks.length; i += 15) {
          const batch = writeBatch(db);
          const slice = chunks.slice(i, i + 15);
          for (const ch of slice) {
            const cid = `chk_${String(ch.chunkIndex).padStart(4, '0')}`;
            const chunkRef = doc(db, 'users', ownerId, 'materials', id, 'chunks', cid);
            batch.set(chunkRef, {
              ownerId,
              materialId: id,
              chunkIndex: ch.chunkIndex,
              pageNumber: ch.pageNumber,
              chapter: (ch.chapter ?? '').slice(0, 200),
              text: ch.text.slice(0, 3900),
              embedding: Array.isArray(ch.embedding) ? ch.embedding.slice(0, 512) : [],
              createdAt: serverTimestamp(),
            });
            cachedChunks.push({
              id: cid,
              ownerId,
              materialId: id,
              materialTitle: material.title,
              chunkIndex: ch.chunkIndex,
              pageNumber: ch.pageNumber,
              chapter: ch.chapter,
              text: ch.text,
              embedding: ch.embedding,
            });
          }
          batchCommits.push(batch.commit());
        }
        await Promise.all(batchCommits);

        chunkCacheRef.current[id] = cachedChunks;
        invalidateAiCache('/api/ai/recommendations');
        setMaterials((prev) => [
          {
            id,
            ownerId,
            ...material,
            chunkCount: chunks.length,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  // Background upload queue: runs Firebase Storage resumable upload & /api/materials/extract CONCURRENTLY
  const patchUploadJob = useCallback((jobId: string, patch: Partial<UploadJob>) => {
    setUploadJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, ...patch } : j)));
  }, []);

  const dismissUploadJob = useCallback((jobId: string) => {
    setUploadJobs((prev) => prev.filter((j) => j.id !== jobId));
  }, []);

  const cancelMaterialUpload = useCallback(
    (jobId: string) => {
      const handle = activeUploadHandlesRef.current.get(jobId);
      if (handle) {
        handle.abort.abort();
        try {
          handle.storageTask?.cancel();
        } catch {
          // Ignore
        }
        activeUploadHandlesRef.current.delete(jobId);
      }
      patchUploadJob(jobId, {
        status: 'cancelled',
        stageLabel: 'Cancelled',
        uploadPercent: null,
      });
    },
    [patchUploadJob]
  );

  const startMaterialUpload = useCallback(
    (file: File, subject: string): { started: boolean; error?: string } => {
      if (!user) {
        return { started: false, error: 'Please sign in to upload study materials.' };
      }
      if (!user.emailVerified) {
        return {
          started: false,
          error: 'Please verify your email address (or sign in with Google) to upload materials.',
        };
      }
      const ext = (file.name.split('.').pop() ?? '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        return {
          started: false,
          error: 'Unsupported file format. Upload PDF, DOCX, PPTX, TXT, or an image.',
        };
      }
      if (file.size > 20 * 1024 * 1024) {
        return {
          started: false,
          error: 'File exceeds 20 MB limit. Please compress or split it.',
        };
      }

      // Prevent duplicate in-flight uploads of the exact same file
      const sig = `${file.name}:${file.size}:${file.lastModified}`;
      for (const handle of activeUploadHandlesRef.current.values()) {
        if (handle.sig === sig) {
          return { started: false, error: `"${file.name}" is already being uploaded and processed.` };
        }
      }

      const jobId = makeSafeId('upl');
      const materialId = makeSafeId('mat');
      const abort = new AbortController();
      const handleEntry: { abort: AbortController; storageTask: UploadTask | null; sig: string } = {
        abort,
        storageTask: null,
        sig,
      };
      activeUploadHandlesRef.current.set(jobId, handleEntry);

      setUploadJobs((prev) => [
        {
          id: jobId,
          fileName: file.name,
          subject,
          fileSize: file.size,
          bytesTransferred: 0,
          totalBytes: file.size,
          uploadPercent: 0,
          status: 'uploading',
          stageLabel: 'Uploading & extracting document...',
        },
        ...prev.slice(0, 5),
      ]);

      // Fire-and-forget background task so user can freely navigate across StudyAI
      void (async () => {
        const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
        const path = `users/${user.uid}/materials/${materialId}_${cleanName}`;
        let storagePath = path;
        let downloadUrl = '';

        // 1. Start Firebase Storage resumable upload concurrently (best-effort)
        const storagePromise = new Promise<void>((resolve) => {
          try {
            const task = uploadBytesResumable(storageRef(storage, path), file, {
              contentType: file.type || 'application/octet-stream',
            });
            handleEntry.storageTask = task;
            const timeout = setTimeout(() => {
              task.cancel();
              storagePath = '';
              downloadUrl = '';
              resolve();
            }, 25000);

            task.on(
              'state_changed',
              () => {
                // Byte progress is driven by the XHR extraction upload below to avoid double-jumping
              },
              () => {
                clearTimeout(timeout);
                storagePath = '';
                downloadUrl = '';
                resolve();
              },
              async () => {
                clearTimeout(timeout);
                downloadUrl = await getDownloadURL(task.snapshot.ref).catch(() => '');
                resolve();
              }
            );
          } catch {
            storagePath = '';
            downloadUrl = '';
            resolve();
          }
        });

        // 2. Run XHR extraction + Gemini embeddings concurrently with Storage upload
        try {
          const extracted = await extractMaterialFile(file, {
            signal: abort.signal,
            onUploadProgress: (loaded, total) => {
              const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
              patchUploadJob(jobId, {
                bytesTransferred: loaded,
                totalBytes: total,
                uploadPercent: pct,
                status: 'uploading',
                stageLabel: 'Uploading file for processing...',
              });
            },
            onUploadComplete: () => {
              patchUploadJob(jobId, {
                uploadPercent: null,
                status: 'extracting',
                stageLabel: 'Extracting text, chapters & Gemini embeddings...',
              });
            },
          });

          if (abort.signal.aborted) return;

          // Wait briefly for parallel Storage upload to settle before saving downloadUrl
          await storagePromise;
          if (abort.signal.aborted) return;

          patchUploadJob(jobId, {
            status: 'indexing',
            uploadPercent: null,
            stageLabel: `Indexing ${extracted.chunks.length} searchable passage(s) in Firestore...`,
          });

          const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;
          await saveMaterialRecord(
            {
              title,
              fileName: file.name,
              fileType: extracted.fileType,
              fileSize: file.size,
              subject,
              storagePath,
              downloadUrl,
              status: extracted.qualityReport.score === 'low' ? 'warning' : 'ready',
              wordCount: extracted.wordCount,
              pageCount: extracted.pageCount,
              chunkCount: extracted.chunks.length,
              chapters: extracted.chapters,
              topics: extracted.topics,
              qualityReport: extracted.qualityReport,
              excerpt: extracted.excerpt,
            },
            extracted.chunks,
            materialId
          );

          patchUploadJob(jobId, {
            status: 'done',
            uploadPercent: 100,
            cached: Boolean(extracted.cached),
            materialId,
            stageLabel: 'Complete',
            message: `Processed "${title}" — ${extracted.wordCount.toLocaleString()} words, ${extracted.pageCount} page(s), ${extracted.chunks.length} RAG chunk(s)${
              extracted.cached ? ' (reused cached extraction)' : extracted.embeddingsGenerated ? ' with Gemini embeddings' : ''
            }.`,
          });

          void createNotification(
            'Material ready for study',
            `"${title}" (${subject}) was indexed with ${extracted.chunks.length} searchable passages.`,
            'material'
          );
        } catch (err) {
          if (abort.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            return;
          }
          patchUploadJob(jobId, {
            status: 'error',
            uploadPercent: null,
            stageLabel: 'Failed',
            error: err instanceof Error ? err.message : 'Failed to process material.',
          });
        } finally {
          activeUploadHandlesRef.current.delete(jobId);
        }
      })();

      return { started: true };
    },
    [user, patchUploadJob, saveMaterialRecord, createNotification]
  );

  const renameMaterial = useCallback(
    async (id: string, title: string, subject: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/materials/${id}`;
      try {
        await updateDoc(doc(db, 'users', ownerId, 'materials', id), {
          title: title.slice(0, 200),
          subject: subject.slice(0, 80),
          updatedAt: serverTimestamp(),
        });
        setMaterials((prev) => prev.map((m) => (m.id === id ? { ...m, title, subject } : m)));
        invalidateAiCache('/api/ai/recommendations');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const deleteMaterial = useCallback(
    async (id: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/materials/${id}`;
      try {
        const chunksSnap = await getDocs(
          query(
            collection(db, 'users', ownerId, 'materials', id, 'chunks'),
            where('ownerId', '==', ownerId),
            limit(60)
          )
        );
        if (!chunksSnap.empty) {
          const batch = writeBatch(db);
          chunksSnap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
        await deleteDoc(doc(db, 'users', ownerId, 'materials', id));
        delete chunkCacheRef.current[id];
        setMaterials((prev) => prev.filter((m) => m.id !== id));
        invalidateAiCache();
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveArtifact = useCallback(
    async (artifact: Omit<StudyArtifact, 'id' | 'ownerId'>): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = makeSafeId('art');
      const path = `users/${ownerId}/artifacts/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'artifacts', id), {
          ownerId,
          materialId: (artifact.materialId ?? '').slice(0, 128),
          kind: artifact.kind,
          title: artifact.title.slice(0, 220),
          subject: (artifact.subject ?? 'General').slice(0, 80),
          content: artifact.content.slice(0, 58000),
          structuredData: artifact.structuredData ?? {},
          sources: (artifact.sources ?? []).slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setArtifacts((prev) => [
          { id, ownerId, ...artifact, createdAt: new Date().toISOString() },
          ...prev,
        ]);
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const updateArtifact = useCallback(
    async (id: string, patch: Partial<StudyArtifact>) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/artifacts/${id}`;
      const safe: Record<string, unknown> = { updatedAt: serverTimestamp() };
      if (patch.title !== undefined) safe.title = patch.title.slice(0, 220);
      if (patch.subject !== undefined) safe.subject = patch.subject.slice(0, 80);
      if (patch.content !== undefined) safe.content = patch.content.slice(0, 58000);
      if (patch.structuredData !== undefined) safe.structuredData = patch.structuredData;
      try {
        await updateDoc(doc(db, 'users', ownerId, 'artifacts', id), safe);
        setArtifacts((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const deleteArtifact = useCallback(
    async (id: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/artifacts/${id}`;
      try {
        await deleteDoc(doc(db, 'users', ownerId, 'artifacts', id));
        setArtifacts((prev) => prev.filter((a) => a.id !== id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveFlashcard = useCallback(
    async (card: Omit<Flashcard, 'id' | 'ownerId'>): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = makeSafeId('fc');
      const path = `users/${ownerId}/flashcards/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'flashcards', id), {
          ownerId,
          materialId: (card.materialId ?? '').slice(0, 128),
          subject: card.subject.slice(0, 80),
          topic: card.topic.slice(0, 140),
          question: card.question.slice(0, 1500),
          answer: card.answer.slice(0, 2500),
          explanation: (card.explanation ?? '').slice(0, 2500),
          difficulty: card.difficulty,
          bookmarked: Boolean(card.bookmarked),
          easeFactor: card.easeFactor ?? 2.5,
          intervalDays: card.intervalDays ?? 0,
          repetitions: card.repetitions ?? 0,
          reviewCount: card.reviewCount ?? 0,
          lastQuality: card.lastQuality ?? 0,
          nextReviewAt: card.nextReviewAt ?? new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setFlashcards((prev) => [
          { id, ownerId, ...card, createdAt: new Date().toISOString() },
          ...prev,
        ]);
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveFlashcardsBatch = useCallback(
    async (cards: Array<Omit<Flashcard, 'id' | 'ownerId'>>) => {
      const ownerId = requireVerifiedUid();
      const created: Flashcard[] = [];
      const batch = writeBatch(db);
      for (const card of cards.slice(0, 25)) {
        const id = makeSafeId('fc');
        batch.set(doc(db, 'users', ownerId, 'flashcards', id), {
          ownerId,
          materialId: (card.materialId ?? '').slice(0, 128),
          subject: card.subject.slice(0, 80),
          topic: card.topic.slice(0, 140),
          question: card.question.slice(0, 1500),
          answer: card.answer.slice(0, 2500),
          explanation: (card.explanation ?? '').slice(0, 2500),
          difficulty: card.difficulty,
          bookmarked: false,
          easeFactor: 2.5,
          intervalDays: 0,
          repetitions: 0,
          reviewCount: 0,
          lastQuality: 0,
          nextReviewAt: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        created.push({
          id,
          ownerId,
          ...card,
          bookmarked: false,
          easeFactor: 2.5,
          intervalDays: 0,
          repetitions: 0,
          reviewCount: 0,
          nextReviewAt: new Date().toISOString(),
        });
      }
      try {
        await batch.commit();
        setFlashcards((prev) => [...created, ...prev]);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${ownerId}/flashcards`);
      }
    },
    [requireVerifiedUid]
  );

  // Optimistic flashcard updates (instant SM-2 rating / bookmark feel)
  const updateFlashcard = useCallback(
    async (id: string, patch: Partial<Flashcard>) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/flashcards/${id}`;
      const safe: Record<string, unknown> = { updatedAt: serverTimestamp() };
      const allowed: Array<keyof Flashcard> = [
        'subject', 'topic', 'question', 'answer', 'explanation', 'difficulty',
        'bookmarked', 'easeFactor', 'intervalDays', 'repetitions',
        'reviewCount', 'lastQuality', 'nextReviewAt',
      ];
      for (const k of allowed) {
        if (patch[k] !== undefined) safe[k] = patch[k];
      }

      let previous: Flashcard | undefined;
      setFlashcards((prev) => {
        previous = prev.find((c) => c.id === id);
        return prev.map((c) => (c.id === id ? { ...c, ...patch } : c));
      });

      try {
        await updateDoc(doc(db, 'users', ownerId, 'flashcards', id), safe);
      } catch (err) {
        if (previous) {
          const rollback = previous;
          setFlashcards((prev) => prev.map((c) => (c.id === id ? rollback : c)));
        }
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const deleteFlashcard = useCallback(
    async (id: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/flashcards/${id}`;
      try {
        await deleteDoc(doc(db, 'users', ownerId, 'flashcards', id));
        setFlashcards((prev) => prev.filter((c) => c.id !== id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveQuiz = useCallback(
    async (quiz: Omit<QuizRecord, 'id' | 'ownerId'>, customId?: string): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = customId || makeSafeId('qz');
      const path = `users/${ownerId}/quizzes/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'quizzes', id), {
          ownerId,
          materialId: (quiz.materialId ?? '').slice(0, 128),
          title: quiz.title.slice(0, 200),
          subject: quiz.subject.slice(0, 80),
          difficulty: quiz.difficulty,
          status: quiz.status,
          totalQuestions: quiz.totalQuestions,
          correctCount: quiz.correctCount ?? 0,
          accuracy: quiz.accuracy ?? 0,
          durationSeconds: quiz.durationSeconds ?? 0,
          questions: (quiz.questions ?? []).slice(0, 50),
          answers: quiz.answers ?? {},
          topicStats: (quiz.topicStats ?? []).slice(0, 50),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setQuizzes((prev) => [{ id, ownerId, ...quiz, createdAt: new Date().toISOString() }, ...prev]);
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const completeQuiz = useCallback(
    async (id: string, patch: Partial<QuizRecord>) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/quizzes/${id}`;
      try {
        await updateDoc(doc(db, 'users', ownerId, 'quizzes', id), {
          status: 'completed',
          correctCount: patch.correctCount ?? 0,
          accuracy: patch.accuracy ?? 0,
          durationSeconds: patch.durationSeconds ?? 0,
          answers: patch.answers ?? {},
          topicStats: (patch.topicStats ?? []).slice(0, 50),
          updatedAt: serverTimestamp(),
        });
        setQuizzes((prev) =>
          prev.map((q) => (q.id === id ? { ...q, ...patch, status: 'completed' } : q))
        );
        invalidateAiCache('/api/ai/recommendations');
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  // Uses topicMasteryRef so concurrent calls (e.g. Promise.all after a quiz) never overwrite each other
  const recordTopicPerformance = useCallback(
    async (params: {
      subject: string;
      topic: string;
      quizCorrect?: number;
      quizTotal?: number;
      flashcardQuality?: number;
    }) => {
      if (!canWrite || !uid) return;
      const docId = toTopicDocId(params.subject, params.topic);
      const existing = topicMasteryRef.current.find((t) => t.id === docId);

      const quizAttempts = (existing?.quizAttempts ?? 0) + (params.quizTotal ? 1 : 0);
      const quizCorrect = (existing?.quizCorrect ?? 0) + (params.quizCorrect ?? 0);
      const quizTotal = (existing?.quizTotal ?? 0) + (params.quizTotal ?? 0);
      const flashcardReviews =
        (existing?.flashcardReviews ?? 0) + (params.flashcardQuality !== undefined ? 1 : 0);
      const flashcardScoreSum = (existing?.flashcardScoreSum ?? 0) + (params.flashcardQuality ?? 0);

      const quizPct = quizTotal > 0 ? (quizCorrect / quizTotal) * 100 : null;
      const fcPct = flashcardReviews > 0 ? (flashcardScoreSum / (flashcardReviews * 5)) * 100 : null;
      let masteryScore = 0;
      if (quizPct !== null && fcPct !== null) masteryScore = Math.round(quizPct * 0.65 + fcPct * 0.35);
      else if (quizPct !== null) masteryScore = Math.round(quizPct);
      else if (fcPct !== null) masteryScore = Math.round(fcPct);

      const isWeak = masteryScore < 65 && (quizTotal >= 1 || flashcardReviews >= 1);

      const updated: TopicMastery = {
        id: docId,
        ownerId: uid,
        subject: params.subject,
        topic: params.topic,
        quizAttempts,
        quizCorrect,
        quizTotal,
        flashcardReviews,
        flashcardScoreSum,
        masteryScore,
        isWeak,
      };

      // Update ref & state synchronously so parallel updates compose cleanly
      const nextList = [
        ...topicMasteryRef.current.filter((t) => t.id !== docId),
        updated,
      ].sort((a, b) => a.masteryScore - b.masteryScore);
      topicMasteryRef.current = nextList;
      setTopicMastery(nextList);

      const ref = doc(db, 'users', uid, 'topicMastery', docId);
      const path = `users/${uid}/topicMastery/${docId}`;
      const payload = {
        ownerId: uid,
        subject: params.subject.slice(0, 80),
        topic: params.topic.slice(0, 140),
        quizAttempts,
        quizCorrect,
        quizTotal,
        flashcardReviews,
        flashcardScoreSum,
        masteryScore,
        isWeak,
        updatedAt: serverTimestamp(),
      };

      // Queue per docId + merge setDoc avoids NOT_FOUND and out-of-order overwrites
      const prev = topicWriteQueuesRef.current.get(docId) ?? Promise.resolve();
      const next = prev
        .catch(() => {})
        .then(async () => {
          await setDoc(ref, payload, { merge: true });
        });
      topicWriteQueuesRef.current.set(docId, next);
      try {
        await next;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      } finally {
        if (topicWriteQueuesRef.current.get(docId) === next) {
          topicWriteQueuesRef.current.delete(docId);
        }
      }
    },
    [canWrite, uid]
  );

  const saveStudySession = useCallback(
    async (session: Omit<StudySession, 'id' | 'ownerId'>): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = makeSafeId('ses');
      const path = `users/${ownerId}/studySessions/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'studySessions', id), {
          ownerId,
          title: session.title.slice(0, 200),
          subject: session.subject.slice(0, 80),
          topic: (session.topic ?? '').slice(0, 160),
          date: session.date.slice(0, 20),
          startTime: (session.startTime ?? '09:00').slice(0, 20),
          durationMinutes: Math.max(5, Math.min(720, session.durationMinutes)),
          priority: session.priority ?? 'medium',
          sessionType: session.sessionType ?? 'study',
          completed: Boolean(session.completed),
          notes: (session.notes ?? '').slice(0, 1000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setSessions((prev) =>
          [...prev, { id, ownerId, ...session }].sort((a, b) => a.date.localeCompare(b.date))
        );
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveStudySessionsBatch = useCallback(
    async (items: Array<Omit<StudySession, 'id' | 'ownerId'>>) => {
      const ownerId = requireVerifiedUid();
      const batch = writeBatch(db);
      const created: StudySession[] = [];
      for (const s of items.slice(0, 25)) {
        const id = makeSafeId('ses');
        batch.set(doc(db, 'users', ownerId, 'studySessions', id), {
          ownerId,
          title: s.title.slice(0, 200),
          subject: s.subject.slice(0, 80),
          topic: (s.topic ?? '').slice(0, 160),
          date: s.date.slice(0, 20),
          startTime: (s.startTime ?? '09:00').slice(0, 20),
          durationMinutes: Math.max(5, Math.min(720, s.durationMinutes)),
          priority: s.priority ?? 'medium',
          sessionType: s.sessionType ?? 'study',
          completed: Boolean(s.completed),
          notes: (s.notes ?? '').slice(0, 1000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        created.push({ id, ownerId, ...s });
      }
      try {
        await batch.commit();
        setSessions((prev) => [...prev, ...created].sort((a, b) => a.date.localeCompare(b.date)));
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${ownerId}/studySessions`);
      }
    },
    [requireVerifiedUid]
  );

  // Optimistic study session update (instant checkbox toggle)
  const updateStudySession = useCallback(
    async (id: string, patch: Partial<StudySession>) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/studySessions/${id}`;
      const safe: Record<string, unknown> = { updatedAt: serverTimestamp() };
      const allowed: Array<keyof StudySession> = [
        'title', 'subject', 'topic', 'date', 'startTime', 'durationMinutes',
        'priority', 'sessionType', 'completed', 'notes',
      ];
      for (const k of allowed) {
        if (patch[k] !== undefined) safe[k] = patch[k];
      }

      let previous: StudySession | undefined;
      setSessions((prev) => {
        previous = prev.find((s) => s.id === id);
        return prev
          .map((s) => (s.id === id ? { ...s, ...patch } : s))
          .sort((a, b) => a.date.localeCompare(b.date));
      });

      try {
        await updateDoc(doc(db, 'users', ownerId, 'studySessions', id), safe);
      } catch (err) {
        if (previous) {
          const rollback = previous;
          setSessions((prev) =>
            prev.map((s) => (s.id === id ? rollback : s)).sort((a, b) => a.date.localeCompare(b.date))
          );
        }
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const deleteStudySession = useCallback(
    async (id: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/studySessions/${id}`;
      try {
        await deleteDoc(doc(db, 'users', ownerId, 'studySessions', id));
        setSessions((prev) => prev.filter((s) => s.id !== id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [requireVerifiedUid]
  );

  const saveLearningPath = useCallback(
    async (pathItem: Omit<LearningPath, 'id' | 'ownerId'>): Promise<string> => {
      const ownerId = requireVerifiedUid();
      const id = makeSafeId('lp');
      const path = `users/${ownerId}/learningPaths/${id}`;
      try {
        await setDoc(doc(db, 'users', ownerId, 'learningPaths', id), {
          ownerId,
          title: pathItem.title.slice(0, 200),
          subject: pathItem.subject.slice(0, 80),
          steps: pathItem.steps.slice(0, 40),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setLearningPaths((prev) => [{ id, ownerId, ...pathItem }, ...prev]);
        return id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const updateLearningPath = useCallback(
    async (id: string, patch: Partial<LearningPath>) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/learningPaths/${id}`;
      try {
        await updateDoc(doc(db, 'users', ownerId, 'learningPaths', id), {
          ...(patch.title ? { title: patch.title.slice(0, 200) } : {}),
          ...(patch.subject ? { subject: patch.subject.slice(0, 80) } : {}),
          ...(patch.steps ? { steps: patch.steps.slice(0, 40) } : {}),
          updatedAt: serverTimestamp(),
        });
        setLearningPaths((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [requireVerifiedUid]
  );

  const deleteLearningPath = useCallback(
    async (id: string) => {
      const ownerId = requireVerifiedUid();
      const path = `users/${ownerId}/learningPaths/${id}`;
      try {
        await deleteDoc(doc(db, 'users', ownerId, 'learningPaths', id));
        setLearningPaths((prev) => prev.filter((p) => p.id !== id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [requireVerifiedUid]
  );

  const value = useMemo<DataContextValue>(
    () => ({
      loading,
      materials,
      artifacts,
      flashcards,
      quizzes,
      sessions,
      topicMastery,
      learningPaths,
      notifications,
      uploadJobs,
      startMaterialUpload,
      cancelMaterialUpload,
      dismissUploadJob,
      refreshAll,
      loadMaterialChunks,
      searchRagChunks,
      createNotification,
      markNotificationRead,
      recordTopicPerformance,
      saveMaterialRecord,
      renameMaterial,
      deleteMaterial,
      saveArtifact,
      updateArtifact,
      deleteArtifact,
      saveFlashcard,
      saveFlashcardsBatch,
      updateFlashcard,
      deleteFlashcard,
      saveQuiz,
      completeQuiz,
      saveStudySession,
      saveStudySessionsBatch,
      updateStudySession,
      deleteStudySession,
      saveLearningPath,
      updateLearningPath,
      deleteLearningPath,
    }),
    [
      loading,
      materials,
      artifacts,
      flashcards,
      quizzes,
      sessions,
      topicMastery,
      learningPaths,
      notifications,
      uploadJobs,
      startMaterialUpload,
      cancelMaterialUpload,
      dismissUploadJob,
      refreshAll,
      loadMaterialChunks,
      searchRagChunks,
      createNotification,
      markNotificationRead,
      recordTopicPerformance,
      saveMaterialRecord,
      renameMaterial,
      deleteMaterial,
      saveArtifact,
      updateArtifact,
      deleteArtifact,
      saveFlashcard,
      saveFlashcardsBatch,
      updateFlashcard,
      deleteFlashcard,
      saveQuiz,
      completeQuiz,
      saveStudySession,
      saveStudySessionsBatch,
      updateStudySession,
      deleteStudySession,
      saveLearningPath,
      updateLearningPath,
      deleteLearningPath,
    ]
  );

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData(): DataContextValue {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used within DataProvider');
  return ctx;
}
