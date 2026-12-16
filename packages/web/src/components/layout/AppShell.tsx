import { NewsAlerts } from '@features/news/NewsAlerts';
import { SystemNotifications } from '@components/notifications';
import { Onboarding } from '@components/onboarding';
import { CommandPalette, ShortcutHelp } from '@components/ui';
import { WorkspaceBar, WorkspaceTemplatesProvider } from '@features/workspace';
import { useIsMobile } from '@hooks/useIsMobile';
import { type TabDef, type TabId, WIDGET_TRAITS } from '@lib/tabs';
import { useAppStore, useMarket } from '@stores/app-store';
import { PanelDocumentContext } from '@lib/panel-document';
import type { ReactNode } from 'react';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import styles from './AppShell.module.css';
import MobileNav from './MobileNav';
import MobileToolbar from './MobileToolbar';
import { NewsTicker } from './NewsTicker';
import { PaletteContext } from './palette-context';
import TopBar from './TopBar';

// Second key of a `g <x>` chord maps to a tab.
const GOTO_MAP: Record<string, TabId> = {
  c: 'chain',
  a: 'alpha',
  b: 'architect',
  p: 'trading',
  v: 'surface',
  f: 'flow',
  y: 'analytics',
  x: 'gex',
  n: 'news',
};

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

interface AppShellProps {
  children: ReactNode;
  underlyings: string[];
  tabs: readonly TabDef[];
}

export default function AppShell({ children, underlyings, tabs }: AppShellProps) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteDocument, setPaletteDocument] = useState<Document>(document);
  const openPalette = useCallback((target: Document = document) => {
    setPaletteDocument(target);
    setPaletteOpen(true);
  }, []);
  const [helpOpen, setHelpOpen] = useState(false);
  const underlying = useMarket((m) => m.underlying);
  const setUnderlying = useAppStore((s) => s.setUnderlying);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const activeTab = useAppStore((s) => s.activeTab);
  const isMobile = useIsMobile();

  const showToolbar = isMobile && WIDGET_TRAITS[activeTab].mobileToolbar;

  const pendingGotoRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    function clearPending() {
      if (pendingGotoRef.current) {
        clearTimeout(pendingGotoRef.current);
        pendingGotoRef.current = null;
      }
    }

    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteDocument(document);
        setPaletteOpen((v) => !v);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;

      // Second key of a pending `g` chord
      if (pendingGotoRef.current) {
        clearPending();
        const target = GOTO_MAP[e.key.toLowerCase()];
        if (target) {
          e.preventDefault();
          setActiveTab(target);
        }
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setHelpOpen(true);
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        openPalette();
        return;
      }

      if (e.key === 'g') {
        e.preventDefault();
        pendingGotoRef.current = setTimeout(clearPending, 1500);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearPending();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setActiveTab, openPalette]);

  return (
    <WorkspaceTemplatesProvider>
      <PaletteContext.Provider value={openPalette}>
        <div className={styles.shell}>
          <NewsTicker />
          <NewsAlerts open={() => setActiveTab('news')} />
          <TopBar
            tabs={tabs}
            onOpenPalette={() => openPalette()}
            onOpenShortcuts={() => setHelpOpen(true)}
          />
          {!isMobile && (
            <Suspense fallback={null}>
              <WorkspaceBar />
            </Suspense>
          )}
          <SystemNotifications />
          <Onboarding />
          {showToolbar && <MobileToolbar />}
          <main className={styles.main}>{children}</main>
          <MobileNav />

          {paletteOpen && (
            <PanelDocumentContext.Provider value={paletteDocument}>
              <CommandPalette
                underlyings={underlyings}
                selected={underlying}
                onSelect={setUnderlying}
                onClose={() => setPaletteOpen(false)}
              />
            </PanelDocumentContext.Provider>
          )}

          {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
        </div>
      </PaletteContext.Provider>
    </WorkspaceTemplatesProvider>
  );
}
