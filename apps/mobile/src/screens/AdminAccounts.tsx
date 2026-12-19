// Administration → Accounts (#1267), as the web's admin Accounts page:
// every account on the server, how it stands, and what an administrator
// can do to it: its role, suspending it, signing it out with its agents,
// and a new verification email.
import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { adminRoutes } from '@wikistow/contracts';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  accountActions,
  accountMarks,
  called,
  type AccountAction,
  type AdminAccount,
} from '../admin';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import {
  AdminLoaded,
  AdminScreen,
  useAskInPlace,
  usePartStyles,
  useAdminAction,
  useAdminApi,
  useAdminQuery,
  useAdminRunner,
} from './admin-parts';
import { dayOf } from './settings-parts';
import { useSheet } from './sharing-parts';
import type { YouTools } from './YouTab';

export function AdminAccountsScreen({ tools }: { tools: YouTools }) {
  return (
    <AdminScreen testID="admin-accounts-screen">{() => <Accounts tools={tools} />}</AdminScreen>
  );
}

function Accounts({ tools }: { tools: YouTools }) {
  const parts = usePartStyles();
  const { words } = tools;
  const w = words.admin;
  const api = useAdminApi(tools);
  const queries = useQueryClient();
  const query = useAdminQuery(tools, ['accounts'], () => api.call(adminRoutes.listAccounts));
  const runner = useAdminRunner(tools);
  const { busy, run, message } = useAdminAction(tools, runner);
  const [sheet, choose] = useSheet(words);
  const { ask, panel } = useAskInPlace(tools, runner);

  const act = (action: AccountAction) =>
    void run(
      async () => {
        await action.run(api);
        return action.done;
      },
      () => queries.invalidateQueries({ queryKey: ['admin', 'accounts'] }),
    );

  const offer = (account: AdminAccount) =>
    choose(
      filled(w.actionsFor, { name: isolated(shown(called(account))) }),
      accountActions(w, account, tools.accountId).map((action) => ({
        id: action.id,
        label: action.label,
        destructive: action.confirm !== undefined,
        run: () =>
          action.confirm
            ? // Asked in place, not as a dialog: a system alert outlives a lock,
              // and iOS shows the sign-in a change may ask for only once any other has gone.
              ask(account.id, {
                title: action.confirm.title,
                body: action.confirm.body,
                go: action.label,
                run: () => act(action),
              })
            : act(action),
      })),
    );

  return (
    <>
      {message}
      <AdminLoaded tools={tools} query={query}>
        {({ accounts }) => (
          <View style={parts.card}>
            {accounts.map((account, index) => (
              <View key={account.id}>
                <AccountRow
                  tools={tools}
                  account={account}
                  own={account.id === tools.accountId}
                  busy={busy}
                  last={index === accounts.length - 1 && !panel(account.id)}
                  onActions={() => offer(account)}
                />
                {panel(account.id)}
              </View>
            ))}
          </View>
        )}
      </AdminLoaded>
      {sheet}
      {runner.prompt}
    </>
  );
}

/** One account: its name and address, its marks, its sessions and when it was last seen. */
function AccountRow({
  tools,
  account,
  own,
  busy,
  last,
  onActions,
}: {
  tools: YouTools;
  account: AdminAccount;
  own: boolean;
  busy: boolean;
  last: boolean;
  onActions: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const parts = usePartStyles();
  const w = tools.words.admin;
  const marks = [...(own ? [w.you] : []), ...accountMarks(w, account)];
  const seen = account.lastSeenAt ? dayOf(account.lastSeenAt) : w.never;
  return (
    <View style={[styles.row, !last && styles.divided]} testID={`admin-account-${account.email}`}>
      <View style={styles.text}>
        {account.name ? (
          <Text style={styles.name}>{shown(account.name)}</Text>
        ) : (
          <Text style={styles.notSetUp}>{w.notSetUp}</Text>
        )}
        <Text style={styles.detail}>{shown(account.email)}</Text>
        {marks.length > 0 && (
          <View style={styles.marks}>
            {marks.map((mark) => (
              <Text key={mark} style={styles.mark}>
                {mark}
              </Text>
            ))}
          </View>
        )}
        <Text style={styles.detail}>
          {`${w.sessions}: ${account.sessionCount} · ${w.lastSeen}: ${seen}`}
        </Text>
      </View>
      {!own && (
        <Pressable
          testID={`admin-account-actions-${account.email}`}
          accessibilityRole="button"
          accessibilityLabel={filled(w.actionsFor, { name: isolated(shown(called(account))) })}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          hitSlop={8}
          onPress={onActions}
          style={({ pressed }) => [styles.more, (pressed || busy) && parts.dimmed]}
        >
          <Ionicons name="ellipsis-horizontal" size={22} color={colors.primary} />
        </Pressable>
      )}
    </View>
  );
}

const useStyles = themed((colors) => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.small, paddingVertical: 10 },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  text: { flex: 1, gap: 3 },
  name: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  notSetUp: { fontSize: 16, color: colors.muted },
  detail: { fontSize: 14, color: colors.muted },
  marks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  mark: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primary,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  more: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
}));
