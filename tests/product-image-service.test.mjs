import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createProductImageHandler} from '../api/product-image.mjs';

const png = await sharp({create:{width:800,height:600,channels:3,background:'#8090aa'}}).png().toBuffer();
const file = 'f0000000-1111-2222-aaaa-0123456789ab.png';
const other = 'a0000000-1111-2222-aaaa-0123456789ab.jpg';
const fresh = () => new Response(png);
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
function make(fetcher,options = {}) {
  const events = [], calls = [];
  const handler = createProductImageHandler({
    fetcher:async (url,init) => {calls.push({url,init});return fetcher(calls.length,init);},
    log:event => events.push(event), ...options
  });
  async function run(name=file,width=320,method='GET') {
    const headers={},res={setHeader(k,v){headers[k]=v;},end(body){this.body=body;}};
    await handler({method,url:'/api/product-image?file='+encodeURIComponent(name)+'&w='+width},res);
    return {status:res.statusCode,headers,body:res.body};
  }
  return {run,events,calls};
}

test('concurrent GET, HEAD and gallery sizes share one original, with distinct cached WebP outputs', async () => {
  const {run,calls}=make(async()=>{await delay(10);return fresh();});
  const results=await Promise.all([run(),run(file,320,'HEAD'),run(file,640),...Array.from({length:24},()=>run())]);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/^https:\/\/[^/]+\/storage\/v1\/object\/public\/optika-products\/f0000000-1111-2222-aaaa-0123456789ab.png$/);
  assert.equal(calls[0].init.redirect,'error');
  assert(results.every(r=>r.status===200 && r.headers['Content-Type']==='image/webp'));
  assert.equal(results[1].body,undefined);
  assert.equal(results[1].headers['Content-Length'],results[0].body.length);
  assert.equal((await sharp(results[0].body).metadata()).width,320);
  assert.equal((await sharp(results[2].body).metadata()).width,640);
  assert.deepEqual((await run()).body,results[0].body);
  assert.deepEqual((await run(file,640)).body,results[2].body);
  assert.equal(calls.length,1);
});

test('a stalled response body is retried once for all waiters; the subsequent request hits the cache', async () => {
  const {run,events,calls}=make((n,{signal})=>{
    if(n>1)return fresh();
    return new Response(new ReadableStream({start(c){
      c.enqueue(png.subarray(0,12));
      signal.addEventListener('abort',()=>c.error(signal.reason),{once:true});
    }}));
  },{timeout:35});
  const keepAlive=setTimeout(()=>{},2000);
  try{
    const result=await Promise.all([run(),run(),run(file,640)]);
    assert(result.every(r=>r.status===200));assert.equal((await run()).status,200);
    assert.equal(calls.length,2);
    assert.equal(events.length,1);assert.equal(events[0].reason,'timeout');assert.equal(events[0].attempt,1);
    assert(!JSON.stringify(events).includes(file));
  }finally{clearTimeout(keepAlive);}
});

test('short outages recover, persistent errors are not cached, HTTP 404 and invalid originals do not retry',async()=>{
  const {run,calls}=make(n=>n===1?new Response('',{status:503}):fresh());
  assert.equal((await run()).status,200);assert.equal(calls.length,2);
  const down=make(n=>{if(n<=2)throw new TypeError('network');return fresh();});
  const first=await down.run();
  assert.equal(first.status,502);assert.equal(first.headers['Cache-Control'],'no-store');assert.equal(down.calls.length,2);
  assert.equal((await down.run()).status,200);assert.equal(down.calls.length,3);
  for (const [fetcher,status] of [
    [()=>new Response(null,{status:404}),404],
    [()=>new Response('x',{headers:{'Content-Length':String(5*1024*1024+1)}}),502],
    [()=>new Response(new Uint8Array(5*1024*1024+1)),502],
    [()=>new Response('broken'),502],
    [()=>new Response('forbidden',{status:403}),502]
  ]){
    const bad=make(fetcher);const result=await bad.run(file,320,'HEAD');
    assert.equal(result.status,status);assert.equal(result.body,undefined);
    assert.equal(result.headers['Cache-Control'],'no-store');assert.equal(bad.calls.length,1);
  }
});

test('a good copy can cover a temporary outage, never a deletion or an expired copy',async()=>{
  let clock=0;
  const {run,calls}=make(n=>n===1?fresh():new Response(null,{status:n<4?502:404}),{now:()=>clock});
  const original=await run();clock+=7*3600_000;
  const cached=await run();
  assert.equal(cached.status,200);assert.deepEqual(cached.body,original.body);assert.equal(cached.headers['Cache-Control'],'public, max-age=60');
  assert.equal(calls.length,3);assert.equal((await run()).status,404);
  assert.equal((await run()).status,404);assert.equal(calls.length,5);
  const expired=make(n=>n===1?fresh():new Response(null,{status:503}),{now:()=>clock});
  assert.equal((await expired.run()).status,200);
  clock+=24*3600_000;
  assert.equal((await expired.run()).status,502);
});

test('bounded cache and queue enforce limits without rejecting identical requests or leaking permits',async()=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const {run,calls}=make(async n=>{if(n===1)await gate;return fresh();},{maxActive:1,maxWaiting:1,cacheBytes:1});
  const first=run(),same=run(),next=run(other);
  const busy=await run('b0000000-1111-2222-aaaa-0123456789ab.png',640);
  assert.equal(busy.status,503);assert.equal(busy.headers['Retry-After'],'3');assert.equal(calls.length,1);
  release();
  assert((await Promise.all([first,same,next])).every(r=>r.status===200));assert.equal(calls.length,2);
  assert.equal((await run()).status,200);assert.equal(calls.length,3);
});

test('only approved names, methods and sizes reach the image origin',async()=>{
  const {run,calls}=make(fresh);
  for(const name of ['../'+file,'https://example.org/'+file,'anything.webp',file+'?query=1'])assert.equal((await run(name)).status,400);
  assert.equal((await run(file,999)).status,400);assert.equal((await run(file,320,'POST')).status,405);assert.equal(calls.length,0);
});

test('first load of a different file can proceed while a slow original awaits its retry',async()=>{
  const {run,calls}=make(n=>n===1?new Response(null,{status:503}):fresh(),{maxActive:1});
  const responses=await Promise.all([run(),run(other),run(file,640)]);
  assert(responses.every(r=>r.status===200));
  assert.deepEqual(calls.map(c=>c.url.split('/').pop()),[file,other,file]);
});
