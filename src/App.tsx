import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { DataProvider } from './context/DataContext.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { AppShell } from './components/AppShell.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import type { NavSection } from './types.ts';

const MaterialsView = lazy(() =>
  import('./components/MaterialsView.tsx').then((m) => ({ default: m.MaterialsView }))
);
const AIStudioView = lazy(() =>
  import('./components/AIStudioView.tsx').then((m) => ({ default: m.AIStudioView }))
);
const FlashcardsView = lazy(() =>
  import('./components/FlashcardsView.tsx').then((m) => ({ default: m.FlashcardsView }))
);
const QuizzesView = lazy(() =>
  import('./components/QuizzesView.tsx').then((m) => ({ default: m.QuizzesView }))
);
const PlannerView = lazy(() =>
  import('./components/PlannerView.tsx').then((m) => ({ default: m.PlannerView }))
);
const AnalyticsView = lazy(() =>
  import('./components/AnalyticsView.tsx').then((m) => ({ default: m.AnalyticsView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);

function ViewFallback() {
  return (
    <div className="min-h-[260px] flex items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400">
      <Loader2 className="w-5 h-5 animate-spin text-[#4F46E5]" />
      <span>Loading view...</span>
    </div>
  );
}

interface HistoryEntry {
  section: NavSection;
  studioTab?: string;
}

const VALID_SECTIONS: NavSection[] = [
  'dashboard',
  'materials',
  'studio',
  'flashcards',
  'quizzes',
  'planner',
  'analytics',
  'settings',
];

function isValidSection(val: unknown): val is NavSection {
  return typeof val === 'string' && VALID_SECTIONS.includes(val as NavSection);
}

function StudyAIWorkspace() {
  const { user, authReady } = useAuth();
  const [navStack, setNavStack] = useState<HistoryEntry[]>([{ section: 'dashboard' }]);
  const [visited, setVisited] = useState<Set<NavSection>>(() => new Set(['dashboard']));
  const [studioTab, setStudioTab] = useState<string>('tutor');
  const [globalSearch, setGlobalSearch] = useState('');

  // Unsaved-work / active-quiz navigation guard registry
  const guardsRef = useRef<Map<NavSection, () => string | null>>(new Map());
  const registerGuard = useCallback((section: NavSection, guard: (() => string | null) | null) => {
    if (guard) {
      guardsRef.current.set(section, guard);
    } else {
      guardsRef.current.delete(section);
    }
  }, []);

  const currentEntry = navStack[navStack.length - 1] ?? { section: 'dashboard' as NavSection };
  const active = currentEntry.section;
  const previousEntry = navStack.length > 1 ? navStack[navStack.length - 2] : null;
  const activeRef = useRef<NavSection>(active);
  activeRef.current = active;
  const studioTabRef = useRef<string>(studioTab);
  studioTabRef.current = studioTab;
  const navStackRef = useRef<HistoryEntry[]>(navStack);
  navStackRef.current = navStack;
  const pushedDepthRef = useRef<number>(0);
  const suppressNextPopRef = useRef<boolean>(false);

  const [pendingAction, setPendingAction] = useState<{
    message: string;
    run: () => void;
    cancel?: () => void;
  } | null>(null);

  const commitNavigate = useCallback(
    (entry: HistoryEntry, mode: 'push' | 'pop' | 'replace' = 'push') => {
      setNavStack((prev) => {
        if (mode === 'pop') {
          if (prev.length > 1) return prev.slice(0, -1);
          return [{ section: 'dashboard' }];
        }
        if (mode === 'replace') {
          return [...prev.slice(0, -1), entry];
        }
        const top = prev[prev.length - 1];
        if (top && top.section === entry.section && top.studioTab === entry.studioTab) {
          return prev;
        }
        return [...prev, entry];
      });
      setVisited((prev) => {
        if (prev.has(entry.section)) return prev;
        const next = new Set(prev);
        next.add(entry.section);
        return next;
      });
      if (entry.section === 'studio' && entry.studioTab) {
        setStudioTab(entry.studioTab);
      }
      if (mode === 'push') {
        try {
          window.history.pushState(
            { studyai: true, entry },
            '',
            window.location.pathname + window.location.search
          );
          pushedDepthRef.current += 1;
        } catch {
          // Ignore restricted history API contexts
        }
      } else if (mode === 'replace') {
        try {
          window.history.replaceState(
            { studyai: true, entry },
            '',
            window.location.pathname + window.location.search
          );
        } catch {
          // Ignore restricted history API contexts
        }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    []
  );

  // Sync initial history state once authenticated
  useEffect(() => {
    if (!user) return;
    try {
      window.history.replaceState(
        { studyai: true, entry: { section: activeRef.current } },
        '',
        window.location.pathname + window.location.search
      );
    } catch {
      // Ignore
    }
  }, [user]);

  // Handle browser Back / Forward button
  useEffect(() => {
    if (!user) return;
    const handlePopState = (event: PopStateEvent) => {
      if (suppressNextPopRef.current) {
        suppressNextPopRef.current = false;
        return;
      }

      const stateEntry = event.state?.studyai ? event.state.entry : null;
      const targetEntry: HistoryEntry =
        stateEntry && isValidSection(stateEntry.section)
          ? { section: stateEntry.section, studioTab: stateEntry.studioTab }
          : navStackRef.current.length > 1
          ? navStackRef.current[navStackRef.current.length - 2]
          : { section: 'dashboard' };

      if (pushedDepthRef.current > 0) {
        pushedDepthRef.current -= 1;
      }

      const sameStudioTab =
        targetEntry.section !== 'studio' ||
        targetEntry.studioTab === undefined ||
        targetEntry.studioTab === studioTabRef.current;

      if (targetEntry.section === activeRef.current && sameStudioTab) {
        return;
      }

      const guard = guardsRef.current.get(activeRef.current);
      const warning = guard ? guard() : null;
      if (warning) {
        // Re-push current state so browser stays on this screen until user confirms
        try {
          window.history.pushState(
            { studyai: true, entry: navStackRef.current[navStackRef.current.length - 1] },
            '',
            window.location.pathname + window.location.search
          );
          pushedDepthRef.current += 1;
        } catch {
          // Ignore
        }
        setPendingAction({
          message: warning,
          run: () => {
            commitNavigate(targetEntry, 'pop');
            if (pushedDepthRef.current > 0) {
              suppressNextPopRef.current = true;
              pushedDepthRef.current -= 1;
              try {
                window.history.back();
              } catch {
                suppressNextPopRef.current = false;
              }
            }
          },
        });
        return;
      }

      commitNavigate(targetEntry, 'pop');
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [user, commitNavigate]);

  // Warn before closing tab with unsaved work or active quiz
  useEffect(() => {
    if (!user) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const guard = guardsRef.current.get(activeRef.current);
      const warning = guard ? guard() : null;
      if (warning) {
        e.preventDefault();
        e.returnValue = warning;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [user]);

  const handleNavigate = useCallback(
    (section: NavSection, subTab?: string) => {
      const entry: HistoryEntry = {
        section,
        studioTab: section === 'studio' ? subTab || studioTab : undefined,
      };
      if (section === active && (!subTab || (section === 'studio' && subTab === studioTab))) {
        return;
      }

      // If switching studio tabs inside studio, no need to leave studio guard unless leaving section
      if (section !== active) {
        const guard = guardsRef.current.get(active);
        const warning = guard ? guard() : null;
        if (warning) {
          setPendingAction({
            message: warning,
            run: () => commitNavigate(entry, 'push'),
          });
          return;
        }
      }

      commitNavigate(entry, 'push');
    },
    [active, studioTab, commitNavigate]
  );

  const performPopBack = useCallback(
    (target: HistoryEntry) => {
      if (navStackRef.current.length > 1) {
        commitNavigate(target, 'pop');
        if (pushedDepthRef.current > 0) {
          suppressNextPopRef.current = true;
          pushedDepthRef.current -= 1;
          try {
            window.history.back();
          } catch {
            suppressNextPopRef.current = false;
          }
        }
      } else {
        commitNavigate({ section: 'dashboard' }, 'replace');
      }
    },
    [commitNavigate]
  );

  const handleBack = useCallback(() => {
    const target: HistoryEntry = previousEntry ?? { section: 'dashboard' };
    const guard = guardsRef.current.get(active);
    const warning = guard ? guard() : null;
    if (warning) {
      setPendingAction({
        message: warning,
        run: () => performPopBack(target),
      });
      return;
    }
    performPopBack(target);
  }, [active, previousEntry, performPopBack]);

  if (!authReady) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F4F6FC] dark:bg-[#0A0E1F] gap-3">
        <Loader2 className="w-8 h-8 animate-spin text-[#4F46E5]" />
        <span className="text-sm font-medium text-slate-600 dark:text-slate-300">
          Loading StudyAI...
        </span>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  return (
    <AppShell
      active={active}
      onNavigate={handleNavigate}
      canGoBack={navStack.length > 1 || active !== 'dashboard'}
      onBack={handleBack}
      globalSearch={globalSearch}
      onGlobalSearchChange={setGlobalSearch}
    >
      {visited.has('dashboard') && (
        <div className={active === 'dashboard' ? 'animate-view-enter' : 'hidden'}>
          <DashboardView onNavigate={handleNavigate} />
        </div>
      )}
      <Suspense fallback={<ViewFallback />}>
        {visited.has('materials') && (
          <div className={active === 'materials' ? 'animate-view-enter' : 'hidden'}>
            <MaterialsView
              onNavigate={handleNavigate}
              globalSearch={globalSearch}
              registerGuard={(g) => registerGuard('materials', g)}
            />
          </div>
        )}
        {visited.has('studio') && (
          <div className={active === 'studio' ? 'animate-view-enter' : 'hidden'}>
            <AIStudioView
              initialTab={studioTab}
              onCloseSection={handleBack}
              registerGuard={(g) => registerGuard('studio', g)}
            />
          </div>
        )}
        {visited.has('flashcards') && (
          <div className={active === 'flashcards' ? 'animate-view-enter' : 'hidden'}>
            <FlashcardsView registerGuard={(g) => registerGuard('flashcards', g)} />
          </div>
        )}
        {visited.has('quizzes') && (
          <div className={active === 'quizzes' ? 'animate-view-enter' : 'hidden'}>
            <QuizzesView
              isActive={active === 'quizzes'}
              onCloseSection={handleBack}
              registerGuard={(g) => registerGuard('quizzes', g)}
            />
          </div>
        )}
        {visited.has('planner') && (
          <div className={active === 'planner' ? 'animate-view-enter' : 'hidden'}>
            <PlannerView registerGuard={(g) => registerGuard('planner', g)} />
          </div>
        )}
        {visited.has('analytics') && (
          <div className={active === 'analytics' ? 'animate-view-enter' : 'hidden'}>
            <AnalyticsView onNavigate={handleNavigate} />
          </div>
        )}
        {visited.has('settings') && (
          <div className={active === 'settings' ? 'animate-view-enter' : 'hidden'}>
            <SettingsView registerGuard={(g) => registerGuard('settings', g)} />
          </div>
        )}
      </Suspense>

      <ConfirmDialog
        open={Boolean(pendingAction)}
        title="Leave this screen?"
        message={pendingAction?.message ?? ''}
        confirmLabel="Leave & Discard"
        cancelLabel="Stay Here"
        variant="danger"
        onConfirm={() => {
          const action = pendingAction;
          setPendingAction(null);
          action?.run();
        }}
        onCancel={() => {
          const action = pendingAction;
          setPendingAction(null);
          action?.cancel?.();
        }}
      />
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <DataProvider>
          <StudyAIWorkspace />
        </DataProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
