import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setImmediate as tick} from 'node:timers/promises';
import sharp from 'sharp';
import {createPhotoLibrary,photoLibrary} from '../server/photo-library.mjs';
import {readCatalog} from '../server/catalog.mjs';
import {createProductImageHandler} from '../api/product-image.mjs';
import {imageWidths} from '../dist/assets/data/product-images.js';
import {supabaseConfig} from '../dist/assets/data/supabase-config.js';

const origin = new URL(supabaseConfig.url).origin;
const file = 'f0000000-1111-2222-aaaa-0123456789ab.png';
const other = 'a0000000-1111-2222-aaaa-0123456789ab.jpg';
const third = 'b0000000-1111-2222-aaaa-0123456789ab.jpg';
const src = file => origin+'/storage/v1/object/public/optika-products/'+file;
const product = (...files) => ({images:files.map(file => ({src:src(file)}))});
const root = await mkdtemp(join(tmpdir(),'optikim-webp-'));
const input = await sharp({create:{width:850,height:425,channels:3,background:'#776655'}}).png().toBuffer();
const manifest = {}, assets = new Map();
for (const w of imageWidths) {
  const key = file+'.'+w+'.webp';
  const webp = await sharp(input).resize({width:w,withoutEnlargement:true}).webp({quality:80}).toBuffer();
  await writeFile(join(root,key),webp);
  assets.set(w,webp);
  manifest[key] = createHash('sha256').update(webp).digest('hex');
}
const create = options => createPhotoLibrary({origin,root,manifest,...options});
async function request(handler,name=file,w=320,method='GET') {
  const headers = {};
  const res = {setHeader(k,v) {headers[k]=v;},end(body) {this.body=body;}};
  await handler({method,url:'/api/product-image?file='+encodeURIComponent(name)+'&w='+w},res);
  return {status:res.statusCode,body:res.body,headers};
}

test('a bundled WebP is eligible only for a current published catalog URL',async () => {
  const lib = create();
  assert.equal(await lib.get(file,320),undefined);
  lib.sync([{...product(file),isMock:true},{...product(file),published:false},
    {images:[null,{}, {src:src(file).replace(origin,'https://example.invalid')},
      {src:src('../'+file)},{src:src(file)+'?version=2'}]},null]);
  assert.equal(await lib.get(file,320),undefined);
  lib.sync([product(file,other)]);
  assert.equal(await lib.get(file,400),undefined);
  assert.equal(await lib.get('../'+file,320),undefined);
  assert.equal(await lib.get(other,320),undefined);
  assert.deepEqual(await lib.get(file,320),assets.get(320));
  const pending = lib.get(file,640);
  lib.sync([]);
  assert.equal(await pending,undefined);
  assert.equal(await lib.get(file,320),undefined);
});

test('all four sizes and HEAD work on two cold starts, even if storage is unreachable',async () => {
  for (let i=0;i<2;i++) {
    let loads=0,downloads=0,primes=0;
    const library = create();
    library.startWarmup(()=>{primes++;},async () => {loads++;await tick();library.sync([product(file)]);});
    const handler = createProductImageHandler({library,fetcher:()=>{downloads++;return new Response(null,{status:404});}});
    assert.equal((await request(handler,'../'+file)).status,400);
    assert.equal(loads,0);
    const replies = await Promise.all(imageWidths.map(w=>request(handler,file,w)));
    for (const [i,w] of imageWidths.entries()) {
      assert.equal(replies[i].status,200);
      assert.deepEqual(replies[i].body,assets.get(w));
      assert.equal(replies[i].headers['Content-Type'],'image/webp');
    }
    const head = await request(handler,file,640,'HEAD');
    assert.equal(head.status,200);assert.equal(head.body,undefined);
    assert.equal(head.headers['Content-Length'],assets.get(640).length);
    assert.equal(loads,1);assert.equal(downloads,0);assert.equal(primes,0);
    library.sync([]);
    assert.equal((await request(handler)).status,404);assert.equal(downloads,1);
  }
});

test('a missing, corrupt or unconfirmed bundle falls back without serving wrong bytes',async () => {
  for (const library of [create({manifest:{}}),create({root:join(root,'missing')}),
    create({manifest:{[file+'.320.webp']:'invalid'}})]) {
    library.sync([product(file)]);
    let downloads=0;
    const handler = createProductImageHandler({library,fetcher:()=>{downloads++;return new Response(input);}});
    assert.deepEqual((await request(handler)).body,assets.get(320));assert.equal(downloads,1);
  }
  const library = create();
  library.startWarmup(()=>{},async()=>{throw Error('no catalog');});
  assert.equal(await library.get(file,320),undefined);
  library.sync([product(file)]);
  assert.deepEqual(await library.get(file,320),assets.get(320));
});

