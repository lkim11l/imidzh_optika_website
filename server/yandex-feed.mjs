import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readIndexNowCatalog} from './indexnow.mjs';
import {renderYandexFeed} from './yandex-feed-xml.mjs';

export const yandexFeedPath = '/feeds/silhouette-five.xml';
const backup = new URL('../dist' + yandexFeedPath, import.meta.url);
const ttl = 5 * 60_000;
const retry = 60_000;
const digest = data => '"' + createHash('sha256').update(data).digest('hex') + '"';
function document(xml) {
  const count = (xml.match(/<offer\s/g) || []).length;
  if (!count || !xml.trimEnd().endsWith('</yml_catalog>')) throw Error('Feed validation');
  const buffer = Buffer.from(xml);
  return {buffer, count, etag:digest(buffer)};
}

// Single-flight refresh on the first request after expiry. Retain a complete
// immutable response until its replacement passes all validation checks.
async function loadCatalog() {
  // Bound both pages together, even on a cold start with no connectivity.
  const deadline = AbortSignal.timeout(5000);
  return readIndexNowCatalog((url, options) => fetch(url, {...options, signal:deadline}));
}

export function createYandexFeed({load = loadCatalog,
  readTemplate = () => readFile(backup, 'utf8'), now = Date.now,
  render = renderYandexFeed, log = info => console.info('[yandex-feed]', JSON.stringify(info))} = {}) {
  let template, current, inFlight, next = 0, highWater = 0, fresh = false, failed = false;
  async function update() {
    if (!current) {
      template = await readTemplate();
      current = document(template);
      highWater = current.count;
    }
    let phase = 'catalog';
    try {
      const products = await load();
      if (!Array.isArray(products) || !products.length ||
          products.length < highWater * 0.9) throw Error('Catalog needs review');
      phase = 'validation';
      const candidate = document(render(products, template, now()));
      if (candidate.count !== products.length) throw Error('Offer count mismatch');
      if (!fresh || failed || candidate.count !== current.count) {
        log({status:'ready', count:candidate.count, at:new Date(now()).toISOString()});
      }
      current = candidate;
      highWater = Math.max(highWater, current.count);
      next = now() + ttl;
      fresh = true;
      failed = false;
    } catch {
      next = now() + retry;
      failed = true;
      log({status:'fallback', source:fresh ? 'last-good' : 'release',
        count:current.count, phase, at:new Date(now()).toISOString()});
    }
  }
  return async function serve(req, res) {
    if (!current || now() >= next) {
      inFlight ??= update().finally(() => { inFlight = null; });
      await inFlight;
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control','public, max-age=0, must-revalidate');
    res.setHeader('ETag', current.etag);
    res.setHeader('X-Feed-Source', !fresh ? 'release' : failed ? 'last-good' : 'catalog');
    if (req.headers['if-none-match'] === current.etag) {
      res.statusCode = 304;
      return res.end();
    }
    res.setHeader('Content-Length', current.buffer.length);
    res.end(req.method === 'HEAD' ? undefined : current.buffer);
  };
}
