import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, realpath, rename, rmdir, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openIndexNowStore, IndexNowStoreError} from './indexnow-store.mjs';
import {readCatalog} from './catalog.mjs';
import {esc, pageMetadata, productPath, siteURL} from './pages.mjs';

const interval = 15 * 60_000;
const host = 'optikim.ru';
const api = 'https://yandex.com/indexnow';
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validSlug = slug => typeof slug === 'string' && slug.length <= 512 && slugPattern.test(slug);
const urlOf = product => siteURL + productPath(product.slug);

function remoteStore(env) {
  return !env.INDEXNOW_STATE_DIR && !!env.SUPABASE_SERVICE_ROLE_KEY &&
    /^https:\/\/[^/@?#\s]+\/?$/.test(env.SUPABASE_URL || '');
}

export function indexNowKey(env, staging = env.STAGING !== 'false') {
  if (staging || env.STAGING !== 'false' || env.APP_ORIGIN !== 'https://optikim.ru' ||
      siteURL !== env.APP_ORIGIN || env.INDEXNOW_ENABLED !== 'true' ||
      (!path.isAbsolute(env.INDEXNOW_STATE_DIR || '') && !remoteStore(env)) ||
      !/^[A-Za-z0-9-]{8,128}$/.test(env.INDEXNOW_KEY || '')) return null;
  return env.INDEXNOW_KEY;
}

// Use the very same published rows as the sitemap. Fail closed if a proxy
// truncates a page, drops the total or returns a changing/overlapping range.
export async function readIndexNowCatalog(fetcher = fetch) {
  let total, seen = 0;
  const ids = new Set();
  const products = await readCatalog(async (url, options) => {
    if (seen === total) return Response.json([]); // exact multiple of 500
    const response = await fetcher(url, {...options, redirect:'error',
      headers:{...options.headers, Prefer:'count=exact'}});
    const range = /^(\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
    if (!response.ok || !range || Number(range[1]) !== seen) throw Error('Catalog range missing');
    total ??= Number(range[3]);
    const rows = await response.json();
    if (total !== Number(range[3]) || !Array.isArray(rows) || !rows.length ||
        rows.length !== Number(range[2]) - seen + 1 || seen + rows.length > total ||
        rows.length > 500 || (seen + rows.length < total && rows.length !== 500)) throw Error('Partial catalog');
    for (const row of rows) {
      if (!row.id || ids.has(row.id)) throw Error('Catalog overlap');
      ids.add(row.id);
    }
    seen += rows.length;
    return {ok:true, json:async () => rows};
  });
  if (seen !== total || !products.length) throw Error('Empty or incomplete catalog');
  return products;
}

// Exclude import timestamps, popularity, sorting, stock timers and unrelated
// record fields. Never save catalog rows or send them to a search engine.
function fingerprint(product) {
  const text = value => value.trim().replace(/\s+/g, ' ').normalize('NFC');
  return createHash('sha256').update(JSON.stringify([text(product.brand), text(product.model),
    product.category, product.price])).digest('hex');
}

function snapshot(products) {
  const current = new Map();
  for (const product of products) {
    if (!validSlug(product.slug) || current.has(product.slug) || product.isMock === true ||
        !['optical', 'sunglasses'].includes(product.category) || !product.brand?.trim() ||
        !product.model?.trim() || !Number.isFinite(product.price) || product.price <= 0) throw Error('Invalid product');
    current.set(product.slug, fingerprint(product));
  }
  if (!current.size) throw Error('Empty catalog');
  return current;
}

async function publicPage(product, fetcher) {
  const url = urlOf(product);
  const response = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(8000)});
  if (response.status !== 200 || response.redirected || !/^text\/html\b/i.test(response.headers.get('content-type') || '') ||
      /\b(noindex|none)\b/i.test(response.headers.get('x-robots-tag') || '')) return false;
  const head = (await response.text()).split(/<\/head>/i, 1)[0];
  const title = pageMetadata(productPath(product.slug), product).title;
  const canonicals = head.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi) || [];
  if (!head.includes('<title>' + esc(title) + '</title>') ||
      canonicals.length !== 1 || !canonicals[0].includes(' href="' + url + '"') ||
      !head.includes('<meta name="robots" content="index,follow"') ||
      /<meta\b(?=[^>]*\bname=["'](?:robots|yandex)["'])[^>]*\b(?:noindex|none)\b/i.test(head)) return false;
  // Verify the visible version has caught up with the public catalog cache.
  const data = head.match(/<script\b[^>]*\bid="seo-data"[^>]*>([\s\S]*?)<\/script>/i)?.[1];
  const item = JSON.parse(data || '[]').find(entry => entry['@type'] === 'Product');
  return item?.url === url && item.model === product.model && item.brand?.name === product.brand &&
    item.offers?.price === product.price && item.offers?.priceCurrency === 'RUB';
}

async function readState(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return JSON.parse(raw);
}

function validateState(state) {
  if (state === null) return null;
  if (![1, 2].includes(state.version) ||
      (state.version === 2 && !state.dispatch && !state.held?.length) ||
      (state.dispatch && (state.version !== 2 || !/^[0-9a-f-]{36}$/.test(state.dispatch.id) ||
        !Array.isArray(state.dispatch.slugs) || !state.dispatch.slugs.length ||
        state.dispatch.slugs.length > 20 || !state.dispatch.slugs.every(validSlug))) ||
      (state.held !== undefined && (!Array.isArray(state.held) || !state.held.every(validSlug))) ||
      (state.held?.length && state.version !== 2) || !Number.isSafeInteger(state.count) || state.count <= 0 ||
      !Number.isSafeInteger(state.next) || !Number.isSafeInteger(state.failures) || state.failures < 0 ||
      !Number.isSafeInteger(state.cursor) || state.cursor < 0 ||
      new Set([...Object.keys(state.known), ...(state.held || [])]).size < state.count ||
      !Object.entries(state.known).every(([slug, hash]) => validSlug(slug) && /^[a-f0-9]{64}$/.test(hash))) {
    throw Error('Invalid state');
  }
  return state;
}

async function saveState(file, state) {
  await writeFile(file + '.tmp', JSON.stringify(state), {mode:0o600, flush:true});
  await rename(file + '.tmp', file);
}

async function cycle({store, key, fetcher, load, now, notifyChanges, recovery, log, requireExisting}) {
  const previous = validateState(await store.read());
  if (!previous && requireExisting) throw Error('History missing');
  // If the final checkpoint failed after a known response, recover that
  // checkpoint on a fresh connection. Never POST again to repair a write.
  if (recovery.value) {
    const receipt = recovery.value;
    if (previous?.dispatch?.id === receipt.id) {
      await store.save(receipt.state, 'receipt-recovery');
      recovery.value = null;
      return {...receipt.result, recovered:true};
    }
    if (previous?.lastDispatch === receipt.id) {
      recovery.value = null;
      return {...receipt.result, recovered:true};
    }
    // Another worker advanced the journal. Never overwrite its newer state.
    recovery.value = null;
  }
  if (previous && previous.next > now) return {status:'waiting'};
  const products = await load();
  const current = snapshot(products);
  if (!previous) {
    await store.save({version:1, notifyChanges, known:Object.fromEntries(current), count:current.size,
      cursor:0, failures:0, next:now + interval});
    return {status:'baseline', count:current.size};
  }

  // Turning on change tracking must not replay edits from before opt-in.
  const held = new Set(previous.held || []);
  const compare = notifyChanges && previous.notifyChanges === true;
  const candidates = products.filter(({slug}) => !held.has(slug) &&
    (!Object.hasOwn(previous.known, slug) || (compare && previous.known[slug] !== current.get(slug))));
  if (current.size < previous.count * 0.9 || candidates.length > 50) return {status:'review', count:candidates.length};
  // Previously deployed builds could leave a pre-POST checkpoint with no
  // receipt or URL list. Treat only that ambiguous legacy window as unconfirmed.
  const ambiguous = previous.dispatch?.slugs ||
    (requireExisting && previous.failures > 0 && !previous.deliveryProtocol
      ? candidates.filter(p => !(Date.parse(p.updatedAt) > previous.next)).map(p => p.slug) : []);
  if (ambiguous.length) {
    const pending = {...previous, version:2, held:[...new Set([...held, ...ambiguous])],
      deliveryProtocol:2, failures:0, cursor:0, next:now};
    delete pending.dispatch;
    await store.save(pending, 'receipt-uncertain');
    return {status:'confirmation-needed', count:ambiguous.length, slugs:ambiguous};
  }
  const changed = candidates;
  // Never forget absent URLs. A temporary withdrawal followed by restoration
  // must not turn the previous catalog into a batch of "new" items.
  const state = {...previous, deliveryProtocol:2, known:{...previous.known}, notifyChanges, next:now + interval, cursor:0, failures:0};
  if (!compare) {
    for (const [slug, hash] of current) if (Object.hasOwn(state.known, slug)) state.known[slug] = hash;
  }
  if (!changed.length) {
    state.count = current.size;
    // The durable store is append-only. A quiet poll needs no new snapshot.
    if (previous.count !== current.size || previous.notifyChanges !== notifyChanges ||
        previous.failures || previous.cursor ||
        (notifyChanges && [...current].some(([slug, hash]) => previous.known[slug] !== hash))) {
      await store.save(state);
    }
    return {status:'unchanged'};
  }

  const start = previous.cursor % changed.length;
  const batch = [...changed.slice(start), ...changed.slice(0, start)].slice(0, 20);
  const ready = [];
  for (const product of batch) {
    try { if (await publicPage(product, fetcher)) ready.push(product); }
    catch { /* A missing, malformed or stale page stays eligible for the next cycle. */ }
  }
  state.cursor = start + batch.length;
  state.failures = Math.min(previous.failures + 1, 7);
  state.next = now + interval * 2 ** (state.failures - 1);
  if (!ready.length) {
    await store.save(state);
    return {status:'pages-pending', count:changed.length};
  }
  // A durable reservation must succeed before a POST. An older release
  // cannot interpret a version-2 reservation as an ordinary retry.
  const id = randomUUID();
  const slugs = ready.map(p => p.slug);
  await store.save({...state, version:2, dispatch:{id, slugs, at:now}}, 'reserve');
  let response;
  try {
    response = await fetcher(api, {method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json; charset=utf-8'},
      body:JSON.stringify({host, key, urlList:ready.map(urlOf)})});
  } catch {
    // There may have been a successful remote write. The persisted reservation
    // isolates this batch on restart, without blocking unrelated future URLs.
    return {status:'delivery-unknown', id, count:slugs.length, slugs};
  }
  const code = response.status;
  log({status:'yandex-response', id, code, count:slugs.length, slugs});
  state.lastDispatch = id;
  if (code === 200) {
    for (const product of ready) state.known[product.slug] = current.get(product.slug);
    state.failures = 0;
    state.next = now + interval;
    state.cursor -= ready.length;
    if (ready.length === changed.length) state.count = current.size;
  } else {
    const retry = response.headers.get('retry-after');
    const until = /^\d+$/.test(retry || '') ? now + Number(retry) * 1000 : Date.parse(retry);
    if (Number.isSafeInteger(until)) state.next = Math.max(state.next, until);
    if (code === 202) state.next = Math.max(state.next, now + 4 * interval);
    if ([400, 403, 405, 422].includes(code)) state.next = Math.max(state.next, now + 96 * interval);
  }
  const result = {status:code === 200 ? 'submitted' : code === 202 ? 'key-pending' : 'rejected',
    code, count:ready.length, remaining:changed.length - (code === 200 ? ready.length : 0)};
  recovery.value = {id, state, result};
  await store.save(state, 'commit-receipt');
  recovery.value = null;
  return result;
}

export function createIndexNow({env = process.env, fetcher = fetch, load = () => readIndexNowCatalog(fetcher),
  now = Date.now, requireExisting = false,
  log = result => console.info('[indexnow]', JSON.stringify({...result, at:new Date(now()).toISOString()}))} = {}) {
  const recovery = {value:null};
  const key = indexNowKey(env);
  let running = false;
  async function run() {
    if (!key) return {status:'disabled'};
    if (running) return {status:'busy'};
    running = true;
    let phase = 'store-open';
    try {
      const execute = store => cycle({store, key, fetcher, load, now:now(), recovery, log, requireExisting,
        notifyChanges:env.INDEXNOW_NOTIFY_CHANGES === 'true'});
      if (remoteStore(env)) {
        const store = await openIndexNowStore(env, fetcher, {requireExisting});
        const result = await execute({
          read:async () => {
            phase = 'snapshot-read';
            const data = await store.read();
            phase = 'catalog-check';
            return data;
          },
          save:async (state, operation = 'snapshot-write') => {
            phase = operation;
            await store.save(state);
            phase = 'delivery';
          }
        });
        // Read back the durable baseline with a fresh client before reporting success.
        if (result.status === 'baseline') {
          phase = 'baseline-verify';
          const check = validateState(await (await openIndexNowStore(env, fetcher, {requireExisting})).read());
          if (check?.count !== result.count) throw Error('Baseline readback');
        }
        return result;
      }
      const dir = await realpath(env.INDEXNOW_STATE_DIR);
      const publicRoot = await realpath(dist);
      if (dir === publicRoot || dir.startsWith(publicRoot + path.sep)) throw Error('Public state directory');
      const lock = path.join(dir, 'indexnow.lock');
      try { await mkdir(lock, {mode:0o700}); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (now() - (await stat(lock)).mtimeMs < 2 * interval) return {status:'busy'};
        // A dead worker cannot leave the next process locked forever.
        await rmdir(lock);
        return {status:'stale-lock'};
      }
      const file = path.join(dir, 'indexnow.json');
      try { return await execute({read:() => readState(file), save:state => saveState(file, state)}); }
      finally { await rmdir(lock); }
    } catch (error) {
      // Never emit arbitrary strings from third-party responses or network exceptions.
      if (!remoteStore(env)) return {status:'unavailable'};
      const diagnostic = error instanceof IndexNowStoreError ?
        {reason:error.code, httpStatus:error.httpStatus} : {};
      return {status:'unavailable', phase, ...diagnostic};
    } finally { running = false; }
  }
  function start() {
    if (!key) {
      if (env.INDEXNOW_ENABLED === 'true') log({status:'disabled-configuration'});
      return () => {};
    }
    let first = true;
    const tick = async () => {
      const result = await run();
      if (first || !['unchanged', 'waiting'].includes(result.status)) log(result);
      first = false;
    };
    const timer = setInterval(tick, interval);
    timer.unref();
    void tick();
    return () => clearInterval(timer);
  }
  return {run, start};
}
