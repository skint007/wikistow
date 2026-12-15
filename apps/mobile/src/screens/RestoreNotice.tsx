import { systemRoutes } from '@wikistow/contracts';
import type { Restore } from '@wikistow/client/restore';
import { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { restoreText, restoreToTell, type SeenRestore } from '../restore-notice';
import { space, themed } from '../theme';
import { Button } from './parts';
import type { PagesTools } from './PagesTab';

/** When `iso` was, as the phone writes a day and time. */
export function dayTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  } catch {
    return new Date(iso).toLocaleString();
  }
}

/**
 * Says the server was restored from a backup, once per restore, to a phone
 * that used it before, until OK, as the web's restore notice does. Asked
 * once the session reads the server (`live`): online and confirmed.
 */
export function RestoreNotice({
  tools,
  live,
  seen,
}: {
  tools: Pick<PagesTools, 'ctx' | 'words'>;
  live: boolean;
  seen: SeenRestore;
}) {
  const styles = useStyles();
  const { ctx, words } = tools;
  const [unseen, setUnseen] = useState<{ installationId: string; restore: Restore } | null>(null);
  // Asked once a session: a phone online again doesn't ask afresh. The
  // answer is taken while the tabs show, whatever the connection does meanwhile.
  const asked = useRef(false);
  const shown = useRef(true);
  useEffect(
    () => () => {
      shown.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!live || asked.current) return;
    asked.current = true;
    void (async () => {
      const served = await ctx.api.call(systemRoutes.installation);
      const restore = await restoreToTell(served, seen);
      if (shown.current && restore) setUnseen({ installationId: served.installationId, restore });
    })().catch(() => {
      // Not said this time: asked again the next time the vault opens.
    });
  }, [ctx, live, seen]);
  const ok = () => {
    if (unseen) void seen.write(unseen.installationId, unseen.restore.restoredAt).catch(() => {});
    setUnseen(null);
  };
  return (
    <Modal visible={unseen !== null} transparent animationType="fade" onRequestClose={ok}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID="restore-notice" accessibilityViewIsModal>
          <Text style={styles.title} accessibilityRole="header">
            {words.pageView.restoreTitle}
          </Text>
          {/* However large the text: OK stays in reach. */}
          <ScrollView style={styles.text}>
            <Text style={styles.body}>
              {unseen &&
                restoreText(
                  unseen.restore,
                  { taken: words.pageView.restoreTaken, older: words.pageView.restoreOlder },
                  dayTime,
                )}
            </Text>
          </ScrollView>
          <Button testID="restore-ok" label={words.pageView.restoreOk} onPress={ok} />
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: space.edge,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  card: {
    maxHeight: '90%',
    backgroundColor: colors.card,
    borderRadius: 16,
    padding: space.large,
    gap: space.medium,
  },
  text: { flexGrow: 0 },
  title: { fontSize: 20, fontWeight: '700', color: colors.foreground },
  body: { fontSize: 16, lineHeight: 22, color: colors.foreground },
}));
