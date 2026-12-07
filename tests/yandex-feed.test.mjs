import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createApp} from '../server/timeweb.mjs';
import {createYandexFeed,yandexFeedPath} from '../server/yandex-feed.mjs';

const release = await readFile(new URL('../dist/feeds/silhouette-five.xml', import.meta.url), 'utf8');
const number = (release.match(/<offer /g) || []).length;
const env = {STAGING:'false', APP_ORIGIN:'https://optikim.ru'};
const make = n => ({
  id:n.toString(16).padStart(8,'0')+'-abcd-4a05-9cfe-abcdeabcdeab',
  slug:'yml-model-'+n, category:'optical', brand:'Фирма & Ко', model:'Москва '+n, price:8000+n,
  images:[{src:'/api/product-image?file=af9fa59d-59b8-4dc2-8109-3ba7d1b63f14.png&w=640'}]
});
async function scenario(t, patch = {}) {
  const f = {now:Date.now(), calls:0, data:Array.from({length:number}, (_,i) => make(i)), logs:[]};
  const feedHandler = createYandexFeed({now:() => f.now, log:e => f.logs.push(e),
    load:async () => { f.calls++; if(f.offline) throw Error('private transport error'); return f.data; }});
  const app = createApp({env:{...env,...patch}, feedHandler});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(() => {app.closeAllConnections();app.close();});
  f.request = (opts, query = '') => fetch('http://127.0.0.1:'+app.address().port+yandexFeedPath+query,
    {...opts, redirect:'manual'});
  return f;
}

test('production YML uses a single complete refresh, cached GET, HEAD, conditional fetch and updated products',async t => {
  const f = await scenario(t);
  const results = await Promise.all(Array.from({length:6},()=>f.request()));
  assert.equal(f.calls,1);
  const text = await Promise.all(results.map(r => r.text()));
  assert.equal(new Set(text).size,1);
  assert.match(text[0],/Фирма &amp; Ко/);
  assert.equal((text[0].match(/<offer /g)||[]).length,number);
  assert.ok(results.every(r=>r.status===200 && r.headers.get('x-feed-source')==='catalog'));
  const head = await f.request({method:'HEAD'},'?v=2');
  assert.equal(head.status,200);
  assert.equal(head.headers.get('content-type'),'application/xml; charset=utf-8');
  assert.equal(Number(head.headers.get('content-length')),Buffer.byteLength(text[0]));
  assert.equal(await head.text(),'');
  const conditions = {headers:{'if-none-match':head.headers.get('etag')}};
  assert.equal((await f.request(conditions)).status,304);
  f.data[1].price=84568;
  f.data.push(make(number));
  f.now+=299999;
  assert.equal(await (await f.request()).text(),text[0]);
  f.now++;
  const updated=await f.request(conditions);
  assert.equal(updated.status,200);
  const body=await updated.text();
  assert.equal((body.match(/<offer /g)||[]).length,number+1);
  assert.match(body,/<price>84568<\/price>/);
  assert.equal(f.calls,2);
  f.data=f.data.slice(1);
  f.now+=300000;
  const smaller=await (await f.request()).text();
  assert.ok(!smaller.includes('/product/yml-model-0<'));
  assert.equal((smaller.match(/<offer /g)||[]).length,number);
});

test('cold outage serves checked-in XML, recovers, never replaces good data with empty, invalid or truncated input',async t => {
  const f=await scenario(t);
  f.offline=true;
  const first=await f.request();
  assert.equal(first.headers.get('x-feed-source'),'release');
  assert.equal(await first.text(),release);
  f.offline=false;
  f.now+=60000;
  const ok=await f.request();
  assert.equal(ok.headers.get('x-feed-source'),'catalog');
  const good=await ok.text();
  const data=f.data;
  f.now+=300000;
  for(const bad of [[],data.slice(0,400),[...data,data[1]],[...data,{...make(number),price:0}],null]){
    f.data=bad;
    const r=await f.request();
    assert.equal(r.status,200);
    assert.equal(r.headers.get('x-feed-source'),'last-good');
    assert.equal(await r.text(),good);
    f.now+=60000;
  }
  f.data=[...data,make(number)];
  assert.equal((await f.request()).headers.get('x-feed-source'),'catalog');
  assert.doesNotMatch(JSON.stringify(f.logs),/private transport error|password|secret/i);
});

test('staging, non-production origins and explicit rollback keep the static file without reading live data',async t => {
  for(const patch of [{STAGING:'true'},{APP_ORIGIN:'https://example.org'},{YANDEX_FEED_ENABLED:'false'}]){
    const f=await scenario(t,patch);
    assert.equal(await (await f.request()).text(),release);
    assert.equal((await f.request({method:'POST'})).status,405);
    assert.equal(f.calls,0);
  }
});
