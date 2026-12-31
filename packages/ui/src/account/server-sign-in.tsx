import { zodResolver } from '@hookform/resolvers/zod';
import type { TFunction } from 'i18next';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { useT } from '../i18n';

const serverAddress = (t: TFunction<'routes'>) =>
  z.object({ server: z.string().trim().min(1, t('signIn.serverMissing')) });

/**
 * The desktop app signs in through the system browser (`DesktopBridge`), so
 * passwords and codes are only ever typed into the server's own pages: the
 * sign-in page's form, and **Add an account**'s (#1883). `signIn` starts it
 * and settles once the browser handed the app a session, which `onDone`
 * gets. `hint` says more about the address typed. Left while it waits, it
 * is given up, so nothing is signed in to that nobody is told of.
 */
export function ServerSignIn<T>({
  server,
  signIn,
  onDone,
  hint,
}: {
  /** The address it starts with. */
  server: string;
  signIn: (server: string) => Promise<T>;
  onDone: (result: T) => Promise<void> | void;
  hint?: (server: string) => ReactNode;
}) {
  const { t } = useT('routes');
  const [error, setError] = useState<string | null>(null);
  // Which try is waiting on the browser; Cancel moves on, so a late answer
  // to an earlier try is ignored.
  const attempt = useRef(0);
  const [waiting, setWaiting] = useState(false);
  const form = useForm({
    resolver: zodResolver(serverAddress(t)),
    values: { server },
  });
  const { errors } = form.formState;

  const giveUp = useRef(() => {});
  giveUp.current = () => {
    if (!waiting) return;
    attempt.current += 1;
    void desktop?.cancelSignIn();
  };
  useEffect(() => () => giveUp.current(), []);

  const submit = form.handleSubmit(async ({ server }) => {
    const mine = ++attempt.current;
    setError(null);
    setWaiting(true);
    const outcome = await signIn(server).then(
      (result) => ({ result }),
      (caught: unknown) => ({
        failed: caught instanceof Error ? caught.message : errorMessage(caught),
      }),
    );
    if (attempt.current !== mine) return;
    setWaiting(false);
    if ('failed' in outcome) setError(outcome.failed);
    else await onDone(outcome.result);
  });

  return (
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
      {hint?.(form.watch('server'))}
      {error && <FormMessage>{error}</FormMessage>}
      {waiting ? (
        <div className="grid gap-2">
          <FormMessage tone="notice">{t('signIn.inBrowser')}</FormMessage>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              giveUp.current();
              setWaiting(false);
            }}
          >
            {t('signIn.cancel')}
          </Button>
        </div>
      ) : (
        <Button type="submit">{t('signIn.withBrowser')}</Button>
      )}
    </form>
  );
}
