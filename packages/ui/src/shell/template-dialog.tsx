import {
  fillTemplate,
  pageOperations,
  spaceOperations,
  templateFields,
  templatesIn,
  type FolderId,
  type PageId,
  type RevisionId,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { submitData } from '@/components/form/submit';
import { failedToLoad, LoadFailed } from '@/components/load-failed';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { meQuery } from '../api';
import { contentChanged } from '../data/content-changed';
import { pageQuery } from '../data/queries';
import { useRevisionQuery } from '../data/trust-now';
import { errorMessage } from '../errors';
import { ErrorLine, useAction } from '@/components/use-action';
import { useClient } from '../vault/store';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;
type TreePage = Tree['pages'][number];

/**
 * A template with a version to copy, its draft or for a reader its
 * publication, as the tree last listed it.
 */
type Template = { page: TreePage; path: string[]; head: RevisionId };

/**
 * New page from template: pick one of the space's templates, the pages in
 * a folder named Templates, fill in the fields its `{{variables}}` ask for,
 * and the page is made in `parentId`, open while `parentId` isn't undefined.
 */
export function TemplateDialog({
  spaceId,
  tree,
  parentId,
  onClose,
  onCreated,
}: {
  spaceId: SpaceId;
  tree: Tree;
  parentId: FolderId | null | undefined;
  onClose: () => void;
  onCreated: (pageId: PageId) => void;
}) {
  const { t } = useT('shell');
  const templates = useMemo(() => {
    const folders = tree.folders.map(({ id, parentId, metadata }) => ({
      id,
      parentId,
      name: metadata?.opened.kind === 'current' ? metadata.opened.metadata.name : null,
    }));
    return templatesIn(folders, tree.pages).flatMap(({ page, path }) => {
      // A copy unpublished here has neither, and nothing to copy from.
      const head = page.draftHead ?? page.publishedHead;
      return head ? [{ page, path, head }] : [];
    });
  }, [tree]);
  return (
    <Dialog open={parentId !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{t('template.title')}</DialogTitle>
          <DialogDescription>{t('template.description')}</DialogDescription>
        </DialogHeader>
        {parentId !== undefined &&
          (templates.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans t={t} i18nKey="template.none" components={{ 1: <Field /> }} />
            </p>
          ) : (
            <ChooseTemplate
              spaceId={spaceId}
              parentId={parentId}
              templates={templates}
              onCreated={onCreated}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

/** How a template asks for a value, for a `<Trans>` tag, which draws it without children. */
const Field = () => <code>{'{{Name}}'}</code>;

// A template as listed: the folders it's in, then its title.
const label = ({ page, path }: Template) =>
  [...path, page.title?.trim() || shellText('sidebar.untitled')].map(plainText).join(' › ');

function ChooseTemplate({
  spaceId,
  parentId,
  templates,
  onCreated,
}: {
  spaceId: SpaceId;
  parentId: FolderId | null;
  templates: Template[];
  onCreated: (pageId: PageId) => void;
}) {
  const { t } = useT('shell');
  const id = useId();
  // Here, so the list stays put while a page is made, and its error stays in view.
  const action = useAction(errorMessage);
  const [pickedId, setPickedId] = useState(templates[0]?.page.id);
  const [filter, setFilter] = useState('');
  const matching = (text: string) =>
    templates.filter((each) => label(each).toLowerCase().includes(text.trim().toLowerCase()));
  const shown = matching(filter);
  // None while the filter shows nothing; the pick comes back as it shows it again.
  const picked = shown.find((each) => each.page.id === pickedId);
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-find`}>{t('template.label')}</Label>
        <Input
          disabled={action.busy}
          id={`${id}-find`}
          placeholder={t('template.find')}
          autoFocus
          value={filter}
          onChange={(event) => {
            const text = event.target.value;
            setFilter(text);
            // Filtering out the one picked picks the first shown, which then stays picked.
            const found = matching(text);
            const first = found[0];
            if (first && !found.some((each) => each.page.id === pickedId))
              setPickedId(first.page.id);
          }}
        />
        {/* In the dialog's flow, not floating over it, so its scrolling can't cut it off. */}
        <div
          role="radiogroup"
          aria-label={t('template.list')}
          className="grid max-h-48 gap-0.5 overflow-y-auto rounded-control border border-input p-1"
        >
          {shown.length === 0 && (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{t('template.noMatch')}</p>
          )}
          {shown.map((each) => (
            <label
              key={each.page.id}
              className={cn(
                'flex cursor-pointer items-center rounded-row px-2 py-1.5 text-sm hover:tint has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                each === picked && 'bg-primary-soft text-primary-ink',
              )}
            >
              <input
                disabled={action.busy}
                type="radio"
                name={`${id}-template`}
                className="sr-only"
                checked={each === picked}
                onChange={() => {
                  setPickedId(each.page.id);
                  action.setError(null);
                }}
              />
              <span className="min-w-0 truncate">{label(each)}</span>
            </label>
          ))}
        </div>
      </div>
      {picked && (
        <FillTemplate
          key={picked.page.id}
          spaceId={spaceId}
          parentId={parentId}
          template={picked}
          action={action}
          onCreated={onCreated}
        />
      )}
    </div>
  );
}

/** The picked template's fields and the title, filled in as they're typed. */
function FillTemplate({
  spaceId,
  parentId,
  template: { page, head },
  action: { busy, error, run },
  onCreated,
}: {
  spaceId: SpaceId;
  parentId: FolderId | null;
  template: Template;
  action: ReturnType<typeof useAction>;
  onCreated: (pageId: PageId) => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const id = useId();
  const { data: me } = useQuery(meQuery);
  // The tree's heads can be from before the template's last save: ask for them now.
  const info = useQuery(pageQuery(ctx, page.id));
  const heads = info.isFetchedAfterMount ? info.data?.heads : undefined;
  const latest = heads ? (heads.draftHead ?? heads.publishedHead) : undefined;
  const audience = heads?.draftHead ? 'draft' : 'published';
  const version = useQuery({
    ...useRevisionQuery(ctx, { spaceId, pageId: page.id }, audience, latest ?? head),
    enabled: Boolean(latest),
  });
  const [typed, setTyped] = useState<Record<string, string>>({});
  // Until the person types a title, it follows the template's, filled in.
  const [title, setTitle] = useState<string | null>(null);
  // One time for the title and the page, when the template was picked.
  const [now] = useState(() => new Date());
  const opened = version.data?.opened;
  const payload = opened?.kind === 'current' ? opened.payload : null;
  const fields = useMemo(
    () => (payload ? templateFields(payload.title, payload.markdown) : []),
    [payload],
  );

  if (heads && !latest) {
    return <p className="text-sm text-muted-foreground">{t('template.empty')}</p>;
  }
  if (!version.data) {
    return failedToLoad(info) || failedToLoad(version) ? (
      <LoadFailed message={t('template.loadFailed')} queries={[info, version]} />
    ) : (
      <p className="text-sm text-muted-foreground">{t('template.loading')}</p>
    );
  }
  if (!payload) {
    return <p className="text-sm text-muted-foreground">{t('template.newer')}</p>;
  }
  const asked = Object.fromEntries(fields.map((f) => [f.key, typed[f.key] ?? f.initial]));
  const values = { me: me?.account.name ?? '', asked };
  // Only a title with variables is suggested: two pages of one title make its wikilinks ambiguous.
  const filledTitle = fillTemplate(payload.title, { ...values, title: '', now }).trim();
  const shownTitle = title ?? (filledTitle === payload.title.trim() ? '' : filledTitle);

  const template = version.data;
  async function submit() {
    const name = shownTitle.trim();
    if (!name || !payload) return;
    const filled = { ...values, title: name, now };
    await run(async () => {
      let pageId: PageId;
      try {
        pageId = await pageOperations.createFromTemplate(ctx, {
          spaceId,
          parentId,
          template,
          title: name,
          markdown: fillTemplate(payload.markdown, filled),
        });
      } finally {
        // A page whose attachments failed is made all the same, and listed.
        await contentChanged(queryClient, ctx, { spaceId });
      }
      onCreated(pageId);
    });
  }

  return (
    <form onSubmit={submitData(submit)} className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-title`}>{t('template.titleLabel')}</Label>
        <Input
          id={`${id}-title`}
          required
          maxLength={200}
          value={shownTitle}
          placeholder={plainText(payload.title)}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      {fields.map((field, index) => (
        <div key={field.key} className="grid gap-1.5">
          <Label htmlFor={`${id}-${index}`}>{plainText(field.label)}</Label>
          <Input
            id={`${id}-${index}`}
            value={asked[field.key] ?? ''}
            onChange={(event) =>
              setTyped((current) => ({ ...current, [field.key]: event.target.value }))
            }
          />
        </div>
      ))}
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {t('template.create')}
        </Button>
      </DialogFooter>
    </form>
  );
}
