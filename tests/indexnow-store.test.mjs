import test from 'node:test';
import assert from 'node:assert/strict';
import {openIndexNowStore} from '../server/indexnow-store.mjs';

const env = {SUPABASE_URL:'https://storage.example.invalid/', SUPABASE_SERVICE_ROLE_KEY:'fixture-role-only'};
const bucket = 'optikim-indexnow-v1';
const bucketPath = 'bucket/' + bucket;
const prefix = env.SUPABASE_URL + 'storage/v1/';
const info = {id:bucket, name:bucket, public:false};
const record = {version:1, known:{'fake-frame':'fixture'}, count:1};
const failure = /IndexNow storage unavailable/;

function storage({exists = true} = {}) {
  const files = new Map();
  const calls = [];
  const fetcher = async (url, req) => {
    const route = url.slice(prefix.length);
    const body = req.body === undefined ? undefined : JSON.parse(req.body);
    calls.push({url, route, ...req, body});
    if (route === bucketPath) return exists ? Response.json(info) : Response.json({message:'Bucket not found'}, {status:404});
    if (route === 'bucket') { exists = true; return Response.json({name:bucket}); }
    if (route === 'object/list/' + bucket) {
      return Response.json([...files.keys()].sort().reverse().slice(0, 1).map(name => ({name})));
    }
    const name = route.split('/').at(-1);
    if (route === 'object/authenticated/' + bucket + '/' + name) return Response.json(files.get(name));
    if (route === 'object/' + bucket + '/' + name) {
      if (files.has(name)) return Response.json({error:'Duplicate'}, {status:400});
      files.set(name, body);
      return Response.json({Key:bucket + '/' + name}, {status:201});
    }
    throw Error('Unexpected route');
  };
  return {files, calls, fetcher};
}

