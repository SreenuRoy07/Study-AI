import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { generateLearningPathApi, generateStudyPlan } from '../lib/api.ts';
import { formatDateShort, getTodayIso, SUBJECT_OPTIONS } from '../lib/utils.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

interface PlannerViewProps {
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function PlannerView({ registerGuard }: PlannerViewProps) {
  const { profile, addStudyMinutes } = useAuth();
  const {
    materials,
    sessions,
    topicMastery,
    learningPaths,
    saveStudySession,
    saveStudySessionsBatch,
    updateStudySession,
    deleteStudySession,
    saveLearningPath,
    updateLearningPath,
    deleteLearningPath,
  } = useData();

  const [viewMode, setViewMode] = useState<'schedule' | 'paths'>('schedule');
  const [aiModal, setAiModal] = useState(false);
  const [addModal, setAddModal] = useState(false);

  // AI Plan Inputs
  const defaultExam = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().slice(0, 10);
  }, []);
  const [examDate, setExamDate] = useState(profile?.examDate || defaultExam);
  const [planSubjects, setPlanSubjects] = useState<string>(
    materials.length > 0
      ? [...new Set(materials.map((m) => m.subject))].join(', ')
      : 'Mathematics, Science'
  );
  const [planChapters, setPlanChapters] = useState('');
  const [dailyHours, setDailyHours] = useState(profile?.dailyStudyHours ?? 2.5);
  const [prepLevel, setPrepLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [planStrategy, setPlanStrategy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const aiAbortRef = useRef<AbortController | null>(null);

  // Manual Session Inputs
  const [mTitle, setMTitle] = useState('');
  const [mSubject, setMSubject] = useState('Mathematics');
  const [mDate, setMDate] = useState(getTodayIso());
  const [mTime, setMTime] = useState('18:00');
  const [mDur, setMDur] = useState(45);

  // Learning Path inputs
  const [lpSubject, setLpSubject] = useState('Mathematics');
  const [lpTopics, setLpTopics] = useState('');
  const [confirmDiscardSession, setConfirmDiscardSession] = useState(false);

  const isSessionFormDirty = Boolean(addModal && mTitle.trim().length > 0);
  const requestCloseAddModal = () => {
    if (isSessionFormDirty) {
      setConfirmDiscardSession(true);
    } else {
      setAddModal(false);
    }
  };

  // Register navigation guard
  const guardRef = useRef({ busy, isSessionFormDirty });
  guardRef.current = { busy, isSessionFormDirty };
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() => {
      if (guardRef.current.busy) {
        return 'Your AI study schedule or learning path is currently generating. Leave anyway?';
      }
      if (guardRef.current.isSessionFormDirty) {
        return 'You have an unsaved study session draft. Discard it and leave?';
      }
      return null;
    });
    return () => registerGuardRef.current?.(null);
  }, []);

  // Escape key closes open modals
  useEffect(() => {
    if ((!aiModal && !addModal) || confirmDiscardSession) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (addModal) requestCloseAddModal();
        else if (aiModal && !busy) setAiModal(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [aiModal, addModal, confirmDiscardSession, isSessionFormDirty, busy]);

  const today = getTodayIso();
  const overdueSessions = useMemo(
    () => sessions.filter((s) => !s.completed && s.date < today),
    [sessions, today]
  );

  const groupedByDate = useMemo(() => {
    const map = new Map<string, typeof sessions>();
    for (const s of sessions) {
      const list = map.get(s.date) ?? [];
      list.push(s);
      map.set(s.date, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [sessions]);

  const handleGeneratePlan = async () => {
    if (busy) return;
    setError('');
    setBusy(true);
    aiAbortRef.current?.abort();
    aiAbortRef.current = new AbortController();
    try {
      if (examDate && examDate < today) {
        throw new Error('Please choose an exam date that is today or in the future.');
      }
      const subjects = planSubjects
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const chapters = planChapters
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const weak = topicMastery.filter((t) => t.isWeak).map((w) => w.topic);

      const res = await generateStudyPlan(
        {
          examDate,
          subjects: subjects.length ? subjects : ['General'],
          chapters,
          dailyHours,
          prepLevel,
          weakTopics: weak,
          startDate: today,
        },
        aiAbortRef.current.signal
      );

      await saveStudySessionsBatch(
        res.sessions.map((s) => ({ ...s, completed: false }))
      );
      setPlanStrategy(res.strategy);
      setAiModal(false);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Failed to generate study plan.');
      }
    } finally {
      setBusy(false);
      aiAbortRef.current = null;
    }
  };

  const handleRescheduleOverdue = async () => {
    await Promise.all(
      overdueSessions.map((s) => updateStudySession(s.id, { date: today }))
    );
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mTitle.trim()) return;
    await saveStudySession({
      title: mTitle.trim(),
      subject: mSubject,
      date: mDate,
      startTime: mTime,
      durationMinutes: mDur,
      priority: 'medium',
      sessionType: 'study',
      completed: false,
    });
    setMTitle('');
    setAddModal(false);
  };

  const handleGeneratePath = async () => {
    if (busy) return;
    setError('');
    setBusy(true);
    aiAbortRef.current?.abort();
    aiAbortRef.current = new AbortController();
    try {
      const matTopics = materials
        .filter((m) => m.subject === lpSubject)
        .flatMap((m) => m.topics ?? m.chapters ?? []);
      const userTopics = lpTopics
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const topics = userTopics.length ? userTopics : matTopics;
      if (!topics.length) {
        throw new Error('Enter comma-separated chapters/topics or upload materials for this subject.');
      }
      const masteredTopics = topicMastery
        .filter((t) => !t.isWeak && t.masteryScore >= 75)
        .map((t) => t.topic);
      const res = await generateLearningPathApi(
        {
          subject: lpSubject,
          topics: [...new Set(topics)].slice(0, 20),
          weakTopics: topicMastery.filter((t) => t.isWeak).map((w) => w.topic),
          masteredTopics,
        },
        aiAbortRef.current.signal
      );
      await saveLearningPath({
        title: res.title,
        subject: lpSubject,
        steps: res.steps,
      });
      setLpTopics('');
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Failed to generate learning path.');
      }
    } finally {
      setBusy(false);
      aiAbortRef.current = null;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
            Smart Study Planner
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Adaptive schedules and prerequisite-aware learning paths built around your exam date and weak topics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {overdueSessions.length > 0 && (
            <button
              onClick={() => void handleRescheduleOverdue()}
              className="px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-500/30 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reschedule {overdueSessions.length} Overdue
            </button>
          )}
          <button
            onClick={() => setAddModal(true)}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131932] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Session
          </button>
          <button
            onClick={() => setAiModal(true)}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-md shadow-indigo-500/20 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" /> Generate AI Plan
          </button>
        </div>
      </div>

      {/* Mode Switch */}
      <div className="inline-flex p-1 rounded-xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
        <button
          onClick={() => setViewMode('schedule')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
            viewMode === 'schedule' ? 'bg-[#4F46E5] text-white' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <CalendarDays className="w-4 h-4" /> Study Schedule
        </button>
        <button
          onClick={() => setViewMode('paths')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
            viewMode === 'paths' ? 'bg-[#4F46E5] text-white' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <GitBranch className="w-4 h-4" /> AI Learning Paths
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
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

      {planStrategy && viewMode === 'schedule' && (
        <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/30 text-xs text-indigo-900 dark:text-indigo-200 flex items-start justify-between gap-3">
          <div>
            <strong>AI Strategy:</strong> {planStrategy}
          </div>
          <button
            type="button"
            onClick={() => setPlanStrategy('')}
            aria-label="Dismiss AI strategy"
            className="p-1 rounded-lg text-indigo-600/70 hover:text-indigo-900 dark:text-indigo-300 dark:hover:bg-indigo-500/20 hover:bg-indigo-100 transition cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {viewMode === 'schedule' ? (
        groupedByDate.length === 0 ? (
          <div className="rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-12 text-center">
            <CalendarDays className="w-10 h-10 text-indigo-300 mx-auto mb-2" />
            <div className="text-base font-bold text-[#141A33] dark:text-white">
              No study sessions scheduled yet
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Let StudyAI build a tailored 7-day plan around your exam date and weak topics.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {groupedByDate.map(([date, list]) => (
              <div
                key={date}
                className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5"
              >
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-[#141A33] dark:text-white">
                    {date === today ? 'Today · ' : ''}
                    {formatDateShort(date)} <span className="text-xs font-normal text-slate-400 tabular-nums">({date})</span>
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {list.filter((x) => x.completed).length}/{list.length} completed
                  </span>
                </div>
                <div className="space-y-2">
                  {list.map((s) => (
                    <div
                      key={s.id}
                      className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 transition ${
                        s.completed
                          ? 'bg-emerald-50/40 dark:bg-emerald-500/5 border-emerald-100 dark:border-emerald-500/20 opacity-80'
                          : 'bg-slate-50/70 dark:bg-[#0F152B] border-slate-100 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          onClick={async () => {
                            const next = !s.completed;
                            await updateStudySession(s.id, { completed: next });
                            if (next) void addStudyMinutes(s.durationMinutes);
                          }}
                          className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 cursor-pointer ${
                            s.completed
                              ? 'bg-emerald-500 border-emerald-500 text-white'
                              : 'border-indigo-300 hover:border-indigo-500'
                          }`}
                        >
                          {s.completed && <CheckCircle2 className="w-4 h-4" />}
                        </button>
                        <div className="min-w-0">
                          <div
                            className={`text-sm font-semibold truncate ${
                              s.completed ? 'line-through text-slate-400' : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {s.title}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 tabular-nums">
                            <span>{s.subject}</span>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" /> {s.startTime || '09:00'} ({s.durationMinutes} min)
                            </span>
                            {s.priority === 'high' && (
                              <span className="text-rose-600 font-semibold">· High priority</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={() => void deleteStudySession(s.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-500 cursor-pointer"
                        aria-label="Delete session"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        /* AI Learning Paths */
        <div className="space-y-5">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-5 flex flex-col sm:flex-row gap-3">
            <select
              value={lpSubject}
              onChange={(e) => setLpSubject(e.target.value)}
              className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              {SUBJECT_OPTIONS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <input
              value={lpTopics}
              onChange={(e) => setLpTopics(e.target.value)}
              placeholder="Comma-separated topics (or leave blank to pull from uploaded materials)..."
              className="flex-1 h-10 px-4 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div className="flex items-center gap-2 shrink-0">
              {busy && (
                <button
                  type="button"
                  onClick={() => aiAbortRef.current?.abort()}
                  className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
              )}
              <button
                onClick={() => void handleGeneratePath()}
                disabled={busy}
                className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-70"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitBranch className="w-4 h-4" />}
                {busy ? 'Building...' : 'Build Path'}
              </button>
            </div>
          </div>

          {learningPaths.map((lp) => (
            <div
              key={lp.id}
              className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-[#141A33] dark:text-white">{lp.title}</h3>
                  <span className="text-xs text-slate-500">{lp.subject}</span>
                </div>
                <button
                  onClick={() => void deleteLearningPath(lp.id)}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-2.5">
                {lp.steps.map((st, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        onClick={() => {
                          const updatedSteps = lp.steps.map((x, i) =>
                            i === idx
                              ? { ...x, status: x.status === 'completed' ? 'upcoming' : 'completed' }
                              : x
                          ) as typeof lp.steps;
                          void updateLearningPath(lp.id, { steps: updatedSteps });
                        }}
                        className={`w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shrink-0 cursor-pointer ${
                          st.status === 'completed'
                            ? 'bg-emerald-500 text-white'
                            : st.status === 'recommended'
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {st.order}
                      </button>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {st.topic}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Prereq: {st.prerequisite || 'None'} · {st.estimatedMinutes} min · {st.focus}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* AI Plan Modal */}
      {aiModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => {
            if (!busy) setAiModal(false);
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
                Generate Adaptive Study Plan
              </h3>
              <button
                type="button"
                onClick={() => setAiModal(false)}
                aria-label="Close AI plan modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Exam Date</label>
              <input
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Subjects (comma-separated)</label>
              <input
                value={planSubjects}
                onChange={(e) => setPlanSubjects(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Chapters / Focus Areas (optional)</label>
              <input
                value={planChapters}
                onChange={(e) => setPlanChapters(e.target.value)}
                placeholder="e.g. Calculus, Thermodynamics, Neural Networks"
                className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Hours / Day</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="12"
                  value={dailyHours}
                  onChange={(e) => setDailyHours(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Current Level</label>
                <select
                  value={prepLevel}
                  onChange={(e) => setPrepLevel(e.target.value as typeof prepLevel)}
                  className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
                >
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                </select>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {busy && (
                <button
                  type="button"
                  onClick={() => aiAbortRef.current?.abort()}
                  className="h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  Cancel
                </button>
              )}
              <button
                onClick={() => void handleGeneratePlan()}
                disabled={busy}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {busy ? 'Generating...' : 'Create 7-Day Schedule'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Add Modal */}
      {addModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={requestCloseAddModal}
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleAddManual}
            onClick={(e) => e.stopPropagation()}
            className="max-w-sm w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-3 animate-modal-panel"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Add Study Session
              </h3>
              <button
                type="button"
                onClick={requestCloseAddModal}
                aria-label="Close add session modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <input
              required
              value={mTitle}
              onChange={(e) => setMTitle(e.target.value)}
              placeholder="Session title"
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <select
              value={mSubject}
              onChange={(e) => setMSubject(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            >
              {SUBJECT_OPTIONS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={mDate}
                onChange={(e) => setMDate(e.target.value)}
                className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                type="time"
                value={mTime}
                onChange={(e) => setMTime(e.target.value)}
                className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
            <input
              type="number"
              min="10"
              max="360"
              value={mDur}
              onChange={(e) => setMDur(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={requestCloseAddModal}
                className="flex-1 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 h-10 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
              >
                Add Session
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmDiscardSession}
        title="Discard draft session?"
        message="You have entered details for a new study session. Closing now will discard them."
        confirmLabel="Discard"
        cancelLabel="Keep Editing"
        variant="danger"
        onConfirm={() => {
          setConfirmDiscardSession(false);
          setMTitle('');
          setAddModal(false);
        }}
        onCancel={() => setConfirmDiscardSession(false)}
      />
    </div>
  );
}
