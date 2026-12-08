import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {supabaseConfig} from '../dist/assets/data/supabase-config.js';
import {validImageFile,imageWidths} from '../dist/assets/data/product-images.js';

function loadManifest() {
  try {
    const index = JSON.parse(readFileSync(new URL('./catalog-webp.json',import.meta.url),'utf8'));
    return index && typeof index === 'object' ? index : {};
  } catch {
    // A deployment without bundled photos still has the original image service.
    return {};
  }
}

export function createPhotoLibrary({
  root = new URL('./catalog-webp/',import.meta.url), manifest = loadManifest(),
  origin = supabaseConfig.url, now = Date.now
} = {}) {
  const directory = root instanceof URL ? fileURLToPath(root) : root;
  const prefix = new URL(origin).origin + '/storage/v1/object/public/optika-products/';
  const name = (file,width) => file+'.'+width+'.webp';
  let active = new Set(), prime, busy = false, synced = false;
  let loadCatalog, initial;
  const retryAt = new Map();
  const packaged = Object.keys(manifest).length > 0;

  // Only a complete published catalog may activate a photo. An upload or
  // replacement has its own immutable UUID, even when the product is unchanged.
  function sync(products) {
    const next = new Set();
    for (const product of products) {
      if (product?.isMock || product?.published === false || !Array.isArray(product?.images)) continue;
      for (const image of product.images) {
        if (typeof image?.src !== 'string' || !image.src.startsWith(prefix)) continue;
        const file = image.src.slice(prefix.length);
        if (validImageFile(file)) next.add(file);
      }
    }
    active = next;
    synced = true;
    for (const file of retryAt.keys()) if (!active.has(file)) retryAt.delete(file);
    void warm();
  }

  // A direct image link can be the first request on a newly started server.
  // Share a single, time-bounded catalog check. A normal page already did it.
  async function bootstrap() {
    let timer;
    try {
      await Promise.race([loadCatalog(),new Promise(resolve => { timer = setTimeout(resolve,1500); })]);
    } catch {
      // Until a full catalog succeeds, fall back to the public storage endpoint.
    } finally { clearTimeout(timer); }
  }

  async function get(file,width) {
    if (!validImageFile(file) || !imageWidths.includes(width)) return;
    const key = name(file,width);
    if (!manifest[key]) return;
    if (!synced && loadCatalog) await (initial ??= bootstrap());
    if (!active.has(file)) return;
    try {
      const buffer = await readFile(join(directory,key));
      if (active.has(file) && createHash('sha256').update(buffer).digest('hex') === manifest[key]) return buffer;
    } catch {
      // Missing files use the same bounded fallback as a new product photo.
    }
  }

  // New uploads between releases use the normal bounded memory cache. One
  // source at a time, off the request path. Never warm a missing whole bundle.
  async function warm() {
    if (!prime || busy || !packaged) return;
    busy = true;
    try {
      let snapshot;
      do {
        snapshot = active;
        for (const file of snapshot) {
          if (snapshot !== active) break;
          if (imageWidths.every(w => manifest[name(file,w)]) || retryAt.get(file) > now()) continue;
          try {
            await prime(file);
            if (active.has(file)) retryAt.set(file,now()+6*3600_000);
          } catch {
            if (active.has(file)) retryAt.set(file,now()+15*60_000);
          }
        }
      } while (snapshot !== active);
    } finally { busy = false; }
  }
  return {
    sync, get, canCache: file => !synced || active.has(file),
    startWarmup(callback,load) { prime = callback; loadCatalog = load; void warm(); }
  };
}

export const photoLibrary = createPhotoLibrary();
