import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Flame,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { getSubjectColor } from '../lib/utils.ts';
import type { NavSection, TopicMastery } from '../types.ts';

interface AnalyticsViewProps {
  onNavigate?: (section: NavSection, subTab?: string) => void;
}

export function AnalyticsView({ onNavigate }: AnalyticsViewProps) {
  const { profile } = useAuth();
  const { materials, quizzes, flashcards, sessions, topicMastery } = useData();
  const [selectedTopic, setSelectedTopic] = useState<TopicMastery | null>(null);
  const [selectedSubject, setSelectedSubject] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedTopic && !selectedSubject) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedTopic(null);
        setSelectedSubject(null);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [selectedTopic, selectedSubject]);

  const completedQuizzes = useMemo(
    () => quizzes.filter((q) => q.status === 'completed'),
    [quizzes]
  );

  const avgAccuracy = useMemo(() => {
    if (completedQuizzes.length === 0) return 0;
    return Math.round(
      completedQuizzes.reduce((sum, q) => sum + (q.accuracy ?? 0), 0) / completedQuizzes.length
    );
  }, [completedQuizzes]);

  const subjectChartData = useMemo(() => {
    const map = new Map<string, { sum: number; count: number }>();
    for (const q of completedQuizzes) {
      const entry = map.get(q.subject) ?? { sum: 0, count: 0 };
      entry.sum += q.accuracy ?? 0;
      entry.count += 1;
      map.set(q.subject, entry);
    }
    return [...map.entries()].map(([subject, val]) => ({
      subject,
      accuracy: Math.round(val.sum / val.count),
      color: getSubjectColor(subject),
    }));
  }, [completedQuizzes]);

  const trendChartData = useMemo(() => {
    return [...completedQuizzes]
      .reverse()
      .slice(-12)
      .map((q, idx) => ({
        label: `Q${idx + 1}`,
        title: q.title,
        accuracy: q.accuracy ?? 0,
      }));
  }, [completedQuizzes]);

  const completedSessions = sessions.filter((s) => s.completed).length;
  const sessionRate = sessions.length ? Math.round((completedSessions / sessions.length) * 100) : 0;
  const reviewedCards = flashcards.filter((c) => (c.reviewCount ?? 0) > 0).length;
  const weakTopics = topicMastery.filter((t) => t.isWeak);
  const strongTopics = topicMastery.filter((t) => !t.isWeak && t.masteryScore >= 75);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
          Performance Analytics
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Insights generated strictly from your real quiz attempts, flashcard reviews, and completed study sessions.
        </p>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Clock className="w-4 h-4 text-blue-500" /> Study Hours
          </div>
          <div className="mt-1 text-2xl font-bold text-[#141A33] dark:text-white tabular-nums">
            {((profile?.totalStudyMinutes ?? 0) / 60).toFixed(1)} h
          </div>
        </div>
        <div className="p-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <TrendingUp className="w-4 h-4 text-emerald-500" /> Avg Quiz Accuracy
          </div>
          <div className="mt-1 text-2xl font-bold text-[#141A33] dark:text-white tabular-nums">
            {avgAccuracy}%
          </div>
        </div>
        <div className="p-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <CheckCircle2 className="w-4 h-4 text-indigo-500" /> Plan Completion
          </div>
          <div className="mt-1 text-2xl font-bold text-[#141A33] dark:text-white tabular-nums">
            {sessionRate}%
          </div>
        </div>
        <div className="p-5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Flame className="w-4 h-4 text-orange-500" /> Cards Reviewed
          </div>
          <div className="mt-1 text-2xl font-bold text-[#141A33] dark:text-white tabular-nums">
            {reviewedCards} / {flashcards.length}
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="p-6 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 mb-4">
            <BarChart3 className="w-4 h-4 text-[#2563EB]" />
            <h2 className="text-sm font-bold text-[#141A33] dark:text-white">
              Subject-wise Accuracy
            </h2>
          </div>
          {subjectChartData.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-xs text-slate-400">
              Complete a quiz to see your real subject breakdown.
            </div>
          ) : (
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subjectChartData}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                  <XAxis dataKey="subject" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar
                    dataKey="accuracy"
                    radius={[8, 8, 0, 0]}
                    className="cursor-pointer"
                    onClick={(data) => {
                      const subj = (data?.payload as { subject?: string } | undefined)?.subject;
                      if (subj) setSelectedSubject(String(subj));
                    }}
                  >
                    {subjectChartData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {subjectChartData.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {subjectChartData.map((s) => (
                <button
                  key={s.subject}
                  type="button"
                  onClick={() => setSelectedSubject(s.subject)}
                  className="px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-300 cursor-pointer inline-flex items-center gap-1.5"
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: s.color }} />
                  {s.subject}: <span className="tabular-nums">{s.accuracy}%</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="p-6 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 mb-4">
            <TrendingUp className="w-4 h-4 text-[#6D4AFF]" />
            <h2 className="text-sm font-bold text-[#141A33] dark:text-white">
              Quiz Accuracy Over Time
            </h2>
          </div>
          {trendChartData.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-xs text-slate-400">
              Your score progression curve will appear after completing quizzes.
            </div>
          ) : (
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendChartData}>
                  <defs>
                    <linearGradient id="accGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6D4AFF" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#6D4AFF" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Area
                    type="monotone"
                    dataKey="accuracy"
                    stroke="#6D4AFF"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#accGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Knowledge Gaps vs Strengths */}
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="p-6 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="w-4 h-4 text-rose-500" />
            <h2 className="text-sm font-bold text-[#141A33] dark:text-white">
              Weak Topics Needing Attention ({weakTopics.length})
            </h2>
          </div>
          {weakTopics.length === 0 ? (
            <p className="text-xs text-slate-500">
              No weak topics flagged yet ({materials.length} materials indexed).
            </p>
          ) : (
            <div className="space-y-2.5">
              {weakTopics.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTopic(t)}
                  className="w-full text-left p-3 rounded-xl bg-rose-50/70 dark:bg-rose-500/10 hover:bg-rose-100/70 dark:hover:bg-rose-500/20 transition cursor-pointer"
                >
                  <div className="flex justify-between text-xs font-bold">
                    <span>{t.topic} ({t.subject})</span>
                    <span className="text-rose-600 tabular-nums">{t.masteryScore}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-rose-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-rose-500 transition-[width] duration-500 ease-out"
                      style={{ width: `${t.masteryScore}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="p-6 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 mb-4">
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-bold text-[#141A33] dark:text-white">
              Strong Concepts ({strongTopics.length})
            </h2>
          </div>
          {strongTopics.length === 0 ? (
            <p className="text-xs text-slate-500">
              Score 75%+ across quizzes and flashcards to build mastery badges here.
            </p>
          ) : (
            <div className="space-y-2.5">
              {strongTopics.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTopic(t)}
                  className="w-full text-left p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-500/10 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/20 transition cursor-pointer"
                >
                  <div className="flex justify-between text-xs font-bold">
                    <span>{t.topic} ({t.subject})</span>
                    <span className="text-emerald-600 tabular-nums">{t.masteryScore}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-emerald-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-[width] duration-500 ease-out"
                      style={{ width: `${t.masteryScore}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Topic Detail Modal */}
      {selectedTopic && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => setSelectedTopic(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-md w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4 animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {selectedTopic.subject}
                </span>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedTopic.topic}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTopic(null)}
                aria-label="Close topic details"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <div
                  className={`text-lg font-bold tabular-nums ${
                    selectedTopic.isWeak ? 'text-rose-600' : 'text-emerald-600'
                  }`}
                >
                  {selectedTopic.masteryScore}%
                </div>
                <div className="text-[10.5px] text-slate-500">Mastery</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                  {selectedTopic.quizCorrect ?? 0}/{selectedTopic.quizTotal ?? 0}
                </div>
                <div className="text-[10.5px] text-slate-500">Quiz Score</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                  {selectedTopic.flashcardReviews
                    ? Math.round(
                        ((selectedTopic.flashcardScoreSum ?? 0) /
                          (selectedTopic.flashcardReviews * 5)) *
                          100
                      )
                    : 0}
                  %
                </div>
                <div className="text-[10.5px] text-slate-500">Flashcards</div>
              </div>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {selectedTopic.isWeak
                ? 'This topic is currently below your mastery target. Try a targeted quiz or explain it in Feynman Mode to strengthen recall.'
                : 'Great consistency! Keep reviewing spaced repetition flashcards to lock in long-term retention.'}
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTopic(null);
                    onNavigate('quizzes');
                  }}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Practice Quiz</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedTopic(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subject Detail Modal */}
      {selectedSubject && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => setSelectedSubject(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-lg w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  Subject Breakdown
                </span>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedSubject}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSubject(null)}
                aria-label="Close subject breakdown"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {(() => {
              const subjQuizzes = completedQuizzes.filter((q) => q.subject === selectedSubject);
              const subjMats = materials.filter((m) => m.subject === selectedSubject);
              const subjCards = flashcards.filter((c) => c.subject === selectedSubject);
              const subjTopics = topicMastery.filter((t) => t.subject === selectedSubject);
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                      <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {subjQuizzes.length}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Quizzes</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                      <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {subjMats.length}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Materials</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                      <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {subjCards.length}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Flashcards</div>
                    </div>
                  </div>
                  {subjTopics.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Tracked Topics
                      </div>
                      {subjTopics.map((t) => (
                        <div
                          key={t.id}
                          className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] flex items-center justify-between text-xs"
                        >
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {t.topic}
                          </span>
                          <span
                            className={`font-bold tabular-nums ${
                              t.isWeak ? 'text-rose-600' : 'text-emerald-600'
                            }`}
                          >
                            {t.masteryScore}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setSelectedSubject(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