test('private bucket is verified after creation, empty state is distinct, successive checkpoints survive restart', async () => {
  const f = storage({exists:false});
  const store = await openIndexNowStore(env, f.fetcher);
  assert.deepEqual(f.calls.map(c => c.route), [bucketPath, 'bucket', bucketPath]);
  assert.deepEqual(f.calls[1].body, info);
  await assert.rejects(store.save(record), failure);
  assert.equal(await store.read(), null);
  assert.deepEqual(f.calls.at(-1).body, {prefix:'', limit:1, offset:0, sortBy:{column:'name', order:'desc'}});
  await store.save(record);
  const updated = {...record, next:100};
  await store.save(updated);
  assert.deepEqual([...f.files.keys()], ['000000000001.json', '000000000002.json']);
  const restart = await openIndexNowStore(env, f.fetcher);
  assert.deepEqual(await restart.read(), updated);
  assert.equal(f.calls.at(-1).route, 'object/authenticated/' + bucket + '/000000000002.json');
  assert.equal(f.calls.filter(c => c.route === 'bucket').length, 1);
  for (const call of f.calls) {
    assert.equal(call.url, prefix + call.route);
    assert.equal(call.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(call.headers.Authorization, 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.method, call.body === undefined ? 'GET' : 'POST');
    if (call.route.startsWith('object/' + bucket + '/')) {
      assert.equal(call.headers['x-upsert'], 'false');
      assert.equal(call.headers['Content-Type'], 'application/json');
    }
  }
});

test('competing workers cannot overwrite the same revision or proceed after a collision', async () => {
  const f = storage();
  const a = await openIndexNowStore(env, f.fetcher);
  const b = await openIndexNowStore(env, f.fetcher);
  await Promise.all([a.read(), b.read()]);
  const result = await Promise.allSettled([a.save(record), b.save({...record, next:200})]);
  assert.deepEqual(result.map(r => r.status), ['fulfilled', 'rejected']);
  await assert.rejects(b.save(record), failure);
  assert.deepEqual(await b.read(), record);
  assert.equal(f.files.size, 1);
  await a.save({...record, next:300});
  await assert.rejects(b.save({...record, next:500}), failure);
  assert.equal((await b.read()).next, 300);
});

test('unsafe configuration or private storage failures never trigger fallback creation or leak errors', async () => {
  const f = storage();
  for (const value of ['', 'http://wrong.invalid', 'https://user:secret@wrong.invalid',
    'https://wrong.invalid/rest/', 'https://wrong.invalid/?secret=x', 'invalid']) {
    await assert.rejects(openIndexNowStore({...env, SUPABASE_URL:value}, f.fetcher), failure);
  }
  await assert.rejects(openIndexNowStore({...env, SUPABASE_SERVICE_ROLE_KEY:''}, f.fetcher), failure);
  assert.equal(f.calls.length, 0);
  for (const result of [() => Response.json({...info, public:true}), () => Response.json({...info, id:'other'}),
    () => Response.json({}, {status:400}), () => Response.json({}, {status:403}), () => new Response(null, {status:503}),
    () => { throw Error(env.SUPABASE_SERVICE_ROLE_KEY); }]) {
    let calls = 0;
    await assert.rejects(openIndexNowStore(env, async () => { calls++; return result(); }), failure);
    assert.equal(calls, 1);
  }
});

test('never use a public bucket even when another process won the creation race', async () => {
  const replies = [Response.json({statusCode:'404', message:'Bucket not found'}, {status:400}),
    Response.json({}, {status:409}), Response.json({...info, public:true})];
  await assert.rejects(openIndexNowStore(env, async () => replies.shift()), failure);
  assert.equal(replies.length, 0);
});

test('invalid list, invalid object or failed downloads cannot be silently treated as initial setup', async () => {
  for (const data of [null, [], 'invalid', {}, {name:'../../outside'}, {name:'000000000000.json'}]) {
    const f = storage();
    const store = await openIndexNowStore(env, async (url, req) => url.includes('/object/list/')
      ? Response.json(Array.isArray(data) ? {} : [data]) : f.fetcher(url, req));
    await assert.rejects(store.read(), failure);
    await assert.rejects(store.save(record), failure);
    assert.equal(f.calls.length, 1);
  }
  for (const reply of [new Response(null, {status:404}), new Response('{broken'), Response.json(null), Response.json([])]) {
    const f = storage();
    f.files.set('000000000043.json', record);
    const store = await openIndexNowStore(env, async (url, req) => url.includes('/object/authenticated/')
      ? reply : f.fetcher(url, req));
    await assert.rejects(store.read(), failure);
    await assert.rejects(store.save(record), failure);
  }
});

test('a wrong upload receipt or timeout cannot advance a worker or reveal its secret', async () => {
  for (const bad of [() => Response.json({Key:'other'}), () => { throw Error(env.SUPABASE_SERVICE_ROLE_KEY); }]) {
    const f = storage();
    const store = await openIndexNowStore(env, async (url, req) => url.startsWith(prefix + 'object/' + bucket + '/')
      ? bad() : f.fetcher(url, req));
    await store.read();
    await assert.rejects(store.save(record), failure);
    await assert.rejects(store.save(record), failure);
  }
});

test('production restarts read the verified baseline, idle polls write nothing and concurrent deliveries claim one revision', async () => {
  const {createIndexNow} = await import('../server/indexnow.mjs');
  const {renderPage} = await import('../server/pages.mjs');
  const {fixtureProducts} = await import('./fixtures/test-catalog.mjs');
  const {readFile} = await import('node:fs/promises');
  const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const config = {...env, STAGING:'false', APP_ORIGIN:'https://optikim.ru',
    INDEXNOW_ENABLED:'true', INDEXNOW_KEY:'local-fixture-123'};
  const backend = storage({exists:false});
  const products = Array.from({length:545}, (_,n) => ({...fixtureProducts[0], id:String(n+1), slug:'frame-'+(n+1)}));
  let now = Date.now();
  const sent = [];
  async function fetcher(url, opts) {
    if (url.startsWith(prefix)) return backend.fetcher(url, opts);
    assert.equal(opts.headers?.Authorization, undefined);
    assert.equal(opts.headers?.apikey, undefined);
    if (url === 'https://yandex.com/indexnow') {
      sent.push(JSON.parse(opts.body));
      return new Response('', {status:200});
    }
    assert.equal(url, 'https://optikim.ru/product/new-frame');
    return new Response(renderPage(shell, new URL(url).pathname, products).html,
      {headers:{'Content-Type':'text/html'}});
  }
  const run = () => createIndexNow({env:config, now:() => now, fetcher, load:async () => products}).run();
  assert.deepEqual(await run(), {status:'baseline', count:545});
  assert.equal(backend.files.size, 1);
  assert.equal((await run()).status, 'waiting');
  now += 900000;
  assert.equal((await run()).status, 'unchanged');
  assert.equal(backend.files.size, 1);
  assert.equal(sent.length, 0);
  products.push({...products[0], id:'546', slug:'new-frame'});
  now += 900000;
  const results = await Promise.all([run(), run()]);
  assert.equal(results.filter(x => x.status === 'submitted').length, 1);
  assert.deepEqual(sent.map(x => x.urlList), [['https://optikim.ru/product/new-frame']]);
  assert.equal(backend.files.size, 3);
  now += 900000;
  assert.equal((await run()).status, 'unchanged');
  assert.equal(sent.length, 1);
  assert.equal(backend.files.size, 3);
});
