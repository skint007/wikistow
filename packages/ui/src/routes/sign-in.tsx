import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Field } from '@/components/form/field';
import { Button } from '@/components/ui/button';
import { safeRedirect } from '@/lib/redirect';
import { installationQuery, signedInHere } from '../api';
import { authClient } from '../auth/client';
import { changesNotSent } from '../data/kept-store';
import { desktop, desktopServerQuery } from '../desktop';
import { errorMessage, unwrap } from '../errors';
import { useT } from '../i18n';

// The router parses query values as JSON (`?verified=1` arrives as a number),
// and a malformed link should never break the page. Email confirmation comes
// back here with `verified`, plus Better Auth's `error` when the link failed.
const Search = z.object({
  verified: z.coerce.boolean().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  redirect: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/sign-in')({
  validateSearch: Search,
  // A new server with no accounts asks for its administrator first, and `/`
  // comes here when signed out. The desktop app's servers are set up in a browser.
  beforeLoad: async ({ context, search }) => {
    if (desktop) return;
    const installation = await context.queryClient
      .ensureQueryData(installationQuery)
      .catch(() => null);
    if (installation?.setup)
      throw redirect({ to: '/setup', search: { redirect: search.redirect } });
  },
  component: SignIn,
});

const credentials = (t: TFunction<'routes'>) =>
  z.object({
    email: z.string().trim().email(t('form.emailInvalid')),
    password: z.string().min(1, t('form.passwordMissing')),
  });

function SignIn() {
  const { t } = useT('routes');
  const { verified, error, redirect } = Route.useSearch();
  const [step, setStep] = useState<'password' | 'code'>('password');
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  async function done() {
    await signedInHere(queryClient);
    await navigate({ to: safeRedirect(redirect) });
  }

  // Signing in with an unconfirmed address sends a fresh link.
  const confirmation = !verified ? undefined : error ? (
    <FormMessage>{t('signIn.linkExpired')}</FormMessage>
  ) : (
    t('signIn.confirmed')
  );

  if (desktop) return <DesktopSignIn onDone={done} />;
  return (
    <AuthCard
      title={step === 'password' ? t('form.signIn') : t('signIn.codeTitle')}
      description={step === 'code' ? t('signIn.codeDescription') : confirmation}
    >
      <div className="grid gap-4">
        <ChangesNotSent />
        {step === 'password' ? (
          <>
            <PasswordStep onCode={() => setStep('code')} onDone={done} />
            <PasskeySignIn onDone={done} />
          </>
        ) : (
          <CodeStep onDone={done} onRestart={() => setStep('password')} />
        )}
      </div>
    </AuthCard>
  );
}

/**
 * Before a sign-in as someone else deletes them (ADR 0009, decision 10):
 * the changes made offline this device holds that haven't been sent, by
 * whose they are, or that it may hold some, where that couldn't be read (#1599).
 * Not in the desktop app, where each account keeps its own (#1883).
 */
function ChangesNotSent() {
  const { t } = useT('routes');
  const { data: waiting } = useQuery({ queryKey: ['changes-not-sent'], queryFn: changesNotSent });
  if (!waiting) return null;
  const { count, name } = waiting;
  return (
    <FormMessage tone="notice">
      {count === null || name === null
        ? t('signIn.changesUnknown')
        : t('signIn.changesNotSent', { count, name })}
    </FormMessage>
  );
}

function PasswordStep({ onCode, onDone }: { onCode: () => void; onDone: () => Promise<void> }) {
  const { t } = useT('routes');
  const [error, setError] = useState<string | null>(null);
  const { data: installation } = useQuery(installationQuery);
  const form = useForm({
    resolver: zodResolver(credentials(t)),
    defaultValues: { email: '', password: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const result = unwrap(await authClient.signIn.email(values));
      if ('twoFactorRedirect' in result && result.twoFactorRedirect) onCode();
      else await onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <Field
        id="email"
        label={t('form.email')}
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...form.register('email')}
      />
      <Field
        id="password"
        label={t('form.password')}
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting}>
        {t('form.signIn')}
      </Button>
      <div className="flex justify-between text-sm">
        <Link to="/forgot-password" className="font-bold text-primary">
          {t('signIn.forgot')}
        </Link>
        {installation?.publicRegistration && (
          <Link to="/register" className="quiet-link">
            {t('signIn.register')}
          </Link>
        )}
      </div>
    </form>
  );
}

