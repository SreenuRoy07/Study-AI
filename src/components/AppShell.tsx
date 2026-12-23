import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  Bell,
  CalendarDays,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  FileText,
  Headphones,
  Home,
  Layers,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import { formatRelativeTime } from '../lib/utils.ts';
import type { NavSection } from '../types.ts';
import { StudyAILogo } from './StudyAILogo.tsx';

interface AppShellProps {
  active: NavSection;
  onNavigate: (section: NavSection, subTab?: string) => void;
  canGoBack: boolean;
  onBack: () => void;
  globalSearch: string;
  onGlobalSearchChange: (val: string) => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: Home },
  { id: 'materials', label: 'My Materials', icon: FileText },
  { id: 'studio', label: 'AI Learning Studio', icon: Sparkles },
  { id: 'flashcards', label: 'Flashcards', icon: Layers },
  { id: 'quizzes', label: 'Practice & Quizzes', icon: ClipboardCheck },
  { id: 'planner', label: 'Smart Study Planner', icon: CalendarDays },
  { id: 'analytics', label: 'Performance Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AppShell({
  active,
  onNavigate,
  canGoBack,
  onBack,
  globalSearch,
  onGlobalSearchChange,
  children,
}: AppShellProps) {
  const { user, profile, theme, toggleTheme, signOut, resendVerification, refreshUser } = useAuth();
  const {
    materials,
    notifications,
    markNotificationRead,
    uploadJobs,
    cancelMaterialUpload,
    dismissUploadJob,
  } = useData();
  const deferredSearch = useDeferredValue(globalSearch);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (notifOpen) setNotifOpen(false);
        if (profileOpen) setProfileOpen(false);
        if (mobileOpen) setMobileOpen(false);
        if (searchFocused) setSearchFocused(false);
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (notifOpen && notifRef.current && !notifRef.current.contains(target)) {
        setNotifOpen(false);
      }
      if (profileOpen && profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [notifOpen, profileOpen, mobileOpen, searchFocused]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const searchResults = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return [];
    return materials
      .filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.subject.toLowerCase().includes(q) ||
          m.fileName.toLowerCase().includes(q) ||
          (m.topics ?? []).some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [deferredSearch, materials]);

  const activeJobsOutsideMaterials = useMemo(() => {
    if (active === 'materials') return [];
    return uploadJobs.filter((j) => j.status !== 'cancelled').slice(0, 2);
  }, [active, uploadJobs]);

  const displayName = profile?.displayName || user?.displayName || 'Student';
  const initials = displayName
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleNav = (id: NavSection, subTab?: string) => {
    onNavigate(id, subTab);
    setMobileOpen(false);
  };

  const sidebarContent = (
    <div className="h-full flex flex-col bg-gradient-to-b from-[#131A3E] via-[#0F1534] to-[#0A0F27] text-white">
      {/* Brand */}
      <div className="px-5 pt-6 pb-5 flex items-center justify-between">
        <button
          onClick={() => handleNav('dashboard')}
          className="text-left focus:outline-none cursor-pointer"
        >
          <StudyAILogo />
        </button>
        <button
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:bg-white/10"
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 px-3.5 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => handleNav(item.id)}
              className={`group w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-[13.5px] font-medium transition-all duration-200 whitespace-nowrap cursor-pointer btn-press ${
                isActive
                  ? 'bg-gradient-to-r from-[#3D5AFE] to-[#6B4EFF] text-white shadow-lg shadow-indigo-600/35'
                  : 'text-[#C8D0F0] hover:bg-white/[0.08] hover:text-white'
              }`}
            >
              <Icon
                className={`w-[18px] h-[18px] shrink-0 transition-transform duration-150 ${
                  isActive
                    ? 'text-white'
                    : 'text-[#9BA6D4] group-hover:text-white group-hover:scale-105'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom Help */}
      <div className="px-4 py-5 border-t border-white/10 mt-auto">
        <div className="px-2 pb-1 flex flex-col items-center text-center">
          <div className="flex items-center gap-2.5 text-xs">
            <div className="w-8 h-8 rounded-full bg-indigo-500/25 border border-indigo-400/30 flex items-center justify-center text-indigo-200 shrink-0">
              <Headphones className="w-4 h-4" />
            </div>
            <div className="text-left leading-tight">
              <div className="font-semibold text-white text-[12.5px]">Need Help?</div>
              <div className="text-[11px] text-indigo-200/75">Ask our AI Tutor anytime!</div>
            </div>
          </div>
          <button
            onClick={() => handleNav('studio', 'tutor')}
            className="mt-3 w-full px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Headphones className="w-3.5 h-3.5" />
            <span>Open Tutor</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F4F6FC] dark:bg-[#0A0E1F] text-[#141A33] dark:text-[#EEF1FF]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-[264px] max-w-[82vw] h-full shadow-2xl z-10 animate-drawer-enter">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-[72px] px-4 sm:px-7 flex items-center justify-between gap-4 bg-[#F4F6FC]/92 dark:bg-[#0A0E1F]/92 backdrop-blur-md border-b border-slate-200/70 dark:border-slate-800/70">
          <div className="flex items-center gap-3 flex-1 min-w-0 max-w-md relative">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 rounded-xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchRef}
                type="text"
                value={globalSearch}
                onChange={(e) => onGlobalSearchChange(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
                placeholder="Search your study materials..."
                className="w-full h-10 pl-10 pr-4 rounded-full bg-white dark:bg-[#131932] border border-indigo-200/70 dark:border-slate-700/80 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 shadow-sm shadow-indigo-900/[0.03]"
              />
              {searchFocused && globalSearch.trim().length > 0 && (
                <div className="absolute left-0 right-0 top-12 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-xl p-2 z-50 animate-dropdown-enter">
                  {searchResults.length === 0 ? (
                    <div className="p-3 text-xs text-slate-500 dark:text-slate-400">
                      No materials match &ldquo;{globalSearch}&rdquo;. Try RAG search inside My Materials.
                    </div>
                  ) : (
                    searchResults.map((m) => (
                      <button
                        key={m.id}
                        onMouseDown={() => {
                          onNavigate('materials');
                          setSearchFocused(false);
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-indigo-50 dark:hover:bg-indigo-500/10 flex items-center justify-between gap-2 transition"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {m.title}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {m.subject} · {m.fileType.toUpperCase()}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 shrink-0">
                          Open
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2.5 sm:gap-4 shrink-0">
            {/* Theme Toggle matching reference */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle light and dark mode"
              className="flex items-center gap-1.5 cursor-pointer"
            >
              <Sun className={`w-4 h-4 transition ${theme === 'light' ? 'text-amber-500' : 'text-slate-500'}`} />
              <div className="w-11 h-6 rounded-full bg-gradient-to-r from-[#5B4BFF] to-[#7C3AED] p-0.5 flex items-center shadow-inner">
                <div
                  className={`w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${
                    theme === 'dark' ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </div>
              <Moon className={`w-4 h-4 transition ${theme === 'dark' ? 'text-indigo-300' : 'text-slate-400'}`} />
            </button>

            {/* Notifications */}
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                className="relative w-10 h-10 rounded-full bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <Bell className="w-[18px] h-[18px]" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-3 z-50 animate-dropdown-enter">
                  <div className="flex items-center justify-between px-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">
                      Notifications
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      aria-label="Close notifications"
                      className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="mt-2 max-h-72 overflow-y-auto space-y-1.5">
                    {notifications.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        You are all caught up!
                      </div>
                    ) : (
                      notifications.slice(0, 10).map((n) => (
                        <button
                          key={n.id}
                          onClick={() => void markNotificationRead(n.id)}
                          className={`w-full text-left p-2.5 rounded-xl transition cursor-pointer ${
                            n.read
                              ? 'opacity-70 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                              : 'bg-indigo-50/70 dark:bg-indigo-500/10 hover:bg-indigo-50 dark:hover:bg-indigo-500/20'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {n.title}
                            </span>
                            {!n.read && <CheckCheck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                            {n.message}
                          </p>
                          <span className="mt-1 block text-[10px] text-slate-400">
                            {formatRelativeTime(n.createdAt)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile Dropdown */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2.5 pl-1 pr-2 py-1 rounded-full hover:bg-white dark:hover:bg-[#131932] transition cursor-pointer"
              >
                {user?.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    className="w-9 h-9 rounded-full object-cover border border-indigo-200 dark:border-indigo-700"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-[#131A3E] text-white text-xs font-bold flex items-center justify-center shrink-0">
                    {initials || 'S'}
                  </div>
                )}
                <span className="hidden sm:block text-sm font-semibold text-slate-800 dark:text-slate-100 max-w-[130px] truncate whitespace-nowrap">
                  {displayName}
                </span>
                <ChevronDown className="w-4 h-4 text-slate-400 hidden sm:block" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-2 z-50 animate-dropdown-enter">
                  <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {displayName}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {user?.email}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setProfileOpen(false)}
                      aria-label="Close profile menu"
                      className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    onClick={() => {
                      handleNav('settings');
                      setProfileOpen(false);
                    }}
                    className="w-full mt-1 px-3 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                  >
                    <UserIcon className="w-4 h-4 text-slate-400" />
                    Profile & Settings
                  </button>
                  <button
                    onClick={() => {
                      setProfileOpen(false);
                      void signOut();
                    }}
                    className="w-full px-3 py-2 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Email verification notice for newly registered email/password accounts */}
        {user && !user.emailVerified && (
          <div className="mx-4 sm:mx-7 mt-4 p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-200">
            <div>
              <strong>Verify your email to save cloud data:</strong> Check {user.email} for a verification link, then click refresh.
              {verifyMsg && <span className="ml-2 font-semibold">{verifyMsg}</span>}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  try {
                    await resendVerification();
                    setVerifyMsg('Link resent!');
                  } catch (e) {
                    setVerifyMsg(e instanceof Error ? e.message : 'Failed to resend.');
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-500/40 font-semibold cursor-pointer"
              >
                Resend Link
              </button>
              <button
                onClick={async () => {
                  const ok = await refreshUser();
                  setVerifyMsg(ok ? 'Verified!' : 'Not verified yet.');
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-semibold cursor-pointer"
              >
                I Verified
              </button>
            </div>
          </div>
        )}

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 sm:p-7 max-w-[1380px] w-full mx-auto">
          {active !== 'dashboard' && canGoBack && (
            <div className="mb-4">
              <button
                type="button"
                onClick={onBack}
                aria-label="Go back"
                title="Go back"
                className="group inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-700/80 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-300 hover:text-indigo-700 dark:hover:text-indigo-300 shadow-xs transition cursor-pointer btn-press"
              >
                <ArrowLeft className="w-3.5 h-3.5 transition-transform duration-150 group-hover:-translate-x-0.5" />
                <span>Back</span>
              </button>
            </div>
          )}
          {activeJobsOutsideMaterials.length > 0 && (
            <div className="mb-4 space-y-2">
              {activeJobsOutsideMaterials.map((job) => {
                const isRunning =
                  job.status === 'uploading' ||
                  job.status === 'extracting' ||
                  job.status === 'indexing';
                return (
                  <div
                    key={job.id}
                    className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
                      job.status === 'error'
                        ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                        : job.status === 'done'
                        ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-white dark:bg-[#131932] border-indigo-200 dark:border-indigo-500/30 text-slate-700 dark:text-slate-200 shadow-xs'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isRunning ? (
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
                      ) : job.status === 'done' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <span className="font-semibold truncate">{job.fileName}</span>
                        <span className="mx-1.5 opacity-50">·</span>
                        <span className="opacity-85">
                          {job.status === 'error'
                            ? job.error || 'Processing failed'
                            : job.stageLabel}
                          {job.status === 'uploading' && job.uploadPercent !== null
                            ? ` (${job.uploadPercent}%)`
                            : ''}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onNavigate('materials')}
                        className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold cursor-pointer"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          isRunning ? cancelMaterialUpload(job.id) : dismissUploadJob(job.id)
                        }
                        aria-label={isRunning ? 'Cancel upload' : 'Dismiss status'}
                        className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {children}
        </main>
      </div>

    </div>
  );
}
