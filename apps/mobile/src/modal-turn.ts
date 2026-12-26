// A question asked as the last one still closes (#1618). iOS won't present
// a modal while the one before is being dismissed, and React Native then
// takes it as shown, so nobody could answer it: it waits until the last one
// has gone. Nothing here names the phone, so it runs in Node's tests.

export class ModalTurn {
  /** On the screen, from `shown` to `dismissed`. */
  #up = false;
  #closing = false;
  #next: (() => void) | null = null;

  /** The modal finished opening (`onShow`). Never told, as on Android, nothing waits. */
  shown() {
    this.#up = true;
  }

  /** It is asked to close. One that never finished opening closes with no word (`onDismiss`), so isn't waited for. */
  closes() {
    this.#closing = this.#up;
    this.#next = null;
  }

  /** `show` a question: now, or once the one closing has gone, the last asked only. */
  open(show: () => void) {
    if (this.#closing) this.#next = show;
    else show();
  }

  /** It has gone (`onDismiss`): what waited shows. */
  dismissed() {
    this.#up = false;
    this.#closing = false;
    const next = this.#next;
    this.#next = null;
    next?.();
  }
}
