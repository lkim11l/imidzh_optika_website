function dimensions(attributes, model) {
  // Only a labelled measurement or a standalone lens/bridge pair is a size.
  // Model numbers, colour codes and the catalogue placeholder 00/00 are not.
  const pair = model.match(/(?:^|\s)([3-7]\d)\/([12]\d)(?=\s|$)/);
  const lens = String(attributes['Размер линзы'] || '').match(/^\s*([3-7]\d)\s*(?:мм|mm)?\s*$/i);
  const bridge = String(attributes['Ширина переносицы'] || '').match(/^\s*([12]\d)\s*(?:мм|mm)?\s*$/i);
  return {lens:Number(lens?.[1] || pair?.[1]), bridge:Number(bridge?.[1] || pair?.[2])};
}

function describe(product) {
  const brand = String(product.brand || '').trim().toLowerCase();
  const model = String(product.model || '').trim().toLowerCase();
  // Keep prefixes such as "PR 55ZV" together and group variants like 5599_HY.
  const family = model.match(/^[a-z]{1,3}\s+\d\w*/)?.[0] || model.split(/[\s_]/)[0];
  return {product, brand, family, price:Number(product.price), ...dimensions(product.attributes || {}, model)};
}

function distance(a, b) {
  const sameBrand = a.brand && a.brand === b.brand;
  const sameFamily = sameBrand && a.family && a.family === b.family;
  const priceGap = a.price > 0 && b.price > 0 ? Math.abs(a.price - b.price) / Math.max(a.price, b.price) : 0;
  const lensGap = a.lens && b.lens ? Math.abs(a.lens - b.lens) : 0;
  const bridgeGap = a.bridge && b.bridge ? Math.abs(a.bridge - b.bridge) : 0;
  return (sameBrand ? 0 : 1) + (sameFamily ? 0 : 0.5) + priceGap + (lensGap + bridgeGap) / 20;
}

function compareKeys(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// Insert each product between the two neighbours whose combined distance
// increases least. Starting in slug order keeps browser and server in sync.
function categoryRing(items) {
  const ring = [items[0]];
  for (const item of items.slice(1)) {
    let insertAt = 0;
    let bestCost = Infinity;
    let left = ring[ring.length - 1];
    let leftGap = distance(left, item);
    for (let i = 0; i < ring.length; i++) {
      const right = ring[i];
      const rightGap = distance(item, right);
      const cost = leftGap + rightGap - distance(left, right);
      if (cost < bestCost) {
        insertAt = i;
        bestCost = cost;
      }
      left = right;
      leftGap = rightGap;
    }
    ring.splice(insertAt, 0, item);
  }
  return ring;
}

export function relatedProducts(product, products) {
  const candidates = products.filter(item => item.category === product.category &&
    item.slug !== product.slug && (!product.id || item.id !== product.id) &&
    (product.isMock || !item.isMock) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug || ''));
  candidates.push(product);
  candidates.sort((a, b) => compareKeys(a.slug, b.slug) || compareKeys(String(a.id), String(b.id)));
  const items = [];
  const ids = new Set();
  const slugs = new Set();
  for (const item of candidates) {
    if (slugs.has(item.slug) || (item.id && ids.has(item.id))) continue;
    items.push(describe(item));
    slugs.add(item.slug);
    ids.add(item.id);
  }
  const ring = items.length > 5 ? categoryRing(items) : items;
  const index = ring.findIndex(item => item.product === product);
  const source = ring[index];
  // Two links in each direction give every product four inbound links too.
  const neighbours = ring.length <= 5
    ? ring.filter(item => item !== source)
    : [-2, -1, 1, 2].map(offset => ring[(index + offset + ring.length) % ring.length]);
  return neighbours.sort((a, b) => distance(source, a) - distance(source, b) || compareKeys(a.product.slug, b.product.slug))
    .map(item => item.product);
}
