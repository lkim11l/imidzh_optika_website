import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';

const read = file => readFile(new URL(file,import.meta.url));
const manifest = JSON.parse(await read('./public-files.json'));
const assets = new Set(manifest.assets);
const cards = Object.entries(manifest.routes);
const catalog = JSON.parse(await read('./snapshots/catalog.json'));
const imageFiles = new Set(catalog.flatMap(row => row.data.images.map(image => image.src.split('/').at(-1))));
const documents = new Map();
for (const variant of ['before','after']) {
  for (const [device,path] of cards) {
    documents.set(variant+path, await read('./snapshots/'+variant+'-'+device+'.html'));
  }
}
const settings = await read('./config.js');
const css = await read('./gallery.css');
const home = await read('./index.html');
const configModule = "export const supabaseConfig=Object.freeze({url:'https://gallery.invalid',apiBase:'/api/backend',publishableKey:'gallery-fixture',catalogEnabled:true,bookingsEnabled:false});";
const types = {'.js':'text/javascript; charset=utf-8','.webp':'image/webp','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.gif':'image/gif','.avif':'image/avif','.mp4':'video/mp4'};
const html = 'text/html; charset=utf-8';
const json = 'application/json; charset=utf-8';
const script = 'text/javascript; charset=utf-8';
const text = 'text/plain; charset=utf-8';
const restrictions = [
  "default-src 'none'","script-src 'self'","style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:","font-src 'self'","connect-src 'self'","media-src 'self'",
  "form-action 'none'","frame-src 'none'","frame-ancestors 'none'","base-uri 'none'","object-src 'none'","worker-src 'none'"
].join('; ');

if (process.argv.includes('--check')) {
  for (const path of assets) await read('../dist'+path);
  if (cards.length !== 2 || documents.size !== 4 || !catalog.length) throw Error('Incomplete gallery snapshots');
  for (const [,path] of cards) {
    const before=documents.get('before'+path).toString();
    const after=documents.get('after'+path).toString();
    if (before.includes('/assets/ui/gallery-first-paint.js') || !after.includes('/assets/ui/gallery-first-paint.js')) throw Error('Unexpected gallery variant');
  }
  console.log('Checked two gallery variants and their local assets.');
} else {
  const server = createServer(async (req,res) => {
    function send(status,type,body='') {
      res.statusCode=status;
      res.setHeader('Content-Type',type);
      res.end(req.method==='HEAD' ? undefined : body);
    }
    res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',restrictions);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-DNS-Prefetch-Control','off');
    res.setHeader('Cache-Control','no-store');
    if (!['GET','HEAD'].includes(req.method)) {
      res.setHeader('Allow','GET, HEAD');
      return send(405,text,'Read only');
    }
    try {
      const {pathname,searchParams}=new URL(req.url,'http://local.invalid');
      if (pathname==='/healthz') return send(200,text,'ok\n');
      if (pathname==='/robots.txt') return send(200,text,'User-agent: *\nDisallow: /\n');
      if (pathname==='/') return send(200,html,home);
      const entry=/^\/(before|after)\/(desktop|mobile)\/?$/.exec(pathname);
      if (entry) {
        res.setHeader('Set-Cookie','gallery_variant='+entry[1]+'; Path=/; SameSite=Lax; HttpOnly');
        res.setHeader('Location',manifest.routes[entry[2]]);
        return send(302,text);
      }
      const variant=/(?:^|;\s*)gallery_variant=before(?:;|$)/.test(req.headers.cookie || '')?'before':'after';
      const document=documents.get(variant+pathname);
      if (document) {
        res.setHeader('Vary','Cookie');
        res.setHeader('X-Gallery-Variant',variant);
        return send(200,html,document);
      }
      if (pathname==='/assets/config.js') return send(200,script,settings);
      if (pathname==='/assets/data/supabase-config.js') return send(200,script,configModule);
      if (pathname==='/api/backend/rest/v1/optika_products') {
        const offset=Number(searchParams.get('offset') || 0);
        const limit=Number(searchParams.get('limit') || 500);
        if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<0||limit>500) return send(400,json,'[]');
        return send(200,json,JSON.stringify(catalog.slice(offset,offset+limit)));
      }
      if (pathname==='/api/backend/rest/v1/optika_content') return send(200,json,'[{"id":"homepage","data":{}}]');
      if (['/api/orders/status','/api/service-bookings/status','/api/bookings/status'].includes(pathname)) return send(200,json,'{"ready":false}');
      if (pathname==='/api/product-image') {
        const file=searchParams.get('file'),width=searchParams.get('w');
        if (!imageFiles.has(file)||!['320','640','960','1280'].includes(width)) return send(404,text);
        const image=await read('../server/catalog-webp/'+file+'.'+width+'.webp');
        res.setHeader('Cache-Control','public, max-age=86400');
        return send(200,'image/webp',image);
      }
      if (pathname===manifest.stylesheet) return send(200,types['.css'],css);
      if (assets.has(pathname)) {
        const body=await read('../dist'+pathname);
        res.setHeader('Cache-Control','public, max-age=3600');
        return send(200,types[extname(pathname)] || 'application/octet-stream',body);
      }
      return send(404,text,'Gallery stand only');
    } catch {
      return send(404,text,'Local asset unavailable');
    }
  });
  server.listen(Number(process.env.PORT || 4173),'0.0.0.0',()=>console.log('Gallery comparison ready on port '+server.address().port));
}
