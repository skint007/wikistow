import { Alert } from 'react-native';
import type { Words } from '../words';

/** Say `text`, and go on once it is read. */
export const tell = (words: Words, title: string, text?: string): Promise<void> =>
  new Promise((resolve) => {
    Alert.alert(title, text, [{ text: words.share.ok, onPress: () => resolve() }], {
      cancelable: true,
      onDismiss: () => resolve(),
    });
  });

/** Ask whether to go on and lose edits that couldn't be saved: true to go on, by `go`. */
export const askToDrop = (
  words: Words,
  question: string,
  go: string = words.edit.discard,
  title: string = words.edit.error,
): Promise<boolean> =>
  new Promise((resolve) => {
    Alert.alert(
      title,
      question,
      [
        { text: words.edit.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: go, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
