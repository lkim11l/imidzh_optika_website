import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {mkdtemp, readFile, rm, writeFile, mkdir, utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createApp} from '../server/timeweb.mjs';
import {createIndexNow, indexNowKey, readIndexNowCatalog} from '../server/indexnow.mjs';
import {renderPage} from '../server/pages.mjs';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

const interval = 15 * 60_000;
const origin = 'https://optikim.ru';
const endpoint = 'https://yandex.com/indexnow';
const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
const product = n => ({...fixtureProducts[0], id:String(n), slug:'test-' + n, model:'Model ' + n});
const products = count => Array.from({length:count}, (_, n) => product(n));
const urlOf = n => origin + '/product/test-' + n;
const config = dir => ({STAGING:'false', APP_ORIGIN:origin, INDEXNOW_ENABLED:'true',
  INDEXNOW_KEY:'TEST-fixture-only', INDEXNOW_STATE_DIR:dir});

async function fixture(t, count = 3) {
  const dir = await mkdtemp(path.join(tmpdir(), 'optikim-indexnow-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const f = {dir, file:path.join(dir, 'indexnow.json'), now:Date.now(), items:products(count),
    gets:[], post:[], code:200, headers:{}, logs:[], env:config(dir)};
  const fetcher = async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    if (url === endpoint) {
      assert.equal(opts.method, 'POST');
      assert.equal(opts.headers['Content-Type'], 'application/json; charset=utf-8');
      f.post.push(JSON.parse(opts.body));
      if (f.error) throw Error(f.error);
      return new Response(null, {status:f.code, headers:f.headers});
    }
    assert.ok(url.startsWith(origin + '/product/test-'));
    f.gets.push(url);
    const page = renderPage(shell, new URL(url).pathname, f.items);
    assert.equal(page.status, 200);
    return f.page?.(page.html, url) || new Response(page.html, {headers:{'Content-Type':'text/html; charset=utf-8'}});
  };
  f.worker = () => createIndexNow({env:f.env, fetcher, now:() => f.now, log:r => f.logs.push(r),
    load:async () => f.items});
  f.next = (steps = 1) => { f.now += steps * interval; return f.worker().run(); };
  return f;
}

test('no scheduler or key unless production, optikim.ru and explicit configuration all agree', async () => {
  for (const patch of [{STAGING:'true'}, {STAGING:undefined}, {APP_ORIGIN:'https://example.org'},
    {INDEXNOW_ENABLED:undefined}, {INDEXNOW_ENABLED:'false'}, {INDEXNOW_KEY:'1234567'},
    {INDEXNOW_KEY:'x'.repeat(129)}, {INDEXNOW_KEY:'bad/k e y'}, {INDEXNOW_STATE_DIR:'relative'}]) {
    const env = {...config('/nonexistent'), ...patch};
    assert.equal(indexNowKey(env), null);
    let calls = 0;
    const worker = createIndexNow({env, load:() => { calls++; }, log:() => {}});
    worker.start()();
    assert.equal((await worker.run()).status, 'disabled');
    assert.equal(calls, 0);
  }
});

test('root verification file is exact, UTF-8, read-only and hidden from staging and other hosts', async t => {
  const f = await fixture(t);
  for (const staging of [false, true]) {
    const app = createApp({env:f.env, staging});
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const keyPath = '/' + f.env.INDEXNOW_KEY + '.txt';
    const request = (method, route = keyPath, host = 'optikim.ru') => new Promise((resolve, reject) => {
      const req = http.request({hostname:'127.0.0.1', port:app.address().port, method, path:route,
        headers:{Host:host}}, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({status:res.statusCode, headers:res.headers, body}));
      });
      req.on('error', reject);
      req.end();
    });
    try {
      const hit = await request('GET');
      assert.equal(hit.status, staging ? 404 : 200);
      if (!staging) {
        assert.equal(hit.body, f.env.INDEXNOW_KEY);
        assert.match(hit.headers['content-type'], /^text\/plain; charset=utf-8$/);
        assert.equal(hit.headers['cache-control'], 'no-store');
        assert.equal((await request('HEAD')).body, '');
      } else assert.ok(!hit.body.includes(f.env.INDEXNOW_KEY));
      assert.equal((await request('GET', keyPath + '?x=1')).status, 404);
      assert.equal((await request('GET', keyPath, 'example.com')).status, 404);
      assert.equal((await request('POST')).status, 405);
      assert.ok(!(await request('GET', '/assets/config.js')).body.includes(f.env.INDEXNOW_KEY));
    } finally {
      app.closeAllConnections();
      await new Promise(resolve => app.close(resolve));
    }
  }
});

