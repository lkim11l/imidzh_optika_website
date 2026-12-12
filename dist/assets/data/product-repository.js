import {usesSupabaseCatalog,listRows,normalizeRow} from './supabase.js';
import { mockProducts, brands } from './products.js';

export function reconcileProductPage(products, page, path) {
  if (!page || !path?.startsWith('/product/') || page.path !== path) return products;
  const slug = path.slice('/product/'.length);
  const listed = products.some(item => item.slug === slug);
  if (page.product === null) return listed ? products.filter(item => item.slug !== slug) : products;
  const product = page.product;
  if (product?.slug !== slug || product.isMock || !product.id) return products;
  if (listed) return products;
  return [...products.filter(item => item.id !== product.id), product];
}

// Capture only the product from the original document. Client-side navigation
// replaces the server markup and changes location.pathname.
const documentPath = globalThis.location?.pathname?.replace(/\/$/, '');
function readInitialProduct() {
  const initial = globalThis.document?.getElementById?.('initial-product');
  if (!initial) return null;
  try { return JSON.parse(initial.textContent); }
  catch { return null; }
}
let pendingPage = readInitialProduct();

async function loadCatalog() {
  const products = usesSupabaseCatalog()
    ? (await listRows()).map(normalizeRow).filter(product => product.isMock !== true)
    : mockProducts;
  // Keep reconciling partial lists across cache refreshes until the catalog
  // agrees with the server. Later changes then follow the catalog as usual.
  const reconciled = reconcileProductPage(products, pendingPage, documentPath);
  if (reconciled === products) pendingPage = null;
  return reconciled;
}

let catalogPromise, catalogLoadedAt = null;
function catalog() {
  if (!catalogPromise || (catalogLoadedAt !== null && Date.now() - catalogLoadedAt > 30000)) {
    catalogLoadedAt = null;
    catalogPromise = loadCatalog().then(products => {
      catalogLoadedAt = Date.now();
      return products;
    }).catch(error => {
      catalogPromise = null;
      throw error;
    });
  }
  return catalogPromise;
}

/**
 * Data boundary. Replace this provider with an API adapter later.
 * UI consumes normalized Product records, never imports mock fixtures.
 * @typedef {import('./products.js').Product} Product
 * @typedef {{getProducts:()=>Promise<Product[]>,getProduct:(slug:string)=>Promise<Product|null>,getBrands:()=>Promise<string[]>}} ProductRepository
 */
/** @type {ProductRepository} */
export const productRepository = Object.freeze({
  async getProducts() { return [...await catalog()]; },
  async getProduct(slug) { return (await catalog()).find(product => product.slug === slug) || null; },
  async getBrands() { return usesSupabaseCatalog() ? [...new Set((await catalog()).map(p=>p.brand))].sort() : [...brands]; }
});
export function filterProducts(products, filters) {
  const query = (filters.query || '').trim().toLocaleLowerCase('ru');
  return products.filter(product =>
    (!filters.category || product.category === filters.category) &&
    (!filters.genders?.length || filters.genders.includes(product.gender)) &&
    (!filters.brands?.length || filters.brands.includes(product.brand)) &&
    (filters.min == null || product.price >= filters.min) &&
    (filters.max == null || product.price <= filters.max) &&
    (!query || `${product.brand} ${product.model} ${product.category === 'optical' ? 'оправа оправы для зрения' : 'солнцезащитные очки'} ${Object.values(product.attributes).join(' ')}`.toLocaleLowerCase('ru').includes(query))
  ).sort((a,b) => {
    if(filters.sort === 'price-asc') return a.price - b.price;
    if(filters.sort === 'price-desc') return b.price - a.price;
    if(filters.sort === 'new') return Number(b.isNew) - Number(a.isNew) || b.popularity - a.popularity;
    return b.popularity - a.popularity;
  });
}
