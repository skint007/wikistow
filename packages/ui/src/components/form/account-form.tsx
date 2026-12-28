import { zodResolver } from '@hookform/resolvers/zod';
import { accountRoutes, isPlainText } from '@wikistow/contracts';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../../api';
import { errorMessage } from '../../errors';
import { Field } from './field';
import { ListedChoice } from './listed-choice';
import { Trans } from 'react-i18next';
import { useT } from '../../i18n';
import { shellText } from '../../lib/shell-text';

// Each message is read as the form checks, so it is in the language shown then.
type FormKey =
  | 'emailInvalid'
  | 'nameEmpty'
  | 'nameLong'
  | 'nameUnsafe'
  | 'passwordShort'
  | 'passwordLong'
  | 'mismatch';
const said = (key: FormKey) => ({ error: (): string => shellText(`accountForm.${key}`) });

const Address = z.string().trim().email(said('emailInvalid'));

/**
 * A new account's name, address and password, as the invite and setup pages
 * ask for them. The name is checked as `accountRoutes.DisplayName` checks it,
 * with this app's words.
 */
export const AccountDetails = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, said('nameEmpty'))
      .max(100, said('nameLong'))
      .refine(isPlainText, said('nameUnsafe')),
    email: Address,
    password: z.string().min(12, said('passwordShort')).max(256, said('passwordLong')),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    ...said('mismatch'),
  });

/**
 * Create an account, with an invitation token or through open registration.
 * An invitation for one address takes the name and password here, and the
 * person then confirms the address. Otherwise only the address is asked for:
 * its owner chooses the name and password from the emailed link.
 */
export function AccountForm({ token, email }: { token?: string; email?: string | null }) {
  return email ? <DetailsForm token={token} email={email} /> : <AddressForm token={token} />;
}

/** An address as a `<Trans>` tag, which draws it without children. */
const SentTo = ({ address }: { address: string }) => (
  <strong className="text-foreground">{address}</strong>
);

function AddressForm({ token }: { token: string | undefined }) {
  const { t } = useT('shell');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(z.object({ email: Address })),
    defaultValues: { email: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ email: address }) => {
    setError(null);
    try {
      await api.call(accountRoutes.createAccount, {
        body: { email: address, ...(token ? { token } : {}) },
      });
      setSentTo(address);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  if (sentTo)
    return (
      <FormMessage tone="notice">
        <Trans
          t={t}
          i18nKey="accountForm.sentLink"
          components={{ 1: <SentTo address={sentTo} /> }}
        />
      </FormMessage>
    );

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <Field
        id="email"
        label={t('accountForm.email')}
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...form.register('email')}
      />
      <p className="text-sm text-muted-foreground">{t('accountForm.willEmail')}</p>
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting}>
        {t('accountForm.continue')}
      </Button>
    </form>
  );
}

function DetailsForm({ token, email }: { token: string | undefined; email: string }) {
  const { t } = useT('shell');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(AccountDetails.and(z.object({ listed: z.boolean() }))),
    defaultValues: { name: '', email, password: '', confirm: '', listed: true },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name, email: address, password, listed }) => {
    setError(null);
    try {
      await api.call(accountRoutes.createAccount, {
        body: { name, email: address, password, listed, ...(token ? { token } : {}) },
      });
      setSentTo(address);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  if (sentTo)
    return (
      <FormMessage tone="notice">
        <Trans
          t={t}
          i18nKey="accountForm.sentConfirm"
          components={{ 1: <SentTo address={sentTo} /> }}
        />
      </FormMessage>
    );

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <Field
        id="name"
        label={t('accountForm.name')}
        autoComplete="name"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <Field
        id="email"
        label={t('accountForm.email')}
        type="email"
        autoComplete="email"
        readOnly
        error={errors.email?.message}
        {...form.register('email')}
      />
      <Field
        id="password"
        label={t('accountForm.password')}
        type="password"
        autoComplete="new-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      <Field
        id="confirm"
        label={t('accountForm.repeat')}
        type="password"
        autoComplete="new-password"
        error={errors.confirm?.message}
        {...form.register('confirm')}
      />
      <ListedChoice {...form.register('listed')} />
      {error && <FormMessage>{error}</FormMessage>}
      <Button type="submit" disabled={isSubmitting}>
        {t('accountForm.create')}
      </Button>
    </form>
  );
}
