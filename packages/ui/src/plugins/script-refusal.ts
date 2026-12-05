import type { TFunction } from 'i18next';
import { i18n } from '../i18n';

// Apart from the worker host, which reaches the app's pages, so a unit test can read it.

/**
 * Why the app refused a message from a script: its first problem, such as
 * a block's field ID the app doesn't take. A field of a kind, or with a
 * key, this app doesn't know is most likely from a newer SDK, so that says
 * to update, naming the field; so does a kind of message it doesn't know.
 */
export function refusal(
  data: unknown,
  issues: readonly { code: string; path: readonly PropertyKey[]; message: string }[],
  t: TFunction<'plugins', 'refusal'> = i18n.getFixedT(null, 'plugins', 'refusal'),
): string {
  const [issue] = issues;
  if (!issue) return t('message');
  const [top, part, field] = issue.path;
  if (issue.code === 'invalid_union' && issue.path.length === 1 && top === 'type') {
    const type = (data as { type?: unknown }).type;
    return typeof type === 'string' ? t('kindNamed', { type: type.slice(0, 40) }) : t('kind');
  }
  const unknown = (at: number) =>
    (issue.code === 'invalid_union' && issue.path[at] === 'type' && issue.path.length === at + 1) ||
    (issue.code === 'unrecognized_keys' && issue.path.length >= at);
  if (top === 'block' && part === 'fields' && typeof field === 'string' && unknown(3)) {
    const block = (data as { block?: { type?: unknown } }).block?.type;
    return typeof block === 'string'
      ? t('blockFieldNamed', { block, field })
      : t('blockField', { field });
  }
  if (top === 'inline' && part === 'field' && unknown(2)) {
    const span = (data as { inline?: { type?: unknown } }).inline?.type;
    return typeof span === 'string' ? t('inlineFieldNamed', { span }) : t('inlineField');
  }
  return t('messageWhy', { why: [...issue.path, issue.message].join(': ') });
}
