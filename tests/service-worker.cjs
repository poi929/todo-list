const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const SCOPE = 'https://poi929.github.io/todo-list/';
const HTML = SCOPE + 'index.html';

function worker({network}) {
  const stores = new Map(), listeners = new Map(), messages = [], fetches = [];
  const response = (body, headers = {}, ok = true) => ({ ok, status: ok ? 200 : 500, body,
    headers: { get: name => headers[name.toLowerCase()] ?? null },
    clone() { return response(body, headers, ok); }, async text() { return body; } });
  const caches = {
    async open(name) { if (!stores.has(name)) stores.set(name, new Map()); const store = stores.get(name);
      return { async match(url) { const key = typeof url === 'string' ? url : url.url; return store.get(key)?.clone() ?? null; },
        async put(url, value) { store.set(typeof url === 'string' ? url : url.url, value); } }; },
    async keys() { return [...stores.keys()]; }, async delete(name) { return stores.delete(name); }
  };
  const self = { registration: { scope: SCOPE }, location: new URL(SCOPE + 'sw.js'),
    addEventListener(name, fn) { listeners.set(name, fn); }, skipWaiting() {},
    clients: { claim() {}, async matchAll() { return [{ postMessage: message => messages.push(message) }]; } } };
  const context = vm.createContext({ self, caches, URL, Response: class { constructor(body, init) { Object.assign(this, { body, ...init }); } },
    setTimeout, clearTimeout, console,
    fetch: async url => { fetches.push(url); return network(url, response); } });
  vm.runInContext(source, context);
  async function navigate() {
    let responded, waited = [];
    listeners.get('fetch')({ request: { method: 'GET', url: HTML, mode: 'navigate' },
      respondWith(promise) { responded = promise; }, waitUntil(promise) { waited.push(promise); } });
    const result = await responded;
    return { result, done: Promise.all(waited) };
  }
  async function seed(body, headers) {
    const cache = await caches.open([...source.matchAll(/const VERSION = "(v\d+)"/g)].map(m => 'todo-calendar-board-' + m[1])[0]);
    await cache.put(HTML, response(body, headers));
  }
  return { navigate, seed, messages, fetches };
}

test('a cached page opens immediately without waiting for the network', async () => {
  let release;
  const w = worker({ network: (url, response) => new Promise(resolve => { release = () => resolve(response('new', { etag: '"b"' })); }) });
  await w.seed('old', { etag: '"a"' });
  const { result, done } = await w.navigate();
  assert.equal(result.body, 'old');
  release(); await done;
  assert.deepEqual(w.messages.map(m => m.type), ['html-updated']);
  const again = await w.navigate();
  assert.equal(again.result.body, 'new');
});

test('an unchanged page does not show the update notice', async () => {
  const w = worker({ network: (url, response) => response('same', { etag: '"a"' }) });
  await w.seed('same', { etag: '"a"' });
  const { done } = await w.navigate(); await done;
  assert.equal(w.messages.length, 0);
});

test('without ETag the page text is compared', async () => {
  const w = worker({ network: (url, response) => response('changed') });
  await w.seed('original');
  const { done } = await w.navigate(); await done;
  assert.equal(w.messages.length, 1);
});

test('offline with a cached page still opens, and the first open waits for the network', async () => {
  const offline = worker({ network: () => { throw new Error('offline'); } });
  await offline.seed('cached');
  assert.equal((await offline.navigate()).result.body, 'cached');
  const first = worker({ network: (url, response) => response('fresh') });
  assert.equal((await first.navigate()).result.body, 'fresh');
  assert.equal(first.messages.length, 0);
  const none = worker({ network: () => { throw new Error('offline'); } });
  assert.equal((await none.navigate()).result.status, 503);
});
