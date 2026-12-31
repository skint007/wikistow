import { useQuery } from '@tanstack/react-query';
import { useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useState } from 'react';
import { AuthCard } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { OtherAccounts } from '../account/accounts-here';
import { serverTrouble } from '../api';
import { desktop, desktopServerQuery } from '../desktop';
import { errorMessage } from '../errors';
import { useSignOut } from './rail';
import { connection } from '../data/connection';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

/** The server this app talks to, as shown: the desktop app's choice, or this page's own. */
function useServerName(): string {
  const { data } = useQuery(desktopServerQuery);
  return desktop ? (data ?? shellText('sessionError.theServer')) : window.location.origin;
}

/**
 * What `/_app` shows when it, or a page under it, couldn't load: most often
 * because the session check (`meQuery`) got no answer, or not WikiStow's
 * (#257). Try again runs the checks again. When the server is the trouble,
 * the desktop app can also sign out on this computer, to sign in to another.
 */
export function SessionError({ error }: ErrorComponentProps) {
  const { t } = useT('shell');
  const router = useRouter();
  const server = useServerName();
  const trouble = serverTrouble(error);
  const { signOutHere } = useSignOut();
  const [trying, setTrying] = useState(false);
  return (
    <AuthCard
      title={trouble ? t(`sessionError.title.${trouble}`) : t('sessionError.title.other')}
      description={
        trouble ? t(`sessionError.description.${trouble}`, { server }) : errorMessage(error)
      }
    >
      <div className="grid gap-4">
        <Button
          type="button"
          disabled={trying}
          onClick={() => {
            setTrying(true);
            // Runs the routes' checks again, and clears this screen when they pass:
            // offline, once the server answers again (ADR 0009, decision 4).
            void connection
              .check()
              .then(() => router.invalidate())
              .finally(() => setTrying(false));
          }}
        >
          {t('sessionError.tryAgain')}
        </Button>
        {/* Only for the server's trouble: anything else isn't a reason to leave it. */}
        {trouble && signOutHere && <SignOutHere signOutHere={signOutHere} />}
      </div>
      <OtherAccounts />
    </AuthCard>
  );
}

/**
 * The desktop app's way out when its server is gone: **Sign out on this
 * computer** (`useSignOut`), and what it leaves behind. A browser has none:
 * only the server can end its session cookie.
 */
export function SignOutHere({ signOutHere }: { signOutHere: () => Promise<void> }) {
  const { t, i18n } = useT('shell');
  const [leaving, setLeaving] = useState(false);
  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={leaving}
        onClick={() => {
          setLeaving(true);
          void signOutHere().finally(() => setLeaving(false));
        }}
      >
        {t('sessionError.signOutHere')}
      </Button>
      <p className="text-xs text-muted-foreground">
        {t('sessionError.signOutHereNote', {
          // As Settings names them, in the language it shows.
          section: i18n.t('sections.sign-in.title', { ns: 'settings' }),
          row: i18n.t('rows.desktop-apps.name', { ns: 'settings' }),
        })}
      </p>
    </div>
  );
}
