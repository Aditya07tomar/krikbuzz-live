import { createHash } from 'node:crypto';

const counter = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return count
`;

export function sharedCache(getClient) {
  const key = (group, id) => 'krikbuzz:' + group + ':' + createHash('sha256').update(String(id)).digest('hex');
  async function request(action) {
    const client = getClient();
    if (!client?.isReady) return null;
    let timer;
    try {
      return await Promise.race([
        action(client),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 220); })
      ]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }
  return {
    async get(group, id) {
      const value = await request(client => client.get(key(group,id)));
      if (!value) return null;
      try { return JSON.parse(value); }
      catch { return null; }
    },
    set(group, id, value, seconds) {
      return request(client => client.set(key(group,id), JSON.stringify(value), { expiration: { type: 'EX', value: seconds } }));
    },
    delete(group, id) { return request(client => client.del(key(group,id))); },
    async limit(group, id, seconds) {
      const value = await request(client => client.eval(counter, { keys: [key(group,id)], arguments: [String(seconds)] }));
      return value == null ? null : Number(value);
    }
  };
}
