// A plugin whose page access narrows starts afresh on the phone (#1470).
// The web's runtime keeps the same activation when only access changes, and
// tells it `index.changed`. A phone page instead redraws only what changed,
// so a block, a page or a search view that already read a page the plugin
// may no longer read would keep showing it. So the page sets the plugins
// once without it, which ends it and what it drew, then with it again,
// which starts it as a new version would.
import { accessNarrows } from '@wikistow/client/plugin-manage';
import type { PluginScope } from '@wikistow/contracts';

type Entry = {
  plugin: { manifest: { id: string }; key: string };
  access: PluginScope[];
  /** The app's count of its narrowings (`PhonePlugin.restart` there). */
  restart?: number;
};

/**
 * The set to give before `next`, without each plugin that ran in `current`
 * at the same version and whose page access narrows in `next`, or that the
 * app says to run afresh (`restart`); null when none does.
 */
export function withoutNarrowed<S extends { plugins: Entry[] }>(
  current: S | null,
  next: S | null,
): S | null {
  if (!current || !next) return null;
  const narrowed = new Set(
    next.plugins.flatMap(({ plugin, access, restart }) => {
      const was = current.plugins.find((each) => each.plugin.manifest.id === plugin.manifest.id);
      // Narrowed since, or the app saw it narrow in between, as after a
      // widening it read under and a narrowing back.
      return was &&
        was.plugin.key === plugin.key &&
        (accessNarrows(was.access, access) || (was.restart ?? 0) !== (restart ?? 0))
        ? [plugin.manifest.id]
        : [];
    }),
  );
  if (narrowed.size === 0) return null;
  return {
    ...next,
    plugins: next.plugins.filter(({ plugin }) => !narrowed.has(plugin.manifest.id)),
  };
}

/**
 * Each plugin version's count of writes this minute (`make`), kept for the
 * page's life, which every activation of it counts against: one started
 * afresh as its page access narrowed counts on, its settings and inserts
 * alike, as the app's caller does and as one activation would.
 */
export function writesKept(make: () => () => void) {
  const kept = new Map<string, () => void>();
  return (plugin: { manifest: { id: string }; key: string }) => {
    const key = `${plugin.manifest.id}/${plugin.key}`;
    let write = kept.get(key);
    if (!write) {
      write = make();
      kept.set(key, write);
    }
    return write;
  };
}
