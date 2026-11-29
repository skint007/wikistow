import { createFileRoute } from '@tanstack/react-router';
import { SettingsSectionView } from '../../../settings/section-view';

export const Route = createFileRoute('/_app/settings/sign-in')({
  component: () => <SettingsSectionView id="sign-in" />,
});
