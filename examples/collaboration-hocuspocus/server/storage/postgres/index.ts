import { Pool } from 'pg';
import { roomStorage } from './room-storage.ts';

export function postgresPool(url: string) {
  const pool = new Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
  });
  // An idle connection can fail while no query is waiting for its error.
  pool.on('error', () => console.warn('PostgreSQL connection lost. Check the room database.'));
  return pool;
}

export async function openPostgres(url: string) {
  const pool = postgresPool(url);
  try {
    // Readiness never provisions a schema or changes an existing table.
    await pool.query('select name, state, docx, digest, previous from collaboration_rooms limit 0');
  } catch {
    await pool.end();
    throw new Error(
      'Check COLLAB_POSTGRES_URL and the collaboration_rooms schema. Run init:postgres once for a new database.'
    );
  }
  return {
    storage: roomStorage(pool),
    async known(name: string) {
      const result = await pool.query('select 1 from collaboration_rooms where name = $1', [name]);
      return result.rowCount === 1;
    },
    close: () => pool.end(),
  };
}
