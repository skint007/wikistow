// What the You tab's rows hold while the tab is shown (#1526), as a setting
// being changed, or what is shown once: each row has a screen of its own,
// which goes as the person goes back, and what it began must not go with
// it. Another tab takes all of it away.

/** What is held, by name, since the tab was last left. */
export type Held = {
  /** Counts the times the tab was left: what began before the last is over. */
  readonly visit: number;
  readonly values: Readonly<Record<string, unknown>>;
};

export const NOTHING_HELD: Held = { visit: 0, values: {} };

/** The tab was left: nothing stays, and nothing begun before comes back. */
export const left = (held: Held): Held => ({ visit: held.visit + 1, values: {} });

/** `held` with `name` as `value`, unless the tab was left since `visit`, when that began. */
export const holding = (held: Held, visit: number, name: string, value: unknown): Held =>
  held.visit === visit ? { visit, values: { ...held.values, [name]: value } } : held;
