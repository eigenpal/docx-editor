import { sqlStore } from '../sql.mjs';

export async function open(command) {
  const mysql = (query) => command('mysql', '-uroot', '-BN', 'lab', '-e', query);
  await mysql(
    'CREATE TABLE rooms (id VARBINARY(255) PRIMARY KEY, manifest BLOB NOT NULL) ENGINE=InnoDB'
  );
  return sqlStore(
    mysql,
    'ON DUPLICATE KEY UPDATE id=id',
    (query) => `${query}; SELECT ROW_COUNT()`
  );
}
