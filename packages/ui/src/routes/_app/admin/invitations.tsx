import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminRoutes } from '@wikistow/contracts';
import { createFileRoute } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '../../../api';
import { useReauth } from '../../../auth/reauth';
import { errorMessage } from '../../../errors';
import { useT } from '../../../i18n';
import { day } from '../../../lib/format';

export const Route = createFileRoute('/_app/admin/invitations')({ component: Invitations });

type Invitation = z.infer<typeof adminRoutes.PendingInvitation>;

const invitationsQuery = {
  queryKey: ['admin', 'invitations'],
  queryFn: () => api.call(adminRoutes.listInvitations),
};

const values = (t: TFunction<'routes'>) =>
  z.object({
    email: z.union([z.literal(''), z.string().trim().email(t('invitations.emailInvalid'))]),
    role: z.enum(['user', 'admin']),
  });

/**
 * Copy text, saying whether the clipboard took it. Given a promise, the copy
 * starts at once, in the click as Safari requires, and ends when it settles.
 */
async function copyText(text: string | Promise<string>) {
  try {
    const blob = Promise.resolve(text).then((value) => new Blob([value], { type: 'text/plain' }));
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    return true;
  } catch {
    return false;
  }
}

function Invitations() {
  const { t } = useT('routes');
  const { data } = useQuery(invitationsQuery);
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: string } | null>(null);
  // The invitation whose link is about to be replaced, while that is confirmed.
  const [replacing, setReplacing] = useState<Invitation | null>(null);
  const form = useForm({
    resolver: zodResolver(values(t)),
    defaultValues: { email: '', role: 'user' as const },
  });
  const { errors, isSubmitting } = form.formState;

  const refresh = () => queryClient.invalidateQueries({ queryKey: invitationsQuery.queryKey });
  const fail = (caught: unknown) => setMessage({ tone: 'error', text: errorMessage(caught) });

  const submit = form.handleSubmit(async ({ email, role }) => {
    setMessage(null);
    setLink(null);
    try {
      const created = await withReauth(() =>
        api.call(adminRoutes.createInvitation, { body: { email: email || null, role } }),
      );
      setLink(created.link);
      setMessage({
        tone: 'notice',
        text: email ? t('invitations.sent', { email }) : t('invitations.created'),
      });
      form.reset();
    } catch (caught) {
      fail(caught);
    }
    await refresh();
  });

  const resend = useMutation({
    mutationFn: (id: string) =>
      withReauth(() => api.call(adminRoutes.resendInvitation, { params: { id } })),
    onSuccess: (result) => {
      setLink(result.link);
      setMessage({ tone: 'notice', text: t('invitations.replaced') });
    },
    onError: fail,
    onSettled: refresh,
  });
  // Tokens are stored only as hashes, so copying a link means making a new one.
  const copyNewLink = async (id: string) => {
    const made = withReauth(() => api.call(adminRoutes.newInvitationLink, { params: { id } }));
    const copied = copyText(made.then((result) => result.link));
    try {
      setLink((await made).link);
      setMessage(
        (await copied)
          ? { tone: 'notice', text: t('invitations.newCopied') }
          : { tone: 'error', text: t('invitations.newNotCopied') },
      );
    } catch (caught) {
      fail(caught);
    }
    await refresh();
  };
  const revoke = useMutation({
    mutationFn: (id: string) =>
      withReauth(() => api.call(adminRoutes.revokeInvitation, { params: { id } })),
    onSuccess: () => setMessage({ tone: 'notice', text: t('invitations.withdrawn') }),
    onError: fail,
    onSettled: refresh,
  });

  return (
    <div className="grid gap-3.5">
      <Card className="rounded-card shadow-card">
        <CardHeader>
          <CardTitle className="text-lg font-extrabold">{t('invitations.inviteTitle')}</CardTitle>
          <CardDescription>{t('invitations.inviteDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid max-w-sm gap-4" noValidate>
            <Field
              id="invite-email"
              label={t('invitations.email')}
              type="email"
              error={errors.email?.message}
              {...form.register('email')}
            />
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">{t('invitations.role')}</legend>
              {(['user', 'admin'] as const).map((role) => (
                <Label key={role} className="font-normal">
                  <input type="radio" value={role} {...form.register('role')} />
                  {role === 'admin' ? t('invitations.administrator') : t('invitations.member')}
                </Label>
              ))}
            </fieldset>
            <Button type="submit" disabled={isSubmitting} className="justify-self-start">
              {t('invitations.create')}
            </Button>
          </form>
        </CardContent>
      </Card>
      {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
      {link && (
        <div className="grid gap-2 rounded-control bg-muted p-3">
          <p className="text-sm font-bold">{t('invitations.linkTitle')}</p>
          <code className="break-all font-mono text-sm" data-testid="invitation-link">
            {link}
          </code>
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={() =>
              void copyText(link).then((copied) =>
                setMessage(
                  copied
                    ? { tone: 'notice', text: t('invitations.copied') }
                    : { tone: 'error', text: t('invitations.notCopied') },
                ),
              )
            }
          >
            {t('invitations.copy')}
          </Button>
        </div>
      )}
      <Card className="rounded-card shadow-card">
        <CardHeader>
          <CardTitle className="text-lg font-extrabold">{t('invitations.pendingTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('invitations.for')}</TableHead>
                <TableHead>{t('invitations.role')}</TableHead>
                <TableHead>{t('invitations.expires')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('admin.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.invitations.map((invitation) => (
                <TableRow key={invitation.id}>
                  <TableCell>{invitation.email ?? t('invitations.anyone')}</TableCell>
                  <TableCell>
                    {invitation.role === 'admin' ? (
                      <Badge>{t('admin.adminBadge')}</Badge>
                    ) : (
                      t('invitations.member')
                    )}
                  </TableCell>
                  <TableCell>{day(invitation.expiresAt)}</TableCell>
                  <TableCell className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => setReplacing(invitation)}>
                      {t('invitations.copy')}
                    </Button>
                    {invitation.email && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => resend.mutate(invitation.id)}
                      >
                        {t('invitations.resend')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => revoke.mutate(invitation.id)}
                    >
                      {t('invitations.withdraw')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Dialog open={replacing !== null} onOpenChange={(open) => !open && setReplacing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('invitations.replaceTitle')}</DialogTitle>
            <DialogDescription>
              {replacing?.email
                ? t('invitations.replaceFor', { email: replacing.email })
                : t('invitations.replaceAnyone')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReplacing(null)}>
              {t('admin.cancel')}
            </Button>
            <Button
              onClick={() => {
                if (replacing) void copyNewLink(replacing.id);
                setReplacing(null);
              }}
            >
              {t('invitations.copyNew')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
