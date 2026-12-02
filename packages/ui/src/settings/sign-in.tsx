import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { desktopRoutes } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import QRCode from 'react-qr-code';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '../api';
import { authClient } from '../auth/client';
import { useReauth } from '../auth/reauth';
import { desktop } from '../desktop';
import { errorMessage, unwrap } from '../errors';
import { useNeedsConnection } from '../shell/availability';
import { Explanation, FormRow, SettingRow, useKeptInSettings } from './rows';
import { settingOf } from './sections';

const NewPassword = z
  .object({
    current: z.string().min(1, 'Enter your current password'),
    password: z.string().min(12, 'Use at least 12 characters').max(256),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'The passwords don’t match',
  });

export function ChangePassword() {
  return (
    <FormRow id="password" state="Changing it signs you out everywhere else">
      <PasswordForm />
    </FormRow>
  );
}

function PasswordForm() {
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: string } | null>(null);
  const form = useForm({
    resolver: zodResolver(NewPassword),
    defaultValues: { current: '', password: '', confirm: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ current, password }) => {
    setMessage(null);
    try {
      unwrap(
        await authClient.changePassword({
          currentPassword: current,
          newPassword: password,
          revokeOtherSessions: true,
        }),
      );
      form.reset();
      setMessage({ tone: 'notice', text: 'Password changed. Other devices are signed out.' });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <Explanation of="password" />
      <Field
        id="current"
        label="Current password"
        type="password"
        autoComplete="current-password"
        error={errors.current?.message}
        {...form.register('current')}
      />
      <Field
        id="new-password"
        label="New password"
        type="password"
        autoComplete="new-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      <Field
        id="confirm-password"
        label="Repeat new password"
        type="password"
        autoComplete="new-password"
        error={errors.confirm?.message}
        {...form.register('confirm')}
      />
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        Change password
      </Button>
    </form>
  );
}

type Setup = { uri: string; backupCodes: string[] };

export function TwoFactor() {
  const { data: session } = authClient.useSession();
  const enabled = session?.user.twoFactorEnabled === true;
  // Kept for as long as Settings is open, so a setup under way and new
  // backup codes show again if the flow is closed, or another section
  // opened, before they're finished or saved.
  const [setup, setSetup] = useKeptInSettings<Setup | null>('two-factor-setup', null);
  const [codes, setCodes] = useKeptInSettings<string[] | null>('two-factor-codes', null);
  return (
    <FormRow
      id="two-factor"
      state={enabled ? 'On: a code from an authenticator app at every sign-in' : 'Off'}
      label="Manage"
      close="Close"
    >
      <TwoFactorFlow setup={setup} setSetup={setSetup} codes={codes} setCodes={setCodes} />
    </FormRow>
  );
}

/** Set it up, new backup codes, or turn it off. */
function TwoFactorFlow({
  setup,
  setSetup,
  codes,
  setCodes,
}: {
  setup: Setup | null;
  setSetup: (setup: Setup | null) => void;
  codes: string[] | null;
  setCodes: (codes: string[] | null) => void;
}) {
  const { data: session, refetch } = authClient.useSession();
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const enabled = session?.user.twoFactorEnabled === true;
  // Each step replaces the button that led to it: the focus goes to the
  // step's first field, so it stays in the row and Escape still closes it.
  const step = useRef<HTMLDivElement>(null);
  useEffect(() => {
    step.current?.querySelector('input')?.focus();
  }, [setup, enabled]);

  const run = (action: () => Promise<void>) => async () => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };
  // Every two-factor change also asks for the password.
  const password = useForm({ defaultValues: { password: '' } });
  const passwordValue = () => password.getValues('password');

  const start = run(async () => {
    const result = await withReauth(async () =>
      unwrap(await authClient.twoFactor.enable({ password: passwordValue() })),
    );
    // Email codes aren't configured, so the server always answers with TOTP setup.
    if ('totpURI' in result) setSetup({ uri: result.totpURI, backupCodes: result.backupCodes });
  });
  const disable = run(async () => {
    await withReauth(async () =>
      unwrap(await authClient.twoFactor.disable({ password: passwordValue() })),
    );
    password.reset();
    await refetch();
  });
  const regenerate = run(async () => {
    const result = await withReauth(async () =>
      unwrap(await authClient.twoFactor.generateBackupCodes({ password: passwordValue() })),
    );
    setCodes(result.backupCodes);
  });

  if (setup)
    return (
      <div ref={step}>
        <ConfirmSetup
          setup={setup}
          onDone={async () => {
            setCodes(setup.backupCodes);
            setSetup(null);
            password.reset();
            await refetch();
          }}
        />
      </div>
    );

  return (
    // Not a form: each button sends the password (`data-sends` hides it again).
    <div ref={step} data-sends className="grid max-w-sm gap-4">
      <Explanation of="two-factor" />
      {codes && <BackupCodes codes={codes} />}
      <Field
        id="2fa-password"
        label="Password"
        type="password"
        autoComplete="current-password"
        {...password.register('password')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <>
            <Button variant="outline" onClick={regenerate}>
              New backup codes
            </Button>
            <Button variant="destructive" onClick={disable}>
              Turn off
            </Button>
          </>
        ) : (
          <Button onClick={start}>Set up two-factor</Button>
        )}
      </div>
    </div>
  );
}

