// The names a queue's items start with, which say what each is, so changes
// not sent yet can be counted before anyone unlocks. Nothing here loads
// anything, so the desktop app's main process can count them too (#1883).

/** A change queued offline. */
export const QUEUED_CHANGE = 'e';
/** The account's settings waiting to be sent, one item however many wait. */
export const WAITING_SETTINGS = 's';

/** How many of the items `names` are changes that haven't been sent. */
export const countQueued = (names: readonly string[]): number =>
  names.filter((name) => name.startsWith(QUEUED_CHANGE) || name.startsWith(WAITING_SETTINGS))
    .length;
