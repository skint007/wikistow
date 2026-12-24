// Steps a race for Postgres's locks one move at a time.
import { sql } from 'drizzle-orm';
import type { TestApp } from './harness.ts';

type Db = Pick<TestApp['db'], 'execute'>;

/** The Postgres backend a transaction runs on. */
export async function backendOf(tx: Db): Promise<number> {
  const [row] = [...(await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`))];
  if (!row) throw new Error('expected a backend');
  return row.pid;
}

/**
 * Until a backend waits for a lock `holder` has, answering which, or
 * `action` settles, answering null. Only a wait for `holder` counts: a
 * commit that sends a NOTIFY waits for any other's in the whole cluster,
 * so a count of everyone waiting can be ahead of the race (#1558).
 */
export async function waitsOn(
  db: Db,
  holder: number,
  action: Promise<unknown>,
): Promise<number | null> {
  let settled = false;
  const done = () => void (settled = true);
  action.then(done, done);
  for (let i = 0; !settled; i++) {
    const [waiter] = [
      ...(await db.execute<{ pid: number }>(sql`
        select pid from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and ${holder}::int = any(pg_blocking_pids(pid))
        limit 1`)),
    ];
    if (waiter) return waiter.pid;
    if (!settled && i > 500) throw new Error(`nothing waits for backend ${holder}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}