function ConfirmSetup({ setup, onDone }: { setup: Setup; onDone: () => Promise<void> }) {
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(
      z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, 'Enter the 6-digit code'),
      }),
    ),
    defaultValues: { code: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const secret = new URL(setup.uri).searchParams.get('secret');

  const submit = form.handleSubmit(async ({ code }) => {
    setError(null);
    try {
      await withReauth(async () => unwrap(await authClient.twoFactor.verifyTotp({ code })));
      await onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <p className="text-sm">
        Scan this with your authenticator app, then enter the code it shows.
      </p>
      <div className="w-48 rounded-control bg-white p-3">
        <QRCode value={setup.uri} size={168} title="Authenticator setup code" />
      </div>
      {secret && (
        <p className="text-sm text-muted-foreground">
          Or enter this key: <code className="font-mono text-foreground">{secret}</code>
        </p>
      )}
      <Field
        id="totp-code"
        label="Code"
        inputMode="numeric"
        autoComplete="one-time-code"
        error={errors.code?.message}
        {...form.register('code')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        Turn on
      </Button>
    </form>
  );
}

function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <div className="grid gap-2 rounded-control bg-muted p-3">
      <p className="text-sm font-bold">Backup codes</p>
      <p className="text-sm text-muted-foreground">
        Each works once if you lose your phone. Store them somewhere safe; they won’t be shown
        again.
      </p>
      <ul aria-label="Backup codes" className="grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </div>
  );
}

const passkeysQuery = {
  queryKey: ['passkeys'],
  queryFn: async () => unwrap(await authClient.passkey.listUserPasskeys()),
};

const passkeyCount = (count: number) => (count === 1 ? '1 passkey' : `${count} passkeys`);

/**
 * Passkeys sign in without the password or a code. Added here in a browser;
 * the desktop app's pages aren't on the server's address, which a passkey
 * belongs to, so there it only lists and removes them.
 */
export function Passkeys() {
  const { data, error } = useQuery(passkeysQuery);
  return (
    <FormRow
      id="passkeys"
      state={
        error ? (
          <span className="text-destructive">{errorMessage(error)}</span>
        ) : !data ? null : data.length === 0 ? (
          'None'
        ) : (
          passkeyCount(data.length)
        )
      }
      label="Manage"
      close="Close"
    >
      <PasskeyList />
    </FormRow>
  );
}

function PasskeyList() {
  const queryClient = useQueryClient();
  const { data: passkeys } = useQuery(passkeysQuery);
  const refresh = () => queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
  // A removed passkey's button goes with it, so the focus moves to the
  // list first, staying in the row, where Escape still closes it.
  const list = useRef<HTMLDivElement>(null);
  const remove = useMutation({
    mutationFn: async (id: string) => unwrap(await authClient.passkey.deletePasskey({ id })),
    onSettled: refresh,
  });
  return (
    <div ref={list} tabIndex={-1} className="grid max-w-md gap-4 outline-none">
      <Explanation of="passkeys" />
      {passkeys && passkeys.length > 0 && (
        <ul aria-label="Passkeys" className="grid gap-2">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-bold">{passkey.name || 'Passkey'}</span>
                <span className="text-muted-foreground">Added {day(passkey.createdAt)}</span>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={remove.isPending}
                aria-label={`Remove ${passkey.name || 'passkey'}`}
                onClick={() => {
                  list.current?.focus();
                  remove.mutate(passkey.id);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {remove.error && <FormMessage>{errorMessage(remove.error)}</FormMessage>}
      {desktop ? (
        <p className="text-sm text-muted-foreground">
          To add a passkey, open WikiStow in your browser. It signs this app in too, from the
          browser.
        </p>
      ) : typeof window.PublicKeyCredential !== 'function' ? (
        // Browsers leave passkeys out on pages that aren't secure (http://
        // other than localhost), as well as where they have none.
        <p className="text-sm text-muted-foreground">
          This browser can’t add passkeys here. Passkeys need a browser that has them, and a server
          address that starts with https://.
        </p>
      ) : (
        <AddPasskey onAdded={refresh} />
      )}
    </div>
  );
}

function AddPasskey({ onAdded }: { onAdded: () => Promise<void> }) {
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ defaultValues: { name: '' } });
  const { isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name }) => {
    setError(null);
    try {
      // Named after it's made: a name sent with it would also become the
      // account name the browser shows when choosing a passkey, in place
      // of the email. Without one, the server names it after its maker.
      const added = await withReauth(async () => unwrap(await authClient.passkey.addPasskey()));
      if (name.trim()) {
        unwrap(await authClient.passkey.updatePasskey({ id: added.id, name: name.trim() }));
      }
      form.reset();
      await onAdded();
    } catch (caught) {
      setError(errorMessage(caught));
      await onAdded();
    }
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <Field
        id="passkey-name"
        label="Name (optional)"
        placeholder="Like “Work laptop”"
        maxLength={100}
        {...form.register('name')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        Add a passkey
      </Button>
    </form>
  );
}

const desktopSessionsQuery = {
  queryKey: ['desktop-sessions'],
  queryFn: () => api.call(desktopRoutes.listDesktopSessions),
};

const day = (at: string | Date) =>
  new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** How many desktop apps are signed in, with Review opening the list to sign each out. */
export function DesktopApps() {
  // Signing a desktop app out is the server's to do (ADR 0009, decision 8).
  const needs = useNeedsConnection();
  const { data, error } = useQuery(desktopSessionsQuery);
  const [reviewing, setReviewing] = useState(false);
  const sessions = data?.sessions;
  const count = sessions?.length ?? 0;
  return (
    <SettingRow
      id="desktop-apps"
      state={
        error ? (
          <span className="text-destructive">{errorMessage(error)}</span>
        ) : !sessions ? null : count === 0 ? (
          'None'
        ) : (
          `${count} signed in${sessions.some((session) => session.current) ? ', including this app' : ''}`
        )
      }
      action={
        count > 0 && (
          <Button size="sm" variant="outline" {...needs.click(() => setReviewing(true))}>
            Review
          </Button>
        )
      }
      dialog={
        <Dialog open={reviewing} onOpenChange={setReviewing}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Desktop apps</DialogTitle>
              <DialogDescription>{settingOf('desktop-apps').explanation}</DialogDescription>
            </DialogHeader>
            {sessions && <DesktopSessions sessions={sessions} />}
          </DialogContent>
        </Dialog>
      }
    />
  );
}

function DesktopSessions({ sessions }: { sessions: desktopRoutes.DesktopSession[] }) {
  const queryClient = useQueryClient();
  const signOut = useMutation({
    mutationFn: (sessionId: string) =>
      api.call(desktopRoutes.revokeDesktopSession, { params: { sessionId } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopSessionsQuery.queryKey }),
  });
  if (sessions.length === 0)
    return <p className="text-sm text-muted-foreground">No desktop app is signed in.</p>;
  return (
    <div className="grid gap-3">
      <ul className="grid gap-2" data-testid="desktop-sessions">
        {sessions.map((session) => (
          <li key={session.id} className="flex items-center justify-between gap-3 text-sm">
            <span>
              Signed in {day(session.createdAt)}
              {session.current && <strong> (this app)</strong>}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={signOut.isPending}
              onClick={() => signOut.mutate(session.id)}
            >
              Sign out
            </Button>
          </li>
        ))}
      </ul>
      {signOut.error && <FormMessage>{errorMessage(signOut.error)}</FormMessage>}
    </div>
  );
}
