// A session the database ends, as pg_terminate_backend,
// idle_in_transaction_session_timeout or a dropped socket does, and what
// postgres.js 3.4 got wrong about it. patches/postgres@3.4.9.patch fixes each:
// - A transaction's rollback went to the socket it had already let go of,
//   which threw outside any promise and stopped the whole process (#1072).
// - The ended session's statement and error reply stayed on the connection,
//   so the next session's first statement failed with the old error, and
//   sql.end() waited for good (#1087).
// - A transaction's statements queued behind a full connection never
//   settled (#1093).
// - A socket that errored before it closed left the statements sent in
//   between, such as the rollback, on the connection. They never settled,
//   and the pool stalled after the next session's first statement (#1161).
// - A cursor whose callback came back after its session ended wrote to the
//   next session, or with the first fix, read a cleared statement (#1087).
import net from 'node:net';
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

/**
 * A pool of its own, and a promise kept once it sees a session end. `options`
 * is typed loosely: postgres.js's types leave out `socket` and `max_pipeline`.
 */
function pool(options: Record<string, unknown> = {}) {
  let sessionEnded!: () => void;
  const ended = new Promise<void>((resolve) => (sessionEnded = resolve));
  const settings = { max: 2, onnotice: () => {}, onclose: () => sessionEnded(), ...options };
  const sql = postgres(testDb.url, settings);
  // Without waiting: a failed test can leave a statement running.
  onTestFinished(() => sql.end({ timeout: 0 }));
  return { sql, ended };
}

const terminate = (pid: number) =>
  withAdmin((admin) => admin`select pg_terminate_backend(${pid}, 5000)`);

/** Until the session is inside pg_sleep, which a busy runner can delay past the default second. */
const sleeping = (pid: () => number) =>
  expect
    .poll(
      () =>
        withAdmin(
          (admin) => admin`select 1 from pg_stat_activity
            where pid = ${pid()} and wait_event = 'PgSleep'`,
        ),
      { timeout: 15_000 },
    )
    .toHaveLength(1);

const outcome = (statement: Promise<unknown>) =>
  statement.then(
    () => 'ran',
    (error: unknown) => error,
  );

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
      statement.resolve(outcome(tx`select 1`));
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
      statement = outcome(tx`select pg_sleep(60)`);
      await statement;
    });
    transaction.catch(() => {});
    await sleeping(() => pid);
    await terminate(pid);

    await expect(transaction).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await statement).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it('fails its rollback when the socket errors before it closes', async () => {
    // A reset, as a dropped network or proxy gives, fails the statement on
    // the socket's error event and closes it on a later turn. In between, a
    // statement from the callback and the scope's rollback still reach the
    // connection. A savepoint's scope, unlike the transaction's, waits for
    // its rollback, so its own outcome shows whether the rollback settled.
    let socket!: net.Socket;
    const { sql } = pool({
      max: 1,
      socket: ({ host, port }: { host: string[]; port: number[] }) =>
        (socket = net.connect(port[0]!, host[0])),
    });
    let pid = 0;
    let statement!: Promise<unknown>;
    let savepoint!: Promise<unknown>;
    const late = Promise.withResolvers<unknown>();
    const transaction = sql.begin(async (tx) => {
      [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
      const inner = tx.savepoint(async (sp) => {
        const sleep = sp`select pg_sleep(60)`;
        statement = outcome(sleep);
        try {
          await sleep;
        } finally {
          late.resolve(outcome(sp`select 1 as late`));
        }
      });
      savepoint = outcome(inner);
      await inner;
    });
    transaction.catch(() => {});
    await sleeping(() => pid);
    // The reset leaves the old session asleep in Postgres.
    onTestFinished(async () => {
      await terminate(pid);
    });
    socket.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));

    await expect(transaction).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await statement).toMatchObject({ code: 'ECONNRESET' });
    // Its error names its own statement, not the one the reset failed.
    expect(await late.promise).toMatchObject({
      code: 'CONNECTION_CLOSED',
      query: 'select 1 as late',
    });
    expect(await savepoint).toMatchObject({ code: 'CONNECTION_CLOSED' });
    // Unpatched, the late statement and the rollback stayed on the
    // connection, and the pool stalled after the reopened session's first
    // statement: the next one waited for good.
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
    expect(await sql`select 2 as two`).toEqual([{ two: 2 }]);
  });

  it('fails the statements queued behind a full connection', async () => {
    // One statement in flight fills the connection, so the third waits in
    // the transaction's own queue. A describe-first statement, or more than
    // the default 100 in flight, fills it the same way.
    const { sql } = pool({ max_pipeline: 1 });
    let pid = 0;
    let statements: Promise<unknown>[] = [];
    const transaction = sql.begin(async (tx) => {
      [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
      statements = [tx`select pg_sleep(60)`, tx`select 1`, tx`select 2`].map(outcome);
      await Promise.all(statements);
    });
    transaction.catch(() => {});
    await sleeping(() => pid);
    await terminate(pid);

    await expect(transaction).rejects.toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await Promise.all(statements)).toMatchObject([
      { code: 'CONNECTION_CLOSED' },
      { code: 'CONNECTION_CLOSED' },
      { code: 'CONNECTION_CLOSED' },
    ]);
  });
});

