// The parts of the draft view around its editor: the title field above it,
// and the Attachments panel below. The web's draft view (`draft-editor.tsx`)
// and the phone's editor page (`apps/mobile-editor`) both draw them; each
// saves what they change its own way.
import { Name, plainText } from '@/components/name';
import { uploadButtonClass } from '@/components/ui/button';
import { notCredential } from '@/components/ui/input';
import { ErrorLine } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { bytes } from '../lib/format';
import { usePickFiles } from './pick-files';
import { useT } from '../i18n';
import type { AttachmentRef } from '@wikistow/client';
import { Paperclip, Trash2 } from 'lucide-react';

/** The draft's title, as the web's draft view has it: saved as typed. */
export function TitleField({
  title,
  onChange,
}: {
  title: string;
  onChange: (title: string) => void;
}) {
  const { t } = useT('editor');
  return (
    <>
      <label className="sr-only" htmlFor="page-title">
        {t('draft.title')}
      </label>
      <input
        id="page-title"
        value={title}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t('draft.untitled')}
        {...notCredential}
        className="w-full bg-transparent text-[32px] leading-tight font-extrabold outline-none placeholder:text-muted-foreground"
      />
    </>
  );
}

/**
 * The page's files, as the web's draft view lists them: Attach adds more,
 * their links at the end of the page, and Remove takes one out of the list.
 */
export function AttachmentsPanel({
  listed,
  adding,
  error = null,
  onAttach,
  onRemove,
}: {
  /** The files listed: all the page's but those its cover shows. */
  listed: readonly AttachmentRef[];
  /** Files are being added now. */
  adding: boolean;
  /** Why the last files weren't added, if they weren't. */
  error?: string | null;
  onAttach: (files: File[]) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useT('editor');
  const pickFiles = usePickFiles(onAttach);
  return (
    <section aria-label={t('draft.attachments')} className="grid gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-bold">{t('draft.attachments')}</h2>
        <label className={cn(uploadButtonClass, 'ml-auto')}>
          <Paperclip className="size-4" strokeWidth={1.75} />
          {adding ? t('draft.encrypting') : t('draft.attach')}
          <input
            type="file"
            multiple
            className="sr-only"
            disabled={adding}
            onClick={pickFiles}
            onChange={(event) => {
              onAttach(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
        </label>
      </div>
      <ErrorLine error={error} />
      {listed.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('draft.noAttachments')}</p>
      ) : (
        <ul className="grid gap-1">
          {listed.map((attachment) => (
            <li
              key={attachment.id}
              className="flex items-center gap-2 rounded-row bg-muted px-3 py-1.5 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">
                <Name>{attachment.name}</Name>
              </span>
              <span className="text-xs text-muted-foreground">{bytes(attachment.size)}</span>
              <button
                type="button"
                aria-label={t('draft.remove', { name: plainText(attachment.name) })}
                onClick={() => onRemove(attachment.id)}
                className="rounded-row p-1 text-muted-foreground hover:tint active:tint-strong"
              >
                <Trash2 className="size-4" strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
