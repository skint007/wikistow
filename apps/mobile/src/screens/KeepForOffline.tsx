import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Text, View } from 'react-native';
import { version } from '../../package.json';
import { sizeText } from '../pages';
import { space, themed } from '../theme';
import { filled } from '../words';
import { Button } from './parts';
import type { PagesTools } from './PagesTab';

/**
 * **Keep for offline** under You, as the web's settings have it (ADR 0009,
 * decision 1): every page, or only the pages opened on this phone, chosen
 * here and kept on the phone. Says what's kept: which, and its size on the
 * phone (`usage`), again after each keeper pass. The app's version below,
 * for reports.
 */
export function KeepForOffline({
  tools,
  every,
  choose,
  progress,
  children,
}: {
  tools: PagesTools;
  every: boolean;
  choose: (every: boolean) => Promise<void>;
  /** How far the keeper is while it runs. */
  progress: { pages: number; total: number } | null;
  /** The rest of the Offline and search setting, as **Search by meaning**, before the version. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { ctx, words } = tools;
  const [usage, setUsage] = useState<{ pages: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let gone = false;
    const measure = () =>
      void ctx.keptContent
        ?.usage()
        .then((now) => {
          if (!gone) setUsage(now);
        })
        .catch(() => {});
    measure();
    const stop = tools.onKept?.(measure) ?? (() => {});
    return () => {
      gone = true;
      stop();
    };
  }, [ctx, tools]);
  const pick = (all: boolean) => {
    if (all === every || busy) return;
    setBusy(true);
    void choose(all)
      .catch(() => Alert.alert(words.keep.notChanged))
      .finally(() => setBusy(false));
  };
  const state = every ? words.keep.everyState : words.keep.openedState;
  const kept = usage
    ? ` · ${filled(words.keep.pagesCount, { count: usage.pages.toLocaleString() })} · ${sizeText(usage.bytes)}`
    : '';
  return (
    <>
      <View style={styles.card} testID="keep-for-offline">
        <Text style={styles.label}>{words.keep.name}</Text>
        <Text style={styles.detail}>
          {progress
            ? filled(words.keep.progress, {
                done: progress.pages.toLocaleString(),
                total: progress.total.toLocaleString(),
              })
            : `${state}${kept}`}
        </Text>
        <View style={styles.choices}>
          <Button
            testID="keep-every"
            label={words.keep.every}
            quiet={!every}
            busy={busy && !every}
            onPress={() => pick(true)}
          />
          <Button
            testID="keep-opened"
            label={words.keep.opened}
            quiet={every}
            busy={busy && every}
            onPress={() => pick(false)}
          />
        </View>
        <Text style={styles.hint}>{words.keep.explanation}</Text>
      </View>
      {children}
      <Text style={styles.version} testID="app-version">
        WikiStow {version}
      </Text>
    </>
  );
}

const useStyles = themed((colors) => ({
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.small,
  },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  detail: { fontSize: 15, color: colors.foreground },
  choices: { gap: space.small },
  hint: { fontSize: 13, lineHeight: 18, color: colors.muted },
  version: { fontSize: 13, color: colors.muted, textAlign: 'center' },
}));
