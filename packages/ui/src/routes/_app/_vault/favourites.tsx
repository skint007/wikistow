import { createFileRoute } from '@tanstack/react-router';
import { FavouritesPage } from '../../../shell/listed-pages';

export const Route = createFileRoute('/_app/_vault/favourites')({ component: FavouritesPage });
