import { createFileRoute } from '@tanstack/react-router';
import { FavoritesPage } from '../../../shell/listed-pages';

export const Route = createFileRoute('/_app/_vault/favorites')({ component: FavoritesPage });
