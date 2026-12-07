import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createIndexNow} from '../server/indexnow.mjs';
import {renderPage} from '../server/pages.mjs';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

const env = {STAGING:'false', APP_ORIGIN:'https://optikim.ru', INDEXNOW_ENABLED:'true',
  INDEXNOW_KEY:'fixture-indexnow', SUPABASE_URL:'https://store.invalid', SUPABASE_SERVICE_ROLE_KEY:'fixture-svc'};
const bucket = 'optikim-indexnow-v1';
const prefix = env.SUPABASE_URL + '/storage/v1/';
const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
const item = n => ({...fixtureProducts[0], id:String(n), slug:'check-' + n});
const tick = 900000;

function simulation() {
  const f = {products:[item(1)], files:new Map(), now:Date.now(), events:[], sent:[], fail:'', writes:0};
  const fetcher = async (url, opts) => {
    if (url.startsWith(prefix)) {
      const route = url.slice(prefix.length);
      if (route === 'bucket/' + bucket) return Response.json({id:bucket,public:false});
      if (route === 'object/list/' + bucket) return Response.json([...f.files.keys()].sort().reverse().slice(0,1).map(name => ({name})));
      const name = route.split('/').pop();
      if (route.startsWith('object/authenticated/')) return Response.json(f.files.get(name));
      if (route.startsWith('object/' + bucket + '/')) {
        const body = JSON.parse(opts.body);
        f.writes++;
        if ((f.fail === 'reserve' && body.dispatch) || (f.fail === 'receipt' && body.lastDispatch && !body.dispatch)) {
          return Response.json({message:'do not log private bodies'}, {status:403});
        }
        if (f.files.has(name)) return Response.json({error:'Duplicate'}, {status:409});
        f.files.set(name, body);
        return Response.json({Key:bucket+'/'+name});
      }
    }
    if (url.startsWith(env.APP_ORIGIN+'/product/')) {
      return new Response(renderPage(shell, new URL(url).pathname, f.products).html, {headers:{'Content-Type':'text/html'}});
    }
    if (url === 'https://yandex.com/indexnow') {
      f.sent.push(JSON.parse(opts.body).urlList);
      return new Response(null,{status:200});
    }
    throw Error('Unexpected test URL');
  };
  f.worker = (requireExisting = true) => createIndexNow({env, requireExisting, fetcher, now:() => f.now,
    log:event => f.events.push(event), load:async () => f.products});
  f.bootstrap = async () => {
    assert.equal((await f.worker(false).run()).status,'baseline');
    f.now += tick;
    f.products.push(item(2));
  };
  return f;
}

test('missing production baseline never initializes a new journal or sends anything', async () => {
  const f = simulation();
  const result = await f.worker().run();
  assert.equal(result.status, 'unavailable');
  assert.equal(result.phase, 'snapshot-read');
  assert.equal(result.reason, 'storage-list');
  assert.equal(f.writes, 0);
  assert.equal(f.sent.length, 0);
});

test('failed reservation prevents delivery, retry succeeds and no secrets reach diagnostics', async () => {
  const f = simulation();
  await f.bootstrap();
  f.fail='reserve';
  const worker = f.worker();
  const result = await worker.run();
  assert.deepEqual(result,{status:'unavailable',phase:'reserve',reason:'storage-http',httpStatus:403});
  assert.equal(f.sent.length,0);
  f.fail='';
  f.now += tick;
  assert.equal((await worker.run()).status,'submitted');
  assert.equal(f.sent.length,1);
  assert.doesNotMatch(JSON.stringify([result,f.events]),/fixture-svc|fixture-indexnow|private bodies/);
});

test('failed receipt write after 200 is retried without submitting that page twice', async () => {
  const f = simulation();
  await f.bootstrap();
  f.fail='receipt';
  const worker = f.worker();
  assert.equal((await worker.run()).phase,'commit-receipt');
  assert.equal(f.events[0].code,200);
  assert.equal((await worker.run()).phase,'receipt-recovery');
  f.fail='';
  f.now+=tick;
  const result = await worker.run();
  assert.equal(result.recovered,true);
  assert.equal(result.status,'submitted');
  assert.equal((await f.worker().run()).status,'unchanged');
  assert.equal(f.sent.length,1);
});

test('worker restart after a lost final write protects its URLs, future cards still go through', async () => {
  const f = simulation();
  await f.bootstrap();
  f.fail='receipt';
  await f.worker().run();
  f.fail='';
  f.now+=tick;
  assert.deepEqual((await f.worker().run()).slugs,['check-2']);
  f.products.push(item(3));
  f.now+=tick;
  assert.equal((await f.worker().run()).status,'submitted');
  f.now+=tick;
  assert.equal((await f.worker().run()).status,'unchanged');
  assert.deepEqual(f.sent.flat(),[env.APP_ORIGIN+'/product/check-2',env.APP_ORIGIN+'/product/check-3']);
});

test('legacy pending checkpoint cannot replay the uncertain pre-upgrade batch', async () => {
  const f = simulation();
  await f.bootstrap();
  const old = [...f.files.values()][0];
  old.failures=1;
  old.cursor=1;
  f.products[1].updatedAt=new Date(old.next-1000).toISOString();
  f.products.push({...item(3),updatedAt:new Date(old.next+1000).toISOString()});
  f.now+=tick;
  assert.deepEqual((await f.worker().run()).slugs,['check-2']);
  f.now+=tick;
  assert.equal((await f.worker().run()).status,'submitted');
  assert.deepEqual(f.sent.flat(),[env.APP_ORIGIN+'/product/check-3']);
});