/**
 * A passkey signs in on its own: it counts as both factors, so there's no
 * code step after it. Browsers without WebAuthn don't show it.
 */
function PasskeySignIn({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useT('routes');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (typeof window.PublicKeyCredential !== 'function') return null;

  async function signIn() {
    setError(null);
    setBusy(true);
    try {
      unwrap(await authClient.signIn.passkey());
      await onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        {t('signIn.or')}
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="button" variant="outline" disabled={busy} onClick={() => void signIn()}>
        {t('signIn.passkey')}
      </Button>
    </div>
  );
}

function CodeStep({ onDone, onRestart }: { onDone: () => Promise<void>; onRestart: () => void }) {
  const { t } = useT('routes');
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(z.object({ code: z.string().trim().min(1, t('signIn.codeMissing')) })),
    defaultValues: { code: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ code }) => {
    setError(null);
    try {
      unwrap(
        backup
          ? await authClient.twoFactor.verifyBackupCode({ code })
          : await authClient.twoFactor.verifyTotp({ code }),
      );
      await onDone();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <Field
        id="code"
        label={backup ? t('signIn.backupCode') : t('signIn.code')}
        inputMode={backup ? 'text' : 'numeric'}
        autoComplete="one-time-code"
        autoFocus
        error={errors.code?.message}
        {...form.register('code')}
      />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting}>
        {t('signIn.verify')}
      </Button>
      <button type="button" className="text-sm quiet-link" onClick={() => setBackup(!backup)}>
        {backup ? t('signIn.useApp') : t('signIn.useBackup')}
      </button>
      {/* A sign-in ends after too many wrong codes, and its code step with it. */}
      <button type="button" className="text-sm quiet-link" onClick={onRestart}>
        {t('signIn.restart')}
      </button>
    </form>
  );
}

const serverAddress = (t: TFunction<'routes'>) =>
  z.object({ server: z.string().trim().min(1, t('signIn.serverMissing')) });

/**
 * The desktop app signs in through the system browser (`DesktopBridge`), so
 * passwords and codes are only ever typed into the server's own pages.
 */
function DesktopSignIn({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useT('routes');
  const [error, setError] = useState<string | null>(null);
  // Which try is waiting on the browser; Cancel moves on, so a late answer
  // to an earlier try is ignored.
  const attempt = useRef(0);
  const [waiting, setWaiting] = useState(false);
  const { data: server } = useQuery(desktopServerQuery);
  const form = useForm({
    resolver: zodResolver(serverAddress(t)),
    values: { server: server ?? '' },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit(async ({ server }) => {
    const mine = ++attempt.current;
    setError(null);
    setWaiting(true);
    const outcome = await desktop?.signIn(server).then(
      () => null,
      (caught: unknown) => (caught instanceof Error ? caught.message : errorMessage(caught)),
    );
    if (attempt.current !== mine) return;
    setWaiting(false);
    if (outcome) setError(outcome);
    else await onDone();
  });

  return (
    <AuthCard title={t('form.signIn')} description={t('signIn.desktopDescription')}>
      <form onSubmit={submit} noValidate className="grid gap-4">
        <Field
          id="server"
          label={t('signIn.server')}
          placeholder="https://wiki.example.com"
          autoComplete="url"
          disabled={waiting}
          error={errors.server?.message}
          {...form.register('server')}
        />
        {error && <FormMessage>{error}</FormMessage>}
        {waiting ? (
          <div className="grid gap-2">
            <FormMessage tone="notice">{t('signIn.inBrowser')}</FormMessage>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                attempt.current += 1;
                setWaiting(false);
                void desktop?.cancelSignIn();
              }}
            >
              {t('signIn.cancel')}
            </Button>
          </div>
        ) : (
          <Button type="submit">{t('signIn.withBrowser')}</Button>
        )}
      </form>
    </AuthCard>
  );
}
