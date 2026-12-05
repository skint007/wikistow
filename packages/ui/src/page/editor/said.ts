import { i18n } from '../../i18n';

/**
 * The `editor` namespace's text in the language shown now, for code with
 * no component to redraw it: DOM an editor builds itself, a session's
 * messages, a dialog's question. Read as it's drawn, never kept from
 * module load.
 */
export const said = i18n.getFixedT(null, 'editor');

/**
 * Text kept to show later, as a session's notices: read each time it's
 * drawn, so it says itself whole in the language shown then.
 */
export type Words = () => string;

/** A transaction's meta, set as the language shown changes: decorations an editor wrote itself are written again. */
export const languageShown = 'wikistow-language-shown';

const relabels = new Set<() => void>();
i18n.on('languageChanged', () => {
  for (const relabel of [...relabels]) relabel();
});

/**
 * Call `relabel` as the language shown changes, until the function this
 * returns is called: for a view an editor drew itself to write its labels
 * again in place, keeping what's typed in it and where the focus is.
 */
export function onLanguage(relabel: () => void): () => void {
  relabels.add(relabel);
  return () => void relabels.delete(relabel);
}