test('catalog pagination requires exact totals and rejects truncated or overlapping reads', async () => {
  const rows = products(545).map(p => ({id:p.id, slug:p.slug, data:p}));
  rows[2].data.isMock = true;
  const read = (items, fail = '') => readIndexNowCatalog(async (input, init) => {
    const u = new URL(input);
    assert.equal(init.headers.Prefer, 'count=exact');
    assert.equal(u.searchParams.get('published'), 'eq.true');
    const start = Number(u.searchParams.get('offset'));
    if (fail === 'unavailable' && start) return new Response(null, {status:503});
    if (start >= items.length) throw Error('Unexpected extra request');
    const chunk = items.slice(start, start + (fail === 'truncated' ? 100 : 500));
    const total = items.length + Number(fail === 'changed' && start > 0);
    const headers = fail === 'missing' ? {} : {'Content-Range':start + '-' + (start + chunk.length - 1) + '/' + total};
    return Response.json(chunk, {headers});
  });
  assert.equal((await read(rows)).length, 544);
  assert.equal((await read(rows.slice(0, 500))).length, 499);
  for (const issue of ['truncated', 'changed', 'missing', 'unavailable']) await assert.rejects(read(rows, issue));
  await assert.rejects(read([...rows, rows[0]]));
});

test('545 items seed only, restarts and timestamp-only imports do not resubmit, new item and price do', async t => {
  const f = await fixture(t, 545);
  f.env.INDEXNOW_NOTIFY_CHANGES = 'true';
  assert.deepEqual(await f.next(), {status:'baseline', count:545});
  assert.deepEqual(f.gets, []);
  assert.equal((await f.next(0)).status, 'waiting');
  f.items = f.items.reverse().map(p => ({...p, updatedAt:'new', popularity:100, contact:'private'}));
  assert.equal((await f.next()).status, 'unchanged');
  f.items.push({...product(546), contact:'private'});
  f.items[0].price += 1;
  assert.equal((await f.next()).status, 'submitted');
  assert.deepEqual(f.post, [{host:'optikim.ru', key:f.env.INDEXNOW_KEY, urlList:[urlOf(544), urlOf(546)]}]);
  assert.equal((await f.next()).status, 'unchanged');
  f.items[1].category = 'sunglasses';
  f.items[2].model = 'New number';
  f.items[3].brand = 'New brand';
  assert.equal((await f.next()).count, 3);
  assert.deepEqual(f.post.at(-1).urlList, [urlOf(543), urlOf(542), urlOf(541)]);
  const raw = await readFile(f.file, 'utf8');
  for (const value of ['private', 'Model ', 'New brand', f.env.INDEXNOW_KEY]) assert.ok(!raw.includes(value));
});

test('default is new cards only, optional change tracking starts now and ignores stale category HTML', async t => {
  const f = await fixture(t);
  await f.next();
  f.items[0].model += ' updated';
  f.items[1].price += 20;
  f.items[2].category = 'sunglasses';
  f.items.push(product(3));
  assert.equal((await f.next()).count, 1);
  assert.deepEqual(f.gets, [urlOf(3)]);
  f.env.INDEXNOW_NOTIFY_CHANGES = 'true';
  f.items[0].price += 1;
  assert.equal((await f.next()).status, 'unchanged');
  const old = renderPage(shell, '/product/test-2', f.items).html;
  f.items[2].category = 'optical';
  f.page = () => new Response(old, {headers:{'Content-Type':'text/html'}});
  assert.equal((await f.next()).status, 'pages-pending');
  assert.equal(f.post.length, 1);
  f.page = null;
  assert.equal((await f.next()).status, 'submitted');
  assert.deepEqual(f.post[1].urlList, [urlOf(2)]);
  f.env.INDEXNOW_NOTIFY_CHANGES = 'false';
  f.items[0].price += 5;
  assert.equal((await f.next()).status, 'unchanged');
  assert.equal(f.post.length, 2);
});

test('private/noncanonical, missing and stale pages cannot be submitted, valid neighbors still pass', async t => {
  const f = await fixture(t);
  await f.next();
  f.items = products(12);
  f.page = (html, url) => {
    const ok = {'Content-Type':'text/html'};
    if (url === urlOf(3)) return new Response(html, {status:503, headers:ok});
    if (url === urlOf(4)) return new Response('', {status:308, headers:{Location:'https://example.com/'}});
    if (url === urlOf(5)) return new Response(html, {headers:{...ok, 'x-robots-tag':'yandex: noindex'}});
    if (url === urlOf(6)) return new Response(html.replace('index,follow', 'noindex,follow'), {headers:ok});
    if (url === urlOf(7)) return new Response(html.replace('href="' + url, 'href="https://example.com'), {headers:ok});
    if (url === urlOf(8)) return new Response(html.replace('"price":1000', '"price":999'), {headers:ok});
    if (url === urlOf(9)) return new Response(html + 'x', {headers:{'Content-Type':'text/plain'}});
    if (url === urlOf(10)) throw Error('timeout');
  };
  assert.equal((await f.next()).count, 1);
  assert.deepEqual(f.post[0].urlList, [urlOf(11)]);
  f.page = null;
  assert.equal((await f.next()).count, 8);
  assert.equal((await f.next()).status, 'unchanged');
});

