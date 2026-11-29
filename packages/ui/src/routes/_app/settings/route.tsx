import {
  createFileRoute,
  Link,
  Outlet,
  useChildMatches,
  useLocation,
} from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { OneOpen } from '../../../settings/rows';
import { sectionAt } from '../../../settings/sections';
import { SettingsNav } from '../../../settings/settings-nav';
import { usePhoneLayout } from '../../../shell/phone-layout';
import { useSettingsPreviewEnds } from '../../../theme/theme-picker';

export const Route = createFileRoute('/_app/settings')({ component: Settings });

/**
 * Settings, in two panes: the sidebar's list of sections in a card, and
 * beside it the one section shown, each at an address of its own
 * (`/settings/<section>`). A section's forms open under their rows on
 * demand, one at a time.
 *
 * On a phone the list is the first screen (`/settings`). Choosing a
 * section shows it alone, with a link back to the list.
 */
function Settings() {
  const phone = usePhoneLayout();
  useSettingsPreviewEnds();
  // What the pane shows goes by the route shown, not the address: the
  // address moves on first, while the next page loads, and until then the
  // section before is still on the screen.
  const pathname = useChildMatches({
    select: (matches) => matches.at(-1)?.pathname ?? '/settings',
  });
  const tab = useChildMatches({
    select: (matches) => (matches.at(-1)?.search as { tab?: string } | undefined)?.tab,
  });
  const section = sectionAt(pathname, tab);
  const alone = phone && section !== null;
  // The sidebar's mark goes by the address, as each link's own does, so one
  // entry is marked at a time: the one chosen, as soon as it is. An address
  // outside Settings is one being left for, and marks nothing new.
  const address = useLocation({ select: (location) => location.pathname });
  const addressTab = useLocation({
    select: (location) => (location.search as { tab?: string }).tab,
  });
  const leaving = !/^\/settings(\/|$)/.test(address);
  const chosen = leaving ? section : sectionAt(address, addressTab);
  // `/settings` itself is the list on a phone, and Account beside it on a computer.
  const current = chosen ?? (phone ? null : 'account');

  const nav = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const last = useRef({ pathname, section });
  useEffect(() => {
    const from = last.current;
    last.current = { pathname, section };
    if (from.pathname === pathname) return;
    // Each section starts at its top.
    if (pane.current) pane.current.scrollTop = 0;
    if (!phone) return;
    // On a phone each screen replaces the other, and the link that was
    // pressed goes with it: the focus moves to what replaced it.
    if (section !== null) pane.current?.focus();
    else if (from.section !== null)
      nav.current?.querySelector<HTMLElement>(`[data-section="${from.section}"]`)?.focus();
  }, [pathname, section, phone]);

  return (
    <div
      data-region="settings"
      className="grid h-full content-start gap-3.5 min-[900px]:grid-cols-[15.25rem_minmax(0,1fr)] min-[900px]:content-stretch"
    >
      {!alone && <SettingsNav ref={nav} current={current} />}
      {(alone || !phone) && (
        <div
          ref={pane}
          tabIndex={-1}
          className="min-w-0 outline-none min-[900px]:overflow-y-auto min-[900px]:px-5 min-[900px]:pt-2.5"
        >
          {alone && (
            <Link
              to="/settings"
              // The list is another screen: by its start alone, every section's address is "it".
              activeOptions={{ exact: true }}
              className="mb-1.5 inline-flex min-h-9 items-center gap-1 rounded-row pr-2.5 pl-1 text-sm font-bold text-subtle-foreground hover:tint active:tint-strong"
            >
              <ChevronLeft className="size-4" strokeWidth={1.75} />
              Settings
            </Link>
          )}
          <OneOpen>
            <Outlet />
          </OneOpen>
        </div>
      )}
    </div>
  );
}
