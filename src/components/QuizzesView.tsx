import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Flag,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Trophy,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { evaluateShortAnswer, generateQuizApi, sampleContext } from '../lib/api.ts';
import { SUBJECT_OPTIONS } from '../lib/utils.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import type { QuizQuestion, QuizRecord, QuizTopicStat } from '../types.ts';

interface QuizzesViewProps {
  isActive?: boolean;
  onCloseSection?: () => void;
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function QuizzesView({ isActive = true, onCloseSection, registerGuard }: QuizzesViewProps) {
  const { addStudyMinutes } = useAuth();
  const {
    materials,
    quizzes,
    topicMastery,
    loadMaterialChunks,
    saveQuiz,
    completeQuiz,
    recordTopicPerformance,
    createNotification,
  } = useData();

  // Generator config
  const [selectedMaterialId, setSelectedMaterialId] = useState('');
  const [subject, setSubject] = useState('Mathematics');
  const [customTopic, setCustomTopic] = useState('');
  const [count, setCount] = useState(6);
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard' | 'mixed'>('mixed');
  const [types, setTypes] = useState<Array<'mcq' | 'true_false' | 'short_answer'>>([
    'mcq',
    'true_false',
  ]);
  const [targetWeakOnly, setTargetWeakOnly] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const genAbortRef = useRef<AbortController | null>(null);

  // Active exam state
  const [activeQuizId, setActiveQuizId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState('');
  const [activeSubject, setActiveSubject] = useState('');
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [startSeconds, setStartSeconds] = useState(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  // Active exit confirmation
  const [confirmExit, setConfirmExit] = useState(false);

  // Results state
  const [resultQuiz, setResultQuiz] = useState<QuizRecord | null>(null);
  const [shortFeedback, setShortFeedback] = useState<Record<string, { isCorrect: boolean; feedback: string }>>({});

  const weakTopics = useMemo(() => topicMastery.filter((t) => t.isWeak), [topicMastery]);
  const completedQuizzes = useMemo(
    () => quizzes.filter((q) => q.status === 'completed'),
    [quizzes]
  );

  // Register navigation guard while a quiz is actively running
  const guardStateRef = useRef({ activeQuizId: Boolean(activeQuizId && !resultQuiz), evaluating });
  guardStateRef.current = { activeQuizId: Boolean(activeQuizId && !resultQuiz), evaluating };
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() => {
      if (guardStateRef.current.evaluating) {
        return 'Your quiz is currently being graded. Leaving now may interrupt saving your results.';
      }
      if (guardStateRef.current.activeQuizId) {
        return 'You have an active quiz in progress. Leaving now will discard your current answers and timer.';
      }
      return null;
    });
    return () => registerGuardRef.current?.(null);
  }, []);

