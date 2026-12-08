import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderPage} from '../server/pages.mjs';
import {relatedProducts} from '../dist/assets/data/related-products.js';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

function frame(id, overrides = {}) {
  return {
    ...fixtureProducts[0],
    id:String(id), slug:'frame-' + id, model:'5599_HY 8540 50/15',
    brand:'Silhouette', price:25000, ...overrides
  };
}

test('each frame receives four distinct reciprocal links in its own category regardless of input order', () => {
  const catalog = Array.from({length:61}, (_, i) => frame(i, {
    category:i % 3 ? 'optical' : 'sunglasses',
    price:20000 + (i % 7) * 3000,
    brand:i % 4 ? 'Silhouette' : 'Other',
    model:i % 5 ? '5599_AB 50/17' : 'A6 257'
  }));
  const reversed = Object.freeze(catalog.slice().reverse());
  const incoming = new Map(catalog.map(p => [p.slug, 0]));
  for (const product of catalog) {
    const links = relatedProducts(product, catalog);
    assert.deepEqual(links, relatedProducts({...product}, reversed));
    assert.equal(new Set(links.map(item => item.slug)).size, 4);
    for (const item of links) {
      assert.equal(item.category, product.category);
      assert.notEqual(item.id, product.id);
      assert.ok(catalog.includes(item));
      assert.ok(relatedProducts(item, catalog).includes(product));
      incoming.set(item.slug, incoming.get(item.slug) + 1);
    }
  }
  assert.deepEqual([...new Set(incoming.values())], [4]);
});

test('small collections use all available alternatives without self-links, duplicates or broken routes', () => {
  const product = frame(0);
  const alternatives = [frame(1), frame(2), frame(3), frame(4)];
  for (let n = 0; n <= alternatives.length; n++) {
    const available = alternatives.slice(0, n);
    assert.deepEqual(relatedProducts(product, [product, ...available]), available);
  }
  const invalid = [
    frame(0, {slug:'alias'}), frame(5, {slug:product.slug}),
    frame(1, {slug:'other-link'}), frame(6, {slug:'frame-1'}),
    frame(7, {slug:''}), frame(8, {slug:'../other'}), frame(9, {isMock:true}),
    frame(10, {category:'sunglasses'})
  ];
  assert.deepEqual(relatedProducts(product, [...invalid, alternatives[0]]), [alternatives[0]]);
});

test('equally priced variants use known lens and bridge sizes, with family and brand ahead of unrelated frames', () => {
  const source = frame(0, {model:'5599_HY', attributes:{'Размер линзы':'50 мм','Ширина переносицы':15}});
  const siblings = [
    frame(1, {model:'5599_AB 57/18'}),
    frame(2, {model:'5599_CD 50/15'}),
    frame(3, {model:'5515_AB 50/15'}),
    frame(4, {brand:'Other'})
  ];
  assert.deepEqual(relatedProducts(source, siblings).map(p => p.id), ['2','1','3','4']);
  const noSize = frame(0, {model:'5599_HY 00/00'});
  const prices = [frame(10, {price:60000}), frame(11, {price:26000, model:'5599_AB 68/25'})];
  assert.deepEqual(relatedProducts(noSize, prices).map(p => p.id), ['11','10']);
});

test('server-rendered product links match the shared browser selection with a reordered catalog', async () => {
  const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const catalog = Array.from({length:12}, (_, i) => frame(i, {price:20000 + i * 1500}));
  const product = catalog[4];
  const page = renderPage(shell, '/product/' + product.slug, catalog);
  assert.equal(page.status, 200);
  const section = page.html.split('class="related-section"')[1].split('</section>')[0];
  const links = [...section.matchAll(/href="\/product\/([^"]+)"/g)].map(match => match[1]);
  assert.equal(links.length, 4);
  assert.deepEqual(links, relatedProducts(product, catalog.slice().reverse()).map(p => p.slug));
});
