import type { AiFailure } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { connection } from '../data/connection';
import { useT } from '../i18n';
import { aiStatusQuery } from './session';

/**
 * Whether the AI provider at `host`, as a chat shows it, may be sent to
 * (#1415), given why the chat's last reply failed.
 *
 * - `held`: not now. The last read of the server's AI status failed, so what
 *   is shown may be old, or the server refused a message as its provider
 *   `changed` and the status is being read again, which this does.
 * - `changed`: the chat shows another provider than the one refused. Its
 *   disclosure is said again before more is sent.
 */
export function useProviderShown(failure: AiFailure | null, host: string) {
  const queryClient = useQueryClient();
  const { isError } = useQuery(aiStatusQuery);
  const refused = failure?.code === 'changed' ? failure : null;
  // The refusal the status was read again for.
  const [readFor, setReadFor] = useState<AiFailure | null>(null);
  useEffect(() => {
    if (!refused) return;
    let gone = false;
    // The refusal itself says the server is back, if this app counted itself offline.
    void connection
      .check()
      .then(() => queryClient.invalidateQueries({ queryKey: aiStatusQuery.queryKey }))
      .then(() => {
        if (!gone) setReadFor(refused);
      });
    return () => {
      gone = true;
    };
  }, [refused, queryClient]);
  return {
    held: isError || (refused !== null && readFor !== refused),
    changed: refused !== null && refused.host !== host,
  };
}

/**
 * The new provider's disclosure (`changed`), in the conversation: brought
 * into view from its start, which names the provider, however little of the
 * conversation a tall message box leaves.
 */
export function ShownAgain({ children }: { children: ReactNode }) {
  const start = useRef<HTMLDivElement>(null);
  useEffect(() => {
    start.current?.scrollIntoView({ block: 'start' });
  }, []);
  return <div ref={start}>{children}</div>;
}

/** Says that the server's AI status couldn't be read, with a button to try again, or nothing. */
export function StatusFailed() {
  const { t } = useT('settings');
  const { t: shell } = useT('shell');
  const { isError, isFetching, refetch } = useQuery(aiStatusQuery);
  if (!isError) return null;
  return (
    <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
      <span className="flex-1">{t('chat.statusFailed')}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        // Unavailable rather than disabled, so it keeps focus meanwhile.
        aria-disabled={isFetching}
        className="aria-disabled:cursor-wait aria-disabled:opacity-50"
        onClick={() => {
          if (!isFetching) void connection.check().then(() => refetch());
        }}
      >
        {shell('loadFailed.tryAgain')}
      </Button>
    </div>
  );
}
