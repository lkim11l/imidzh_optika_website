import {optimizedImageURL, validImageFile} from '../dist/assets/data/product-images.js';
import {productPath, siteURL} from '../dist/assets/data/seo.js';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const categories = new Map([
  ['optical', {id:'2', title:'Оправа для очков'}],
  ['sunglasses', {id:'1', title:'Солнцезащитные очки'}]
]);
const attributes = ['Материал оправы', 'Форма', 'Цвет'];
const entity = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'};
const escape = value => value.replace(/[&<>"']/g, c => entity[c]);
const invalidXML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u;
const header = `<?xml version='1.0' encoding='utf-8'?>
<yml_catalog date="DATE">
  <shop>
    <name>Оптика Имидж</name>
    <company>ИП Ким Эдуард Олегович</company>
    <url>https://optikim.ru/</url>
    <currencies>
      <currency id="RUR" rate="1" />
    </currencies>
    <categories>
      <category id="1">Солнцезащитные очки</category>
      <category id="2">Оправы для очков</category>
    </categories>
    <offers>`;
const footer = '    </offers>\n  </shop>\n</yml_catalog>';

function clean(value) {
  if (typeof value !== 'string' || invalidXML.test(value) || !value.trim()) throw Error('Invalid feed text');
  return value.trim().replace(/\s+/g, ' ');
}

function photo(src) {
  if (typeof src !== 'string' || !src || /[\s\\#]/.test(src)) throw Error('Invalid product image');
  const original = new URL(src, siteURL);
  if (original.username || original.password || original.protocol !== 'https:') throw Error('Invalid image origin');
  const url = new URL(optimizedImageURL(src, 640), siteURL);
  const file = url.searchParams.get('file');
  if (url.origin !== siteURL || url.pathname !== '/api/product-image' || !file || !validImageFile(file) ||
      url.searchParams.getAll('file').length !== 1) throw Error('Unsupported product image');
  // Rebuild the URL from the validated object name. Never expose storage query strings.
  return siteURL + '/api/product-image?file=' + file + '&w=640';
}

// Only accept the checked-in shop's fixed YML layout. No external entities,
// markup, or untrusted fragments from other shop files are passed through.
function readTemplate(xml) {
  if (typeof xml !== 'string' || invalidXML.test(xml)) throw Error('Invalid YML template');
  const normalized = xml.trim().replace(/\r\n/g, '\n')
    .replace(/<yml_catalog date="\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+03:00">/, '<yml_catalog date="DATE">');
  if (!normalized.startsWith(header) || !normalized.endsWith(footer)) throw Error('Invalid YML template');
  const blocks = normalized.slice(header.length, -footer.length).trim().split(/<\/offer>\s*/);
  if (blocks.pop() !== '' || !blocks.length) throw Error('Empty or incomplete YML template');
  const byId = new Map(), bySlug = new Map(), reserved = new Set();
  const fields = ['url','price','currencyId','categoryId','picture','name','vendor','description'];
  const fieldPattern = new RegExp('^<offer id="([a-f0-9-]+)" available="true">\\s*' +
    fields.map(tag => '<' + tag + '>([^<>]+)</' + tag + '>').join('\\s*') + '\\s*$');
  for (const block of blocks) {
    const match = fieldPattern.exec(block);
    if (!match || /&(?!(?:amp|lt|gt|quot|apos);)/.test(block) || block.includes(']]>')) throw Error('Invalid YML offer');
    const [, id, url, price, currency, category, picture, name, vendor, description] = match;
    const slug = url.slice((siteURL + '/product/').length);
    const key = slug.match(/-([a-f0-9]{32})$/)?.[1];
    if (!key || !slugPattern.test(slug) || siteURL + productPath(slug) !== url ||
        !(id === key.slice(0, 20) || (uuid.test(id) && id.replaceAll('-', '') === key)) ||
        reserved.has(id) || byId.has(key) || bySlug.has(slug) || currency !== 'RUR' ||
        !/^[12]$/.test(category) || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) <= 0 ||
        !picture.startsWith(siteURL + '/api/product-image?file=') ||
        !name.trim() || !vendor.trim() || !description.trim()) throw Error('Inconsistent YML template');
    const item = {id, name, description, vendor, category};
    byId.set(key, item);
    bySlug.set(slug, item);
    reserved.add(id);
  }
  return {byId, bySlug, reserved};
}

function offerCopy(product, category, brand, model, previous) {
  let label = model.replace(/(?:\s+(?:новинка|бестселлер|хит)[!.]*)+$/iu, '').trim();
  if (label.toLowerCase().endsWith(' ' + brand.toLowerCase())) label = label.slice(0, -brand.length).trim();
  const title = [category.title, brand, label].join(' ');
  if (!label || title.length > 150) throw Error('Invalid feed title');
  // The original Python generator leaves quotes unescaped inside text nodes.
  const normalizeQuotes = value => value.replaceAll('&quot;', '"').replaceAll('&apos;', "'");
  if (previous && previous.category === category.id &&
      normalizeQuotes(previous.vendor) === normalizeQuotes(escape(brand)) &&
      normalizeQuotes(previous.name) === normalizeQuotes(escape(title))) return previous;
  const lines = [title];
  for (const key of attributes) {
    const value = product.attributes?.[key];
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const text = String(value).trim();
    if (text && text !== '0') lines.push(key + ': ' + clean(text));
  }
  const description = lines.join('. ') + '.';
  if (description.length > 3000) throw Error('Invalid feed description');
  return {name:escape(title), description:escape(description)};
}

export function renderYandexFeed(products, template, now = Date.now()) {
  if (!Array.isArray(products) || !products.length) throw Error('Empty feed catalog');
  if (!Number.isFinite(now)) throw Error('Invalid feed timestamp');
  const date = new Date(now + 3 * 3600_000).toISOString().slice(0, 19) + '+03:00';
  const {byId, bySlug, reserved} = readTemplate(template);
  const used = new Set(), slugs = new Set();
  const offers = [];
  for (const product of products) {
    const {id, slug, price} = product ?? {};
    const category = categories.get(product?.category);
    if (!category || product.isMock === true || product.published === false ||
        typeof id !== 'string' || !uuid.test(id) ||
        typeof slug !== 'string' || slug.length > 512 || !slugPattern.test(slug) ||
        !Number.isFinite(price) || price <= 0 || !/^\d+(?:\.\d{1,2})?$/.test(String(price)) ||
        !Array.isArray(product.images)) throw Error('Invalid published feed product');
    const key = id.toLowerCase().replaceAll('-', '');
    const previous = byId.get(key);
    const offerId = previous?.id ?? key.slice(0, 20);
    if (used.has(offerId) || slugs.has(slug) || (bySlug.has(slug) && bySlug.get(slug) !== previous) ||
        (!previous && reserved.has(offerId))) throw Error('Duplicate or conflicting feed identity');
    used.add(offerId);
    slugs.add(slug);
    const brand = clean(product.brand), model = clean(product.model);
    const {name, description} = offerCopy(product, category, brand, model, previous);
    const picture = photo(product.images[0]?.src);
    offers.push(`      <offer id="${offerId}" available="true">
        <url>${siteURL + productPath(slug)}</url>
        <price>${price}</price>
        <currencyId>RUR</currencyId>
        <categoryId>${category.id}</categoryId>
        <picture>${escape(picture)}</picture>
        <name>${name}</name>
        <vendor>${escape(brand)}</vendor>
        <description>${description}</description>
      </offer>`);
  }
  return [header.replace('DATE', date), ...offers, footer].join('\n');
}
