import { desktopRoutes } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import { use, useState } from 'react';
import { Trans } from 'react-i18next';
import { z } from 'zod';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { useAction } from '@/components/use-action';
import { api, meQuery } from '../../api';
import { useReauth } from '../../auth/reauth';
import { useT } from '../../i18n';
import { useNeedsConnection } from '../../shell/availability';
import { SignOutContext } from '../../shell/rail';

/**
 * Where the desktop app sends the system browser to sign in
 * (`desktopRoutes`). Approving hands a one-time code to the app through its
 * `wikistow://` link. The code is useless without the verifier the app kept,
 * so a link someone else sent can only sign in their own app, unless the
 * person is talked into passing the code back; the page says never to.
 * Approving needs a recent sign-in, so it asks for the password first.
 */
export const Route = createFileRoute('/_app/desktop-sign-in')({
  validateSearch: z.object({
    challenge: desktopRoutes.Challenge.optional().catch(undefined),
    // The beta app, beside the stable one, takes `wikistow-beta://` links.
    app: desktopRoutes.DesktopApp.optional().catch(undefined),
  }),
  component: DesktopSignIn,
});

/** Moves the keyboard and a screen reader to `element` as it shows. */
const focusShown = (element: HTMLElement | null) => element?.focus();

function DesktopSignIn() {
  const { t } = useT('routes');
  const { challenge, app = 'stable' } = Route.useSearch();
  const appName = app === 'beta' ? 'WikiStow Beta' : 'WikiStow';
  const { data: me } = useQuery(meQuery);
  const withReauth = useReauth();
  const [link, setLink] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const signOut = use(SignOutContext);
  const needs = useNeedsConnection();
  // Whether signing out for another account is asked about, or was and the person stayed.
  const [another, setAnother] = useState<'asking' | 'stayed' | null>(null);
  // Back here once someone else has signed in, for the same sign-in of the app.
  const here = useLocation({ select: (location) => location.href });

  if (!challenge) {
    return (
      <AuthCard title={t('desktopSignIn.title')}>
        <FormMessage>{t('desktopSignIn.incomplete')}</FormMessage>
      </AuthCard>
    );
  }

  const approve = (challenge: string) =>
    run(async () => {
      const { code } = await withReauth(() =>
        api.call(desktopRoutes.approveHandoff, { body: { challenge } }),
      );
      const next = `${desktopRoutes.DESKTOP_LINKS[app]}?code=${code}`;
      setLink(next);
      window.location.assign(next);
    });

  if (link) {
    return (
      <AuthCard
        title={t('desktopSignIn.backTitle')}
        description={t('desktopSignIn.backDescription', { app: appName })}
      >
        <div className="grid gap-2 text-sm">
          <a href={link} data-testid="desktop-link" className="text-primary underline">
            {t('desktopSignIn.open', { app: appName })}
          </a>
          <p className="text-muted-foreground">{t('desktopSignIn.neverShare')}</p>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('desktopSignIn.askTitle')} description={t('desktopSignIn.askDescription')}>
      <div className="grid gap-4">
        {me && (
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey="desktopSignIn.signsInAs"
              values={{ email: me.account.email }}
              components={{ strong: <strong /> }}
            />
          </p>
        )}
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="button" disabled={busy} onClick={() => void approve(challenge)}>
          {busy ? t('desktopSignIn.signingIn') : t('desktopSignIn.approve')}
        </Button>
        {/* The app may be adding a second account on this server, and the
            browser signs in one at a time: asked first, as signing out here
            also deletes what this browser keeps for them. */}
        {another === 'asking' ? (
          <div className="grid gap-3 text-sm" role="group" aria-labelledby="another-account">
            {/* Taken to as it shows: the button pressed is gone. */}
            <p id="another-account" tabIndex={-1} ref={focusShown} className="outline-none">
              <Trans
                t={t}
                i18nKey="desktopSignIn.anotherAsk"
                values={{ email: me?.account.email ?? '' }}
                components={{ strong: <strong /> }}
              />
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                {...needs.click(() => void run(() => signOut(here)))}
              >
                {t('desktopSignIn.anotherGo')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setAnother('stayed')}
              >
                {t('desktopSignIn.anotherStay')}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            {...(another === 'stayed' && { ref: focusShown })}
            {...needs.click(() => setAnother('asking'))}
          >
            {t('desktopSignIn.another')}
          </Button>
        )}
      </div>
    </AuthCard>
  );
}