test('incomplete, unsafe and mass changes keep the last snapshot intact, withdrawn URLs stay known', async t => {
  const f = await fixture(t, 20);
  await f.next();
  const baseline = await readFile(f.file, 'utf8');
  for (const items of [[], null, [...products(20), product(0)], [...products(20), {...product(22), isMock:true}],
    [...products(20), {...product(22), slug:'abc?email=test'}], [...products(20), {...product(22), price:null}]]) {
    f.items = items;
    assert.equal((await f.next()).status, 'unavailable');
  }
  f.items = products(17);
  assert.equal((await f.next()).status, 'review');
  f.items = products(71);
  assert.equal((await f.next()).status, 'review');
  assert.equal(await readFile(f.file, 'utf8'), baseline);
  f.items = products(19);
  assert.equal((await f.next()).status, 'unchanged');
  f.items = products(20);
  assert.equal((await f.next()).status, 'unchanged');
  assert.deepEqual(f.post, []);
  await writeFile(f.file, '{invalid');
  assert.equal((await f.next()).status, 'unavailable');
  assert.equal(await readFile(f.file, 'utf8'), '{invalid');
});

test('limits, cursor and successful acknowledgements survive restarts without duplicate deliveries', async t => {
  const f = await fixture(t);
  await f.next();
  f.items = products(44);
  f.page = (_, url) => { if (url === urlOf(3)) throw Error('not ready'); };
  for (const expected of [19, 20, 1]) assert.equal((await f.next()).count, expected);
  assert.equal((await f.next()).status, 'pages-pending');
  f.page = null;
  assert.equal((await f.next()).count, 1);
  assert.equal((await f.next()).status, 'unchanged');
  assert.equal(new Set(f.post.flatMap(item => item.urlList)).size, 41);
  assert.equal(f.post.flatMap(item => item.urlList).length, 41);
});

test('202, throttling and failures are not treated as 200, persisted backoff respects Retry-After', async t => {
  const f = await fixture(t);
  await f.next();
  f.items.push(product(3));
  f.code = 202;
  assert.equal((await f.next()).status, 'key-pending');
  assert.equal((await f.next(3)).status, 'waiting');
  f.code = 429;
  f.headers = {'Retry-After':'7200'};
  assert.equal((await f.next()).status, 'rejected');
  assert.equal((await f.next(7)).status, 'waiting');
  f.code = 503;
  f.headers = {};
  assert.equal((await f.next()).status, 'rejected');
  assert.equal((await f.next(3)).status, 'waiting');
  f.code = 403;
  assert.equal((await f.next()).status, 'rejected');
  assert.equal((await f.next(95)).status, 'waiting');
  f.code = 200;
  assert.equal((await f.next()).status, 'submitted');
  assert.equal((await f.next()).status, 'unchanged');
  assert.ok(!JSON.stringify(f.logs).includes('private error'));
});

test('concurrent runs, stale worker lock and public directory fail safely', async t => {
  const f = await fixture(t);
  const runner = f.worker();
  const [one, two] = await Promise.all([runner.run(), runner.run()]);
  assert.equal(one.status, 'baseline');
  assert.equal(two.status, 'busy');
  const lock = path.join(f.dir, 'indexnow.lock');
  await mkdir(lock);
  assert.equal((await f.next()).status, 'busy');
  await utimes(lock, 1, 1);
  assert.equal((await f.next()).status, 'stale-lock');
  assert.equal((await f.next()).status, 'unchanged');
  f.env.INDEXNOW_STATE_DIR = path.resolve('dist');
  assert.equal((await f.next()).status, 'unavailable');
});

test('an ambiguous POST is not replayed after restart, unrelated new pages can still be delivered', async t => {
  const f = await fixture(t);
  await f.next();
  f.items.push(product(3));
  f.error = 'private error';
  const failed = await f.next();
  assert.equal(failed.status, 'delivery-unknown');
  assert.deepEqual(failed.slugs, ['test-3']);
  assert.equal((await f.next(0)).status, 'waiting');
  f.error = null;
  assert.equal((await f.next()).status, 'confirmation-needed');
  assert.equal((await f.next()).status, 'unchanged');
  f.items.push(product(4));
  assert.equal((await f.next()).status, 'submitted');
  assert.equal((await f.next()).status, 'unchanged');
  assert.deepEqual(f.post.map(x => x.urlList), [[urlOf(3)], [urlOf(4)]]);
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).held, ['test-3']);
  assert.ok(!JSON.stringify([f.logs, failed]).includes('private error'));
  assert.ok(!JSON.stringify(f.logs).includes(f.env.INDEXNOW_KEY));
});

test('actual HTTP response is logged independently before durable completion', async t => {
  const f = await fixture(t);
  await f.next();
  f.items.push(product(3));
  await f.next();
  const res = f.logs.filter(l => l.status === 'yandex-response');
  assert.equal(res.length, 1);
  assert.equal(res[0].code, 200);
  assert.deepEqual(res[0].slugs, ['test-3']);
  assert.equal(res[0].id, JSON.parse(await readFile(f.file, 'utf8')).lastDispatch);
  assert.ok(!JSON.stringify(res).includes(f.env.INDEXNOW_KEY));
});
