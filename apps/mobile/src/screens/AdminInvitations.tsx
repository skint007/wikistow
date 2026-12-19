// Administration → Invitations (#1267), as the web's admin Invitations
// page: invite someone, by email or with a single-use link, and the
// invitations still waiting, each with a new link, a resend and Withdraw.
import { useQueryClient } from '@tanstack/react-query';
import { adminRoutes } from '@wikistow/contracts';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { invitationEmail, type Invitation } from '../admin';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import { filled } from '../words';
import {
  AdminLoaded,
  AdminScreen,
  useAskInPlace,
  Card,
  Choices,
  usePartStyles,
  useAdminAction,
  useAdminApi,
  useAdminQuery,
  useAdminRunner,
} from './admin-parts';
import { Button } from './parts';
import { dayOf, Hint, LabelledField } from './settings-parts';
import { SmallButton } from './sharing-parts';
import type { YouTools } from './YouTab';

type Role = 'user' | 'admin';

/** Copy `text`, saying whether the phone's clipboard took it. */
const copy = (text: string) => Clipboard.setStringAsync(text).then(Boolean, () => false);

export function AdminInvitationsScreen({ tools }: { tools: YouTools }) {
  return (
    <AdminScreen testID="admin-invitations-screen">
      {() => <Invitations tools={tools} />}
    </AdminScreen>
  );
}

function Invitations({ tools }: { tools: YouTools }) {
  const styles = useStyles();
  const parts = usePartStyles();
  const w = tools.words.admin;
  const api = useAdminApi(tools);
  const queries = useQueryClient();
  const query = useAdminQuery(tools, ['invitations'], () => api.call(adminRoutes.listInvitations));
  const runner = useAdminRunner(tools);
  const { ask, panel } = useAskInPlace(tools, runner);
  const { alive } = runner;
  const { busy, working, run, message, setMessage } = useAdminAction(tools, runner);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [tried, setTried] = useState(false);
  // The link made last, shown only now: tokens are kept only as hashes.
  const [link, setLink] = useState<string | null>(null);
  const typed = invitationEmail(email);
  const refresh = () => queries.invalidateQueries({ queryKey: ['admin', 'invitations'] });

  const create = () => {
    setTried(true);
    if (typed === null) return;
    void run(
      async () => {
        setLink(null);
        const made = await api.call(adminRoutes.createInvitation, {
          body: { email: typed || null, role },
        });
        setLink(made.link);
        setEmail('');
        setRole('user');
        setTried(false);
        return typed ? filled(w.sent, { email: isolated(shown(typed)) }) : w.created;
      },
      refresh,
      'create',
    );
  };

  const resend = (invitation: Invitation) =>
    void run(async () => {
      const sent = await api.call(adminRoutes.resendInvitation, {
        params: { id: invitation.id },
      });
      setLink(sent.link);
      return w.replaced;
    }, refresh);

  // Tokens are kept only as hashes, so copying a link means making a new one.
  const copyNew = (invitation: Invitation) =>
    void run(async () => {
      const made = await api.call(adminRoutes.newInvitationLink, {
        params: { id: invitation.id },
      });
      setLink(made.link);
      // Not once the screen has gone: the link would land on the clipboard
      // with nothing to say so, perhaps after the vault locked.
      if (!alive()) return null;
      // Shown either way, so it can be copied from below.
      return (await copy(made.link)) ? w.newCopied : { problem: w.newNotCopied };
    }, refresh);

  const withdraw = (invitation: Invitation) =>
    void run(async () => {
      await api.call(adminRoutes.revokeInvitation, { params: { id: invitation.id } });
      return w.withdrawn;
    }, refresh);

  // Asked in place, not as a dialog: a system alert outlives a lock, and iOS
  // shows the sign-in a change may ask for only once any other has gone.
  const askCopyNew = (invitation: Invitation) =>
    ask(invitation.id, {
      title: w.replaceTitle,
      body: invitation.email
        ? filled(w.replaceFor, { email: isolated(shown(invitation.email)) })
        : w.replaceAnyone,
      go: w.copyNew,
      run: () => copyNew(invitation),
    });

  return (
    <>
      <Card title={w.inviteTitle} note={w.inviteDescription}>
        <LabelledField
          testID="invite-email"
          label={w.email}
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoComplete="off"
          textContentType="emailAddress"
          editable={!busy}
          problem={tried && typed === null ? w.emailInvalid : null}
          onSubmitEditing={create}
        />
        <Choices
          testID="invite-role"
          label={w.role}
          value={role}
          options={[
            { value: 'user', label: w.member },
            { value: 'admin', label: w.administrator },
          ]}
          onChange={setRole}
          disabled={busy}
        />
        <Button
          testID="invite-create"
          label={w.create}
          busy={working === 'create'}
          disabled={busy}
          onPress={create}
        />
      </Card>
      {message}
      {link && (
        <View style={styles.link}>
          <Text style={styles.linkTitle}>{w.linkTitle}</Text>
          <Text selectable style={styles.mono} testID="invitation-link">
            {link}
          </Text>
          <Button
            testID="invitation-copy"
            quiet
            label={w.copy}
            onPress={() =>
              void copy(link).then((copied) =>
                setMessage(
                  copied
                    ? { tone: 'notice', text: w.copied }
                    : { tone: 'error', text: w.notCopied },
                ),
              )
            }
          />
        </View>
      )}
      <Card title={w.pendingTitle}>
        <AdminLoaded tools={tools} query={query}>
          {({ invitations }) =>
            invitations.length === 0 ? (
              <Hint>{w.noPending}</Hint>
            ) : (
              invitations.map((invitation, index) => (
                <View
                  key={invitation.id}
                  style={[styles.row, index < invitations.length - 1 && styles.divided]}
                  testID={`invitation-${invitation.email ?? invitation.id}`}
                >
                  <Text style={styles.name}>
                    {invitation.email ? shown(invitation.email) : w.anyone}
                  </Text>
                  <Text style={styles.detail}>
                    {`${invitation.role === 'admin' ? w.administrator : w.member} · ${w.expires}: ${dayOf(invitation.expiresAt)}`}
                  </Text>
                  <View style={parts.buttons}>
                    <SmallButton
                      testID={`invitation-copy-new-${invitation.id}`}
                      label={w.copy}
                      disabled={busy}
                      onPress={() => askCopyNew(invitation)}
                    />
                    {invitation.email && (
                      <SmallButton
                        testID={`invitation-resend-${invitation.id}`}
                        label={w.inviteResend}
                        disabled={busy}
                        onPress={() => resend(invitation)}
                      />
                    )}
                    <SmallButton
                      testID={`invitation-withdraw-${invitation.id}`}
                      label={w.withdraw}
                      warn
                      disabled={busy}
                      onPress={() => withdraw(invitation)}
                    />
                  </View>
                  {panel(invitation.id)}
                </View>
              ))
            )
          }
        </AdminLoaded>
      </Card>
      {runner.prompt}
    </>
  );
}

const useStyles = themed((colors) => ({
  link: {
    gap: space.small,
    padding: space.medium,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  linkTitle: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  mono: { fontFamily: 'monospace', fontSize: 14, color: colors.foreground },
  row: { gap: 6, paddingVertical: 10 },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  name: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  detail: { fontSize: 14, color: colors.muted },
}));
