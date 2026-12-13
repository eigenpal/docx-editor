import { storageConfig } from '../config.ts';
import { postgresPool } from './index.ts';
import { schema } from './room-storage.ts';

const config = storageConfig(process.env);
if (config.kind !== 'postgres') throw new Error('Set COLLAB_POSTGRES_URL to the example database.');
const pool = postgresPool(config.url);
try {
  await pool.query(schema);
  console.log('Created collaboration_rooms.');
} catch (error) {
  if ((error as { code?: string }).code !== '42P07')
    throw new Error(
      'Cannot create collaboration_rooms. Check COLLAB_POSTGRES_URL and schema permissions.'
    );
  console.log(
    'collaboration_rooms already exists. Verify its columns before you start the server.'
  );
} finally {
  await pool.end();
}
