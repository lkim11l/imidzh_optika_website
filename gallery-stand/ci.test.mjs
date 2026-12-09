import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {after, before, test} from 'node:test';

const files = JSON.parse(await readFile(new URL('./public-files.json', import.meta.url)));
const photos = JSON.parse(await readFile(new URL('../server/catalog-webp.json', import.meta.url)));
let server;
let base;

before(async () => {
  server = spawn(process.execPath, ['--import','./scripts/deny-live-network.mjs','gallery-stand/server.mjs'], {
    cwd: new URL('../', import.meta.url), env: {PORT: '0'}, stdio: ['ignore','pipe','inherit']
  });
  const lines = createInterface({input: server.stdout});
  try {
    const [first] = await once(lines,'line',{signal: AbortSignal.timeout(10000)});
    const match = /^Gallery comparison ready on port (\d+)$/.exec(first);
    assert.ok(match, 'The server must report its own ephemeral port');
    base = 'http://127.0.0.1:'+match[1];
  } finally {
    lines.close();
  }
});

after(async () => {
  if (server && server.exitCode===null && server.signalCode===null) {
    const closed = once(server,'close');
    server.kill();
    await closed;
  }
});

const get = (path, options) => fetch(base+path, {redirect:'manual', ...options});
const earlyScript = '<script async src="/assets/ui/gallery-first-paint.js"></script>';

for (const [device,path] of Object.entries(files.routes)) {
  test(device+' serves the same product and verified WebP in both versions',async () => {
    const pages = {};
    for (const variant of ['before','after']) {
      const entry = await get('/'+variant+'/'+device);
      assert.equal(entry.status,302);
      assert.equal(entry.headers.get('location'),path);
      const [cookie] = entry.headers.get('set-cookie').split(';');
      assert.equal(cookie,'gallery_variant='+variant);
      const response = await get(path,{headers:{cookie}});
      assert.equal(response.status,200);
      assert.equal(response.headers.get('x-gallery-variant'),variant);
      assert.equal(response.headers.get('vary'),'Cookie');
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.match(response.headers.get('x-robots-tag'),/noindex/);
      pages[variant] = await response.text();
      const tag = /<img\b[^>]*\bid="gallery-image"[^>]*>/.exec(pages[variant])?.[0];
      assert.ok(tag, 'The selected product must have a server-rendered main image');
      const imagePath = /\bsrc="([^"]+)"/.exec(tag)[1].replaceAll('&amp;','&');
      const url = new URL(imagePath,base);
      assert.equal(url.origin,base);
      assert.equal(url.pathname,'/api/product-image');
      const image = await get(url.pathname+url.search);
      assert.equal(image.status,200);
      assert.equal(image.headers.get('content-type'),'image/webp');
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.toString('ascii',0,4),'RIFF');
      assert.equal(bytes.toString('ascii',8,12),'WEBP');
      const asset = url.searchParams.get('file')+'.'+url.searchParams.get('w')+'.webp';
      assert.equal(createHash('sha256').update(bytes).digest('hex'),photos[asset]);
    }
    assert.ok(!pages.before.includes(earlyScript));
    assert.ok(pages.after.includes(earlyScript));
    assert.ok(pages.before.includes('class="site-intro"'));
    assert.ok(pages.after.includes('class="site-intro is-skip"'));
    assert.equal(pages.after.replace(earlyScript,'').replace('class="site-intro is-skip"','class="site-intro"'),pages.before);
  });
}

test('forms, production handlers and external destinations are disabled',async () => {
  const response = await get('/');
  assert.equal(response.status,200);
  const csp = response.headers.get('content-security-policy');
  for (const directive of ["connect-src 'self'","form-action 'none'","frame-src 'none'"]) assert.ok(csp.split('; ').includes(directive));
  for (const path of ['/api/orders','/api/service-bookings','/api/pickup-reservations']) {
    const res = await get(path,{method:'POST'});
    assert.equal(res.status,405);
    assert.equal(res.headers.get('allow'),'GET, HEAD');
  }
  for (const path of ['/api/admin/status','/server/timeweb.mjs','/.git/config']) assert.equal((await get(path)).status,404);
  assert.equal((await get('/healthz')).status,200);
  assert.match(await (await get('/robots.txt')).text(),/Disallow: \/(?:\n|$)/);
  const config = await (await get('/assets/config.js')).text();
  assert.match(config,/OPTIKA_ANALYTICS = Object\.freeze\(\{mode: 'disabled'\}\)/);
  const backend = await (await get('/assets/data/supabase-config.js')).text();
  assert.match(backend,/apiBase:'\/api\/backend'/);
  assert.match(backend,/url:'https:\/\/gallery\.invalid'/);
});
