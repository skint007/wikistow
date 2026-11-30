import {
  createFileRoute,
  Link,
  Outlet,
  useChildMatches,
  useLocation,
  useRouter,
} from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { OneOpen } from '../../../settings/rows';
import {
  isSectionList,
  sectionAt,
  sectionOf,
  type OldPluginsSearch,
} from '../../../settings/sections';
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
  // Its search is the old Plugins page's, which says which entry it stands for.
  const shown = useChildMatches({
    select: (matches) => {
      const { tab, section } = (matches.at(-1)?.search ?? {}) as OldPluginsSearch;
      return `${tab ?? ''} ${section ?? ''}`;
    },
  });
  const section = sectionAt(pathname, searchOf(shown));
  // `/settings` itself is the list: a phone's first screen. A computer goes
  // on from it to Account (`index.tsx`).
  const list = isSectionList(pathname);
  const alone = phone && !list;
  // A page under a section, such as one plugin's under Installed, has its
  // own link back to that section, which is the way back to the list too.
  const under = section !== null && pathname.startsWith(`${sectionOf(section).to}/`);
  // The sidebar's mark goes by the address, as each link's own does, so one
  // entry is marked at a time: the one chosen, as soon as it is. An address
  // outside Settings is one being left for, and marks nothing new.
  const address = useLocation({ select: (location) => location.pathname });
  const asked = useLocation({
    select: ({ search }) => {
      const { tab, section } = search as OldPluginsSearch;
      return `${tab ?? ''} ${section ?? ''}`;
    },
  });
  const leaving = !/^\/settings(\/|$)/.test(address);
  const chosen = leaving ? section : sectionAt(address, searchOf(asked));
  // On a computer the list's own address is on its way to Account.
  const beside = !phone && (leaving ? list : isSectionList(address));
  const current = chosen ?? (beside ? 'account' : null);

  const nav = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const last = useRef({ pathname, section, phone });
  useEffect(() => {
    const from = last.current;
    last.current = { pathname, section, phone };
    // A window narrowed to a phone's with the focus in the list, which goes: the section takes it.
    if (phone && !from.phone && !list && document.activeElement === document.body)
      pane.current?.focus({ preventScroll: true });
    if (from.pathname === pathname || !phone) return;
    // On a phone each screen replaces the other, and the link that was
    // pressed goes with it: the focus moves to what replaced it, unless a
    // form or a row the link opened there already took it.
    if (!list) {
      if (!pane.current?.contains(document.activeElement))
        pane.current?.focus({ preventScroll: true });
    } else if (from.section !== null)
      nav.current?.querySelector<HTMLElement>(`[data-section="${from.section}"]`)?.focus();
  }, [pathname, section, list, phone]);

  // Each section starts at its top: the router scrolls the pane there
  // (`scrollToTopSelectors`) and the phone's window, or for a link with a
  // hash leaves them where they were. Either way, what has the focus by then
  // stays in view: what such a link opened, or on a phone the list's link
  // the focus went back to.
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe('onRendered', () => {
        const focused = document.activeElement;
        if (focused === pane.current) return;
        if (pane.current?.contains(focused) || nav.current?.contains(focused))
          focused?.scrollIntoView({ block: 'nearest' });
      }),
    [router],
  );

  return (
    // Around both panes: what rows keep must outlive the phone's list screen too.
    <OneOpen>
      <div
        data-region="settings"
        className="grid h-full content-start gap-3.5 min-[900px]:grid-cols-[15.25rem_minmax(0,1fr)] min-[900px]:content-stretch"
      >
        {!alone && <SettingsNav ref={nav} current={current} />}
        {(alone || !phone) && (
          <div
            ref={pane}
            data-settings-pane
            tabIndex={-1}
            className="min-w-0 outline-none min-[900px]:overflow-y-auto min-[900px]:px-5 min-[900px]:pt-2.5"
          >
            {alone && !under && (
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
            <Outlet />
          </div>
        )}
      </div>
    </OneOpen>
  );
}

/** A search read as "tab section", so a selector's answer stays the same value. */
const searchOf = (read: string) => {
  const [tab, section] = read.split(' ');
  return { tab, section };
};