  // Escape key closes Confirm Submit modal
  useEffect(() => {
    if (!confirmSubmit) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmSubmit(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [confirmSubmit]);

  // Always invoke the latest submitExam closure when the countdown expires
  const submitExamRef = useRef<() => Promise<void>>(async () => {});

  // Countdown timer during active exam (pauses if view is hidden)
  useEffect(() => {
    if (!isActive || !activeQuizId || resultQuiz || secondsLeft <= 0) return;
    const t = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          clearInterval(t);
          void submitExamRef.current();
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [isActive, activeQuizId, resultQuiz, secondsLeft > 0]);

  const toggleType = (t: 'mcq' | 'true_false' | 'short_answer') => {
    setTypes((prev) =>
      prev.includes(t) ? (prev.length > 1 ? prev.filter((x) => x !== t) : prev) : [...prev, t]
    );
  };

  const handleGenerate = async () => {
    if (generating) return;
    setError('');
    setGenerating(true);
    genAbortRef.current?.abort();
    genAbortRef.current = new AbortController();
    try {
      let context = customTopic.trim();
      let quizSubject = subject;
      let quizTitle = customTopic.trim() ? `${customTopic.trim()} Quiz` : `${subject} Practice Quiz`;

      if (selectedMaterialId) {
        const mat = materials.find((m) => m.id === selectedMaterialId);
        if (mat) {
          const chunks = await loadMaterialChunks(mat.id);
          const tagged = chunks
            .map((c) => `[p.${c.pageNumber ?? 1}${c.chapter ? ` | ${c.chapter}` : ''}] ${c.text}`)
            .join('\n\n');
          context = sampleContext(tagged || mat.excerpt || '', 14000);
          quizSubject = mat.subject;
          quizTitle = `${mat.title} Assessment`;
        }
      } else {
        context = sampleContext(context, 12000);
      }

      if (context.length < 10) {
        throw new Error('Select an uploaded material or describe a topic to generate a quiz.');
      }

      if (targetWeakOnly && weakTopics.length > 0) {
        const weakNames = weakTopics.map((w) => w.topic);
        context = `Focus strictly on weak topics: ${weakNames.join(', ')}.\n\n${context}`;
        quizTitle = 'Weak Topics Targeted Quiz';
      }

      const res = await generateQuizApi(
        {
          subject: quizSubject,
          title: quizTitle,
          context,
          count,
          difficulty,
          questionTypes: types,
          weakTopics: weakTopics.map((w) => w.topic),
        },
        genAbortRef.current.signal
      );

      const seenIds = new Set<string>();
      const qList = res.questions.map((q, idx) => {
        let id = (q.id || `q_${idx + 1}`).trim();
        if (seenIds.has(id)) id = `q_${idx + 1}`;
        seenIds.add(id);
        return { ...q, id };
      });
      const quizId = await saveQuiz({
        materialId: selectedMaterialId || undefined,
        title: quizTitle,
        subject: quizSubject,
        difficulty,
        status: 'in_progress',
        totalQuestions: qList.length,
        questions: qList,
        answers: {},
      });

      const totalSec = qList.length * 60;
      setActiveQuizId(quizId);
      setActiveTitle(quizTitle);
      setActiveSubject(quizSubject);
      setQuestions(qList);
      setCurrentIdx(0);
      setAnswers({});
      setFlagged({});
      setSecondsLeft(totalSec);
      setStartSeconds(totalSec);
      setConfirmSubmit(false);
      setResultQuiz(null);
      setShortFeedback({});
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Failed to generate quiz.');
      }
    } finally {
      setGenerating(false);
      genAbortRef.current = null;
    }
  };

  const submitExam = async () => {
    if (!activeQuizId || evaluating) return;
    setConfirmSubmit(false);
    setEvaluating(true);
    try {
      let correctCount = 0;
      const topicMap = new Map<string, { correct: number; total: number }>();
      const fbMap: Record<string, { isCorrect: boolean; feedback: string }> = {};

      // Grade all questions concurrently (parallel AI short-answer calls)
      const graded = await Promise.all(
        questions.map(async (q) => {
          const studentAns = (answers[q.id] ?? '').trim();
          let isCorrect = false;
          let feedback: { isCorrect: boolean; feedback: string } | undefined;
          if (q.type === 'short_answer') {
            if (studentAns.length > 0) {
              try {
                const ev = await evaluateShortAnswer({
                  question: q.question,
                  expectedAnswer: q.correctAnswer,
                  studentAnswer: studentAns,
                });
                isCorrect = ev.isCorrect;
                feedback = { isCorrect: ev.isCorrect, feedback: ev.feedback };
              } catch {
                isCorrect =
                  studentAns.toLowerCase() === q.correctAnswer.trim().toLowerCase();
              }
            } else {
              feedback = { isCorrect: false, feedback: 'No answer provided.' };
            }
          } else {
            isCorrect =
              studentAns.toLowerCase() === q.correctAnswer.trim().toLowerCase();
          }
          return { q, isCorrect, feedback };
        })
      );

      for (const { q, isCorrect, feedback } of graded) {
        if (feedback) fbMap[q.id] = feedback;
        if (isCorrect) correctCount++;

        const tEntry = topicMap.get(q.topic) ?? { correct: 0, total: 0 };
        tEntry.total += 1;
        if (isCorrect) tEntry.correct += 1;
        topicMap.set(q.topic, tEntry);
      }

      const accuracy = Math.round((correctCount / Math.max(1, questions.length)) * 100);
      const durationSeconds = Math.max(1, startSeconds - secondsLeft);
      const topicStats: QuizTopicStat[] = [...topicMap.entries()].map(([topic, v]) => ({
        topic,
        correct: v.correct,
        total: v.total,
        accuracy: Math.round((v.correct / v.total) * 100),
      }));

      await completeQuiz(activeQuizId, {
        correctCount,
        accuracy,
        durationSeconds,
        answers,
        topicStats,
      });

      // Persist all adaptive knowledge gap updates in parallel (race-free via ref in DataContext)
      await Promise.all(
        topicStats.map((stat) =>
          recordTopicPerformance({
            subject: activeSubject,
            topic: stat.topic,
            quizCorrect: stat.correct,
            quizTotal: stat.total,
          })
        )
      );

      await addStudyMinutes(Math.max(2, Math.ceil(durationSeconds / 60)));
      void createNotification(
        `Quiz completed: ${accuracy}%`,
        `You scored ${correctCount}/${questions.length} on "${activeTitle}".`,
        'quiz'
      );

      setShortFeedback(fbMap);
      setResultQuiz({
        id: activeQuizId,
        ownerId: '',
        title: activeTitle,
        subject: activeSubject,
        difficulty,
        status: 'completed',
        totalQuestions: questions.length,
        correctCount,
        accuracy,
        durationSeconds,
        questions,
        answers,
        topicStats,
      });
      setActiveQuizId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quiz submission failed.');
    } finally {
      setEvaluating(false);
    }
  };
  submitExamRef.current = submitExam;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  // Active exam view
  if (activeQuizId && questions.length > 0) {
    const q = questions[currentIdx];
    const answeredCount = questions.filter((item) => (answers[item.id] ?? '').trim().length > 0).length;
    const progressPct = Math.round(((currentIdx + 1) / questions.length) * 100);
    return (
      <div className="space-y-5 animate-section-fade">
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setConfirmExit(true)}
                aria-label="End active quiz"
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer btn-press"
              >
                <X className="w-3.5 h-3.5" />
                End Quiz
              </button>
              <div>
                <h2 className="text-base font-bold text-[#141A33] dark:text-white">{activeTitle}</h2>
                <p className="text-xs text-slate-500">
                  Question {currentIdx + 1} of {questions.length} · {answeredCount} answered
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div
                className={`px-3.5 py-1.5 rounded-xl font-mono text-sm font-bold inline-flex items-center gap-1.5 tabular-nums transition-colors duration-200 ${
                  secondsLeft < 60
                    ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    : 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                }`}
              >
                <Clock className="w-4 h-4" />
                {formatTimer(secondsLeft)}
              </div>
              <button
                type="button"
                onClick={() => setConfirmSubmit(true)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer btn-press"
              >
                Submit Exam
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] transition-[width] duration-300 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Question Card */}
        <div
          key={q.id}
          className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 space-y-5 animate-card-switch"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
              {q.topic} · {q.difficulty} · {q.type.replace('_', ' ')}
            </span>
            <button
              onClick={() => setFlagged((p) => ({ ...p, [q.id]: !p[q.id] }))}
              className={`text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                flagged[q.id] ? 'text-amber-600' : 'text-slate-400 hover:text-slate-600'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              {flagged[q.id] ? 'Marked for review' : 'Mark for review'}
            </button>
          </div>

          <h3 className="text-lg font-bold text-[#141A33] dark:text-white leading-snug">
            {q.question}
          </h3>

          {q.type === 'short_answer' ? (
            <textarea
              rows={4}
              value={answers[q.id] ?? ''}
              onChange={(e) => setAnswers((p) => ({ ...p, [q.id]: e.target.value }))}
              placeholder="Write your concise answer here..."
              className="w-full p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
            />
          ) : (
            <div className="space-y-2.5">
              {q.options.map((opt) => {
                const selected = answers[q.id] === opt;
                return (
                  <button
                    key={opt}
                    onClick={() => setAnswers((p) => ({ ...p, [q.id]: opt }))}
                    className={`w-full text-left p-4 rounded-xl border text-sm font-medium transition-all duration-150 cursor-pointer btn-press ${
                      selected
                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-900 dark:text-white shadow-xs ring-1 ring-indigo-500/25'
                        : 'border-slate-200 dark:border-slate-700 hover:border-indigo-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          )}

          {/* Question Navigator */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {questions.map((item, idx) => {
                const isAns = (answers[item.id] ?? '').trim().length > 0;
                const isFlag = flagged[item.id];
                return (
                  <button
                    key={item.id}
                    onClick={() => setCurrentIdx(idx)}
                    className={`w-8 h-8 rounded-lg text-xs font-bold tabular-nums cursor-pointer ${
                      idx === currentIdx
                        ? 'bg-[#4F46E5] text-white'
                        : isFlag
                        ? 'bg-amber-100 text-amber-800 border border-amber-300'
                        : isAns
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button
                disabled={currentIdx === 0}
                onClick={() => setCurrentIdx((i) => i - 1)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Previous
              </button>
              <button
                disabled={currentIdx === questions.length - 1}
                onClick={() => setCurrentIdx((i) => i + 1)}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        </div>

        {/* Confirm Submit Modal */}
        {confirmSubmit && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
            onClick={() => setConfirmSubmit(false)}
            role="dialog"
            aria-modal="true"
          >
            <div
              className="max-w-sm w-full rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 shadow-2xl animate-modal-panel"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  Submit Quiz?
                </h3>
                <button
                  type="button"
                  onClick={() => setConfirmSubmit(false)}
                  aria-label="Close submit confirmation"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-300">
                You answered {answeredCount} of {questions.length} questions. Correct answers and explanations will be revealed after grading.
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmSubmit(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Keep Working
                </button>
                <button
                  type="button"
                  onClick={() => void submitExam()}
                  className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
                >
                  Confirm &amp; Grade
                </button>
              </div>
            </div>
          </div>
        )}

        <ConfirmDialog
          open={confirmExit}
          title="Exit active quiz?"
          message="Your answers and remaining time for this quiz attempt will be discarded if you exit now."
          confirmLabel="Exit Quiz"
          cancelLabel="Keep Answering"
          variant="danger"
          onConfirm={() => {
            setConfirmExit(false);
            setActiveQuizId(null);
            setQuestions([]);
            setAnswers({});
            setFlagged({});
            setSecondsLeft(0);
          }}
          onCancel={() => setConfirmExit(false)}
        />
      </div>
    );
  }

  // Results View
  if (resultQuiz) {
    return (
      <div className="space-y-5 animate-section-fade">
        <div className="rounded-2xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white p-7 flex flex-wrap items-center justify-between gap-4 shadow-lg shadow-indigo-600/15">
          <div>
            <div className="text-xs font-semibold text-blue-100 uppercase tracking-wider">
              Assessment Complete
            </div>
            <h2 className="text-2xl font-bold mt-1">{resultQuiz.title}</h2>
            <p className="text-sm text-blue-100 mt-1">
              Score: {resultQuiz.correctCount}/{resultQuiz.totalQuestions} · Accuracy:{' '}
              <strong className="tabular-nums">{resultQuiz.accuracy}%</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center">
              <Trophy className="w-7 h-7 text-amber-300" />
            </div>
            <button
              type="button"
              onClick={() => setResultQuiz(null)}
              className="px-4 py-2.5 rounded-xl bg-white text-[#141A33] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              New Quiz
            </button>
            <button
              type="button"
              onClick={() => {
                setResultQuiz(null);
                onCloseSection?.();
              }}
              aria-label="Close quiz results"
              className="p-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Topic Breakdown */}
        {(resultQuiz.topicStats ?? []).length > 0 && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {resultQuiz.topicStats?.map((ts) => (
              <div
                key={ts.topic}
                className="p-4 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-bold">
                  <span className="truncate">{ts.topic}</span>
                  <span
                    className={`tabular-nums ${
                      ts.accuracy < 65 ? 'text-rose-600' : 'text-emerald-600'
                    }`}
                  >
                    {ts.accuracy}%
                  </span>
                </div>
                <div className="mt-2 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full transition-[width] duration-500 ease-out ${
                      ts.accuracy < 65 ? 'bg-rose-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${ts.accuracy}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Question-by-question review */}
        <div className="space-y-3">
          {(resultQuiz.questions ?? []).map((q, idx) => {
            const stu = (resultQuiz.answers?.[q.id] ?? '').trim();
            const isCorrect =
              q.type === 'short_answer'
                ? shortFeedback[q.id]?.isCorrect ?? false
                : stu.toLowerCase() === q.correctAnswer.trim().toLowerCase();
            return (
              <div
                key={q.id}
                className="p-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800"
              >
                <div className="flex items-start gap-3">
                  {isCorrect ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1">
                    <div className="text-sm font-bold text-[#141A33] dark:text-white">
                      {idx + 1}. {q.question}
                    </div>
                    <div className="mt-2 text-xs space-y-1">
                      <div>
                        Your answer:{' '}
                        <strong className={isCorrect ? 'text-emerald-600' : 'text-rose-600'}>
                          {stu || '(blank)'}
                        </strong>
                      </div>
                      {!isCorrect && (
                        <div>
                          Correct answer:{' '}
                          <strong className="text-emerald-600">{q.correctAnswer}</strong>
                        </div>
                      )}
                      <div className="mt-2 p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] text-slate-600 dark:text-slate-300">
                        {shortFeedback[q.id]?.feedback || q.explanation}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
          Practice &amp; Adaptive Quizzes
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Generate timed quizzes from your uploaded materials or target weak topics detected automatically.
        </p>
      </div>

      {/* Quiz Builder */}
      <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 space-y-4 shadow-sm">
        <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Source Material
            </label>
            <select
              value={selectedMaterialId}
              onChange={(e) => setSelectedMaterialId(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="">Custom Topic</option>
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Subject
            </label>
            <select
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              {SUBJECT_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Difficulty
            </label>
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="mixed">Mixed (Adaptive)</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Question Count
            </label>
            <select
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              {[4, 6, 8, 10, 15].map((n) => (
                <option key={n} value={n}>
                  {n} Questions
                </option>
              ))}
            </select>
          </div>
        </div>

        {!selectedMaterialId && (
          <input
            value={customTopic}
            onChange={(e) => setCustomTopic(e.target.value)}
            placeholder="Describe the topic or paste key concepts (e.g. Newton's Laws of Motion and friction)..."
            className="w-full h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['mcq', 'Multiple Choice'],
                ['true_false', 'True / False'],
                ['short_answer', 'Short Answer'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => toggleType(id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                  types.includes(id)
                    ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-400 text-indigo-700 dark:text-indigo-200'
                    : 'bg-white dark:bg-transparent border-slate-200 dark:border-slate-700 text-slate-500'
                }`}
              >
                {label}
              </button>
            ))}
            {weakTopics.length > 0 && (
              <button
                onClick={() => setTargetWeakOnly((v) => !v)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  targetWeakOnly
                    ? 'bg-rose-50 border-rose-400 text-rose-700'
                    : 'border-slate-200 text-slate-500'
                }`}
              >
                Target Weak Topics ({weakTopics.length})
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {generating && (
              <button
                type="button"
                onClick={() => genAbortRef.current?.abort()}
                className="h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              onClick={() => void handleGenerate()}
              disabled={generating}
              className="h-11 px-6 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-sm font-semibold inline-flex items-center gap-2 shadow-md shadow-indigo-500/25 cursor-pointer disabled:opacity-70"
            >
              {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {generating ? 'Generating...' : 'Start Quiz'}
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 text-xs text-rose-600 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError('')}
              aria-label="Dismiss error"
              className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-500/20 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Quiz History */}
      <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5">
        <div className="flex items-center gap-2 mb-4">
          <ClipboardCheck className="w-4 h-4 text-[#4F46E5]" />
          <h2 className="text-sm font-bold text-[#141A33] dark:text-white">
            Quiz History ({completedQuizzes.length})
          </h2>
        </div>

        {completedQuizzes.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            <Sparkles className="w-8 h-8 text-indigo-300 mx-auto mb-2" />
            No completed quizzes yet. Generate your first quiz above!
          </div>
        ) : (
          <div className="space-y-2.5">
            {completedQuizzes.map((q) => (
              <div
                key={q.id}
                className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {q.title}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {q.subject} · {q.difficulty} · {q.correctCount ?? 0}/{q.totalQuestions} correct
                  </div>
                </div>
                <span
                  className={`text-sm font-bold tabular-nums shrink-0 ${
                    (q.accuracy ?? 0) < 65 ? 'text-rose-600' : 'text-emerald-600'
                  }`}
                >
                  {q.accuracy ?? 0}%
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
