import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountRoutes } from '@wikistow/contracts';
import { useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { api, meQuery } from '../api';
import { useReauth } from '../auth/reauth';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { useNeedsConnection } from '../shell/availability';
import { Explanation, FormRow, SettingRow } from './rows';

const NewName = z.object({ name: accountRoutes.DisplayName });

/**
 * The account's name, as the server shows it to people meeting this account,
 * and changing it. Nobody else on the server may use the same name.
 */
export function ChangeName() {
  const { data: me } = useQuery(meQuery);
  return (
    <FormRow id="name" state={me?.account.name}>
      <NameForm current={me?.account.name ?? ''} />
    </FormRow>
  );
}

function NameForm({ current }: { current: string }) {
  const { t } = useT('settings');
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: string } | null>(null);
  const form = useForm({ resolver: zodResolver(NewName), defaultValues: { name: current } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name }) => {
    setMessage(null);
    try {
      const saved = await api.call(accountRoutes.setName, { body: { name } });
      form.reset(saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'accounts'] }),
      ]);
      setMessage({
        tone: 'notice',
        text: t('account.name.changed'),
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <Explanation of="name" />
      <Field
        id="new-name"
        label={t('account.name.label')}
        autoComplete="name"
        // `DisplayName`'s checks, by their kind: its messages are the contract's English.
        error={
          errors.name &&
          (errors.name.type === 'too_small'
            ? t('account.name.empty')
            : errors.name.type === 'too_big'
              ? t('account.name.long')
              : errors.name.type === 'custom'
                ? t('account.name.plain')
                : errors.name.message)
        }
        {...form.register('name')}
      />
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        {t('account.name.submit')}
      </Button>
    </form>
  );
}

const NewEmail = z.object({ email: z.string().trim().email('account.email.invalid') });

/**
 * The account's address, and asking to change it after confirming it's
 * you. Nothing changes until the link mailed to the new address is opened
 * (`/confirm-email`).
 */
export function ChangeEmail() {
  const { data: me } = useQuery(meQuery);
  return (
    <FormRow id="email" state={me?.account.email}>
      <EmailForm current={me?.account.email} />
    </FormRow>
  );
}

function EmailForm({ current }: { current: string | undefined }) {
  const { t } = useT('settings');
  const withReauth = useReauth();
  // The notice keeps the addresses, and says its sentence as it is drawn, in the language shown then.
  const [message, setMessage] = useState<
    | { tone: 'error'; text: ReactNode }
    | { tone: 'notice'; sentTo: string; current: string | undefined }
    | null
  >(null);
  const form = useForm({ resolver: zodResolver(NewEmail), defaultValues: { email: '' } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ email }) => {
    setMessage(null);
    if (email.toLowerCase() === current) {
      form.setError('email', { message: 'account.email.same' });
      return;
    }
    try {
      await withReauth(() => api.call(accountRoutes.requestEmailChange, { body: { email } }));
      form.reset();
      setMessage({ tone: 'notice', sentTo: email, current });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <Explanation of="email" />
      <Field
        id="new-email"
        label={t('account.email.label')}
        type="email"
        autoComplete="email"
        // Its messages are keys (`NewEmail`, the same-address check).
        error={errors.email?.message && t(errors.email.message as 'account.email.invalid')}
        {...form.register('email')}
      />
      {message && (
        <FormMessage tone={message.tone}>
          {message.tone === 'error' ? (
            message.text
          ) : (
            <Trans
              t={t}
              i18nKey="account.email.sent"
              // Elements, never values: Trans reads tags in its values.
              components={{
                email: <strong>{message.sentTo}</strong>,
                current: <>{message.current}</>,
              }}
            />
          )}
        </FormMessage>
      )}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        {t('account.email.submit')}
      </Button>
    </form>
  );
}

/**
 * Whether the list of people others pick from shows this account. The
 * server leaves it out, so the switch shows what the server last said, and
 * the choice being saved while it is on its way.
 */
export function ListedToOthers() {
  const { t } = useT('settings');
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { offline } = useNeedsConnection();
  const [saving, setSaving] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listed = saving ?? me?.account.listed ?? true;

  async function save(next: boolean) {
    setSaving(next);
    setError(null);
    try {
      const saved = await api.call(accountRoutes.setListed, { body: { listed: next } });
      // At once, for when the account can't be read again now.
      queryClient.setQueryData(
        meQuery.queryKey,
        (now) => now && { ...now, account: { ...now.account, ...saved } },
      );
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(null);
    }
  }

  return (
    <SettingRow
      id="listed"
      state={listed ? t('account.listed.on') : t('account.listed.off')}
      info={t('rows.listed.explanation')}
      action={
        <Switch
          aria-label={t('rows.listed.name')}
          checked={listed}
          disabled={offline || saving !== null}
          onCheckedChange={(on) => void save(on)}
        />
      }
    >
      {error && <FormMessage>{error}</FormMessage>}
    </SettingRow>
  );
}
