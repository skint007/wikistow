import { Alert } from 'react-native';
import type { Words } from '../words';

/** Ask whether to go on and lose edits that couldn't be saved: true to go on, by `go`. */
export const askToDrop = (
  words: Words,
  question: string,
  go: string = words.edit.discard,
): Promise<boolean> =>
  new Promise((resolve) => {
    Alert.alert(
      words.edit.error,
      question,
      [
        { text: words.edit.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: go, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
