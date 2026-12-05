import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminRoutes } from '@wikistow/contracts';
import { createFileRoute } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import type { z } from 'zod';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Picker, type PickerOption } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { api } from '../../../api';
import { AiSettingsCard, aiSettingsQuery } from '../../../admin/ai-settings-card';
import { useReauth } from '../../../auth/reauth';
import {
  FromEnvironment,
  SecretField,
  secretFrom,
  secretValue,
  TextField,
  type Secret,
} from '../../../admin/fields';
import { errorMessage } from '../../../errors';
import { useT } from '../../../i18n';

export const Route = createFileRoute('/_app/admin/settings')({ component: AdminSettings });

const settingsQuery = queryOptions({
  queryKey: ['admin', 'settings'],
  queryFn: () => api.call(adminRoutes.getSettings),
});

const mailQuery = queryOptions({
  queryKey: ['admin', 'mail-settings'],
  queryFn: () => api.call(adminRoutes.getMailSettings),
});

function AdminSettings() {
  const { data } = useQuery(settingsQuery);
  const { data: mail } = useQuery(mailQuery);
  const { data: ai } = useQuery(aiSettingsQuery);
  return (
    <div className="grid gap-3.5">
      <Registration open={data?.publicRegistration} />
      {ai && <AiSettingsCard ai={ai} />}
      {mail && <MailSettings mail={mail} />}
    </div>
  );
}

function Registration({ open }: { open: boolean | undefined }) {
  const { t } = useT('routes');
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (open: boolean) =>
      withReauth(() =>
        api.call(adminRoutes.updateSettings, { body: { publicRegistration: open } }),
      ),
    onMutate: () => setError(null),
    onError: (caught) => setError(errorMessage(caught)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: settingsQuery.queryKey }),
  });

  return (
    <Card className="rounded-card shadow-card">
      <CardHeader>
        <CardTitle className="text-lg font-extrabold">
          {t('adminSettings.registrationTitle')}
        </CardTitle>
        <CardDescription>{t('adminSettings.registrationDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex items-center gap-3">
          <Switch
            id="public-registration"
            checked={open ?? false}
            disabled={open === undefined || update.isPending}
            onCheckedChange={(open) => update.mutate(open)}
          />
          <Label htmlFor="public-registration">{t('adminSettings.registrationLabel')}</Label>
        </div>
        {error && <FormMessage>{error}</FormMessage>}
      </CardContent>
    </Card>
  );
}

type Mail = z.output<typeof adminRoutes.AdminMailSettings>;
type Security = z.output<typeof adminRoutes.SmtpSecurity>;

const MAIL_FIELDS = adminRoutes.MailField.options.length;

/**
 * Outgoing mail. Fields the server's environment sets are read-only. The
 * password is write-only: a saved one shows as Saved. Save and Send test
 * email both use what the form holds now.
 */
function MailSettings({ mail }: { mail: Mail }) {
  const { t } = useT('routes');
  const id = useId();
  const securityOptions: readonly PickerOption<Security>[] = [
    { value: 'starttls', label: 'STARTTLS' },
    { value: 'tls', label: 'TLS' },
    { value: 'none', label: t('adminSettings.securityNone') },
  ];
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const fixed = (field: Mail['environment'][number]) => mail.environment.includes(field);
  const [host, setHost] = useState(mail.host ?? '');
  const [port, setPort] = useState(String(mail.port ?? 587));
  const [security, setSecurity] = useState<Security>(mail.security ?? 'starttls');
  const [username, setUsername] = useState(mail.username ?? '');
  const [password, setPassword] = useState<Secret>(secretFrom(mail.passwordSaved));
  const [from, setFrom] = useState(mail.from ?? '');
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: ReactNode } | null>(
    null,
  );

  const portNumber = port.trim() === '' ? null : Number(port);
  const portInvalid =
    portNumber !== null &&
    !(Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535);

  /** The form's values; the server ignores fields the environment sets. */
  const form = () => ({
    host: host.trim() || null,
    port: portNumber,
    security,
    username: username.trim() || null,
    from: from.trim() || null,
    password: secretValue(password),
  });

  const save = useMutation({
    mutationFn: () => withReauth(() => api.call(adminRoutes.updateMailSettings, { body: form() })),
    onMutate: () => setMessage(null),
    onSuccess: (saved) => {
      queryClient.setQueryData(mailQuery.queryKey, saved);
      setPassword(secretFrom(saved.passwordSaved));
      setMessage({ tone: 'notice', text: t('adminSettings.saved') });
    },
    onError: (caught) => setMessage({ tone: 'error', text: errorMessage(caught) }),
  });
  const test = useMutation({
    mutationFn: () => withReauth(() => api.call(adminRoutes.sendTestMail, { body: form() })),
    onMutate: () => setMessage(null),
    onSuccess: ({ sentTo }) =>
      setMessage({
        tone: 'notice',
        text: (
          <Trans
            t={t}
            i18nKey="adminSettings.testSent"
            values={{ to: sentTo }}
            components={{ strong: <strong /> }}
          />
        ),
      }),
    onError: (caught) => setMessage({ tone: 'error', text: errorMessage(caught) }),
  });
  const busy = save.isPending || test.isPending;

  return (
    <Card className="rounded-card shadow-card">
      <CardHeader>
        <CardTitle className="text-lg font-extrabold">{t('adminSettings.mailTitle')}</CardTitle>
        <CardDescription>
          {mail.ready ? t('adminSettings.mailReady') : t('adminSettings.mailNotReady')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid max-w-md gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!portInvalid) save.mutate();
          }}
        >
          {fixed('host') ? (
            // SMTP_URL sets the whole connection.
            <FromEnvironment label={t('adminSettings.connection')} variable="SMTP_URL" />
          ) : (
            <>
              <div className="grid grid-cols-[1fr_6rem] gap-3">
                <TextField
                  id={`${id}-host`}
                  label={t('adminSettings.smtpServer')}
                  value={host}
                  onChange={setHost}
                  placeholder="smtp.example.com"
                />
                <TextField
                  id={`${id}-port`}
                  label={t('adminSettings.port')}
                  value={port}
                  onChange={setPort}
                  inputMode="numeric"
                  error={portInvalid ? t('adminSettings.portInvalid') : undefined}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`${id}-security`}>{t('adminSettings.security')}</Label>
                <Picker
                  id={`${id}-security`}
                  label={t('adminSettings.security')}
                  value={security}
                  options={securityOptions}
                  onChange={setSecurity}
                />
                <p className="text-sm text-muted-foreground">{t('adminSettings.securityHint')}</p>
              </div>
              <TextField
                id={`${id}-username`}
                label={t('adminSettings.username')}
                value={username}
                onChange={setUsername}
              />
              <SecretField
                id={`${id}-password`}
                label={t('adminSettings.password')}
                saved={mail.passwordSaved}
                value={password}
                onChange={setPassword}
              />
            </>
          )}
          {fixed('from') ? (
            <FromEnvironment label={t('adminSettings.from')} variable="SMTP_FROM" />
          ) : (
            <TextField
              id={`${id}-from`}
              label={t('adminSettings.from')}
              value={from}
              onChange={setFrom}
              placeholder="WikiStow <wiki@example.com>"
            />
          )}
          {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || mail.environment.length === MAIL_FIELDS}>
              {t('adminSettings.save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || portInvalid}
              onClick={() => test.mutate()}
            >
              {t('adminSettings.sendTest')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
