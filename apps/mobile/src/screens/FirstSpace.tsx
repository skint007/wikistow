// The open vault's line when the first space its setup owes wasn't made
// (#1299), with Try again. Drawn in the open app, so a space made here shows
// in Pages at once.
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';

export function FirstSpaceRetry({
  words,
  retry,
}: {
  words: Words;
  /** Make the space again: true once it is made. */
  retry: () => Promise<boolean>;
}) {
  const queries = useQueryClient();
  const [busy, setBusy] = useState(false);
  const again = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await retry())) return;
      // A load still running would be reused: given up first, then loaded again.
      await queries.cancelQueries({ queryKey: ['spaces'] });
      await queries.invalidateQueries({ queryKey: ['spaces'] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Problem>{filled(words.vaultSetup.spaceNotMade, { name: words.spaces.personal })}</Problem>
      <Button
        testID="first-space-retry"
        quiet
        label={words.unlock.retry}
        busy={busy}
        onPress={() => void again()}
      />
    </>
  );
}
