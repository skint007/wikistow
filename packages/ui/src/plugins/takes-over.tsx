import type { InstalledPlugin } from '@wikistow/contracts';
import { blockLanguage, isReplaceable, REGIONS, type Replacements } from '@wikistow/plugin-sdk';
import { fencePart } from '@wikistow/plugin-sdk/manifest';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { useAppPlugins } from './app-plugins';
import { Notice, PaneCard } from './installed-parts';
import { usePlugins, type PluginsSnapshot } from './runtime';
import { refOf, type AnyPluginStore } from './store';
import { i18n, textLocale, useT } from '../i18n';

const listed = (names: string[]) =>
  new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(names);

/** The most parts of the app one plugin's approval gives back (`ownParts`), regions and languages. */
const MAX_OWN_PARTS = 20;

/** The bare fence languages a manifest claims (`fences`), in its order. */
const fencesOf = ({ manifest }: InstalledPlugin) => Object.keys(manifest.fences ?? {});

/**
 * Something enabled plugins take over from the app: a part of it they
 * replace (ADR 0011), or a bare code block language they draw (`fences`,
 * #401). The first plugin in the runtime's order that claims it draws it,
 * unless the person chose otherwise, kept as each plugin's on/off is
 * (`ownParts`).
 */
export type Claim = {
  kind: 'part' | 'fence';
  /** What a plugin's `ownParts` holds for it: the region, or the language's fence part. */
  part: string;
  /** The part of the app (a region), or the language. */
  what: string;
  /** The enabled plugins that claim it, in the runtime's order. */
  claiming: InstalledPlugin[];
  /** The one that draws it, or null: the app's own shows, or the block as code. */
  drawing: InstalledPlugin | null;
  /**
   * The one the runtime draws it with now, or null where none has given a
   * view. For a part of the app that can be a later plugin than `drawing`,
   * whose view failed or was never registered.
   */
  running: InstalledPlugin | null;
};

/** Every claim enabled app plugins make now, parts of the app first, then languages by name. */
export function claimsOf(
  plugins: readonly InstalledPlugin[],
  { blocks, replaced }: Pick<PluginsSnapshot, 'blocks' | 'replaced'>,
): Claim[] {
  // Only app code replaces a part or draws a claimed block.
  const able = plugins.filter((plugin) => plugin.enabled && plugin.level === 'app');
  const parts = Object.keys(REGIONS)
    .filter(isReplaceable)
    .flatMap((region): Claim[] => {
      const claiming = able.filter((plugin) => plugin.manifest.replaces?.includes(region));
      if (claiming.length === 0) return [];
      const drawing = claiming.find((plugin) => !plugin.ownParts.includes(region)) ?? null;
      const drawer = replaced[region]?.pluginId;
      const running = claiming.find((plugin) => plugin.manifest.id === drawer) ?? null;
      return [{ kind: 'part', part: region, what: region, claiming, drawing, running }];
    });
  // Only plugins that draw the block here, running with it registered, can draw the language.
  const draws = (plugin: InstalledPlugin, language: string) => {
    const type = plugin.manifest.fences?.[language];
    // As the runtime takes it: app code's view, not a script's form registered over it.
    return (
      type !== undefined && blocks.get(blockLanguage(plugin.manifest.id, type))?.part === 'app'
    );
  };
  const fences = [...new Set(able.flatMap(fencesOf))]
    .filter((language) => able.some((plugin) => draws(plugin, language)))
    .sort()
    .map((language): Claim => {
      const claiming = able.filter((plugin) => draws(plugin, language));
      // The plugin the runtime draws it with, so a claim whose block never registered isn't named.
      const drawer = blocks.get(language)?.pluginId;
      const drawing = claiming.find((plugin) => plugin.manifest.id === drawer) ?? null;
      return {
        kind: 'fence',
        part: fencePart(language),
        what: language,
        claiming,
        drawing,
        running: drawing,
      };
    });
  return [...parts, ...fences];
}

/** `plugin`'s `ownParts` without the languages its manifest no longer claims, so they don't pile up. */
const current = (plugin: InstalledPlugin) =>
  plugin.ownParts.filter(
    (own) =>
      !own.startsWith(fencePart('')) ||
      fencesOf(plugin).some((language) => fencePart(language) === own),
  );

/**
 * Give what `claim` is for back to the app for each of `own` (the app's
 * own part, or the block as code), and have `chosen` draw it, if given.
 * Choosing one plugin's gives it back from those before it.
 */
async function choose(
  store: AnyPluginStore,
  claim: Claim,
  own: readonly InstalledPlugin[],
  chosen?: InstalledPlugin,
) {
  const held = (plugin: InstalledPlugin) =>
    claim.kind === 'fence' ? current(plugin) : plugin.ownParts;
  for (const plugin of own) {
    if (plugin.ownParts.includes(claim.part)) continue;
    const next = [...held(plugin), claim.part];
    // What an approval keeps: more would make it unreadable.
    if (claim.kind === 'fence' && next.length > MAX_OWN_PARTS)
      throw new Error(
        i18n.t('takesOver.tooMany', {
          ns: 'plugins',
          name: plugin.manifest.name,
          count: MAX_OWN_PARTS,
        }),
      );
    await store.setOwnParts(refOf(plugin), next);
  }
  if (chosen)
    await store.setOwnParts(
      refOf(chosen),
      held(chosen).filter((part) => part !== claim.part),
    );
}

