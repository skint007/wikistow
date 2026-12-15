import type { PropertyData } from '@wikistow/client';
import { i18n } from '../i18n';

// The page a reference to another page's value names (`` `=[[Page]].key` ``):
// worked out in the client library (`otherPages`), which the phone reads too.
export { otherPages, type OtherPage, type OtherPages } from '@wikistow/client';

/** The hint a value shown in a page gives: which property it is, and of which other page. */
export const referenceHint = (property: PropertyData, page?: { title: string }) =>
  page
    ? `${property.key} · ${page.title}`
    : i18n.t('links.propertyHint', { ns: 'page', key: property.key });
