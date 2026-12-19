// The icon set, Lucide, on the phone (#1363), as the web offers it
// (`packages/ui/src/components/symbol-set.tsx`): read from the same
// package's files, which hold each icon's name and older names beside its
// drawing, through Metro's `require.context`, as the web reads them through
// Vite's glob. Only their data is used: the phone draws it natively
// (`screens/Picture.tsx`), and as markup in the reader (`symbolSvg`).
// Metro only, so Node's tests leave it out; the set's logic is the
// client's (`@wikistow/client/symbols`).
import { symbolSet, type SymbolData, type SymbolSet } from '@wikistow/client/symbols';

type Files = { keys(): string[]; (id: string): unknown };

// Each icon's file, but the package's list of them.
const files = (require as unknown as { context: (...args: unknown[]) => Files }).context(
  '../node_modules/lucide-react/dist/esm/icons',
  false,
  /^\.\/(?!index\.mjs$)[^/]+\.mjs$/,
);

let set: SymbolSet | null = null;

/** The set, read on first use: about 2,000 icons. */
export function symbols(): SymbolSet {
  set ??= symbolSet(
    files.keys().map((key) => (files(key) as { __iconData?: SymbolData }).__iconData),
  );
  return set;
}
