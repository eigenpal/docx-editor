// The probe generates every key and value as a hex string. No application input.
export function sqlStore(sql, onConflict, count) {
  return {
    read: (id) => sql(`SELECT manifest FROM rooms WHERE id='${id}'`),
    write(id, before, after) {
      const query = before
        ? `UPDATE rooms SET manifest='${after}' WHERE id='${id}' AND manifest='${before}'`
        : `INSERT INTO rooms VALUES ('${id}','${after}') ${onConflict}`;
      return sql(count(query));
    },
  };
}
