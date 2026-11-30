import { createFileRoute } from '@tanstack/react-router';
import { InstalledSection } from '../../../plugins/installed-list';

export const Route = createFileRoute('/_app/settings/installed')({ component: InstalledSection });
