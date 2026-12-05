import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import { Code, Workflow } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ComponentProps } from 'react';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/button';
import { useT } from '../i18n';
import { PLAIN } from '../vault/store';
import { CopyCode } from './copy-code';
import { DiagramError, diagramLook, diagramUrl, drawDiagram, type DiagramLook } from './diagrams';

// The colours of the theme shown, read again whenever the theme changes:
// another palette, or a plugin theme's stylesheet added, loaded or removed.
const watchTheme = (change: () => void) => {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  observer.observe(document.head, { childList: true });
  document.addEventListener('load', change, true);
  return () => {
    observer.disconnect();
    document.removeEventListener('load', change, true);
  };
};
const useLook = () => useSyncExternalStore(watchTheme, diagramLook);

/**
 * A diagram as drawn for this theme, kept as the page's body is, and
 * dropped with the decrypted queries when the vault locks. One that changes
 * where it's shown, as in the editor, shows as it was until drawn again.
 */
const diagramQuery = (source: string, look: DiagramLook) =>
  queryOptions({
    queryKey: [PLAIN, 'diagram', look, source],
    queryFn: () => drawDiagram(source, look),
    staleTime: 'static',
    networkMode: 'always',
    retry: false,
    placeholderData: keepPreviousData,
  });

/**
 * Why a diagram didn't draw, as a reader is told: Mermaid's first line,
 * and for a syntax error its last, which says what it expected.
 */
function failure(t: TFunction<'page'>, error: Error) {
  const lines = error instanceof DiagramError ? error.message.trim().split('\n') : [];
  const last = lines.length > 1 ? lines.at(-1) : undefined;
  const reason = [lines[0], last?.startsWith('Expecting') && last].filter(Boolean).join(' ');
  return reason ? t('diagram.failedWhy', { reason }) : t('diagram.failed');
}

/**
 * The diagram `svg` as an image, which runs nothing in it. Not draggable:
 * dropped in the visual editor, it would become an image of its `blob:`
 * address, gone once the page is reloaded.
 */
function DiagramImage({ svg }: { svg: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = diagramUrl(svg);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [svg]);
  const { t } = useT('page');
  return url && <img src={url} alt={t('diagram.alt')} draggable={false} className="max-w-full" />;
}

/**
 * A `mermaid` code block in the reader (ADR 0010): its diagram, under a
 * label with buttons to see its source instead and to copy it. One that
 * doesn't draw shows its source and why.
 */
export function DiagramBlock({ source, pre }: { source: string; pre: ComponentProps<'pre'> }) {
  const [written, setWritten] = useState(false);
  const drawn = useQuery(diagramQuery(source, useLook()));
  const { t } = useT('page');
  const error = drawn.error && failure(t, drawn.error);
  return (
    <div className="code-block">
      <div className="code-language flex items-center gap-2 pt-1 pr-1">
        <span className="min-w-0 flex-1">mermaid</span>
        {!error && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={written ? t('diagram.showDiagram') : t('diagram.showSource')}
            data-hint={written ? t('diagram.showDiagram') : t('diagram.showSource')}
            onClick={() => setWritten(!written)}
          >
            {written ? <Workflow strokeWidth={1.75} /> : <Code strokeWidth={1.75} />}
          </Button>
        )}
        <CopyCode text={source} />
      </div>
      {written || error ? (
        <pre {...pre} />
      ) : (
        <div className="overflow-x-auto px-4 pt-1 pb-4">
          {drawn.data ? (
            <DiagramImage svg={drawn.data} />
          ) : (
            <p className="text-sm text-muted-foreground">{t('diagram.drawing')}</p>
          )}
        </div>
      )}
      {error && (
        <p role="note" className="px-4 pb-3 text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}

/** `value`, once it has stayed the same for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * A `mermaid` code block's diagram in the visual editor, under its code,
 * drawn again once typing in it pauses. While it doesn't draw, it says why.
 */
export function DiagramPreview({ source }: { source: string }) {
  const settled = useSettled(source, 400);
  const drawn = useQuery(diagramQuery(settled, useLook()));
  const { t } = useT('page');
  if (drawn.error) {
    return (
      <p role="note" className="px-4 pb-3 text-xs text-muted-foreground">
        {failure(t, drawn.error)}
      </p>
    );
  }
  return (
    <div className="overflow-x-auto px-4 pb-4">
      {drawn.data ? (
        <DiagramImage svg={drawn.data} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('diagram.drawing')}</p>
      )}
    </div>
  );
}
