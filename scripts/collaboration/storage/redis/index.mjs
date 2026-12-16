export function open(command) {
  const redis = (...args) => command('redis-cli', '-e', '--raw', ...args);
  const replace = `if (redis.call('GET',KEYS[1]) or '') ~= ARGV[1] then return 0 end
    redis.call('SET',KEYS[1],ARGV[2]); return 1`;
  return {
    read: (id) => redis('GET', id),
    write: (id, before, after) => redis('EVAL', replace, '1', id, before ?? '', after),
  };
}
