import {
  HeadingNames,
  otherPages,
  PageId,
  parsePageQuery,
  propertyLabel,
  runPageQuery,
  searchOperations,
  SpaceId,
  type OtherPages,
} from '@wikistow/client';
import { PropertyValueView, type LinkScope } from '@/page/property-value';
import { useT } from '@/i18n';
import { rowTable } from '@/page/moved-links';
import { useMemo } from 'react';
import type { IndexOpening } from './bridge';

/**
 * The pages of the space the app sent (`IndexOpening`), as a search index
 * the client library reads (`PageIndex`): what query tables list and
 * references to other pages show, and the headings `[[Page#` offers. Only
 * what those read is in it, no text.
 */
export function indexOf(spaceId: string, opening: IndexOpening): searchOperations.PageIndex {
  const index = new searchOperations.PageIndex();
  for (const page of opening.pages) {
    const { title, properties, links, updated, headingNames, ...doc } = page;
    index.addText(
      {
        ...doc,
        spaceId: SpaceId.parse(spaceId),
        pageId: PageId.parse(doc.pageId),
      } as searchOperations.SearchPage,
      {
        title,
        text: '',
        // Not read here: null until the app sends them.
        headingNames: new HeadingNames(headingNames),
        properties,
        links,
        updated,
      },
    );
  }
  return index;
}

/** The pages references name (`` `=[[Page]].key` ``), from the index the app sent; none until it has. */
export const editorOtherPages = (
  index: searchOperations.PageIndex | null,
  scope: Parameters<typeof otherPages>[1],
): OtherPages | null => (index ? otherPages(index, scope) : null);

/**
 * A query block's result under its code in the visual editor, as the web's
 * `QueryTable` shows it, run over the index the app sent (`IndexOpening`):
 * only pages this person can open, in the versions search shows them. A
 * page's title is text here: the editor opens nothing.
 */
export function EditorQueryTable({
  source,
  index,
  failed,
  folders,
  scope,
}: {
  source: string;
  index: searchOperations.PageIndex | null;
  /** The index couldn't be built. */
  failed: boolean;
  folders: IndexOpening['folders'];
  scope: Omit<LinkScope, 'selfId' | 'links'>;
}) {
  const { t } = useT('page');
  const read = useMemo(() => parsePageQuery(source), [source]);
  const result = useMemo(() => {
    if (!read.ok || !index || !folders) return null;
    return runPageQuery(read.query, {
      pages: index.list({ spaceId: SpaceId.parse(scope.spaceId) }),
      folders,
    });
  }, [read, index, folders, scope.spaceId]);
  const note = (said: string) => (
    <p role="note" className="query-table-error text-xs text-muted-foreground">
      {said}
    </p>
  );
  if (!read.ok) return note(read.error);
  if (result && !result.ok) return note(result.error);
  if (!result) {
    return (
      <p role="status" className="query-table-status text-xs text-muted-foreground">
        {failed && !index
          ? t('query.noIndex')
          : index && !folders
            ? t('query.noFolders')
            : t('query.building')}
      </p>
    );
  }
  const { columns, rows, total } = result;
  return (
    <figure className="query-table">
      <div className="overflow-x-auto rounded-control">
        <table>
          <thead>
            <tr>
              <th>{t('query.page')}</th>
              {columns.map((column, i) => (
                <th key={i}>{propertyLabel(column)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ page, values }) => (
              <tr key={page.pageId}>
                <td>
                  <span className="font-semibold text-primary-ink">
                    {page.title || t('untitled')}
                  </span>
                </td>
                {values.map((value, i) => (
                  <td key={i}>
                    {value && (
                      <PropertyValueView
                        property={value}
                        scope={{ ...scope, selfId: page.pageId, links: rowTable(page.links) }}
                        queryDates
                      />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="mt-1 text-xs text-muted-foreground">
        {total === 0
          ? t('query.none')
          : rows.length < total
            ? rows.length === 1
              ? t('query.firstOnly', { count: total })
              : t('query.first', { shown: rows.length, count: total })
            : t('query.total', { count: total })}
      </figcaption>
    </figure>
  );
}
