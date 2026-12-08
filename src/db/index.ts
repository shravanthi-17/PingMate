import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 20000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._postgresPool.on('error', (err) => {
      const code = (err as { code?: string })?.code ?? '';
      const msg = err?.message ?? '';
      const isTransientIdleDisconnect =
        code === 'ECONNRESET' ||
        code === 'EPIPE' ||
        code === 'ETIMEDOUT' ||
        code === '57P01' ||
        code === '57P02' ||
        code === '57P03' ||
        /connection terminated unexpectedly|terminating connection|server closed the connection/i.test(
          msg,
        );
      if (isTransientIdleDisconnect) {
        console.warn(
          `[PingMate DB] Idle SQL pool connection closed (${code || msg}); pool will reconnect automatically on next query.`,
        );
        return;
      }
      console.error('Unexpected error on idle SQL pool client:', msg || 'Unknown SQL pool error');
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
