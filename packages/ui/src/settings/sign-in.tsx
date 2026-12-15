import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { desktopRoutes } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import QRCode from 'react-qr-code';
import { Trans } from 'react-i18next';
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
import { formatLocale, useT } from '../i18n';
import { useNeedsConnection } from '../shell/availability';
import { Explanation, FormRow, SettingRow, useKeptInSettings } from './rows';
import { useSettingsText, type SettingsKey } from './text';
import { day } from '../lib/format';

const NewPassword = z
  .object({
    current: z.string().min(1, 'signIn.password.currentEmpty' satisfies SettingsKey),
    password: z
      .string()
      .min(12, 'signIn.password.short' satisfies SettingsKey)
      .max(256, 'signIn.password.long' satisfies SettingsKey),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'signIn.password.mismatch' satisfies SettingsKey,
  });

/**
 * A form error's text: the messages these forms' checks give are keys of
 * the catalog, and any other (as zod's own) shows as it is.
 */
function useFieldError() {
  const { t, i18n } = useT('settings');
  return (message: string | undefined) =>
    message && i18n.exists(message, { ns: 'settings' }) ? t(message as SettingsKey) : message;
}

export function ChangePassword() {
  const { t } = useT('settings');
  return (
    <FormRow id="password" state={t('signIn.password.state')}>
      <PasswordForm />
    </FormRow>
  );
}

function PasswordForm() {
  const { t } = useT('settings');
  const fieldError = useFieldError();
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
        // Signing the other devices out gives this one a new session too,
        // in the session turn as Better Auth's client sends it.
        await authClient.changePassword({
          currentPassword: current,
          newPassword: password,
          revokeOtherSessions: true,
        }),
      );
      form.reset();
      setMessage({ tone: 'notice', text: t('signIn.password.changed') });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <Explanation of="password" />
      <Field
        id="current"
        label={t('signIn.password.current')}
        type="password"
        autoComplete="current-password"
        error={fieldError(errors.current?.message)}
        {...form.register('current')}
      />
      <Field
        id="new-password"
        label={t('signIn.password.new')}
        type="password"
        autoComplete="new-password"
        error={fieldError(errors.password?.message)}
        {...form.register('password')}
      />
      <Field
        id="confirm-password"
        label={t('signIn.password.repeat')}
        type="password"
        autoComplete="new-password"
        error={fieldError(errors.confirm?.message)}
        {...form.register('confirm')}
      />
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        {t('signIn.password.submit')}
      </Button>
    </form>
  );
}

type Setup = { uri: string; backupCodes: string[] };

export function TwoFactor() {
  const { t } = useT('settings');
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
      state={enabled ? t('signIn.twoFactor.on') : t('signIn.twoFactor.off')}
      label={t('row.manage')}
      close={t('row.close')}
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
  const { t } = useT('settings');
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
      // Turning it off gives this device a new session.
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
        label={t('signIn.twoFactor.password')}
        type="password"
        autoComplete="current-password"
        {...password.register('password')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <>
            <Button variant="outline" onClick={regenerate}>
              {t('signIn.twoFactor.newCodes')}
            </Button>
            <Button variant="destructive" onClick={disable}>
              {t('signIn.twoFactor.turnOff')}
            </Button>
          </>
        ) : (
          <Button onClick={start}>{t('signIn.twoFactor.setUp')}</Button>
        )}
      </div>
    </div>
  );
}

