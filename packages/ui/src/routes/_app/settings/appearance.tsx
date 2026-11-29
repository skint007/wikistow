import { createFileRoute } from '@tanstack/react-router';
import { SettingsSectionView } from '../../../settings/section-view';

export const Route = createFileRoute('/_app/settings/appearance')({
  component: () => <SettingsSectionView id="appearance" />,
});
