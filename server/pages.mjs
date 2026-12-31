import {silhouettePageHTML} from '../dist/assets/ui/silhouette-page.js';
import {privacyPageHTML} from '../dist/assets/ui/privacy.js';
import {checkoutDocumentHTML} from '../dist/assets/ui/checkout-documents.js';
import {deliveryPageHTML} from '../dist/assets/ui/delivery.js';
import {cookiesPageHTML} from '../dist/assets/ui/cookie-notice.js';
import {cartPageHTML} from '../dist/assets/ui/cart.js';
import {checkoutPageHTML} from '../dist/assets/ui/checkout.js';
import {catalogPageHTML,parseCatalogFilters,favoritesPageHTML} from '../dist/assets/ui/catalog-page.js';
import {productDetailHTML} from '../dist/assets/ui/product-detail.js';
import {relatedProducts} from '../dist/assets/data/related-products.js';
import {productGrid} from '../dist/assets/ui/components.js';
import {guidePages,guidePageHTML} from '../dist/assets/ui/lens-guides.js';
import {lensesPageHTML} from '../dist/assets/ui/lenses-page.js';
import {aboutHTML} from '../dist/assets/data/editorial.js';
import {heroSlidesHTML} from '../dist/assets/data/hero-slides.js';
import {pageMetadata,productPath,pageSchemas,siteURL,categoryNames} from '../dist/assets/data/seo.js';
export {pageMetadata,productPath,siteURL};
export const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json = value => JSON.stringify(value).replace(/</g,'\\u003c');
// Keep the public fields needed by the detail page and shopping controls.
// A missing product is explicit so an older list cannot undo a server 404.
function productPageState(path, product) {
  if (!path.startsWith('/product/') || product?.isMock) return '';
  const snapshot = {path, product: null};
  if (product) {
    const {id, slug, brand, model, category, gender, price, oldPrice, isNew,
      isFeatured, popularity, shortDescription, description, attributes, images} = product;
    snapshot.product = {
      id, slug, brand, model, category, gender, price, oldPrice, isNew,
      isFeatured, popularity, shortDescription, description, attributes,
      images: images.map(({src, alt}) => ({src, alt}))
    };
  }
  return `<script type="application/json" id="initial-product">${json(snapshot)}</script>`;
}
export const cards=productGrid;
function catalogHTML(path,products,url) {
  const filters=parseCatalogFilters(path,url?.searchParams||new URLSearchParams(),[...new Set(products.map(p=>p.brand))]);
  return catalogPageHTML(products,filters);
}
function productHTML(product,products){return productDetailHTML(product,relatedProducts(product,products),'',products);}
export const publicPaths = ['','privacy','terms','consent','delivery','cookies','about','lenses','catalog','catalog/optical','catalog/sunglasses','brands/silhouette',...Object.keys(guidePages).map(p=>p.slice(1))];
export function sitemap(products) {
  const entries = [...publicPaths.map(p=>({path:'/'+p})),...products.map(p=>({path:productPath(p.slug),updated:p.updatedAt}))];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+entries.map(p=>`<url><loc>${esc(siteURL+p.path)}</loc>${p.updated&&!Number.isNaN(Date.parse(p.updated))?`<lastmod>${new Date(p.updated).toISOString()}</lastmod>`:''}</url>`).join('')+'</urlset>\n';
}
export function renderPage(shell,path,products,editorial={}, {preview:previewMode=false,brandFilters={},catalogURL}={}) {
  const product = path.startsWith('/product/') ? products.find(p=>productPath(p.slug)===path) : undefined;
  const guide = guidePages[path];
  const known = !!product || publicPaths.includes(path.slice(1)) || ['/checkout','/cart','/favorites'].includes(path);
  const meta = guide ? {...pageMetadata(path),title:guide.searchTitle||guide.title,description:guide.searchDescription||guide.description,index:true} : pageMetadata(path,product,products);
  if(!known) meta.index=false;
  const content = path==='/brands/silhouette'?silhouettePageHTML(products,brandFilters):path==='/privacy'?privacyPageHTML():['/terms','/consent'].includes(path)?checkoutDocumentHTML(path):path==='/delivery'?deliveryPageHTML():path==='/cookies'?cookiesPageHTML():path==='/favorites'?favoritesPageHTML():path==='/cart'?cartPageHTML(products):path==='/checkout'?checkoutPageHTML(products):product ? productHTML(product,products) : path.startsWith('/catalog')&&known ? catalogHTML(path,products,catalogURL) : path==='/about'?aboutHTML(editorial):path==='/lenses'?lensesPageHTML():guide?guidePageHTML(path,{preview:previewMode}):'<section class="wrap saved-page"><h1>Страница не найдена</h1><p>Возможно, модель больше не входит в коллекцию.</p><a class="button" href="/catalog">Смотреть каталог</a></section>';
  let html = shell.replace(/<script[^>]+id="seo-data"[^>]*>[\s\S]*?<\/script>/g,'');
  if(path==='/')html=html.replace(/<!-- hero-slides:start -->[\s\S]*?<!-- hero-slides:end -->/,()=>`<!-- hero-slides:start -->${heroSlidesHTML(editorial)}<!-- hero-slides:end -->`);
  html=html.replace(/<title>[^<]*<\/title>/,()=>`<title>${esc(meta.title)}</title>`).replace(/(<meta name="description" content=")[^"]*/,(_,prefix)=>prefix+esc(meta.description)).replace(/(<meta name="robots" content=")[^"]*/,(_,prefix)=>prefix+(meta.index?'index,follow':path==='/favorites'?'noindex,nofollow':'noindex,follow')).replace(/(<link rel="canonical" href=")[^"]*/,(_,prefix)=>prefix+esc(siteURL+meta.path));
  for(const [key,value] of Object.entries({'og:title':meta.title,'og:description':meta.description,'og:url':siteURL+meta.path}))html=html.replace(new RegExp(`(<meta property="${key}" content=")[^"]*`),(_,prefix)=>prefix+esc(value));
  html=html.replace(/<meta property="og:image"[^>]*>/g,'');
  const preview=meta.image||product?.images?.[0]?.src||'/assets/eduard-business-gold-white-watch-v10.webp';
  html=html.replace('</head>',()=>`<meta property="og:image" content="${esc(new URL(preview,siteURL).href)}">\n</head>`);
  if(path!=='/') {
    html=html.replace(/<link rel="preload" as="image"[^>]*>\s*/g,'');
    const homeStart=html.indexOf('<div id="home">'),routeViewMarker='<div id="route-view" hidden></div>',routeViewStart=html.indexOf(routeViewMarker);
    if(homeStart>=0&&routeViewStart>homeStart) {
      html=html.slice(0,homeStart)+`<div id="home" hidden></div><div id="route-view">${content}${productPageState(path, product)}</div>`+html.slice(routeViewStart+routeViewMarker.length);
    } else {
      html=html.replace('<div id="home">','<div id="home" hidden>').replace(routeViewMarker,()=>`<div id="route-view">${content}${productPageState(path, product)}</div>`);
    }
  }
  if (product) {
    // Product pages skip the home intro. Do this before the first paint, even
    // when deferred scripts are still waiting for the application modules.
    html=html.replace('<div class="site-intro"','<div class="site-intro is-skip"')
      .replace('</main>','</main><script async src="/assets/ui/gallery-first-paint.js"></script>');
  }
  const schemas=pageSchemas(path,meta,product,guide?.breadcrumbs);
  html=html.replace('</head>',()=>`<script type="application/ld+json" id="seo-data">${json(schemas)}</script>\n</head>`);
  return {html:html.replace(/[ \t]+$/gm,''),status:known?200:404};
}