function ConfirmSetup({ setup, onDone }: { setup: Setup; onDone: () => Promise<void> }) {
  const { t } = useT('settings');
  const fieldError = useFieldError();
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(
      z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, 'signIn.twoFactor.codeShape' satisfies SettingsKey),
      }),
    ),
    defaultValues: { code: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const secret = new URL(setup.uri).searchParams.get('secret');

  const submit = form.handleSubmit(async ({ code }) => {
    setError(null);
    try {
      // The first good code turns it on, which gives this device a new session.
      await withReauth(async () => unwrap(await authClient.twoFactor.verifyTotp({ code })));
      await onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <p className="text-sm">{t('signIn.twoFactor.scan')}</p>
      <div className="w-48 rounded-control bg-white p-3">
        <QRCode value={setup.uri} size={168} title={t('signIn.twoFactor.qr')} />
      </div>
      {secret && (
        <p className="text-sm text-muted-foreground">
          <Trans
            t={t}
            i18nKey="signIn.twoFactor.key"
            components={{ key: <code className="font-mono text-foreground">{secret}</code> }}
          />
        </p>
      )}
      <Field
        id="totp-code"
        label={t('signIn.twoFactor.code')}
        inputMode="numeric"
        autoComplete="one-time-code"
        error={fieldError(errors.code?.message)}
        {...form.register('code')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        {t('signIn.twoFactor.turnOn')}
      </Button>
    </form>
  );
}

function BackupCodes({ codes }: { codes: string[] }) {
  const { t } = useT('settings');
  return (
    <div className="grid gap-2 rounded-control bg-muted p-3">
      <p className="text-sm font-bold">{t('signIn.twoFactor.codes')}</p>
      <p className="text-sm text-muted-foreground">{t('signIn.twoFactor.codesNote')}</p>
      <ul
        aria-label={t('signIn.twoFactor.codes')}
        className="grid grid-cols-2 gap-1 font-mono text-sm"
      >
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

/**
 * Passkeys sign in without the password or a code. Added here in a browser;
 * the desktop app's pages aren't on the server's address, which a passkey
 * belongs to, so there it only lists and removes them.
 */
export function Passkeys() {
  const { t } = useT('settings');
  const { data, error } = useQuery(passkeysQuery);
  return (
    <FormRow
      id="passkeys"
      state={
        error ? (
          <span className="text-destructive">{errorMessage(error)}</span>
        ) : !data ? null : data.length === 0 ? (
          t('signIn.passkeys.none')
        ) : (
          t('signIn.passkeys.count', { count: data.length })
        )
      }
      label={t('row.manage')}
      close={t('row.close')}
    >
      <PasskeyList />
    </FormRow>
  );
}

function PasskeyList() {
  const { t } = useT('settings');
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
        <ul aria-label={t('rows.passkeys.name')} className="grid gap-2">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-bold">
                  {passkey.name || t('signIn.passkeys.unnamed')}
                </span>
                <span className="text-muted-foreground">
                  {t('signIn.passkeys.added', { day: day(passkey.createdAt) })}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={remove.isPending}
                aria-label={
                  passkey.name
                    ? t('signIn.passkeys.removeName', { name: passkey.name })
                    : t('signIn.passkeys.removeUnnamed')
                }
                onClick={() => {
                  list.current?.focus();
                  remove.mutate(passkey.id);
                }}
              >
                {t('signIn.passkeys.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {remove.error && <FormMessage>{errorMessage(remove.error)}</FormMessage>}
      {desktop ? (
        <p className="text-sm text-muted-foreground">{t('signIn.passkeys.desktop')}</p>
      ) : typeof window.PublicKeyCredential !== 'function' ? (
        // Browsers leave passkeys out on pages that aren't secure (http://
        // other than localhost), as well as where they have none.
        <p className="text-sm text-muted-foreground">{t('signIn.passkeys.unsupported')}</p>
      ) : (
        <AddPasskey onAdded={refresh} />
      )}
    </div>
  );
}

function AddPasskey({ onAdded }: { onAdded: () => Promise<void> }) {
  const { t } = useT('settings');
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ defaultValues: { name: '' } });
  const { isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name }) => {
    setError(null);
    try {
      // The name goes as the challenge's context, which the server saves
      // with the passkey: as `name` it would also become the account name
      // the browser shows when choosing a passkey, in place of the email.
      // Without one, the server names it after its maker.
      const context = name.trim() || null;
      await withReauth(async () => unwrap(await authClient.passkey.addPasskey({ context })));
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
        label={t('signIn.passkeys.name')}
        placeholder={t('signIn.passkeys.namePlaceholder')}
        maxLength={100}
        {...form.register('name')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        {t('signIn.passkeys.add')}
      </Button>
    </form>
  );
}

const desktopSessionsQuery = {
  queryKey: ['desktop-sessions'],
  queryFn: () => api.call(desktopRoutes.listDesktopSessions),
};

/** How many desktop and phone apps are signed in, with Review opening the list to sign each out. */
export function DesktopApps() {
  const { t } = useT('settings');
  const settingText = useSettingsText().setting;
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
          t('signIn.desktop.none')
        ) : sessions.some((session) => session.current) ? (
          t('signIn.desktop.countHere', { count, number: count.toLocaleString(formatLocale()) })
        ) : (
          t('signIn.desktop.count', { count, number: count.toLocaleString(formatLocale()) })
        )
      }
      action={
        count > 0 && (
          <Button size="sm" variant="outline" {...needs.click(() => setReviewing(true))}>
            {t('signIn.desktop.review')}
          </Button>
        )
      }
      dialog={
        <Dialog open={reviewing} onOpenChange={setReviewing}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{settingText('desktop-apps').name}</DialogTitle>
              <DialogDescription>{settingText('desktop-apps').explanation}</DialogDescription>
            </DialogHeader>
            {sessions && <DesktopSessions sessions={sessions} />}
          </DialogContent>
        </Dialog>
      }
    />
  );
}

function DesktopSessions({ sessions }: { sessions: desktopRoutes.DesktopSession[] }) {
  const { t } = useT('settings');
  const queryClient = useQueryClient();
  const signOut = useMutation({
    mutationFn: (sessionId: string) =>
      api.call(desktopRoutes.revokeDesktopSession, { params: { sessionId } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopSessionsQuery.queryKey }),
  });
  if (sessions.length === 0)
    return <p className="text-sm text-muted-foreground">{t('signIn.desktop.empty')}</p>;
  return (
    <div className="grid gap-3">
      <ul className="grid gap-2" data-testid="desktop-sessions">
        {sessions.map((session) => (
          <li key={session.id} className="flex items-center justify-between gap-3 text-sm">
            <span>
              {/* A computer's or a phone's, as the app said when it signed in;
                  a server older than phones says nothing, and means a computer. */}
              {session.current ? (
                <Trans
                  t={t}
                  i18nKey={
                    session.device === 'phone'
                      ? 'signIn.desktop.phoneHere'
                      : 'signIn.desktop.computerHere'
                  }
                  values={{ day: day(session.createdAt) }}
                  components={{ here: <strong /> }}
                />
              ) : (
                t(session.device === 'phone' ? 'signIn.desktop.phone' : 'signIn.desktop.computer', {
                  day: day(session.createdAt),
                })
              )}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={signOut.isPending}
              onClick={() => signOut.mutate(session.id)}
            >
              {t('signIn.desktop.signOut')}
            </Button>
          </li>
        ))}
      </ul>
      {signOut.error && <FormMessage>{errorMessage(signOut.error)}</FormMessage>}
    </div>
  );
}
