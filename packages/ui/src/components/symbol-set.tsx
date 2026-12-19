import { symbolSet } from '@wikistow/client/symbols';
import { Icon, type LucideIconData } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

// Every icon in the set, read from Lucide's own files, which hold each
// icon's name and older names beside its drawing. The package lists icons
// otherwise only as components, named in another case, or as one import
// each, which would split the set into a chunk per icon.
const modules = import.meta.glob<{ __iconData?: LucideIconData }>(
  ['../../node_modules/lucide-react/dist/esm/icons/*.mjs', '!**/index.mjs'],
  { eager: true },
);

const SET = symbolSet(Object.values(modules).map((module) => module.__iconData));

/** The icons a search of the Icons tab finds. */
export const findSymbols = SET.find;

/** The drawing of the icon `name`, by its name or an older one, if the set has it. */
export const symbolData = SET.get;

/** An icon of the set in the text colour (`SymbolIcon`), or `fallback` for a name the set doesn't have. */
export default function DrawnSymbol({
  name,
  fallback,
  label,
  className,
}: {
  name: string;
  fallback: ReactNode;
  label?: string | undefined;
  className?: string | undefined;
}) {
  const data = symbolData(name);
  if (!data) return fallback;
  return (
    <Icon
      icon={data}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      strokeWidth={1.75}
      className={cn('size-[1.2em] shrink-0 text-foreground', className)}
    />
  );
}
