import { fullPath, shownName, type Mention } from '@wikistow/client/assistant';
import { Link } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import { Name, plainText } from '@/components/name';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { FolderTile, folderLook } from '../shell/folder-look';
import { PageRowIcon } from '../shell/sidebar';

// A page or folder referred to with `@` in the page chat (#1982): the same
// badge in the message box and in the message sent.

/**
 * Over whatever it is on, as a message's `primary`: the soft tint is see-through
 * in the dark themes, so it lies on the card's own color.
 */
const BADGE =
  'inline-flex max-w-full items-center gap-1 rounded-row bg-card bg-linear-to-r from-primary-soft to-primary-soft px-1.5 align-bottom font-bold whitespace-nowrap text-primary-ink ring-1 ring-primary-ink/25 ring-inset';

/** Where a page or folder is, for the person: the space, its folders and its own name. */
export function useFullPath() {
  const { t } = useT('settings');
  return (mention: Mention) => fullPath(mention, t('chat.untitled')).map(plainText).join(' / ');
}

/** Its own icon, as its row in the sidebar has it, or a page's outline for a page without one. */
export function MentionIcon({ mention }: { mention: Mention }) {
  if (mention.kind === 'folder') {
    const opened = mention.look?.opened;
    const { emoji, tint } =
      opened?.kind === 'current' ? folderLook(opened.metadata) : { emoji: '📁', tint: 'blue' };
    return (
      <FolderTile
        metadata={mention.look}
        emoji={emoji}
        tint={tint}
        className="size-4 rounded-[5px] text-[9px]"
      />
    );
  }
  const { emoji, icon, symbol } = mention.look;
  if (!emoji && !icon && !symbol) {
    return <FileText aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />;
  }
  return (
    <span aria-hidden className="inline-flex shrink-0 [&_img]:size-4 [&_svg]:size-3.5">
      <PageRowIcon
        page={{ spaceId: mention.spaceId, pageId: mention.id }}
        emoji={emoji}
        icon={icon}
        symbol={symbol}
      />
    </span>
  );
}

function Contents({ mention }: { mention: Mention }) {
  const { t } = useT('settings');
  return (
    <>
      <MentionIcon mention={mention} />
      <span className="min-w-0 truncate">
        <Name>{shownName(mention, t('chat.untitled'))}</Name>
      </span>
    </>
  );
}

/** The badge in the message box. Read out as one thing, with where it is. */
export function MentionBadge({ mention }: { mention: Mention }) {
  const path = useFullPath()(mention);
  return (
    <span role="img" aria-label={path} data-hint={path} data-hint-side="top" className={BADGE}>
      <Contents mention={mention} />
    </span>
  );
}

/** The badge in a message sent: it opens the page, or the folder's own view. */
export function MentionLink({ mention }: { mention: Mention }) {
  const path = useFullPath()(mention);
  const shown = {
    'aria-description': path,
    'data-hint': path,
    'data-hint-side': 'top',
    className: cn(BADGE, 'outline-offset-2 outline-ring hover:underline focus-visible:outline-2'),
  };
  const { spaceId } = mention;
  return mention.kind === 'page' ? (
    <Link to="/s/$spaceId/p/$pageId" params={{ spaceId, pageId: mention.id }} {...shown}>
      <Contents mention={mention} />
    </Link>
  ) : (
    <Link to="/s/$spaceId/f/$folderId" params={{ spaceId, folderId: mention.id }} {...shown}>
      <Contents mention={mention} />
    </Link>
  );
}
