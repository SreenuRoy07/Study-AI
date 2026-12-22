import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, LogOut, Moon, RotateCcw, Save, ShieldCheck, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { LanguageCode } from '../types.ts';

interface SettingsViewProps {
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function SettingsView({ registerGuard }: SettingsViewProps) {
  const { user, profile, theme, setThemeMode, updateUserProfile, signOut } = useAuth();
  const baseName = profile?.displayName || user?.displayName || '';
  const baseGoal = profile?.studyGoal || '';
  const baseExamDate = profile?.examDate || '';
  const baseHours = profile?.dailyStudyHours ?? 2;
  const baseLang: LanguageCode = profile?.preferredLanguage ?? 'en';

  const [displayName, setDisplayName] = useState(baseName);
  const [studyGoal, setStudyGoal] = useState(baseGoal);
  const [examDate, setExamDate] = useState(baseExamDate);
  const [dailyHours, setDailyHours] = useState(baseHours);
  const [lang, setLang] = useState<LanguageCode>(baseLang);
  const [hasEdited, setHasEdited] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (hasEdited) return;
    setDisplayName(baseName);
    setStudyGoal(baseGoal);
    setExamDate(baseExamDate);
    setDailyHours(baseHours);
    setLang(baseLang);
  }, [hasEdited, baseName, baseGoal, baseExamDate, baseHours, baseLang]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const isDirty = useMemo(
    () =>
      displayName !== baseName ||
      studyGoal !== baseGoal ||
      examDate !== baseExamDate ||
      dailyHours !== baseHours ||
      lang !== baseLang,
    [displayName, baseName, studyGoal, baseGoal, examDate, baseExamDate, dailyHours, baseHours, lang, baseLang]
  );

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() =>
      isDirtyRef.current
        ? 'You have unsaved changes in Settings. Leaving now will leave them unsaved.'
        : null
    );
    return () => registerGuardRef.current?.(null);
  }, []);

  const handleDiscard = () => {
    setDisplayName(baseName);
    setStudyGoal(baseGoal);
    setExamDate(baseExamDate);
    setDailyHours(baseHours);
    setLang(baseLang);
    setHasEdited(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateUserProfile({
      displayName: displayName.trim() || 'Student',
      studyGoal: studyGoal.trim(),
      examDate,
      dailyStudyHours: dailyHours,
      preferredLanguage: lang,
    });
    setHasEdited(false);
    setSaved(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSaved(false), 2500);
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
          Settings &amp; Profile
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Personalize your StudyAI learning companion, language, and exam targets.
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 space-y-4 shadow-sm"
      >
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Display Name
            </label>
            <input
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                setHasEdited(true);
              }}
              className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Preferred Tutor &amp; Voice Language
            </label>
            <select
              value={lang}
              onChange={(e) => {
                setLang(e.target.value as LanguageCode);
                setHasEdited(true);
              }}
              className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
            >
              <option value="en">English</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="te">Telugu (తెలుగు)</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Primary Study Goal
          </label>
          <input
            value={studyGoal}
            onChange={(e) => {
              setStudyGoal(e.target.value);
              setHasEdited(true);
            }}
            placeholder="e.g. Score 90%+ in Semester Finals"
            className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Target Exam Date
            </label>
            <input
              type="date"
              value={examDate}
              onChange={(e) => {
                setExamDate(e.target.value);
                setHasEdited(true);
              }}
              className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Daily Study Hours
            </label>
            <input
              type="number"
              step="0.5"
              min="0.5"
              max="14"
              value={dailyHours}
              onChange={(e) => {
                setDailyHours(Number(e.target.value));
                setHasEdited(true);
              }}
              className="w-full h-10 px-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Appearance
          </label>
          <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setThemeMode('light')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                theme === 'light' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              <Sun className="w-3.5 h-3.5" /> Light
            </button>
            <button
              type="button"
              onClick={() => setThemeMode('dark')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                theme === 'dark' ? 'bg-[#1E2749] text-white shadow-sm' : 'text-slate-500'
              }`}
            >
              <Moon className="w-3.5 h-3.5" /> Dark
            </button>
          </div>
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" /> Save Preferences
            </button>
            {isDirty && (
              <button
                type="button"
                onClick={handleDiscard}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Discard Changes
              </button>
            )}
          </div>
          {saved ? (
            <span className="text-xs font-semibold text-emerald-600 inline-flex items-center gap-1">
              <CheckCircle2 className="w-4 h-4" /> Saved!
            </span>
          ) : isDirty ? (
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Unsaved changes
            </span>
          ) : null}
        </div>
      </form>

      <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-white">
              Signed in as {user?.email}
            </div>
            <div className="text-xs text-slate-500">
              {user?.emailVerified ? 'Verified account · Private Firestore isolation active' : 'Email verification pending'}
            </div>
          </div>
        </div>
        <button
          onClick={() => void signOut()}
          className="px-4 py-2 rounded-xl border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
        >
          <LogOut className="w-4 h-4" /> Sign Out
        </button>
      </div>
    </div>
  );
}
