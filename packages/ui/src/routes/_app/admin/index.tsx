import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminRoutes } from '@wikistow/contracts';
import { createFileRoute } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import type { z } from 'zod';
import { FormMessage } from '@/components/layout/auth-card';
import { Name } from '@/components/name';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, meQuery } from '../../../api';
import { useReauth } from '../../../auth/reauth';
import { errorMessage } from '../../../errors';
import { useT } from '../../../i18n';
import { day } from '../../../lib/format';

export const Route = createFileRoute('/_app/admin/')({ component: Accounts });

type Account = z.infer<typeof adminRoutes.AdminAccount>;
const accountsQuery = {
  queryKey: ['admin', 'accounts'],
  queryFn: () => api.call(adminRoutes.listAccounts),
};

/** An action on an account, and what to say once it is done. */
type Action = { run: () => Promise<unknown>; done: string };

/** What to call an account: its name, or its address until its owner sets it up. */
const called = (account: Account) => account.name || account.email;

function Accounts() {
  const { t } = useT('routes');
  const { data } = useQuery(accountsQuery);
  const { data: me } = useQuery(meQuery);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const withReauth = useReauth();

  const act = useMutation({
    mutationFn: ({ run }: Action) => withReauth(run),
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onSuccess: (_result, { done }) => setNotice(done),
    onError: (caught) => setError(errorMessage(caught)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountsQuery.queryKey }),
  });

  const [confirming, setConfirming] = useState<{
    label: string;
    title: string;
    body: ReactNode;
    action: Action;
  } | null>(null);

  const actions = (
    account: Account,
  ): (Action & { label: string; confirm?: { title: string; body: ReactNode } })[] => {
    const params = { id: account.id };
    const who = called(account);
    const items = [
      account.role === 'admin'
        ? {
            label: t('accounts.removeAdmin'),
            run: () => api.call(adminRoutes.setRole, { params, body: { role: 'user' } }),
            done: t('accounts.removedAdmin', { name: who }),
          }
        : {
            label: t('accounts.makeAdmin'),
            run: () => api.call(adminRoutes.setRole, { params, body: { role: 'admin' } }),
            done: t('accounts.madeAdmin', { name: who }),
          },
      account.suspended
        ? {
            label: t('accounts.reactivate'),
            run: () => api.call(adminRoutes.reactivate, { params }),
            done: t('accounts.reactivated', { name: who }),
          }
        : {
            label: t('accounts.suspend'),
            run: () => api.call(adminRoutes.suspend, { params }),
            done: t('accounts.suspended', { name: who }),
          },
      {
        label: t('accounts.revoke'),
        run: () => api.call(adminRoutes.revokeSessions, { params }),
        done: t('accounts.revoked', { name: who }),
        confirm: {
          title: t('accounts.revokeTitle'),
          body: (
            <Trans
              t={t}
              i18nKey="accounts.revokeConfirm"
              components={{
                name: (
                  <>
                    <Name>{who}</Name>
                  </>
                ),
              }}
            />
          ),
        },
      },
    ];
    if (!account.emailVerified)
      items.push({
        label: t('accounts.resend'),
        run: () => api.call(adminRoutes.resendVerification, { params }),
        done: t('accounts.resent', { email: account.email }),
      });
    return items;
  };

  return (
    <Card className="rounded-card shadow-card">
      <CardHeader>
        <CardTitle className="text-lg font-extrabold">{t('accounts.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && <FormMessage>{error}</FormMessage>}
        {notice && <FormMessage tone="notice">{notice}</FormMessage>}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('accounts.name')}</TableHead>
              <TableHead>{t('accounts.email')}</TableHead>
              <TableHead>{t('accounts.status')}</TableHead>
              <TableHead>{t('accounts.sessions')}</TableHead>
              <TableHead>{t('accounts.lastSeen')}</TableHead>
              <TableHead>
                <span className="sr-only">{t('admin.actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.accounts.map((account) => (
              <TableRow key={account.id}>
                <TableCell className="font-bold">
                  {account.name || (
                    <span className="font-normal text-muted-foreground">
                      {t('accounts.notSetUp')}
                    </span>
                  )}
                </TableCell>
                <TableCell>{account.email}</TableCell>
                <TableCell className="flex flex-wrap gap-1">
                  {account.role === 'admin' && <Badge>{t('admin.adminBadge')}</Badge>}
                  {account.suspended && (
                    <Badge variant="destructive">{t('accounts.suspendedBadge')}</Badge>
                  )}
                  {!account.emailVerified && (
                    <Badge variant="outline">{t('accounts.unverifiedBadge')}</Badge>
                  )}
                  {account.twoFactorEnabled && (
                    <Badge variant="secondary">{t('accounts.twoFactorBadge')}</Badge>
                  )}
                </TableCell>
                <TableCell>{account.sessionCount}</TableCell>
                <TableCell>
                  {account.lastSeenAt ? day(account.lastSeenAt) : t('accounts.never')}
                </TableCell>
                <TableCell className="text-right">
                  {account.id !== me?.account.id && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('accounts.actionsFor', { name: called(account) })}
                        >
                          <MoreHorizontal strokeWidth={1.75} />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {actions(account).map(({ label, run, done, confirm }) => (
                          <DropdownMenuItem
                            key={label}
                            onSelect={() =>
                              confirm
                                ? setConfirming({ label, ...confirm, action: { run, done } })
                                : act.mutate({ run, done })
                            }
                          >
                            {label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirming?.title}</DialogTitle>
            <DialogDescription>{confirming?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              {t('admin.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (confirming) act.mutate(confirming.action);
                setConfirming(null);
              }}
            >
              {confirming?.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