test('a new photo shares a single background download with visitors, then all widths are ready',async () => {
  const library = create();
  const ready = Promise.withResolvers(), source = Promise.withResolvers();
  let calls=0;
  const handler = createProductImageHandler({library,fetcher:async()=>{calls++;return calls===1 ? source.promise : new Response(null,{status:404});}});
  library.startWarmup(name => {const task=handler.prime(name);ready.resolve(task);return task;});
  library.sync([product(file,other)]);
  const visitor = request(handler,other,640);
  assert.equal(calls,1);
  assert.deepEqual((await request(handler,file,320)).body,assets.get(320));
  source.resolve(new Response(input));await ready.promise;
  assert.equal((await visitor).status,200);
  for (const w of imageWidths) assert.deepEqual((await request(handler,other,w)).body,assets.get(w));
  assert.equal(calls,1);
  library.sync([product(file)]);
  const expired = await request(handler,other,320);
  assert.equal(calls,2);
  assert.equal(expired.status,404);
});

test('sync during a warmup skips withdrawn photos, picks up additions and respects cooldowns',async () => {
  let time=1,concurrent=0;
  const calls=[],gate=Promise.withResolvers(),library=create({now:()=>time});
  library.startWarmup(async name => {
    calls.push(name);concurrent++;
    assert.equal(concurrent,1);
    if (calls.length===1) await gate.promise;
    concurrent--;
    if (name===third) throw Error('unavailable');
  });
  library.sync([product(other,file)]);
  library.sync([product(file,third)]);
  gate.resolve();await tick();
  assert.deepEqual(calls,[other,third]);
  library.sync([product(file,third)]);await tick();assert.equal(calls.length,2);
  time+=15*60_000;
  library.sync([product(file,third,other)]);await tick();assert.deepEqual(calls,[other,third,third,other]);
  library.sync([product(file,other)]);await tick();assert.equal(calls.length,4);
  time+=6*3600_000;
  library.sync([product(file,other)]);await tick();assert.equal(calls.length,5);
});

test('no unplanned warmups during build, or if the deployment lacks its manifest',async () => {
  const lib=create({manifest:{}});
  let calls=0;
  lib.startWarmup(()=>{calls++;});
  lib.sync([product(file,other)]);await tick();assert.equal(calls,0);
  const idle=create();
  idle.sync([product(other)]);await tick();assert.equal(await idle.get(other,320),undefined);
});

test('a late catalog response and a failed second page cannot undo a newer complete snapshot',async () => {
  const row=name=>({id:'abc',slug:'test',data:{...product(name),category:'optical',brand:'X',model:'1'}});
  const gate=Promise.withResolvers();
  const slow=readCatalog(()=>gate.promise);
  await readCatalog(()=>Response.json([row(other)]));
  gate.resolve(Response.json([row(file)]));await slow;
  assert.equal(photoLibrary.canCache(file),false);assert.equal(photoLibrary.canCache(other),true);
  await assert.rejects(readCatalog(url=>url.endsWith('offset=0') ? Response.json(Array(500).fill(row(file))) :
    new Response(null,{status:503})),/503/);
  assert.equal(photoLibrary.canCache(file),false);assert.equal(photoLibrary.canCache(other),true);
});

test('offline additions use the production recipe and never replace an existing UUID',async () => {
  const {addCatalogPhotos} = await import('../scripts/prepare-catalog-photos.mjs');
  const {mkdir,readFile} = await import('node:fs/promises');
  const incoming=join(root,'incoming'),server=join(root,'server');
  await mkdir(incoming);await mkdir(server);
  const path=join(server,'catalog-webp.json');
  await writeFile(path,'{}');
  await writeFile(join(incoming,file),input);
  await writeFile(join(incoming,'other.png'),input);
  assert.deepEqual(await addCatalogPhotos(incoming,server),{photos:1,added:4});
  const before=await readFile(path,'utf8');
  assert.deepEqual(JSON.parse(before),manifest);
  assert.deepEqual(await addCatalogPhotos(incoming,server),{photos:1,added:0});
  await writeFile(join(incoming,file),await sharp(input).negate().png().toBuffer());
  await assert.rejects(addCatalogPhotos(incoming,server),/new UUID/);
  assert.equal(await readFile(path,'utf8'),before);
  assert.deepEqual(await readFile(join(server,'catalog-webp',file+'.320.webp')),assets.get(320));
});

test('release manifest contains complete, intact sets and only product photos',async () => {
  const {readFile,readdir} = await import('node:fs/promises');
  const {validImageFile} = await import('../dist/assets/data/product-images.js');
  const dest = new URL('../server/catalog-webp/',import.meta.url);
  const index = JSON.parse(await readFile(new URL('../catalog-webp.json',dest),'utf8'));
  const keys = Object.keys(index);
  assert.ok(keys.length);
  assert.deepEqual((await readdir(dest)).sort(),keys.sort());
  const originals=new Set();
  for (const key of keys) {
    const parts=key.split('.');
    assert.equal(parts.length,4);
    const name=parts.slice(0,2).join('.');
    assert.ok(validImageFile(name) && imageWidths.includes(+parts[2]) && parts[3]==='webp');
    originals.add(name);
    const data=await readFile(new URL(key,dest));
    assert.equal(createHash('sha256').update(data).digest('hex'),index[key],key);
  }
  for (const name of originals) for (const width of imageWidths) assert.ok(index[name+'.'+width+'.webp']);
});