const same = (a: InstalledPlugin) => (b: InstalledPlugin) =>
  a.manifest.id === b.manifest.id && a.library === b.library;

/**
 * What one plugin takes over, in its pane in Settings → Installed: each
 * part of the app it replaces and each code block language it draws, with
 * which plugin draws it now, **Use the app’s own** or **Show as code**,
 * and, where another enabled plugin claims the same one, **Use _plugin_**
 * for each that isn't drawing it. Nothing while it is off, claims nothing,
 * or in safe mode, where nothing replaces anything and every block is code.
 */
export function TakesOver({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useT('plugins');
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const snapshot = usePlugins();
  const [error, setError] = useState<string | null>(null);
  if (snapshot.safeMode) return null;
  const claims = claimsOf(
    snapshot.plugins.map((status) => status.plugin),
    snapshot,
  ).filter((claim) => claim.claiming.some(same(plugin)));
  if (claims.length === 0) return null;

  const act = (claim: Claim, own: readonly InstalledPlugin[], chosen?: InstalledPlugin) =>
    void (async () => {
      setError(null);
      try {
        await choose(pluginStore, claim, own, chosen);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : t('takesOver.failed'));
      }
      await pluginRuntime.refresh();
    })();

  return (
    <PaneCard title={t('takesOver.title')}>
      <ul className="grid gap-2">
        {claims.map((claim) => {
          const { claiming, drawing } = claim;
          const others = claiming.filter((each) => each !== drawing);
          return (
            <li key={claim.part} className="flex flex-wrap items-center gap-2">
              <span className="min-w-48 flex-1 wrap-anywhere">
                {claim.kind === 'part' ? (
                  drawing ? (
                    t('takesOver.partDrawn', {
                      part: t(`replaceable.${claim.what as keyof Replacements}.title`),
                      name: drawing.manifest.name,
                    })
                  ) : (
                    t('takesOver.partOwn', {
                      part: t(`replaceable.${claim.what as keyof Replacements}.title`),
                    })
                  )
                ) : (
                  <>
                    <Trans
                      t={t}
                      i18nKey={drawing ? 'takesOver.fenceDrawn' : 'takesOver.fenceCode'}
                      components={{
                        1: <code>{claim.what}</code>,
                        2: <>{drawing?.manifest.name}</>,
                      }}
                    />
                    {claiming.length > 1 &&
                      ` ${t('takesOver.alsoClaimed', { names: listed(others.map((each) => each.manifest.name)) })}`}
                  </>
                )}
              </span>
              {drawing && (
                <Button size="sm" variant="outline" onClick={() => act(claim, claiming)}>
                  {claim.kind === 'part' ? t('takesOver.useOwn') : t('takesOver.showCode')}
                </Button>
              )}
              {others.map((each) => (
                <Button
                  key={`${each.library}:${each.manifest.id}`}
                  size="sm"
                  variant="outline"
                  // A long name wraps in a narrow pane, where a button's text otherwise can't.
                  className="h-auto min-h-8 max-w-full py-1 text-left wrap-anywhere whitespace-normal"
                  onClick={() => act(claim, claiming.slice(0, claiming.indexOf(each)), each)}
                >
                  {t('takesOver.use', { name: each.manifest.name })}
                </Button>
              ))}
            </li>
          );
        })}
      </ul>
      {error && <FormMessage>{error}</FormMessage>}
    </PaneCard>
  );
}

/**
 * Above the Installed list: one notice for each part of the app or code
 * block language that two or more enabled plugins claim, naming them and
 * which one draws it, with a link to that plugin, whose pane changes it.
 * It names the one the runtime draws it with, whose view shows. None
 * where no plugin draws it: the person chose the app's own or plain code,
 * or none of them has given a view. None in safe mode.
 */
export function ClaimNotices() {
  const { t } = useT('plugins');
  const snapshot = usePlugins();
  if (snapshot.safeMode) return null;
  return claimsOf(
    snapshot.plugins.map((status) => status.plugin),
    snapshot,
  ).map((claim) => {
    // The one whose view shows. None draws it yet, or at all: nothing to say.
    const { claiming, running: drawing } = claim;
    if (claiming.length < 2 || !drawing) return null;
    const names = listed(claiming.map((each) => each.manifest.name));
    const two = claiming.length === 2;
    const key =
      claim.kind === 'part'
        ? two
          ? 'claims.partTwo'
          : 'claims.partMany'
        : two
          ? 'claims.fenceTwo'
          : 'claims.fenceMany';
    return (
      <li key={claim.part}>
        <Notice>
          <Trans
            t={t}
            i18nKey={key}
            values={
              claim.kind === 'part'
                ? { part: t(`replaceable.${claim.what as keyof Replacements}.part`) }
                : {}
            }
            components={{
              1: <code>{claim.what}</code>,
              2: (
                <Link
                  to="/settings/installed/$pluginId"
                  params={{ pluginId: drawing.manifest.id }}
                  className="font-bold text-primary underline"
                >
                  {drawing.manifest.name}
                </Link>
              ),
              3: <>{names}</>,
            }}
          />
        </Notice>
      </li>
    );
  });
}
