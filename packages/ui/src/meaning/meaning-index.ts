import type { MeaningStatus } from '@wikistow/client/meaning-search';
import { formatLocale, i18n } from '../i18n';

// Search by meaning's background queue (ADR 0016, decision 4), the client
// library's (`MeaningIndexer`), shared with the phone, with how far it has
// got in the language shown.
export {
  BUSY_WAIT_MS,
  DRAFT_PAUSE_MS,
  MeaningIndexer,
  REST_AT_LEAST_MS,
  REST_AT_MOST_MS,
  REST_SHARE,
  type IndexedPage,
  type MeaningFile,
  type MeaningHit,
  type MeaningStatus,
  type MeaningWork,
} from '@wikistow/client/meaning-search';

/**
 * "By meaning: 340 of 1,200 pages so far" while pages are left to embed,
 * else null, in the language shown.
 */
export function meaningProgress(status: MeaningStatus | null): string | null {
  if (!status || status.pages >= status.total) return null;
  return i18n.t('meaning.progress', {
    ns: 'settings',
    count: status.total,
    done: status.pages.toLocaleString(formatLocale()),
    total: status.total.toLocaleString(formatLocale()),
  });
}
