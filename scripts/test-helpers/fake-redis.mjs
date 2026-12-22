// A stand-in for Upstash Redis, in memory, for Ask's relay (website/static/api/_lib/ask.js): the few
// commands it uses, answered as Upstash's REST API answers them (HGETALL as [field, value, …], numbers
// for counts). Used by scripts/ask-relay.test.mjs, scripts/ask-places.test.mjs and their local stand-ins.

export function fakeRedis() {
  const data = new Map();
  const ttl = new Map();
  const calls = [];
  const hashAt = (key) => {
    let h = data.get(key);
    if (!(h instanceof Map)) {
      h = new Map();
      data.set(key, h);
    }
    return h;
  };
  const setAt = (key) => {
    let s = data.get(key);
    if (!(s instanceof Set)) {
      s = new Set();
      data.set(key, s);
    }
    return s;
  };
  const count = (key, by) => {
    const n = Number(data.get(key) || 0) + by;
    data.set(key, String(n));
    return n;
  };
  const ops = {
    GET: key => (data.has(key) && !(data.get(key) instanceof Map) ? data.get(key) : null),
    SET: (key, value, ...how) => {
      if (how.includes('NX') && data.has(key)) return null;
      data.set(key, String(value));
      if (how.includes('EX')) ttl.set(key, Number(how[how.indexOf('EX') + 1]));
      return 'OK';
    },
    INCR: key => count(key, 1),
    DECR: key => count(key, -1),
    EXPIRE: (key, seconds) => {
      if (!data.has(key)) return 0;
      ttl.set(key, Number(seconds));
      return 1;
    },
    DEL: (...keys) => keys.reduce((n, key) => n + (data.delete(key) ? 1 : 0), 0),
    HGETALL: (key) => {
      const h = data.get(key);
      return h instanceof Map ? [...h].flat() : [];
    },
    HGET: (key, field) => {
      const h = data.get(key);
      return h instanceof Map && h.has(field) ? h.get(field) : null;
    },
    HDEL: (key, ...fields) => {
      const h = data.get(key);
      return h instanceof Map ? fields.reduce((n, f) => n + (h.delete(f) ? 1 : 0), 0) : 0;
    },
    SADD: (key, ...members) => {
      const s = setAt(key);
      const before = s.size;
      for (const m of members) s.add(m);
      return s.size - before;
    },
    SREM: (key, ...members) => {
      const s = data.get(key);
      return s instanceof Set ? members.reduce((n, m) => n + (s.delete(m) ? 1 : 0), 0) : 0;
    },
    SCARD: key => (data.get(key) instanceof Set ? data.get(key).size : 0),
    SISMEMBER: (key, member) => (data.get(key) instanceof Set && data.get(key).has(member) ? 1 : 0),
    HSET: (key, ...pairs) => {
      const h = hashAt(key);
      let added = 0;
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        if (!h.has(pairs[i])) added++;
        h.set(pairs[i], String(pairs[i + 1]));
      }
      return added;
    },
    HSETNX: (key, field, value) => {
      const h = hashAt(key);
      if (h.has(field)) return 0;
      h.set(field, String(value));
      return 1;
    },
    HINCRBY: (key, field, by) => {
      const h = hashAt(key);
      const n = Number(h.get(field) || 0) + Number(by);
      h.set(field, String(n));
      return n;
    },
  };
  return {
    data,
    ttl,
    calls,
    /** What the relay's store.run does: each command's result, in order. */
    async run(commands) {
      calls.push(commands);
      return commands.map(([op, ...args]) => {
        if (!ops[op]) throw new Error(`the stand-in Redis has no ${op}`);
        return ops[op](...args.map(String));
      });
    },
  };
}

/** ``store`` with its commands arriving one at a time, mixed with other requests' in any order, as Upstash's
 *  may: for tests of many people at once. */
export function slowStore(store) {
  const wait = () => new Promise(r => setTimeout(r, Math.random() * 4));
  return { ...store, run: async (commands) => {
    const out = [];
    for (const command of commands) {
      await wait();
      out.push(...await store.run([command]));
    }
    await wait();
    return out;
  } };
}

/** A fetch that answers Upstash's /pipeline endpoint from ``redis``, for testing storeFrom. */
export function upstashFetch(redis, { token = 'test-token' } = {}) {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, init });
    if (init?.headers?.Authorization !== `Bearer ${token}`) {
      return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    const commands = JSON.parse(init.body);
    const out = [];
    for (const command of commands) {
      try {
        const [result] = await redis.run([command]);
        out.push({ result });
      } catch (err) {
        out.push({ error: err.message });
      }
    }
    return { ok: true, status: 200, json: async () => out };
  };
  return { fetchFn, seen };
}
