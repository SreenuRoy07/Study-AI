import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bot,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Flame,
  FolderOpen,
  Layers,
  Lightbulb,
  Loader2,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { fetchRecommendation } from '../lib/api.ts';
import { formatDateShort, getGreeting, getSubjectColor, getTodayIso } from '../lib/utils.ts';
import type { NavSection } from '../types.ts';

interface DashboardViewProps {
  onNavigate: (section: NavSection, subTab?: string) => void;
}

import HERO_ROBOT_IMG from '../assets/images/hero_study_robot_1797940229073.jpg';
import EMPTY_WEAK_IMG from '../assets/images/empty_weak_topics_1797940231227.jpg';
import EMPTY_PLANNER_IMG from '../assets/images/empty_study_planner_1797940230707.jpg';
import PROMO_BOOKS_IMG from '../assets/images/promo_recommendation_books_1797940230552.jpg';

const DEFAULT_LEGEND_SUBJECTS = [
  { name: 'Mathematics', color: '#2589FF', value: 0 },
  { name: 'Science', color: '#6E56F9', value: 0 },
  { name: 'Generative AI', color: '#1CC88A', value: 0 },
  { name: 'Others', color: '#FF9F43', value: 0 },
];

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const { user, profile } = useAuth();
  const { materials, quizzes, flashcards, sessions, topicMastery, updateStudySession } = useData();
  const [aiRec, setAiRec] = useState<{
    headline: string;
    reason: string;
    actionLabel: string;
    targetSection: NavSection;
  } | null>(null);
  const [recLoading, setRecLoading] = useState(false);

  const firstName = useMemo(() => {
    const raw = profile?.displayName || user?.displayName || 'Student';
    return raw.split(/\s+/)[0] || 'Student';
  }, [profile?.displayName, user?.displayName]);

  const completedQuizzes = useMemo(
    () => quizzes.filter((q) => q.status === 'completed'),
    [quizzes]
  );

  const studyHours = ((profile?.totalStudyMinutes ?? 0) / 60).toFixed(1);
  const streakDays = profile?.streakDays ?? 0;

  const overallProgress = useMemo(() => {
    if (completedQuizzes.length === 0 && flashcards.length === 0 && sessions.length === 0) return 0;
    const quizAvg =
      completedQuizzes.length > 0
        ? completedQuizzes.reduce((sum, q) => sum + (q.accuracy ?? 0), 0) / completedQuizzes.length
        : null;
    const sessionPct =
      sessions.length > 0
        ? (sessions.filter((s) => s.completed).length / sessions.length) * 100
        : null;
    const reviewedCards = flashcards.filter((c) => (c.reviewCount ?? 0) > 0).length;
    const cardPct = flashcards.length > 0 ? (reviewedCards / flashcards.length) * 100 : null;
    const parts = [quizAvg, sessionPct, cardPct].filter((v): v is number => v !== null);
    if (parts.length === 0) return 0;
    return Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
  }, [completedQuizzes, flashcards, sessions]);

  const subjectStats = useMemo(() => {
    const map = new Map<string, { sum: number; count: number }>();
    for (const q of completedQuizzes) {
      const entry = map.get(q.subject) ?? { sum: 0, count: 0 };
      entry.sum += q.accuracy ?? 0;
      entry.count += 1;
      map.set(q.subject, entry);
    }
    if (map.size === 0) {
      return DEFAULT_LEGEND_SUBJECTS;
    }
    return [...map.entries()].slice(0, 4).map(([name, val]) => ({
      name,
      value: Math.round(val.sum / val.count),
      color: getSubjectColor(name),
    }));
  }, [completedQuizzes]);

  const hasPerformanceData = completedQuizzes.length > 0;
  const donutData = hasPerformanceData
    ? subjectStats.map((s) => ({ ...s, chartVal: Math.max(s.value, 4) }))
    : [
        { name: 'Mathematics', chartVal: 25, color: '#2589FF', value: 0 },
        { name: 'Science', chartVal: 25, color: '#6E56F9', value: 0 },
        { name: 'Generative AI', chartVal: 28, color: '#1CC88A', value: 0 },
        { name: 'Others', chartVal: 22, color: '#FF9F43', value: 0 },
      ];

  const avgSubjectScore = hasPerformanceData
    ? Math.round(subjectStats.reduce((a, b) => a + b.value, 0) / subjectStats.length)
    : 0;

  const weakTopics = useMemo(
    () => topicMastery.filter((t) => t.isWeak).slice(0, 4),
    [topicMastery]
  );

  const upcomingSessions = useMemo(() => {
    const today = getTodayIso();
    return sessions.filter((s) => !s.completed && s.date >= today).slice(0, 4);
  }, [sessions]);

  const dueFlashcards = useMemo(() => {
    const now = Date.now();
    return flashcards.filter((c) => !c.nextReviewAt || Date.parse(c.nextReviewAt) <= now).length;
  }, [flashcards]);

  const recSnapshotKey = useMemo(() => {
    const subjects = [...new Set(materials.map((m) => m.subject))].sort().join(',');
    const weak = weakTopics.map((w) => w.topic).join(',');
    const upcoming = upcomingSessions.map((s) => `${s.title}:${s.date}`).join(',');
    return `studyai_rec_v1:${user?.uid || 'anon'}:${materials.length}:${completedQuizzes.length}:${dueFlashcards}:${weak}:${upcoming}:${profile?.examDate || ''}:${subjects}`;
  }, [user?.uid, materials, completedQuizzes.length, dueFlashcards, weakTopics, upcomingSessions, profile?.examDate]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(recSnapshotKey);
      if (!raw) {
        setAiRec(null);
        return;
      }
      const parsed = JSON.parse(raw) as {
        expiresAt: number;
        rec: { headline: string; reason: string; actionLabel: string; targetSection: NavSection };
      };
      if (Date.now() <= parsed.expiresAt && parsed.rec?.headline) {
        setAiRec(parsed.rec);
      } else {
        localStorage.removeItem(recSnapshotKey);
      }
    } catch {
      // Ignore storage access errors
    }
  }, [recSnapshotKey]);

  const handleSmartRecommend = async () => {
    setRecLoading(true);
    try {
      const subjects = [...new Set(materials.map((m) => m.subject))];
      const res = await fetchRecommendation({
        materialsCount: materials.length,
        quizzesCount: completedQuizzes.length,
        dueFlashcards,
        weakTopics: weakTopics.map((w) => w.topic),
        upcomingSessions: upcomingSessions.map((s) => `${s.title} (${s.date})`),
        examDate: profile?.examDate,
        subjects,
      });
      const rec = {
        headline: res.headline,
        reason: res.reason,
        actionLabel: res.actionLabel,
        targetSection: res.targetSection,
      };
      setAiRec(rec);
      try {
        localStorage.setItem(
          recSnapshotKey,
          JSON.stringify({ expiresAt: Date.now() + 30 * 60 * 1000, rec })
        );
      } catch {
        // Ignore quota errors
      }
    } catch {
      setAiRec({
        headline:
          materials.length === 0
            ? 'Upload your first study document'
            : weakTopics.length > 0
            ? `Review ${weakTopics[0].topic}`
            : 'Take a quick diagnostic quiz',
        reason:
          materials.length === 0
            ? 'Start by adding PDFs, DOCX, PPTX, or notes so StudyAI can tailor your summaries, flashcards, and quizzes.'
            : 'Practice with a short quiz to uncover knowledge gaps and keep your streak growing.',
        actionLabel: materials.length === 0 ? 'Upload Now' : 'Start Now',
        targetSection: materials.length === 0 ? 'materials' : 'quizzes',
      });
    } finally {
      setRecLoading(false);
    }
  };

  // Ring geometry for Overall Progress KPI
  const ringRadius = 21;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference - (overallProgress / 100) * ringCircumference;

  return (
    <div className="space-y-5">
      {/* 1. Hero Welcome Banner */}
      <section className="relative overflow-hidden rounded-[22px] bg-gradient-to-r from-[#1365FF] via-[#3A53F7] to-[#6B3DF5] text-white shadow-xl shadow-indigo-600/15 min-h-[190px] flex items-center">
        {/* Soft decorative ambient blobs */}
        <div className="absolute -right-10 -top-12 w-72 h-72 rounded-full bg-white/10 blur-2xl pointer-events-none" />
        <div className="absolute left-1/3 bottom-0 w-48 h-24 rounded-full bg-cyan-300/15 blur-2xl pointer-events-none" />

        <div className="relative z-10 flex-1 px-7 sm:px-10 py-8 max-w-2xl">
          <h1 className="text-2xl sm:text-[34px] font-bold tracking-tight leading-tight text-balance">
            {getGreeting()}, {firstName}!
          </h1>
          <p className="mt-2 text-sm sm:text-[16px] text-blue-100/95 font-normal">
            Your AI learning companion is here to help you learn better!
          </p>
          <button
            onClick={() => onNavigate(materials.length > 0 ? 'studio' : 'materials')}
            className="mt-6 inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-white text-[#141A33] font-semibold text-sm hover:bg-blue-50 transition shadow-lg shadow-blue-950/20 whitespace-nowrap cursor-pointer btn-press"
          >
            <span>Start Learning</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        {/* Right Hero Robot Illustration */}
        <div className="hidden md:flex items-center justify-end relative h-[200px] w-[360px] lg:w-[410px] shrink-0 pr-4">
          <img
            src={HERO_ROBOT_IMG}
            alt="Friendly AI tutor robot reading a book"
            referrerPolicy="no-referrer"
            decoding="async"
            className="h-[225px] w-full object-cover object-center rounded-l-3xl mix-blend-lighten opacity-95 animate-mascot-enter"
            style={{
              maskImage: 'linear-gradient(to right, transparent 0%, black 22%, black 100%)',
              WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 22%, black 100%)',
            }}
          />
        </div>
      </section>

      {/* 2. KPI Statistics Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Total Study Hours */}
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] hover:shadow-md hover:shadow-indigo-950/[0.06] px-5 py-4 flex items-center gap-4 animate-card-enter stagger-1 hover-lift">
          <div className="w-14 h-14 rounded-full bg-blue-50 dark:bg-blue-500/15 flex items-center justify-center shrink-0">
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#3B82F6] to-[#2563EB] flex items-center justify-center text-white shadow-md shadow-blue-500/25">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-slate-600 dark:text-slate-400">
              Total Study Hours
            </div>
            <div className="text-2xl font-bold text-[#141A33] dark:text-white tabular-nums leading-tight mt-0.5">
              {studyHours} h
            </div>
            <div className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full">
              <span>↑ {Number(studyHours) > 0 ? 'Keep building!' : 'Start your journey!'}</span>
            </div>
          </div>
        </div>

        {/* Completed Quizzes */}
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] hover:shadow-md hover:shadow-indigo-950/[0.06] px-5 py-4 flex items-center gap-4 animate-card-enter stagger-2 hover-lift">
          <div className="w-14 h-14 rounded-full bg-emerald-50 dark:bg-emerald-500/15 flex items-center justify-center shrink-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#34D399] to-[#10B981] flex items-center justify-center text-white shadow-md shadow-emerald-500/25">
              <Check className="w-5 h-5 stroke-[2.8]" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-slate-600 dark:text-slate-400">
              Completed Quizzes
            </div>
            <div className="text-2xl font-bold text-[#141A33] dark:text-white tabular-nums leading-tight mt-0.5">
              {completedQuizzes.length}
            </div>
            <div className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full">
              <span>↑ {completedQuizzes.length > 0 ? `${avgSubjectScore}% avg` : 'Keep going!'}</span>
            </div>
          </div>
        </div>

        {/* Learning Streak */}
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] hover:shadow-md hover:shadow-indigo-950/[0.06] px-5 py-4 flex items-center gap-4 animate-card-enter stagger-3 hover-lift">
          <div className="w-14 h-14 rounded-full bg-orange-50 dark:bg-orange-500/15 flex items-center justify-center shrink-0">
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#FB923C] to-[#F97316] flex items-center justify-center text-white shadow-md shadow-orange-500/25">
              <Flame className="w-5 h-5" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-slate-600 dark:text-slate-400">
              Learning Streak
            </div>
            <div className="text-2xl font-bold text-[#141A33] dark:text-white tabular-nums leading-tight mt-0.5">
              {streakDays} {streakDays === 1 ? 'day' : 'days'}
            </div>
            <div className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full">
              <span>↑ Be consistent!</span>
            </div>
          </div>
        </div>

        {/* Overall Progress */}
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] hover:shadow-md hover:shadow-indigo-950/[0.06] px-5 py-4 flex items-center gap-4 animate-card-enter stagger-4 hover-lift">
          <div className="relative w-14 h-14 flex items-center justify-center shrink-0">
            <svg className="w-14 h-14 -rotate-90" viewBox="0 0 56 56">
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke="currentColor"
                className="text-indigo-100 dark:text-slate-800"
                strokeWidth="5"
              />
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke="url(#progressGrad)"
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                className="transition-[stroke-dashoffset] duration-500 ease-out"
              />
              <defs>
                <linearGradient id="progressGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#3B82F6" />
                  <stop offset="100%" stopColor="#6D4AFF" />
                </linearGradient>
              </defs>
            </svg>
            <span className="absolute text-xs font-bold text-[#141A33] dark:text-white tabular-nums">
              {overallProgress}%
            </span>
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-slate-600 dark:text-slate-400">
              Overall Progress
            </div>
            <div className="text-2xl font-bold text-[#141A33] dark:text-white tabular-nums leading-tight mt-0.5">
              {overallProgress}%
            </div>
            <div className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 inline-flex items-center gap-1 px-2 py-0.5 rounded-full">
              <span>↑ Aim higher!</span>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Middle 3-Column Bento Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Subject-wise Performance */}
        <div className="lg:col-span-4 xl:col-span-4 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] p-5 flex flex-col animate-card-enter stagger-3">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-[18px] h-[18px] text-[#2563EB]" />
              <h2 className="text-[15.5px] font-bold text-[#141A33] dark:text-white">
                Subject-wise Performance
              </h2>
            </div>
            <button
              onClick={() => onNavigate('analytics')}
              className="text-xs font-semibold text-[#4F46E5] dark:text-indigo-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              View Details →
            </button>
          </div>

          <div className="flex-1 flex items-center gap-3">
            <div className="relative w-[155px] h-[155px] shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={donutData}
                    dataKey="chartVal"
                    nameKey="name"
                    innerRadius={48}
                    outerRadius={72}
                    paddingAngle={hasPerformanceData ? 2 : 0}
                    stroke="none"
                  >
                    {donutData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.color} opacity={hasPerformanceData ? 1 : 0.85} />
                    ))}
                  </Pie>
                  {hasPerformanceData && (
                    <Tooltip
                      formatter={(val: unknown, name: unknown) => [`${val}%`, String(name)]}
                      contentStyle={{
                        borderRadius: '12px',
                        border: 'none',
                        boxShadow: '0 8px 24px rgba(15,23,42,0.12)',
                        fontSize: '12px',
                      }}
                    />
                  )}
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className="text-2xl font-bold text-[#141A33] dark:text-white tabular-nums">
                  {avgSubjectScore}%
                </span>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 min-w-0">
              {subjectStats.map((s) => (
                <div key={s.name} className="flex items-center justify-between gap-2 text-[13px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="text-slate-700 dark:text-slate-300 font-medium truncate">
                      {s.name}
                    </span>
                  </div>
                  <span className="font-bold text-[#141A33] dark:text-white tabular-nums shrink-0">
                    {s.value}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Weak Topics */}
        <div className="lg:col-span-4 xl:col-span-4 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] p-5 flex flex-col animate-card-enter stagger-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-[18px] h-[18px] text-rose-500" />
              <h2 className="text-[15.5px] font-bold text-[#141A33] dark:text-white">
                Weak Topics
              </h2>
            </div>
            <button
              onClick={() => onNavigate('quizzes')}
              className="text-xs font-semibold text-[#4F46E5] dark:text-indigo-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              View All →
            </button>
          </div>

          {weakTopics.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-2">
              <img
                src={EMPTY_WEAK_IMG}
                alt="Open book with magnifying glass"
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                className="w-28 h-28 object-contain dark:rounded-2xl dark:bg-white/95 dark:p-1"
              />
              <div className="mt-2 text-sm font-bold text-[#141A33] dark:text-white">
                No weak topics yet!
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-[210px]">
                Start a quiz or study to identify your weak areas.
              </p>
            </div>
          ) : (
            <div className="flex-1 space-y-2.5">
              {weakTopics.map((wt) => (
                <div
                  key={wt.id}
                  className="p-3 rounded-xl bg-rose-50/60 dark:bg-rose-500/10 border border-rose-100 dark:border-rose-500/20 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {wt.topic}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {wt.subject} · <span className="font-semibold text-rose-600 dark:text-rose-400 tabular-nums">{wt.masteryScore}% mastery</span>
                    </div>
                  </div>
                  <button
                    onClick={() => onNavigate('quizzes')}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1E2749] border border-rose-200 dark:border-rose-500/30 text-[11px] font-semibold text-rose-600 dark:text-rose-300 shrink-0 cursor-pointer"
                  >
                    Revise
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Upcoming Study Sessions */}
        <div className="lg:col-span-4 xl:col-span-4 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] p-5 flex flex-col animate-card-enter stagger-5">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <CalendarDays className="w-[18px] h-[18px] text-[#4F46E5]" />
              <h2 className="text-[15.5px] font-bold text-[#141A33] dark:text-white">
                Upcoming Study Sessions
              </h2>
            </div>
          </div>

          {upcomingSessions.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-1">
              <img
                src={EMPTY_PLANNER_IMG}
                alt="Study planner calendar and clock"
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                className="w-24 h-24 object-contain dark:rounded-2xl dark:bg-white/95 dark:p-1"
              />
              <div className="mt-1.5 text-sm font-bold text-[#141A33] dark:text-white">
                No upcoming sessions
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Plan your study schedule to stay on track!
              </p>
              <button
                onClick={() => onNavigate('planner')}
                className="mt-3 px-4 py-2 rounded-xl bg-gradient-to-r from-[#4F46E5] to-[#6B3DF5] text-white text-xs font-semibold hover:opacity-95 transition shadow-md shadow-indigo-500/20 whitespace-nowrap cursor-pointer"
              >
                Plan Study Schedule →
              </button>
            </div>
          ) : (
            <div className="flex-1 space-y-2.5">
              {upcomingSessions.map((ses) => (
                <div
                  key={ses.id}
                  className="p-2.5 rounded-xl bg-indigo-50/55 dark:bg-indigo-500/10 border border-indigo-100/80 dark:border-indigo-500/20 flex items-center gap-3"
                >
                  <button
                    onClick={() => void updateStudySession(ses.id, { completed: true })}
                    aria-label={`Mark ${ses.title} complete`}
                    className="w-5 h-5 rounded-full border-2 border-indigo-400 hover:bg-indigo-600 hover:border-indigo-600 flex items-center justify-center shrink-0 transition cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {ses.title}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatDateShort(ses.date)} · {ses.startTime || '09:00'} · {ses.durationMinutes} min
                    </div>
                  </div>
                </div>
              ))}
              <button
                onClick={() => onNavigate('planner')}
                className="w-full pt-1 text-center text-xs font-semibold text-[#4F46E5] dark:text-indigo-400 hover:underline cursor-pointer"
              >
                Open Full Planner →
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 4. Bottom 3-Column Bento Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Recent Study Materials */}
        <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] p-5 flex flex-col animate-card-enter stagger-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-[18px] h-[18px] text-amber-500" />
              <h2 className="text-[15.5px] font-bold text-[#141A33] dark:text-white">
                Recent Study Materials
              </h2>
            </div>
            <button
              onClick={() => onNavigate('materials')}
              className="text-xs font-semibold text-[#4F46E5] dark:text-indigo-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              View All →
            </button>
          </div>

          {materials.length === 0 ? (
            <div className="flex-1 rounded-2xl border-2 border-dashed border-indigo-200/90 dark:border-indigo-500/30 bg-[#F8F9FE] dark:bg-indigo-500/[0.04] p-6 flex flex-col items-center justify-center text-center">
              <div className="w-11 h-11 rounded-2xl bg-indigo-100 dark:bg-indigo-500/20 text-[#4F46E5] flex items-center justify-center">
                <Upload className="w-5 h-5" />
              </div>
              <div className="mt-2.5 text-sm font-bold text-[#141A33] dark:text-white">
                No materials uploaded yet
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-[240px]">
                Upload your notes, PDFs or textbooks to get started.
              </p>
              <button
                onClick={() => onNavigate('materials')}
                className="mt-4 px-5 py-2 rounded-xl bg-gradient-to-r from-[#3B5BFF] to-[#6B3DF5] text-white text-xs font-semibold hover:opacity-95 transition shadow-md shadow-indigo-500/20 cursor-pointer"
              >
                Upload Material
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 flex-1">
              {materials.slice(0, 4).map((m) => (
                <div
                  key={m.id}
                  onClick={() => onNavigate('studio')}
                  className="p-3 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-indigo-200 dark:hover:border-indigo-500/40 bg-slate-50/70 dark:bg-slate-800/30 flex items-center justify-between gap-3 transition cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {m.title}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {m.subject} · {m.fileType.toUpperCase()} · {m.pageCount ?? 1}p
                      </div>
                    </div>
                  </div>
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Quick Actions (2x3 Pastel Tiles matching reference) */}
        <div className="lg:col-span-4 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/75 dark:border-slate-800/80 shadow-sm shadow-indigo-950/[0.03] p-5 flex flex-col animate-card-enter stagger-5">
          <div className="flex items-center gap-2 mb-3.5">
            <Zap className="w-[18px] h-[18px] text-amber-500 fill-amber-400" />
            <h2 className="text-[15.5px] font-bold text-[#141A33] dark:text-white">
              Quick Actions
            </h2>
          </div>

          <div className="grid grid-cols-3 gap-2.5 flex-1">
            {[
              {
                label: 'Upload Notes',
                icon: Upload,
                bg: 'bg-[#E6F1FF] dark:bg-blue-500/15 hover:bg-[#D8E9FF]',
                iconBg: 'bg-[#2B82FF]',
                action: () => onNavigate('materials'),
              },
              {
                label: 'Ask AI Tutor',
                icon: Bot,
                bg: 'bg-[#EFEAFF] dark:bg-violet-500/15 hover:bg-[#E4DCFF]',
                iconBg: 'bg-[#734DFF]',
                action: () => onNavigate('studio', 'tutor'),
              },
              {
                label: 'Generate Flashcards',
                icon: Layers,
                bg: 'bg-[#E3F8EC] dark:bg-emerald-500/15 hover:bg-[#D2F2E0]',
                iconBg: 'bg-[#19B86D]',
                action: () => onNavigate('flashcards'),
              },
              {
                label: 'Take a Quiz',
                icon: CheckCircle2,
                bg: 'bg-[#FFF0DB] dark:bg-amber-500/15 hover:bg-[#FFE6C4]',
                iconBg: 'bg-[#F59E0B]',
                action: () => onNavigate('quizzes'),
              },
              {
                label: 'View Analytics',
                icon: BarChart3,
                bg: 'bg-[#E5F2FF] dark:bg-sky-500/15 hover:bg-[#D6EAFF]',
                iconBg: 'bg-[#2563EB]',
                action: () => onNavigate('analytics'),
              },
              {
                label: 'Plan Study',
                icon: CalendarDays,
                bg: 'bg-[#FFE7F1] dark:bg-pink-500/15 hover:bg-[#FFD8E8]',
                iconBg: 'bg-[#EC4899]',
                action: () => onNavigate('planner'),
              },
            ].map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.label}
                  onClick={tile.action}
                  className={`${tile.bg} rounded-2xl p-3 flex flex-col items-center justify-center text-center gap-2 transition cursor-pointer hover-lift btn-press`}
                >
                  <div className={`w-8 h-8 rounded-xl ${tile.iconBg} text-white flex items-center justify-center shadow-sm`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <span className="text-[11.5px] font-bold text-[#1A2140] dark:text-slate-100 leading-tight">
                    {tile.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Personalized Recommendation Card */}
        <div className="lg:col-span-3 rounded-2xl bg-gradient-to-br from-[#ECE9FF] via-[#E5E0FF] to-[#D6CEFF] dark:from-[#261E5A] dark:via-[#2E2569] dark:to-[#1E1947] border border-indigo-200/70 dark:border-indigo-500/30 p-5 relative overflow-hidden flex flex-col justify-between min-h-[210px] animate-card-enter stagger-6 hover-lift">
          <div className="relative z-10 max-w-[190px]">
            <div className="flex items-center gap-1.5 text-[#141A33] dark:text-white font-bold text-[14.5px]">
              <Lightbulb className="w-4 h-4 text-amber-500 fill-amber-400 shrink-0" />
              <span>Personalized Recommendation</span>
            </div>
            <p className="mt-2.5 text-xs text-slate-700 dark:text-indigo-100/90 leading-relaxed">
              {aiRec
                ? aiRec.reason
                : materials.length === 0
                ? 'Upload your study material to get smart recommendations!'
                : dueFlashcards > 0
                ? `You have ${dueFlashcards} flashcard(s) ready for spaced repetition review.`
                : 'Tap below to ask StudyAI what to focus on next.'}
            </p>
          </div>

          <img
            src={PROMO_BOOKS_IMG}
            alt="Stack of books with glowing lightbulb"
            referrerPolicy="no-referrer"
            loading="lazy"
            decoding="async"
            className="absolute -right-5 -bottom-4 w-32 h-32 object-cover rounded-2xl opacity-95 pointer-events-none"
          />

          <div className="relative z-10 mt-5 flex items-center gap-2">
            <button
              onClick={() => {
                if (aiRec) {
                  onNavigate(aiRec.targetSection);
                } else if (materials.length === 0) {
                  onNavigate('materials');
                } else {
                  void handleSmartRecommend();
                }
              }}
              disabled={recLoading}
              className="px-4 py-2 rounded-xl bg-[#1A1356] hover:bg-[#120D42] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition shadow-md cursor-pointer"
            >
              {recLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <>
                  <span>
                    {aiRec
                      ? aiRec.actionLabel
                      : materials.length === 0
                      ? 'Upload Now'
                      : 'Get Next Step'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
            {materials.length > 0 && !aiRec && (
              <button
                onClick={() => void handleSmartRecommend()}
                aria-label="Refresh AI recommendation"
                className="p-2 rounded-xl bg-white/60 dark:bg-white/10 text-indigo-900 dark:text-white hover:bg-white transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
