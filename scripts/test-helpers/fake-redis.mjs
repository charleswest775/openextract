// A stand-in for Upstash Redis, in memory, for Ask's relay (website/static/api/_lib/ask.js): the few
// commands it uses, answered as Upstash's REST API answers them (HGETALL as [field, value, …], numbers
// for counts). Used by scripts/ask-relay.test.mjs, scripts/ask-places.test.mjs and their local stand-ins.
import { createRequire } from 'node:module';

/** The store itself, shared with the test build's relay (scripts/ask-preview/memory-store.js). */
export const fakeRedis = createRequire(import.meta.url)('../ask-preview/memory-store.js').memoryStore;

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
