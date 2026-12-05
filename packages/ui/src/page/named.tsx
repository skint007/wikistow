import { Name } from '@/components/name';

/**
 * A name (`Name`) given as a prop, for `<Trans>`'s components: a component
 * whose tag closes itself keeps its own children there, but an empty name's
 * children would arrive as null, which `Name` can't read.
 */
export function Named({ text }: { text: string }) {
  return <Name>{text}</Name>;
}
