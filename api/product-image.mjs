import sharp from 'sharp';
import {encodeProductImage,maxInput} from '../server/encode-product-image.mjs';
import {photoLibrary} from '../server/photo-library.mjs';
import {supabaseConfig} from '../dist/assets/data/supabase-config.js';
import {validImageFile,imageWidths} from '../dist/assets/data/product-images.js';

sharp.concurrency(1);
const publicBase = supabaseConfig.url + '/storage/v1/object/public/optika-products/';
const failure = (reason, status = 502, transient = false) => Object.assign(new Error(reason), {reason,status,transient});

async function readOriginal(response) {
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || size > maxInput) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) throw failure('missing',404);
    if (!response.ok) throw failure('upstream-' + response.status,502,[408,500,502,503,504].includes(response.status));
    throw failure('size');
  }
  // Bound chunked responses too, before allocating the full file.
  if (response.body) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxInput) throw failure('size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks,bytes);
  }
  const input = Buffer.from(await response.arrayBuffer());
  if (input.length > maxInput) throw failure('size');
  return input;
}

function shared(map,key,work) {
  if (!map.has(key)) map.set(key,work().finally(() => map.delete(key)));
  return map.get(key);
}

// State is local to this process. Only successfully converted WebP files enter
// the cache. Storage assigns a new UUID to each photo, including replacements.
export function createProductImageHandler({
  library, fetcher = (...args) => fetch(...args), now = Date.now, timeout = 12_000,
  cacheBytes = 32 * 1024 * 1024, maxActive = 6, maxWaiting = 64,
  log = event => console.warn(JSON.stringify(event))
} = {}) {
  const cache = new Map(), downloads = new Map(), variants = new Map(), queue = [];
  let bytes = 0, active = 0;
  const remove = key => { bytes -= cache.get(key).buffer.length; cache.delete(key); };
  function remember(key,buffer) {
    if (cache.has(key)) remove(key);
    if (buffer.length > cacheBytes) return;
    while (cache.size >= 2500 || bytes + buffer.length > cacheBytes) remove(cache.keys().next().value);
    cache.set(key,{buffer,at:now()});
    bytes += buffer.length;
  }

  // Keep the queue bounded on a cold catalogue. Identical requests share a
  // single job, and simultaneous widths share the same original download.
  async function limited(deadline,work) {
    const left = deadline - now();
    if (left <= 0) throw failure('queue-timeout',503,true);
    if (active >= maxActive) {
      if (queue.length >= maxWaiting) throw failure('busy',503,true);
      await new Promise((resolve,reject) => {
        const start = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { queue.splice(queue.indexOf(start),1); reject(failure('queue-timeout',503,true)); },left);
        queue.push(start);
      });
    } else active++;
    try { return await work(); }
    finally { if (queue.length) queue.shift()(); else active--; }
  }

  async function downloadOnce(file,attempt,deadline) {
    const start = now();
    const remaining = deadline - start;
    if (remaining <= 0) throw failure('queue-timeout',503,true);
    const signal = AbortSignal.timeout(Math.min(timeout,remaining));
    try {
      const response = await fetcher(publicBase + file,{signal,redirect:'error'});
      return await readOriginal(response);
    } catch (error) {
      const problem = error.reason ? error : failure(signal.aborted ? 'timeout' : 'network',502,true);
      if (problem.status !== 404) log({component:'product-image',stage:'download',reason:problem.reason,attempt,ms:now()-start});
      throw problem;
    }
  }

  async function download(file) {
    // Queue time counts towards the same budget. Release the worker between
    // attempts so first loads are never held behind a batch of retries.
    const deadline = now() + 2 * timeout + 1000;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await limited(deadline,() => downloadOnce(file,attempt,deadline));
      } catch (error) {
        if (!error.transient || error.status === 503 || attempt === 2 || now() + 150 >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve,150));
      }
    }
  }

  const cacheable = file => library?.canCache?.(file) !== false;
  function image(file,width) {
    const key = file + ':' + width;
    if (cache.has(key) && !cacheable(file)) remove(key);
    const hit = cache.get(key);
    if (hit) {
      if (now() - hit.at < 6 * 3600_000) {
        cache.delete(key); cache.set(key,hit);
        return {buffer:hit.buffer};
      }
      if (now() - hit.at >= 24 * 3600_000) remove(key);
    }
    return shared(variants,key,async () => {
      try {
        const input = await shared(downloads,file,() => download(file));
        let buffer;
        try {
          buffer = await encodeProductImage(input,width);
        } catch {
          log({component:'product-image',stage:'convert',reason:'invalid-image'});
          throw failure('invalid-image');
        }
        if (cacheable(file)) remember(key,buffer);
        return {buffer};
      } catch (error) {
        if (error.status === 404) {
          for (const w of imageWidths) if (cache.has(file+':'+w)) remove(file+':'+w);
        }
        if (error.transient && cacheable(file) && cache.has(key) && now()-cache.get(key).at < 24 * 3600_000) {
          return {buffer:cache.get(key).buffer,stale:true};
        }
        throw error;
      }
    });
  }

  async function handler(req,res) {
    if (!['GET','HEAD'].includes(req.method)) {res.statusCode=405;res.setHeader('Allow','GET, HEAD');return res.end();}
    const url = new URL(req.url,'https://optikim.ru');
    const file = String(req.query?.file ?? url.searchParams.get('file') ?? '');
    const width = Number(req.query?.w ?? url.searchParams.get('w') ?? 640);
    if (!validImageFile(file) || !imageWidths.includes(width)) {res.statusCode=400;return res.end('Invalid image request');}
    try {
      const ready = await library?.get(file,width);
      const {buffer,stale} = ready ? {buffer:ready} : await image(file,width);
      res.statusCode=200;
      res.setHeader('Content-Type','image/webp');
      res.setHeader('Content-Length',buffer.length);
      res.setHeader('Cache-Control',stale?'public, max-age=60':'public, max-age=86400');
      res.setHeader('Vercel-CDN-Cache-Control',stale?'public, s-maxage=60':'public, s-maxage=31536000, immutable');
      return res.end(req.method==='HEAD'?undefined:buffer);
    } catch (error) {
      res.statusCode=error.status || 502;
      res.setHeader('Cache-Control','no-store');
      if (res.statusCode===503) res.setHeader('Retry-After','3');
      return res.end(req.method==='HEAD'||res.statusCode===404?undefined:'Image temporarily unavailable');
    }
  }

  handler.prime = async file => {
    if (!validImageFile(file)) throw new Error('Invalid image filename');
    // Starting all sizes together shares the original download and any live requests.
    const results = await Promise.allSettled(imageWidths.map(width => image(file,width)));
    if (results.some(r => r.status === 'rejected' || r.value.stale)) throw new Error('Incomplete photo');
  };
  return handler;
}

export default createProductImageHandler({library:photoLibrary});
