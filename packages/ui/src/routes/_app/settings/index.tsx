import { createFileRoute, redirect } from '@tanstack/react-router';
import { SettingsSectionView } from '../../../settings/section-view';
import { sectionForHash } from '../../../settings/sections';
import { usePhoneLayout } from '../../../shell/phone-layout';

export const Route = createFileRoute('/_app/settings/')({
  // Links from before Settings had sections: `/settings#appearance` named a
  // group, and `/settings#password` a row, whose form the hash still opens.
  beforeLoad: ({ location }) => {
    const old = sectionForHash(location.hash);
    if (old) throw redirect({ ...old, replace: true });
  },
  component: Start,
});

/**
 * `/settings` with no section: Account on a computer. On a phone the list
 * of sections is the screen, and there is nothing beside it.
 */
function Start() {
  return usePhoneLayout() ? null : <SettingsSectionView id="account" />;
}
