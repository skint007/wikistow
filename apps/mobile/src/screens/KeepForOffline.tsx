import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Text, View } from 'react-native';
import { sizeText } from '../pages';
import { space, themed } from '../theme';
import { filled } from '../words';
import { useAccountsHere } from './accounts-here';
import type { PagesTools } from './PagesTab';
import { Choices } from './settings-parts';

/**
 * **Keep for offline** under You → Offline and search, as the web's settings have it (ADR 0009,
 * decision 1): every page, or only the pages opened on this phone, chosen
 * here and kept on the phone. Says what's kept: which, and its size on the
 * phone (`usage`), again after each keeper pass.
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
  /** The rest of the Offline and search setting, as **Search by meaning**. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { ctx, words } = tools;
  const several = useAccountsHere().others.length > 0;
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
    <View style={styles.stack}>
      <View style={styles.section} testID="keep-for-offline">
        <Text style={styles.name} accessibilityRole="header">
          {words.keep.name}
        </Text>
        <Choices
          label={words.keep.name}
          options={[
            { value: 'every', label: words.keep.every },
            { value: 'opened', label: words.keep.opened },
          ]}
          value={every ? 'every' : 'opened'}
          choose={(value) => pick(value === 'every')}
          disabled={busy}
          testID="keep"
        />
        <Text style={styles.note} testID="keep-state">
          {progress
            ? filled(words.keep.progress, {
                done: progress.pages.toLocaleString(),
                total: progress.total.toLocaleString(),
              })
            : `${state}${kept}`}
        </Text>
        {several && <Text style={styles.note}>{words.accounts.eachKeeps}</Text>}
      </View>
      {children}
    </View>
  );
}

const useStyles = themed((colors) => ({
  stack: { gap: space.large },
  section: { gap: space.small },
  name: { fontSize: 15, fontWeight: '600', color: colors.muted, paddingHorizontal: space.medium },
  note: { fontSize: 13, lineHeight: 18, color: colors.muted, paddingHorizontal: space.medium },
}));
