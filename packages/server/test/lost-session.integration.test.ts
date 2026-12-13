// A transaction whose session the database ends, as pg_terminate_backend,
// idle_in_transaction_session_timeout or a dropped socket does. postgres.js
// 3.4 then wrote the transaction's rollback to the socket it had already
// let go of, which threw outside any promise and stopped the whole process
// (#1072). patches/postgres@3.4.9.patch fails the transaction's later
// statements instead.
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vite-plus/test';
import { createTestDatabase } from './database.ts';
import { withAdmin } from './postgres.ts';

let testDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  testDb = await createTestDatabase();
});
// Unless making it failed.
afterAll(() => testDb?.drop());

/** A pool of its own, and a promise kept once it sees a session end. */
function pool() {
  let sessionEnded!: () => void;
  const ended = new Promise<void>((resolve) => (sessionEnded = resolve));
  const sql = postgres(testDb.url, { max: 2, onnotice: () => {}, onclose: () => sessionEnded() });
  // Without waiting: a session ended mid-statement still lists that statement.
  onTestFinished(() => sql.end({ timeout: 0 }));
  return { sql, ended };
}

const terminate = (pid: number) =>
  withAdmin((admin) => admin`select pg_terminate_backend(${pid}, 5000)`);

describe('a transaction whose session the database ends', () => {
  it('fails its next statement, and the pool carries on', async () => {
    const { sql, ended } = pool();
    // The transaction fails once its session ends, while its callback runs
    // on, so the statement's own outcome is what tells.
    const statement = Promise.withResolvers<unknown>();
    const transaction = sql.begin(async (tx) => {
      const [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
      await terminate(pid);
      await ended;
      statement.resolve(
        tx`select 1`.then(
          () => 'ran',
          (error: unknown) => error,
        ),
      );
    });

    await expect(transaction).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await statement.promise).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it('fails while a statement is under way, and the pool carries on', async () => {
    const { sql } = pool();
    let pid = 0;
    let statement!: Promise<unknown>;
    const transaction = sql.begin(async (tx) => {
      [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
      statement = tx`select pg_sleep(60)`.then(
        () => 'ran',
        (error: unknown) => error,
      );
      await statement;
    });
    transaction.catch(() => {});
    // Until the statement runs, which a busy runner can delay past the
    // default second.
    await expect
      .poll(
        () =>
          withAdmin(
            (admin) => admin`select 1 from pg_stat_activity
              where pid = ${pid} and state = 'active' and query like '%pg_sleep%'`,
          ),
        { timeout: 15_000 },
      )
      .toHaveLength(1);
    await terminate(pid);

    await expect(transaction).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await statement).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });
});
