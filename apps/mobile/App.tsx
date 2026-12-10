import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { runChecks } from './src/checks';

/** What the log's lines start with, so a script can pick them out. */
const TAG = 'WS1014';

export default function App() {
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
      <StatusBar style="auto" />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 64 },
  line: { fontSize: 13, marginBottom: 4 },
  failed: { fontSize: 13, marginBottom: 4, color: '#c92a2a' },
});
