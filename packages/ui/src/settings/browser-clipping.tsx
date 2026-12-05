import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ClipBrowser, ClippingState, DesktopBridge } from '@wikistow/contracts';
import { Trans } from 'react-i18next';
import { FormMessage } from '@/components/layout/auth-card';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '../errors';
import { textLocale, useT } from '../i18n';
import { useVault } from '../vault/store';
import type { TFunction } from 'i18next';
import { SettingRow } from './rows';

const BROWSER_NAMES: Record<ClipBrowser, string> = {
  chrome: 'Chrome',
  chromium: 'Chromium',
  edge: 'Edge',
  brave: 'Brave',
  firefox: 'Firefox',
};

const clippingKey = ['desktop-clipping'];

function clippingState(t: TFunction<'settings'>, state: ClippingState | undefined) {
  if (!state) return null;
  if (!state.on) return t('clipping.off');
  switch (state.problem) {
    case 'translocated':
      return t('clipping.translocated');
    case 'development':
      return t('clipping.development');
    case 'unavailable':
      return t('clipping.unavailable');
  }
  if (state.browsers.length === 0) return t('clipping.noBrowser');
  const browsers = new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(
    state.browsers.map((browser) => BROWSER_NAMES[browser]),
  );
  return t('clipping.browsers', { browsers });
}

/**
 * **Browser clipping** in the desktop app (ADR 0017, decision 2): whether
 * the WikiStow extension can reach the app on this computer. Off, the app
 * closes its socket and deletes the browsers' host manifests. Under it,
 * this session's last ten clips, each a link to its draft (decision 3).
 */
export function BrowserClipping({ desktop }: { desktop: DesktopBridge }) {
  const { t } = useT('settings');
  const queryClient = useQueryClient();
  // The clips' titles and paths are the vault's: shown only while it's
  // open, and asked for again as it opens or locks.
  const unlocked = useVault().status === 'unlocked';
  const key = [...clippingKey, unlocked];
  // Read again on each visit, as clips land meanwhile.
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => desktop.clipping(),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const change = useMutation({
    mutationFn: (on: boolean) => desktop.setClipping(on),
    onSuccess: (state) => queryClient.setQueryData(key, state),
  });
  return (
    <SettingRow
      id="browser-clipping"
      state={clippingState(t, data)}
      action={
        <Switch
          aria-label={t('rows.browser-clipping.name')}
          checked={data?.on ?? false}
          disabled={!data || change.isPending}
          onCheckedChange={(on) => change.mutate(on)}
        />
      }
    >
      {change.error && <FormMessage>{errorMessage(change.error)}</FormMessage>}
      {unlocked && data && data.recent.length > 0 && (
        <div className="grid gap-1">
          <h4 className="text-[13px] font-bold text-muted-foreground">{t('clipping.recent')}</h4>
          <ul aria-label={t('clipping.recent')} className="grid gap-0.5 text-sm">
            {data.recent.map((clip) => (
              <li key={`${clip.spaceId}/${clip.pageId}`} className="truncate">
                {/* The title and path are elements, never values: Trans reads tags in its values. */}
                <Trans
                  t={t}
                  i18nKey="clipping.clip"
                  components={{
                    title: (
                      <Link
                        to="/s/$spaceId/p/$pageId"
                        params={{ spaceId: clip.spaceId, pageId: clip.pageId }}
                        className="quiet-link"
                      >
                        {clip.title}
                      </Link>
                    ),
                    where: <span className="text-muted-foreground" />,
                    path: <>{clip.path}</>,
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </SettingRow>
  );
}
