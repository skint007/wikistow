import {
  otherPages as otherPagesOf,
  type OtherPages,
  type PropertyData,
  type searchOperations,
} from '@wikistow/client';
import type { LinkScope } from './property-value';
import { i18n } from '../i18n';

// The page a reference to another page's value names (`` `=[[Page]].key` ``):
// worked out in the client library (`otherPages`), which the phone reads too.
export type { OtherPage, OtherPages } from '@wikistow/client';

/**
 * Other pages as `scope`'s viewer sees them, from `index`, their search
 * index (`otherPages` in the client library). A reference to this page
 * itself takes `own` if given, its properties in the version shown.
 */
export const otherPages = (
  index: searchOperations.PageIndex | undefined,
  scope: LinkScope,
  own?: readonly PropertyData[] | null,
): OtherPages => otherPagesOf(index, scope, own);

/** The hint a value shown in a page gives: which property it is, and of which other page. */
export const referenceHint = (property: PropertyData, page?: { title: string }) =>
  page
    ? `${property.key} · ${page.title}`
    : i18n.t('links.propertyHint', { ns: 'page', key: property.key });
