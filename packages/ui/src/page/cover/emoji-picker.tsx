import type { SpaceId } from '@wikistow/client';
import { ImageUp, SmilePlus } from 'lucide-react';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { IconImage } from '@/components/icon-image';
import { Picture, symbolWords } from '@/components/symbol-icon';
import { Button, uploadButtonClass } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  type useReturnFocus,
} from '@/components/ui/popover';
import { ErrorLine, useAction } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { useT } from '../../i18n';
import { badgeClass } from './cover-band';
import { ICON_ACCEPT, iconImage, type IconFile } from './icon-image';
import { useSpaceImages, type SpaceImage } from './space-images';

const EmojiGrid = lazy(() => import('./emoji-grid'));
const IconGrid = lazy(() => import('./icon-grid'));

/** What the picker's Image tab shows and does. */
export type ImageChoice = {
  /** The image in use, as a `blob:` URL, or null for none. */
  current: string | null;
  /**
   * Keep a chosen image. `icon` makes it ready: it resizes an uploaded file
   * (`iconImage`), or gives the bytes of one already in the space. The tab
   * stays open until it resolves, and shows the message of a rejection.
   */
  onPick: (icon: () => Promise<IconFile>) => Promise<void>;
  /** Offers Remove image while there is one. */
  onRemove?: () => void;
  /** The upload button's label while `onPick` runs; Resizing… unless given. */
  working?: string;
  /** Why the image can't change now, such as offline: the tab shows it, and offers nothing. */
  waits?: string | null;
  /** The space whose folders' and pages' images the tab offers again (`useSpaceImages`). */
  spaceId: SpaceId;
};

/** What the picker's Icons tab shows and does: an icon of the icon set, by name. */
export type SymbolChoice = {
  /** The icon in use, or null for none. */
  current: string | null;
  onPick: (name: string) => void;
  /** Offers Remove icon while there is one. */
  onRemove: () => void;
};

/**
 * The emoji picker, which pages, folders and spaces share: a popover opened
 * by `children`, its trigger button, with tabs for an emoji, an icon of the
 * icon set and an image. It opens on the one in use. Picking closes it.
 */
export function EmojiPopover({
  current,
  open,
  onOpenChange,
  onPick,
  onRemove,
  symbol,
  image,
  returnFocus,
  children,
}: {
  current: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (emoji: string) => void;
  /** Offers Remove emoji while there is one. */
  onRemove?: () => void;
  symbol: SymbolChoice;
  image: ImageChoice;
  /** Where focus goes on closing, when opened from elsewhere; the trigger otherwise. */
  returnFocus?: ReturnType<typeof useReturnFocus>['content'] | undefined;
  children: ReactNode;
}) {
  const close = () => onOpenChange(false);
  const { t } = useT('page');
  const emoji = (
    <Suspense
      fallback={<p className="text-sm text-muted-foreground">{t('cover.emoji.loading')}</p>}
    >
      <EmojiGrid
        current={current}
        onPick={(emoji) => {
          onPick(emoji);
          close();
        }}
        onRemove={
          onRemove &&
          (() => {
            onRemove();
            close();
          })
        }
      />
    </Suspense>
  );
  const icons = (
    <Suspense
      fallback={<p className="text-sm text-muted-foreground">{t('cover.icons.loading')}</p>}
    >
      <IconGrid
        current={symbol.current}
        onPick={(name) => {
          symbol.onPick(name);
          close();
        }}
        onRemove={() => {
          symbol.onRemove();
          close();
        }}
      />
    </Suspense>
  );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-[316px]" {...returnFocus}>
        <Tabs
          initial={image.current ? 'image' : symbol.current ? 'icons' : 'emoji'}
          emoji={emoji}
          icons={icons}
          image={<ImageTab image={image} onDone={close} />}
        />
      </PopoverContent>
    </Popover>
  );
}

// Each named by the `page` catalog's `cover.tabs`.
const TABS = ['emoji', 'icons', 'image'] as const;
type Tab = (typeof TABS)[number];

// Mounted on each opening, so it opens on the kind in use.
function Tabs({ initial, ...content }: { initial: Tab } & Record<Tab, ReactNode>) {
  const [tab, setTab] = useState(initial);
  const { t } = useT('page');
  return (
    <div className="grid gap-3">
      <div
        role="group"
        aria-label={t('cover.tabs.label')}
        className="inline-flex justify-self-start rounded-control border border-input p-0.5"
      >
        {TABS.map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={kind === tab}
            onClick={() => setTab(kind)}
            className={cn(
              'rounded-row px-2.5 py-1 text-sm font-bold text-muted-foreground hover:tint hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:tint-strong',
              kind === tab && 'bg-muted text-foreground',
            )}
          >
            {t(`cover.tabs.${kind}`)}
          </button>
        ))}
      </div>
      {content[tab]}
    </div>
  );
}

