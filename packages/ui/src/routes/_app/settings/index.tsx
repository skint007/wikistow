import { createFileRoute, Navigate, redirect, useLocation } from '@tanstack/react-router';
import { isSectionList, sectionForHash } from '../../../settings/sections';
import { PHONE_LAYOUT, usePhoneLayout } from '../../../shell/phone-layout';

export const Route = createFileRoute('/_app/settings/')({
  beforeLoad: ({ location }) => {
    // Links from before Settings had sections: `/settings#appearance` named a
    // group, and `/settings#password` a row, whose form the hash still opens.
    const old = sectionForHash(location.hash);
    if (old) throw redirect({ ...old, replace: true });
    // With no section, a computer shows Account, at Account's own address.
    if (!window.matchMedia(PHONE_LAYOUT).matches)
      throw redirect({ to: '/settings/account', replace: true });
  },
  component: List,
});

/**
 * `/settings` itself: on a phone the list of sections is the screen
 * (`route.tsx` draws it), with nothing beside it. A window widened from
 * there goes on to Account, as a computer's does from the start, unless
 * the person is already on their way to a section they chose.
 */
function List() {
  const phone = usePhoneLayout();
  const here = useLocation({ select: (location) => isSectionList(location.pathname) });
  return phone || !here ? null : <Navigate to="/settings/account" replace />;
}
