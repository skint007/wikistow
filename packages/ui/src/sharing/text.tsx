import { Fragment, isValidElement, type ReactNode } from 'react';
import { Name } from '../components/name';
// The instance alone, not the folder's index, which brings in the language
// provider and the API: the vault's store reads this too.
import { textLocale } from '../i18n/format';
import { i18n } from '../i18n/i18n';

/**
 * The `sharing` catalog's text in the language shown, for code outside a
 * component, such as an error's message or a command's progress. Call it
 * when the text is needed, never at module load.
 */
export const sharingT = () => i18n.getFixedT(null, 'sharing');

/**
 * Someone else's name inside a translated sentence: a self-closing tag in
 * the catalog's text (`"Share “<name/>”"`), drawn as `Name` draws it. The
 * name is a prop, not text the sentence is parsed from, so nothing in it
 * can read as markup.
 */
export const Named = ({ text }: { text: string }) => <Name>{text}</Name>;

/**
 * Nodes drawn inside a translated sentence at a self-closing tag
 * (`"for <names/>."`), such as a list of names. A tag's own children are
 * dropped where it closes itself, so the nodes go in as a prop.
 */
export const Nodes = ({ nodes }: { nodes: ReactNode }) => <>{nodes}</>;

/**
 * Things drawn, such as names, joined as a list in the language of the
 * sentence around them ("a, b, and c"; "a、b、c"), for a `Nodes` tag. Each
 * item keeps its own key, so one moved by a change is the same node.
 */
export function listedIn(items: readonly ReactNode[]): ReactNode[] {
  const format = new Intl.ListFormat(textLocale(), { type: 'conjunction' });
  let next = 0;
  return format.formatToParts(items.map((_, i) => String(i))).map((part, i) => {
    if (part.type !== 'element') return <Fragment key={`, ${i}`}>{part.value}</Fragment>;
    const index = next++;
    const item = items[index];
    const key = isValidElement(item) && item.key !== null ? `: ${item.key}` : `# ${index}`;
    return <Fragment key={key}>{item}</Fragment>;
  });
}
