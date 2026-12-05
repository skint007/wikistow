import type { DesktopBridge, WindowAction, WindowState } from '@wikistow/contracts';
import { Copy, Ellipsis, Minus, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { desktop } from '../desktop';
import { Place } from '../plugins/places';
import { ShellOfflinePill } from './offline-pill';
import { isApple } from './search-model';
import { useT } from '../i18n';

/**
 * The desktop window's titlebar (#74), over the top of every screen: the
 * window has no system frame. Its empty part moves the window, and
 * double-clicking it maximizes, as the system's would. It holds plugins'
 * buttons (`app.titlebar`), a menu for what the old menu bar did, and the
 * window's buttons. On a Mac the system draws its window buttons at the
 * left end, and the menu bar does what the menu does. Offline, with the app
 * shell up, the Offline pill follows the name while the window is wide: a narrow one has it in
 * its top bar, by the name there (#693). A Mac's goes at the right end, as
 * its window buttons keep their size as the page zooms out, and the room
 * left for them doesn't.
 * Nothing in a browser.
 */
export function Titlebar() {
  return desktop && <DesktopTitlebar desktop={desktop} />;
}

const BUTTON =
  'grid h-full w-11 place-items-center text-muted-foreground [app-region:no-drag] hover:tint hover:text-foreground active:tint-strong focus-visible:-outline-offset-2';

// Hidden exactly where the top bar shows (`min-[900px]:hidden` there), which has its own.
const PILL = '[app-region:no-drag] max-[900px]:hidden';

function DesktopTitlebar({ desktop }: { desktop: DesktopBridge }) {
  const { t } = useT('shell');
  const state = useWindowState(desktop);
  const act = (action: WindowAction) => () => void desktop.windowAction(action);
  // Room for it at the top of the page (`--titlebar-height`, app.css).
  useLayoutEffect(() => {
    document.documentElement.dataset.titlebar = '';
    return () => void delete document.documentElement.dataset.titlebar;
  }, []);
  const mac = isApple();
  return (
    <div
      data-region="titlebar"
      role="group"
      aria-label={t('titlebar.window')}
      className="fixed inset-x-0 top-0 z-40 flex h-(--titlebar-height) items-center bg-background select-none [app-region:drag]"
    >
      {/* Centred over the rail. A narrow window's top bar has the name already. A Mac's window buttons take its place. */}
      <span
        aria-hidden
        className={cn(
          'w-[70px] text-center text-[13px] font-extrabold',
          mac ? 'invisible' : 'max-[900px]:invisible',
        )}
      >
        Wiki<span className="text-primary">Stow</span>
      </span>
      {!mac && <ShellOfflinePill className={PILL} />}
      <div className="ml-auto flex h-full items-center gap-1 pr-1">
        {mac && <ShellOfflinePill className={PILL} />}
        <Place name="app.titlebar" />
      </div>
      {!mac && <WindowButtons state={state} act={act} />}
    </div>
  );
}

/** The window menu and the minimize, maximize and close buttons, which a Mac has from the system. */
function WindowButtons({
  state,
  act,
}: {
  state: WindowState;
  act: (action: WindowAction) => () => void;
}) {
  const { t } = useT('shell');
  const restores = state.maximized || state.fullScreen;
  return (
    <>
      <WindowMenu fullScreen={state.fullScreen} act={act} />
      <button
        type="button"
        aria-label={t('titlebar.minimize')}
        onClick={act('minimize')}
        className={BUTTON}
      >
        <Minus className="size-4" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        aria-label={
          state.fullScreen
            ? t('titlebar.leaveFullScreen')
            : state.maximized
              ? t('titlebar.restore')
              : t('titlebar.maximize')
        }
        onClick={act('toggle-maximize')}
        className={BUTTON}
      >
        {restores ? (
          <Copy className="size-3.5 -scale-x-100" strokeWidth={1.75} />
        ) : (
          <Square className="size-3.5" strokeWidth={1.75} />
        )}
      </button>
      <button
        type="button"
        aria-label={t('titlebar.close')}
        onClick={act('close')}
        className={cn(BUTTON, 'hover:bg-destructive hover:text-destructive-foreground')}
      >
        <X className="size-4" strokeWidth={1.75} />
      </button>
    </>
  );
}

/** The old menu bar's View items, with the keys that still do them (apps/desktop/src/shortcuts.ts). */
function WindowMenu({
  fullScreen,
  act,
}: {
  fullScreen: boolean;
  act: (action: WindowAction) => () => void;
}) {
  const { t } = useT('shell');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('titlebar.menu')} className={BUTTON}>
        <Ellipsis className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={act('reload')}>
          {t('titlebar.reload')} <DropdownMenuShortcut>Ctrl+R</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={act('zoom-in')}>
          {t('titlebar.zoomIn')} <DropdownMenuShortcut>Ctrl+=</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={act('zoom-out')}>
          {t('titlebar.zoomOut')} <DropdownMenuShortcut>Ctrl+-</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={act('zoom-reset')}>
          {t('titlebar.actualSize')} <DropdownMenuShortcut>Ctrl+0</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={act('toggle-full-screen')}>
          {fullScreen ? t('titlebar.leaveFullScreen') : t('titlebar.fullScreen')}
          <DropdownMenuShortcut>F11</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={act('toggle-developer-tools')}>
          {t('titlebar.devTools')} <DropdownMenuShortcut>Ctrl+Shift+I</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The window's maximized and full screen state, as main reports it. */
function useWindowState(desktop: DesktopBridge) {
  const [state, setState] = useState<WindowState>({ maximized: false, fullScreen: false });
  useEffect(() => {
    let live = true;
    const stop = desktop.onWindowState(setState);
    void desktop.windowState().then((now) => live && setState(now));
    return () => {
      live = false;
      stop();
    };
  }, [desktop]);
  return state;
}