function ImageTab({ image, onDone }: { image: ImageChoice; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const { t } = useT('page');

  const pick = (icon: () => Promise<IconFile>) =>
    run(async () => {
      await image.onPick(icon);
      onDone();
    });

  if (image.waits) {
    return (
      <div className="grid gap-3">
        {image.current && (
          <span className="grid size-16 shrink-0 overflow-hidden rounded-tile bg-muted">
            <IconImage src={image.current} fallback={null} />
          </span>
        )}
        <p className="text-sm text-muted-foreground">{image.waits}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {image.current && (
        <div className="flex items-center gap-3">
          <span className="grid size-16 shrink-0 overflow-hidden rounded-tile bg-muted">
            <IconImage src={image.current} fallback={null} />
          </span>
          {image.onRemove && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                image.onRemove?.();
                onDone();
              }}
            >
              {t('cover.image.remove')}
            </Button>
          )}
        </div>
      )}
      <SpaceImages
        spaceId={image.spaceId}
        current={image.current}
        disabled={busy}
        onPick={(chosen) => void pick(async () => chosen.icon)}
      />
      <label className={uploadButtonClass}>
        <ImageUp className="size-4" strokeWidth={1.75} />
        {busy ? (image.working ?? t('cover.image.resizing')) : t('cover.image.upload')}
        <input
          type="file"
          accept={ICON_ACCEPT}
          className="sr-only"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void pick(() => iconImage(file));
            event.target.value = '';
          }}
        />
      </label>
      <ErrorLine error={error} />
      <p className="text-xs text-muted-foreground">{t('cover.image.note')}</p>
    </div>
  );
}

/**
 * The images already in the space, to use again: picking one copies its
 * bytes, as if its file had been chosen again.
 */
function SpaceImages({
  spaceId,
  current,
  disabled,
  onPick,
}: {
  spaceId: SpaceId;
  current: string | null;
  disabled: boolean;
  onPick: (image: SpaceImage) => void;
}) {
  const images = useSpaceImages(spaceId, current);
  const { t } = useT('page');
  if (!images?.length) return null;
  return (
    <div role="group" aria-label={t('cover.image.inSpace')} className="grid gap-1.5">
      <span className="text-xs font-bold text-muted-foreground">{t('cover.image.inSpace')}</span>
      <div className="flex flex-wrap gap-1.5">
        {images.map((spaceImage) => (
          <button
            key={spaceImage.url}
            type="button"
            disabled={disabled}
            aria-label={
              spaceImage.name
                ? t('cover.image.useOf', { name: spaceImage.name })
                : t('cover.image.use')
            }
            onClick={() => onPick(spaceImage)}
            className="grid size-10 overflow-hidden rounded-[8px] bg-muted hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:opacity-80 disabled:opacity-50"
          >
            <IconImage src={spaceImage.url} fallback={null} />
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The draft view's badge, which opens the picker, or an Add emoji button in
 * its place when the page has no emoji, icon or image.
 */
export function EmojiPicker({
  emoji,
  hasImage,
  symbol,
  image,
  open,
  onOpenChange,
  onPick,
  returnFocus,
}: {
  emoji: string | null;
  /** Whether the page has an image, which `image.current` shows once it's decrypted. */
  hasImage: boolean;
  symbol: SymbolChoice;
  image: ImageChoice;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null removes the emoji. */
  onPick: (emoji: string | null) => void;
  /** Where focus goes on closing, when opened from elsewhere; the badge otherwise. */
  returnFocus?: ReturnType<typeof useReturnFocus>['content'];
}) {
  const { t } = useT('page');
  return (
    <EmojiPopover
      current={emoji}
      open={open}
      onOpenChange={onOpenChange}
      onPick={onPick}
      onRemove={() => onPick(null)}
      symbol={symbol}
      image={image}
      returnFocus={returnFocus}
    >
      {emoji || hasImage || symbol.current ? (
        <button
          type="button"
          aria-label={
            hasImage
              ? t('cover.change.image')
              : symbol.current
                ? t('cover.change.icon', { name: symbolWords(symbol.current) })
                : t('cover.change.emoji', { emoji })
          }
          className={cn(
            badgeClass,
            'cursor-pointer outline-2 outline-offset-[3px] outline-border outline-dashed hover:tint focus-visible:outline-ring active:tint-strong',
          )}
        >
          <Picture image={image.current} symbol={symbol.current} emoji={emoji} />
        </button>
      ) : (
        <button
          type="button"
          className="glass absolute bottom-3 left-11 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold hover:tint active:tint-strong max-[899px]:left-[18px]"
        >
          <SmilePlus className="size-4" strokeWidth={1.75} /> {t('cover.emoji.add')}
        </button>
      )}
    </EmojiPopover>
  );
}
