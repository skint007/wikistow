import type { pluginRoutes } from '@wikistow/contracts';
import type { Manifest } from '@wikistow/plugin-sdk/manifest';
import { sql } from 'drizzle-orm';
import type { Catalog } from '@wikistow/client/plugin-catalog';
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { timestamptz } from './helpers.ts';
import { users } from './users.ts';

/**
 * The plugin library (ADR 0002): one row per plugin ID, owned by the
 * account that uploaded it first, or, `fromCatalog`, by the public plugin
 * catalog (#780), with no owner here. Plain text, as the server serves it.
 * `visibility` is the owner's choice (ADR 0004): a private plugin is
 * listed only to its owner and to people who name one of its hashes. A
 * catalog plugin is always Shared.
 */
export const plugins = pgTable(
  'plugins',
  {
    id: text().primaryKey(),
    ownerId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    fromCatalog: boolean().notNull().default(false),
    /** A catalog plugin's author's name, GitHub login and repository, as the catalog last said them. */
    authorName: text(),
    authorLogin: text(),
    repo: text(),
    visibility: text().$type<pluginRoutes.PluginVisibility>().notNull().default('shared'),
    createdAt: timestamptz().notNull().defaultNow(),
  },
  (table) => [
    check('plugins_visibility', sql`${table.visibility} in ('shared', 'private')`),
    check(
      'plugins_owner',
      sql`case when ${table.fromCatalog} then ${table.ownerId} is null and ${table.visibility} = 'shared' else ${table.ownerId} is not null end`,
    ),
  ],
);

/**
 * The plugin catalog as this server last followed it (#780): one row,
 * the catalog's address and the `catalog.json` read from it, every
 * signature checked, and the lease of the run following it.
 */
export const pluginCatalog = pgTable(
  'plugin_catalog',
  {
    id: smallint().primaryKey().default(1),
    url: text().notNull(),
    catalog: jsonb().$type<Catalog>().notNull(),
    /** When it was last read; the start of time before the first run that read it. */
    fetchedAt: timestamptz().notNull().defaultNow(),
    /**
     * The run following it now, by its token, until when: one run at a
     * time, whatever number of servers share the database.
     */
    leaseToken: text(),
    leaseUntil: timestamptz().notNull().defaultNow(),
  },
  (table) => [check('plugin_catalog_one', sql`${table.id} = 1`)],
);

/**
 * Catalog plugins, or versions of them, an administrator removed here,
 * which following the catalog brings back no more. `hash` null is the
 * whole plugin.
 */
export const pluginCatalogSkips = pgTable(
  'plugin_catalog_skips',
  {
    pluginId: text().notNull(),
    hash: text(),
    createdAt: timestamptz().notNull().defaultNow(),
  },
  (table) => [
    unique('plugin_catalog_skips_unique').on(table.pluginId, table.hash).nullsNotDistinct(),
  ],
);

/**
 * A plugin's uploaded versions, by the SHA-256 of their files, which are
 * stored under `BLOB_DIR/plugins/<hash>/` (`filePluginStore`). A version
 * never changes; it is only removed.
 */
export const pluginVersions = pgTable(
  'plugin_versions',
  {
    hash: text().primaryKey(),
    pluginId: text()
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    manifest: jsonb().$type<Manifest>().notNull(),
    /** Every file's path, sorted: what a download needs to check the hash. */
    files: jsonb().$type<string[]>().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    uploadedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /**
     * A catalog version's author, by GitHub login and name, whose key its
     * signature checked against when it was imported; null for uploads.
     */
    signedByLogin: text(),
    signedByName: text(),
    createdAt: timestamptz().notNull().defaultNow(),
  },
  (table) => [index('plugin_versions_plugin_idx').on(table.pluginId, table.createdAt)],
);
