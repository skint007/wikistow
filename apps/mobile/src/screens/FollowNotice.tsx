// The one-time notice that a contact replaced their keys, on the phone
// (#1262), as the web's `FollowNotice` (`packages/ui/src/sharing/
// follow-notice.tsx`, protocol section 8.4): the phone followed a chain of
// statements, signed with the key it had, to their new key, unchecked. It
// shows the key they had and the new one (`FollowDetails`, #1265), once on
// every device, until the person says OK, or **Not them?**, which declines
// the new key. Closing it otherwise puts it away until the vault next opens.
// Shown again from where the person appears (`showFollow`).
import type { FollowedEntry, IdentityId } from '@wikistow/client';
import { nextFollow } from '../owner-work';
import { followKey } from '@wikistow/client/sharing-model';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import type { Words } from '../words';
import { FollowDetails, followsQuery, OwedDeclineNotice } from './ReplacedKeys';
import type { RotationTools } from './VaultPanel';

// The follow someone asked to see again, from where that person appears.
let asked: IdentityId | null = null;
const listeners = new Set<() => void>();
const setAsked = (id: IdentityId | null) => {
  asked = id;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Show again the details of a follow of `id`: both keys, and **Not them?** */
export const showFollow = (id: IdentityId) => setAsked(id);

export function FollowNotice({
  words,
  rotation,
  held,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  /** Another notice shows: this waits, as iOS shows one sheet at a time. */
  held: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const { data: follows } = useQuery(followsQuery(rotation));
  const again = useSyncExternalStore(subscribe, () => asked);
  // The follow on screen stays there, through a decline that takes it out
  // of the record, until the person closes it.
  const [open, setOpen] = useState<FollowedEntry | null>(null);
  // Notices put away in this session, until the record says they were seen;
  // one closed without OK comes back once the vault opens again.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // iOS: put away, and still leaving the screen. The next is shown only
  // once it has gone, as iOS won't show a sheet while another leaves.
  const [leaving, setLeaving] = useState(false);
  const next = nextFollow(follows, again, closed);
  useEffect(() => {
    if (!open && !held && next) setOpen(next);
  }, [open, held, next]);
  const gone = () => {
    setLeaving(false);
    setOpen(null);
  };
  // Asked for someone the record no longer follows: nothing to show again.
  useEffect(() => {
    if (again && follows && !follows.some((entry) => entry.from.identity.id === again)) {
      setAsked(null);
    }
  }, [again, follows]);
  if (!open) return null;
  return (
    <FollowDetails
      key={followKey(open)}
      words={words}
      rotation={rotation}
      follow={open}
      openInBrowser={openInBrowser}
      server={server}
      onDone={() => {
        setClosed((before) => new Set(before).add(followKey(open)));
        setAsked(null);
        if (Platform.OS === 'ios') setLeaving(true);
        else gone();
      }}
      visible={!leaving}
      onDismissed={gone}
    />
  );
}

/**
 * The notices about keys shown over the tabs: a decline's owed warnings
 * first (#1265), then the one-time notices of keys replaced, one at a time.
 */
export function KeyNotices({
  words,
  rotation,
  confirmed,
  openInBrowser,
  server,
}: {
  words: Words;
  rotation: RotationTools;
  confirmed: boolean;
  openInBrowser: (url: string) => Promise<void>;
  server: string;
}) {
  const [owedShowing, setOwedShowing] = useState(false);
  return (
    <>
      <OwedDeclineNotice
        words={words}
        ctx={rotation.ctx}
        client={rotation.client}
        declined={rotation.declined}
        confirmed={confirmed}
        openInBrowser={openInBrowser}
        server={server}
        onShowing={setOwedShowing}
      />
      <FollowNotice
        words={words}
        rotation={rotation}
        held={owedShowing}
        openInBrowser={openInBrowser}
        server={server}
      />
    </>
  );
}
