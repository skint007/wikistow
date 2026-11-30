import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountRoutes } from '@wikistow/contracts';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api, meQuery } from '../api';
import { useReauth } from '../auth/reauth';
import { errorMessage } from '../errors';
import { Explanation, FormRow } from './rows';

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
        text: 'Name changed. People who already have you as a contact keep the name they saved for you.',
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
        label="New name"
        autoComplete="name"
        error={errors.name?.message}
        {...form.register('name')}
      />
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        Change name
      </Button>
    </form>
  );
}

const NewEmail = z.object({ email: z.string().trim().email('Enter an email address') });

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
  const withReauth = useReauth();
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: ReactNode } | null>(
    null,
  );
  const form = useForm({ resolver: zodResolver(NewEmail), defaultValues: { email: '' } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ email }) => {
    setMessage(null);
    if (email.toLowerCase() === current) {
      form.setError('email', { message: 'That’s already your email' });
      return;
    }
    try {
      await withReauth(() => api.call(accountRoutes.requestEmailChange, { body: { email } }));
      form.reset();
      setMessage({
        tone: 'notice',
        text: (
          <>
            We sent a link to <strong>{email}</strong>. Your email changes when you open it. Until
            then, keep using {current}.
          </>
        ),
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: errorMessage(caught) });
    }
  });

  return (
    <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
      <Explanation of="email" />
      <Field
        id="new-email"
        label="New email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...form.register('email')}
      />
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      <Button type="submit" disabled={isSubmitting} className="justify-self-start">
        Change email
      </Button>
    </form>
  );
}
