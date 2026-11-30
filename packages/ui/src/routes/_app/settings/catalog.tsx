import { createFileRoute } from '@tanstack/react-router';
import { CatalogSection } from '../../../plugins/catalog-section';

export const Route = createFileRoute('/_app/settings/catalog')({ component: CatalogSection });
