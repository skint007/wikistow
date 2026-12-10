import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { runChecks } from '../checks';

/** What the log's lines start with, so a script can pick them out. */
const TAG = 'WS1014';

/**
 * The checks that the shared client library and the native libsodium work on
 * this phone (docs/mobile.md#the-checks), run once and written out. Reached
 * by the link `wikistow://checks`, which is how CI and a developer open it.
 */
export function ChecksScreen() {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    void runChecks((line) => {
      // The device's log is how a script reads what the checks found.
      // oxlint-disable-next-line no-console
      console.log(`${TAG} ${line}`);
      setLines((before) => [...before, line]);
    });
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.container}>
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
