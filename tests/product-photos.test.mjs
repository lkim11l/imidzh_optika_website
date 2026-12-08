import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderPage} from '../server/pages.mjs';
import {ProductImage} from '../dist/assets/ui/components.js';
import {refreshProductImages, setProductImageSource} from '../dist/assets/ui/product-image.js';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

test('catalog, gallery and related photos have a no-script style for the initial server markup', async () => {
  const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  for (const path of ['/catalog/optical', '/product/test-optical-one']) {
    const page = renderPage(shell, path, fixtureProducts);
    assert.equal(page.status, 200);
    const head = page.html.split('</head>')[0];
    const css = head.match(/<noscript>\s*<style>([\s\S]*?)<\/style>\s*<\/noscript>/)?.[1];
    assert.ok(css);
    assert.match(css, /\.product-media>img\[src\]\{[^}]*opacity:1/);
    assert.match(css, /img:not\(\[src\]\)\+\.image-fallback\{opacity:1/);
    assert.match(page.html, /data-product-image data-image-state="loading"><img [^>]*src="\/__fixtures\/frame\.svg"[^>]*alt="[^"]+"/);
    if (path.startsWith('/product/')) {
      assert.match(page.html, /id="gallery-image" src="\/__fixtures\/frame\.svg"/);
      assert.match(page.html, /class="related-section"[\s\S]*?data-product-image/);
    }
  }
  assert.match(ProductImage(null), /<img(?![^>]*\bsrc=)[^>]*><span class="image-fallback"/);
});

function gallery() {
  const frame = {dataset:{imageState:'loaded'}};
  const writes = [];
  let source = '/first.svg';
  const image = {
    complete:true, naturalWidth:640, alt:'First',
    getAttribute:name => name === 'src' ? source : null,
    closest:() => frame, removeAttribute() {},
    set src(value) { writes.push(value); source = value; this.complete = false; this.naturalWidth = 0; }
  };
  const refresh = () => refreshProductImages({querySelectorAll:() => [image]});
  return {image, state:frame.dataset, writes, refresh};
}

test('a broken gallery image stays in fallback until a valid source is selected, without automatic retries', () => {
  const {image, state, writes, refresh} = gallery();
  setProductImageSource(image, '/broken.svg', 'Missing view');
  assert.equal(state.imageState, 'loading');
  image.complete = true;
  refresh();
  assert.equal(state.imageState, 'error');
  assert.equal(image.alt, 'Missing view');
  refresh();
  assert.deepEqual(writes, ['/broken.svg']);
  setProductImageSource(image, '/side.svg', 'Side view');
  assert.equal(state.imageState, 'loading');
  image.complete = true;
  image.naturalWidth = 640;
  refresh();
  assert.equal(state.imageState, 'loaded');
  assert.equal(image.alt, 'Side view');
  assert.deepEqual(writes, ['/broken.svg', '/side.svg']);
});
