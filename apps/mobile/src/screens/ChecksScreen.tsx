import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { runChecks } from '../checks';
import { MeaningHost } from '../meaning-host';
import { ready } from '../sodium';
import { AwayPageCheck } from './AwayPageCheck';
import { HiddenPageCheck } from './HiddenPageCheck';
import { MeaningPageView } from './MeaningPageView';

/** What the log's lines start with, so a script can pick them out. */
const TAG = 'WS1014';

/**
 * The checks that the shared client library and the native libsodium work on
 * this phone (docs/mobile.md#the-checks), run once and written out. Reached
 * by the link `wikistow://checks`, which is how CI and a developer open it;
 * with `meaning`, by `wikistow://checks/meaning`, how fast search by
 * meaning runs here instead (`meaningSpeed`).
 */
export function ChecksScreen({ meaning = false }: { meaning?: boolean }) {
  const [lines, setLines] = useState<string[]>([]);
  // The model's page, for the speed check: it downloads the files itself.
  const [host] = useState(
    () =>
      new MeaningHost(() => {
        throw new Error('No model files given');
      }),
  );

  const [hiddenPage] = useState(() => Promise.withResolvers<string | null>());

  const report = useCallback((line: string) => {
    // The device's log is how a script reads what the checks found.
    // oxlint-disable-next-line no-console
    console.log(`${TAG} ${line}`);
    setLines((before) => [...before, line]);
  }, []);

  useEffect(() => {
    // After libsodium, as the client library the check runs loads only then (`src/sodium.ts`).
    if (meaning) {
      void ready
        .then(async () => {
          const { meaningSpeed } = await import('../meaning-check');
          await meaningSpeed(report, host);
        })
        .catch((error: unknown) => report(`meaning FAILED: ${String(error)}`))
        .finally(() => report('done'));
    } else void runChecks(report, hiddenPage.promise);
  }, [host, meaning, hiddenPage, report]);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <MeaningPageView host={host} />
      {!meaning && <HiddenPageCheck onResult={hiddenPage.resolve} />}
      {!meaning && <AwayPageCheck report={report} />}
      {lines.map((line, index) => (
        <Text key={index} style={line.includes('FAILED') ? styles.failed : styles.line}>
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 64 },
  line: { fontSize: 13, marginBottom: 4 },
  failed: { fontSize: 13, marginBottom: 4, color: '#c92a2a' },
});