describe('a pooled session the database ends mid-statement', () => {
  // One connection, so the next statement reopens the same one.
  it('fails only that statement, not the next one', async () => {
    const { sql } = pool({ max: 1 });
    const [{ pid }] = await sql<[{ pid: number }]>`select pg_backend_pid() as pid`;
    // Partway through its rows: rows over the server's 8 kB send buffer go
    // out at once, so two have arrived when the third row's sleep starts.
    const statement = outcome(
      sql`select g, repeat('x', 20000) as pad, pg_sleep(case when g = 3 then 60 else 0 end)
        from generate_series(1, 4) g`,
    );
    await sleeping(() => pid);
    await terminate(pid);

    expect(await statement).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it('lets the pool end without a timeout', async () => {
    const { sql } = pool({ max: 1 });
    const [{ pid }] = await sql<[{ pid: number }]>`select pg_backend_pid() as pid`;
    const statement = outcome(sql`select pg_sleep(60)`);
    await sleeping(() => pid);
    await terminate(pid);
    expect(await statement).toMatchObject({ code: 'CONNECTION_CLOSED' });

    // Unpatched, this waited for the ended statement for good.
    await sql.end();
  });

  it('ends a COPY under way, and the pool carries on', async () => {
    // A copy's statement has already settled with its stream, so the #1161
    // fix must not take it for one the socket's error event failed.
    const { sql } = pool({ max: 1 });
    const [{ pid }] = await sql<[{ pid: number }]>`select pg_backend_pid() as pid`;
    // Rows over the server's 8 kB send buffer go out at once, so the copy
    // has started, and its stream is open, when the third row's sleep starts.
    const stream = await sql`copy (
      select g, repeat('x', 20000), pg_sleep(case when g = 3 then 60 else 0 end)
      from generate_series(1, 4) g
    ) to stdout`.readable();
    const failed = new Promise<unknown>((resolve) => stream.on('error', resolve));
    stream.resume();
    await sleeping(() => pid);
    await terminate(pid);

    // A busy session closes cleanly, so this is the close, not a reset.
    expect(await failed).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it('opens the next session when the socket closed with a statement unwritten', async () => {
    let socket!: net.Socket;
    // A short connect_timeout, so a startup that is never sent fails the test
    // with CONNECT_TIMEOUT instead of running past the test's own timeout.
    const { sql } = pool({
      max: 1,
      connect_timeout: 5,
      socket: ({ host, port }: { host: string[]; port: number[] }) =>
        (socket = net.connect(port[0]!, host[0])),
    });
    await sql`select 1`;

    // postgres.js writes a statement on the next turn of the event loop. A
    // statement sent from a setImmediate callback, on the turn its socket
    // closes, is still unwritten when the close arrives.
    const statement = sql`select 2`;
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        void statement.execute();
        socket.destroy();
        resolve();
      }),
    );

    expect(await outcome(statement)).toMatchObject({ code: 'CONNECTION_CLOSED' });
    expect(await sql`select 3 as three`).toEqual([{ three: 3 }]);
  });
});

describe('a cursor whose session the database ends while its callback runs', () => {
  /** A one-connection pool with a cursor waiting in its callback, whose session has ended. */
  async function endedCursor() {
    const { sql, ended } = pool({ max: 1 });
    const [{ pid }] = await sql<[{ pid: number }]>`select pg_backend_pid() as pid`;
    const called = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<typeof sql.CLOSE>();
    const cursor = outcome(
      sql`select g from generate_series(1, 10) g`.cursor(1, () => {
        called.resolve();
        return resume.promise;
      }),
    );
    await called.promise;
    await terminate(pid);
    await ended;
    return { sql, cursor, resume: () => resume.resolve(sql.CLOSE) };
  }

  // Ending a session idle in a suspended portal closes its socket here, and
  // resets it in CI's Postgres container. Either way the cursor fails.
  const lost = { code: expect.stringMatching(/^(CONNECTION_CLOSED|ECONNRESET)$/) };

  it('fails, and its callback returning with nothing under way does nothing', async () => {
    const { sql, cursor, resume } = await endedCursor();
    resume();

    expect(await cursor).toMatchObject(lost);
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it('fails, and its callback returning leaves the next session’s statements alone', async () => {
    const { sql, cursor, resume } = await endedCursor();
    // A statement that waits on a lock this other session holds, so it is
    // under way on the reopened connection when the callback returns.
    const holder = postgres(testDb.url, { max: 1, onnotice: () => {} });
    onTestFinished(() => holder.end({ timeout: 0 }));
    await holder`select pg_advisory_lock(1087)`;
    const next = sql`select pg_advisory_xact_lock(1087), 1 as one`.execute();
    await expect
      .poll(
        () =>
          withAdmin(
            (admin) => admin`select 1 from pg_stat_activity
              where wait_event_type = 'Lock' and query like '%pg_advisory_xact_lock(1087)%'`,
          ),
        { timeout: 15_000 },
      )
      .toHaveLength(1);

    resume();
    expect(await cursor).toMatchObject(lost);
    // Once the callback's continuation has run. Unpatched, it wrote a Close
    // behind `next`, and its reply settled whichever statement came next.
    await new Promise((resolve) => setImmediate(resolve));
    const after = sql`select 2 as two`.execute();
    await holder`select pg_advisory_unlock(1087)`;
    expect(await next).toMatchObject([{ one: 1 }]);
    expect(await after).toEqual([{ two: 2 }]);
  });
});

describe('a statement that fails after sending rows', () => {
  it('leaves the next statement on its connection its own rows', async () => {
    const { sql } = pool({ max: 1 });
    // Division by zero on the third row, after two rows over the send buffer.
    await expect(
      sql`select 1 / (3 - g) as v, repeat('x', 20000) as pad from generate_series(1, 4) g`,
    ).rejects.toMatchObject({ code: '22012' });

    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });
});
