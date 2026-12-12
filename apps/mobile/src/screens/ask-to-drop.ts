import { Alert, Share } from 'react-native';
import type { Words } from '../words';

/** Ask whether to go on and lose edits that couldn't be saved: true to go on. */
export const askToDrop = (words: Words, question: string): Promise<boolean> =>
  new Promise((resolve) => {
    Alert.alert(
      words.edit.error,
      question,
      [
        { text: words.edit.cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: words.edit.discard, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });

/**
 * Offer text that can't be saved, to copy elsewhere (the share sheet),
 * until the person discards it: sharing doesn't say the text was kept.
 */
export const offerCopy = (words: Words, text: string): Promise<void> =>
  new Promise((resolve) => {
    const offer = () =>
      Alert.alert(
        words.edit.error,
        words.edit.leaveUnsaved,
        [
          {
            text: words.edit.copyText,
            onPress: () =>
              void Share.share({ message: text })
                .catch(() => {})
                .then(offer),
          },
          { text: words.edit.discard, style: 'destructive', onPress: () => resolve() },
        ],
        { cancelable: false },
      );
    offer();
  });
