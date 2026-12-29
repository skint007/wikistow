import { createFileRoute } from '@tanstack/react-router';
import { RecentPage } from '../../../shell/listed-pages';

export const Route = createFileRoute('/_app/_vault/recent')({ component: RecentPage });
