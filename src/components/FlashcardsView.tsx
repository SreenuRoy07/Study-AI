import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Layers,
  Loader2,
  Plus,
  RotateCw,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { generateFlashcardsApi, sampleContext } from '../lib/api.ts';
import { computeNextReview, SUBJECT_OPTIONS } from '../lib/utils.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import type { Flashcard } from '../types.ts';

interface FlashcardsViewProps {
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function FlashcardsView({ registerGuard }: FlashcardsViewProps) {
  const { addStudyMinutes } = useAuth();
  const {
    materials,
    flashcards,
    topicMastery,
    loadMaterialChunks,
    saveFlashcard,
    saveFlashcardsBatch,
    updateFlashcard,
    deleteFlashcard,
    recordTopicPerformance,
  } = useData();

  const [subjectFilter, setSubjectFilter] = useState('All');
  const [dueOnly, setDueOnly] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [shuffledOrder, setShuffledOrder] = useState<string[] | null>(null);

  // AI Generator state
  const [genOpen, setGenOpen] = useState(false);
  const [genMaterialId, setGenMaterialId] = useState('');
  const [genSubject, setGenSubject] = useState('Mathematics');
  const [genContext, setGenContext] = useState('');
  const [genCount, setGenCount] = useState(8);
  const [genBusy, setGenBusy] = useState(false);
  const [error, setError] = useState('');
  const genAbortRef = useRef<AbortController | null>(null);

  // Custom / Edit Modal
  const [editOpen, setEditOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<Flashcard | null>(null);
  const [formSubject, setFormSubject] = useState('Mathematics');
  const [formTopic, setFormTopic] = useState('');
  const [formQ, setFormQ] = useState('');
  const [formA, setFormA] = useState('');
  const [formExp, setFormExp] = useState('');
  const [formDiff, setFormDiff] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const isEditDirty = useMemo(() => {
    if (!editOpen) return false;
    if (editingCard) {
      return (
        formSubject !== editingCard.subject ||
        formTopic !== editingCard.topic ||
        formQ !== editingCard.question ||
        formA !== editingCard.answer ||
        formExp !== (editingCard.explanation ?? '') ||
        formDiff !== editingCard.difficulty
      );
    }
    return Boolean(formTopic.trim() || formQ.trim() || formA.trim() || formExp.trim());
  }, [editOpen, editingCard, formSubject, formTopic, formQ, formA, formExp, formDiff]);

  const requestCloseEdit = () => {
    if (isEditDirty) {
      setConfirmDiscard(true);
    } else {
      setEditOpen(false);
    }
  };

  // Register navigation guard if edit modal has unsaved edits or AI is generating
  const guardRef = useRef({ isEditDirty, genBusy });
  guardRef.current = { isEditDirty, genBusy };
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() => {
      if (guardRef.current.genBusy) {
        return 'AI flashcards are currently being generated. Leaving now may discard the results.';
      }
      if (guardRef.current.isEditDirty) {
        return 'You have unsaved changes in your flashcard form. Discard them and leave?';
      }
      return null;
    });
    return () => registerGuardRef.current?.(null);
  }, []);

  // Escape key closes open modals
  useEffect(() => {
    if ((!genOpen && !editOpen) || confirmDiscard) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editOpen) requestCloseEdit();
        else if (genOpen && !genBusy) setGenOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [genOpen, editOpen, confirmDiscard, isEditDirty, genBusy]);

  const subjects = useMemo(() => {
    const s = new Set<string>(['All']);
    flashcards.forEach((c) => s.add(c.subject));
    return [...s];
  }, [flashcards]);

  const deck = useMemo(() => {
    const now = Date.now();
    let list = flashcards.filter((c) => {
      if (subjectFilter !== 'All' && c.subject !== subjectFilter) return false;
      if (bookmarkedOnly && !c.bookmarked) return false;
      if (dueOnly && c.nextReviewAt && Date.parse(c.nextReviewAt) > now) return false;
      return true;
    });
    if (shuffledOrder) {
      const orderMap = new Map(shuffledOrder.map((id, i) => [id, i]));
      list = [...list].sort((a, b) => (orderMap.get(a.id) ?? 999) - (orderMap.get(b.id) ?? 999));
    }
    return list;
  }, [flashcards, subjectFilter, bookmarkedOnly, dueOnly, shuffledOrder]);

  const safeIndex = deck.length > 0 ? Math.min(index, deck.length - 1) : 0;
  const activeCard = deck[safeIndex] ?? null;

  const dueCount = useMemo(() => {
    const now = Date.now();
    return flashcards.filter((c) => !c.nextReviewAt || Date.parse(c.nextReviewAt) <= now).length;
  }, [flashcards]);

  const handleShuffle = () => {
    const ids = deck.map((c) => c.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    setShuffledOrder(ids);
    setIndex(0);
    setFlipped(false);
  };

  const handleReview = async (quality: number) => {
    if (!activeCard) return;
    const sm2 = computeNextReview(
      quality,
      activeCard.easeFactor ?? 2.5,
      activeCard.intervalDays ?? 0,
      activeCard.repetitions ?? 0
    );
    setFlipped(false);
    setIndex((i) => (deck.length > 1 ? (i + 1) % deck.length : 0));
    await Promise.all([
      updateFlashcard(activeCard.id, {
        ...sm2,
        lastQuality: quality,
        reviewCount: (activeCard.reviewCount ?? 0) + 1,
      }),
      recordTopicPerformance({
        subject: activeCard.subject,
        topic: activeCard.topic,
        flashcardQuality: quality,
      }),
    ]);
    void addStudyMinutes(1);
  };

  const handleGenerate = async () => {
    if (genBusy) return;
    setError('');
    setGenBusy(true);
    genAbortRef.current?.abort();
    genAbortRef.current = new AbortController();
    try {
      let context = genContext.trim();
      let subject = genSubject;
      if (genMaterialId) {
        const mat = materials.find((m) => m.id === genMaterialId);
        if (mat) {
          const chunks = await loadMaterialChunks(mat.id);
          context = sampleContext(chunks.map((c) => c.text).join('\n\n') || mat.excerpt || '', 12000);
          subject = mat.subject;
        }
      } else {
        context = sampleContext(context, 12000);
      }
      if (context.length < 10) {
        throw new Error('Select a material or enter notes/topic text to generate flashcards.');
      }
      const weak = topicMastery.filter((t) => t.isWeak).map((w) => w.topic);
      const existingQuestions = flashcards
        .filter((c) => c.subject === subject)
        .map((c) => c.question)
        .slice(0, 15);
      const res = await generateFlashcardsApi(
        {
          subject,
          context,
          count: genCount,
          focusTopics: weak,
          existingQuestions,
        },
        genAbortRef.current.signal
      );
      await saveFlashcardsBatch(
        res.cards.map((c) => ({
          materialId: genMaterialId || undefined,
          subject,
          topic: c.topic,
          question: c.question,
          answer: c.answer,
          explanation: c.explanation,
          difficulty: c.difficulty,
        }))
      );
      setGenOpen(false);
      setGenContext('');
      setIndex(0);
      setFlipped(false);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Flashcard generation failed.');
      }
    } finally {
      setGenBusy(false);
      genAbortRef.current = null;
    }
  };

  const openNewCard = () => {
    setEditingCard(null);
    setFormSubject('Mathematics');
    setFormTopic('');
    setFormQ('');
    setFormA('');
    setFormExp('');
    setFormDiff('medium');
    setEditOpen(true);
  };

  const openEditCard = (card: Flashcard) => {
    setEditingCard(card);
    setFormSubject(card.subject);
    setFormTopic(card.topic);
    setFormQ(card.question);
    setFormA(card.answer);
    setFormExp(card.explanation ?? '');
    setFormDiff(card.difficulty);
    setEditOpen(true);
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formQ.trim() || !formA.trim()) return;
    if (editingCard) {
      await updateFlashcard(editingCard.id, {
        subject: formSubject,
        topic: formTopic.trim() || 'General',
        question: formQ.trim(),
        answer: formA.trim(),
        explanation: formExp.trim(),
        difficulty: formDiff,
      });
    } else {
      await saveFlashcard({
        subject: formSubject,
        topic: formTopic.trim() || 'General',
        question: formQ.trim(),
        answer: formA.trim(),
        explanation: formExp.trim(),
        difficulty: formDiff,
      });
    }
    setEditOpen(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
            Flashcards &amp; Spaced Repetition
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {flashcards.length} total cards · {dueCount} due for review today
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={openNewCard}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131932] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Custom Card
          </button>
          <button
            onClick={() => setGenOpen(true)}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-md shadow-indigo-500/20 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" /> Generate with AI
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {subjects.map((s) => (
            <button
              key={s}
              onClick={() => {
                setSubjectFilter(s);
                setIndex(0);
                setFlipped(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                subjectFilter === s
                  ? 'bg-[#4F46E5] text-white'
                  : 'bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setDueOnly((v) => !v);
              setIndex(0);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
              dueOnly ? 'bg-amber-50 border-amber-400 text-amber-800' : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            Due Only
          </button>
          <button
            onClick={() => {
              setBookmarkedOnly((v) => !v);
              setIndex(0);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
              bookmarkedOnly ? 'bg-indigo-50 border-indigo-400 text-indigo-700' : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            Bookmarked
          </button>
          <button
            onClick={handleShuffle}
            disabled={deck.length < 2}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Shuffle className="w-3.5 h-3.5" /> Shuffle
          </button>
        </div>
      </div>

      {/* Active Flashcard Stage */}
      {!activeCard ? (
        <div className="rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-12 text-center">
          <Layers className="w-10 h-10 text-indigo-300 mx-auto mb-3" />
          <div className="text-base font-bold text-[#141A33] dark:text-white">
            No flashcards in this view
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Generate flashcards from your uploaded materials or create a custom card.
          </p>
        </div>
      ) : (
        <div className="max-w-2xl mx-auto space-y-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="tabular-nums font-semibold">
              Card {safeIndex + 1} of {deck.length} · {activeCard.subject} · {activeCard.topic}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => void updateFlashcard(activeCard.id, { bookmarked: !activeCard.bookmarked })}
                aria-label="Bookmark card"
                className={`p-1.5 rounded-lg cursor-pointer ${
                  activeCard.bookmarked ? 'text-amber-500' : 'text-slate-400 hover:text-slate-600'
                }`}
              >
                <Bookmark className={`w-4 h-4 ${activeCard.bookmarked ? 'fill-current' : ''}`} />
              </button>
              <button
                onClick={() => openEditCard(activeCard)}
                aria-label="Edit card"
                className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 cursor-pointer"
              >
                <Edit3 className="w-4 h-4" />
              </button>
              <button
                onClick={() => void deleteFlashcard(activeCard.id)}
                aria-label="Delete card"
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 3D Flip Card */}
          <div
            key={activeCard.id}
            onClick={() => setFlipped((f) => !f)}
            className="perspective-1000 h-[310px] cursor-pointer select-none animate-card-switch hover-lift"
          >
            <div
              className={`relative w-full h-full transition-transform duration-500 transform-style-preserve-3d ${
                flipped ? 'rotate-y-180' : ''
              }`}
            >
              {/* Front */}
              <div className="absolute inset-0 backface-hidden rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-lg p-8 flex flex-col items-center justify-center text-center">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-3">
                  Question · {activeCard.difficulty}
                </span>
                <p className="text-xl font-bold text-[#141A33] dark:text-white leading-relaxed">
                  {activeCard.question}
                </p>
                <span className="mt-6 text-xs text-slate-400 inline-flex items-center gap-1">
                  <RotateCw className="w-3.5 h-3.5" /> Tap card to reveal answer
                </span>
              </div>

              {/* Back */}
              <div className="absolute inset-0 backface-hidden rotate-y-180 rounded-3xl bg-gradient-to-br from-[#1E3A8A] via-[#3730A3] to-[#5B21B6] text-white shadow-lg p-8 flex flex-col items-center justify-center text-center">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-200 mb-3">
                  Answer
                </span>
                <p className="text-lg font-bold leading-relaxed">{activeCard.answer}</p>
                {activeCard.explanation && (
                  <p className="mt-4 text-xs text-indigo-100/90 max-w-md leading-relaxed">
                    {activeCard.explanation}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* SM-2 Rating Controls */}
          <div className="grid grid-cols-4 gap-2.5">
            {[
              { q: 1, label: 'Again', sub: '1 day', cls: 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200' },
              { q: 3, label: 'Hard', sub: 'Short', cls: 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200' },
              { q: 4, label: 'Good', sub: 'Normal', cls: 'bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200' },
              { q: 5, label: 'Easy', sub: 'Longer', cls: 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200' },
            ].map((btn) => (
              <button
                key={btn.q}
                onClick={() => void handleReview(btn.q)}
                className={`py-2.5 rounded-xl border text-center transition cursor-pointer btn-press ${btn.cls}`}
              >
                <div className="text-xs font-bold">{btn.label}</div>
                <div className="text-[10px] opacity-75">{btn.sub}</div>
              </button>
            ))}
          </div>

          {/* Prev / Next */}
          <div className="flex items-center justify-between pt-1">
            <button
              onClick={() => {
                setFlipped(false);
                setIndex((i) => (i - 1 + deck.length) % deck.length);
              }}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            <button
              onClick={() => {
                setFlipped(false);
                setIndex((i) => (i + 1) % deck.length);
              }}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* AI Generate Modal */}
      {genOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => {
            if (!genBusy) setGenOpen(false);
          }}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-md w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-4 animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                Generate AI Flashcards
              </h3>
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                aria-label="Close generate modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <select
              value={genMaterialId}
              onChange={(e) => setGenMaterialId(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="">Use Custom Topic / Notes</option>
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.subject})
                </option>
              ))}
            </select>
            {!genMaterialId && (
              <>
                <select
                  value={genSubject}
                  onChange={(e) => setGenSubject(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  {SUBJECT_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <textarea
                  value={genContext}
                  onChange={(e) => setGenContext(e.target.value)}
                  rows={4}
                  placeholder="Enter topic or paste study notes..."
                  className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
                />
              </>
            )}
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-600 dark:text-slate-300">Number of cards</span>
              <select
                value={genCount}
                onChange={(e) => setGenCount(Number(e.target.value))}
                className="h-9 px-3 rounded-lg bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 font-semibold"
              >
                {[5, 8, 12, 16].map((n) => (
                  <option key={n} value={n}>{n} cards</option>
                ))}
              </select>
            </div>
            {error && (
              <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 text-xs text-rose-600 flex items-center justify-between gap-2">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => setError('')}
                  aria-label="Dismiss error"
                  className="p-0.5 rounded hover:bg-rose-100 dark:hover:bg-rose-500/20 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              {genBusy && (
                <button
                  type="button"
                  onClick={() => genAbortRef.current?.abort()}
                  className="h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  Cancel
                </button>
              )}
              <button
                onClick={() => void handleGenerate()}
                disabled={genBusy}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
              >
                {genBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {genBusy ? 'Generating...' : 'Generate Flashcards'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create/Edit Card Modal */}
      {editOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={requestCloseEdit}
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveCard}
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-3 animate-modal-panel"
          >
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                {editingCard ? 'Edit Flashcard' : 'New Custom Flashcard'}
              </h3>
              <button
                type="button"
                onClick={requestCloseEdit}
                aria-label="Close card editor"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <select
                value={formSubject}
                onChange={(e) => setFormSubject(e.target.value)}
                className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
              >
                {SUBJECT_OPTIONS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <select
                value={formDiff}
                onChange={(e) => setFormDiff(e.target.value as typeof formDiff)}
                className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <input
              value={formTopic}
              onChange={(e) => setFormTopic(e.target.value)}
              placeholder="Topic (e.g. Integrals)"
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <textarea
              required
              value={formQ}
              onChange={(e) => setFormQ(e.target.value)}
              rows={2}
              placeholder="Question"
              className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <textarea
              required
              value={formA}
              onChange={(e) => setFormA(e.target.value)}
              rows={2}
              placeholder="Answer"
              className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <textarea
              value={formExp}
              onChange={(e) => setFormExp(e.target.value)}
              rows={2}
              placeholder="Explanation (optional)"
              className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={requestCloseEdit}
                className="flex-1 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 h-10 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
              >
                Save Card
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard flashcard changes?"
        message="You have unsaved text in this flashcard. Closing now will lose your changes."
        confirmLabel="Discard"
        cancelLabel="Keep Editing"
        variant="danger"
        onConfirm={() => {
          setConfirmDiscard(false);
          setEditOpen(false);
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </div>
  );
}
