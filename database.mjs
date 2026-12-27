import { AsyncLocalStorage } from 'node:async_hooks';

const adapters = new WeakMap();

export function asStore(sqlite) {
  if (sqlite.dialect) return sqlite;
  if (adapters.has(sqlite)) return adapters.get(sqlite);

  const owner = new AsyncLocalStorage();
  let tail = Promise.resolve();
  function schedule(work) {
    if (owner.getStore()?.active) return Promise.resolve().then(work);
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  }
  const adapter = {
    dialect: 'sqlite',
    exec(sql) { return schedule(() => sqlite.exec(sql)); },
    prepare(sql) {
      let statement;
      return Object.fromEntries(['all','get','run'].map(method => [method, (...args) =>
        schedule(() => (statement ??= sqlite.prepare(sql))[method](...args))]));
    },
    transaction(work) {
      const state = { active: true };
      return schedule(() => owner.run(state, async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const result = await work();
          sqlite.exec('COMMIT');
          return result;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        } finally { state.active = false; }
      }));
    },
    close: () => schedule(() => sqlite.close())
  };
  adapters.set(sqlite, adapter);
  return adapter;
}

function positional(sql) {
  let parameter = 0;
  return sql.replace(/'(?:[^']|'')*'|\?/g, token => token === '?' ? '$' + ++parameter : token);
}

export async function postgresStore(connectionString, clientFactory) {
  if (!clientFactory) {
    const { Pool, types } = await import('pg');
    types.setTypeParser(20, value => Number(value));
    clientFactory = settings => new Pool(settings);
  }
  let address;
  try { address = new URL(connectionString); }
  catch { throw new Error('DATABASE_URL must be a valid PostgreSQL URL.'); }
  if (!['postgres:', 'postgresql:'].includes(address.protocol)) throw new Error('DATABASE_URL must use PostgreSQL.');
  const local = ['localhost','127.0.0.1','[::1]'].includes(address.hostname);
  const allowPlaintext = address.searchParams.get('sslmode') === 'disable' &&
    (local || process.env.NODE_ENV !== 'production' && address.hostname === 'postgres');
  for (const key of ['sslmode','sslcert','sslkey','sslrootcert']) address.searchParams.delete(key);
  const pool = clientFactory({
    connectionString: address.href,
    ssl: allowPlaintext ? false : { rejectUnauthorized: true },
    max: 6,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 6000
  });
  pool.on?.('error', () => console.error(JSON.stringify({ level: 'error', event: 'postgres_connection_error' })));
  const transaction = new AsyncLocalStorage();
  const query = (sql, args) => (transaction.getStore() ?? pool).query(sql, args);
  const store = {
    dialect: 'postgres',
    exec: sql => query(sql),
    prepare(sql) {
      const statement = positional(sql);
      return {
        async all(...args) { return (await query(statement,args)).rows; },
        async get(...args) { return (await query(statement,args)).rows[0]; },
        async run(...args) {
          const result = await query(statement,args);
          return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
        }
      };
    },
    async transaction(work, { readOnly = false } = {}) {
      if (transaction.getStore()) throw new Error('Nested storage transaction');
      const client = await pool.connect();
      try {
        await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        const result = await transaction.run(client, work);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    close: () => pool.end()
  };
  await store.exec(`
    CREATE OR REPLACE FUNCTION krikbuzz_json_extract(value TEXT, path TEXT)
    RETURNS TEXT LANGUAGE SQL IMMUTABLE STRICT AS $$
      SELECT CASE elem WHEN 'true' THEN '1' WHEN 'false' THEN '0' ELSE elem END
      FROM (SELECT value::jsonb #>> string_to_array(replace(replace(substring(path from 3),'[','.'),']',''), '.') AS elem) data
    $$;
  `);
  return store;
}

export function jsonField(db, expression, path) {
  return (db.dialect === 'postgres' ? 'krikbuzz_json_extract' : 'json_extract') + '(' + expression + ",'" + path + "')";
}
