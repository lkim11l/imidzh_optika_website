import test from 'node:test';
import assert from 'node:assert/strict';

const product = {id:'p1', slug:'detail', brand:'Test', price:100};
const path = '/product/detail';

async function setup(t, snapshot, response, version) {
  const original = Object.getOwnPropertyDescriptors(globalThis);
  t.after(() => {
    for (const key of ['fetch', 'location', 'document']) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else delete globalThis[key];
    }
  });
  globalThis.location = {pathname:path};
  globalThis.document = {getElementById(id) {
    return id === 'initial-product' ? {textContent:JSON.stringify({path, product:snapshot})} : null;
  }};
  // The checked-in client uses the public URL. A Timeweb build uses a relative
  // same-origin proxy. Both must retain the same collection and paging checks.
  globalThis.fetch = async url => {
    const target=new URL(url,'https://fixture.invalid');
    assert.match(target.pathname,/^(?:\/api\/backend)?\/rest\/v1\/optika_products$/);
    assert.equal(target.searchParams.get('limit'),'500');
    assert.equal(target.searchParams.get('published'),'eq.true');
    return {ok:true,json:async()=>response(target)};
  };
  return (await import('../dist/assets/data/product-repository.js?test=' + version)).productRepository;
}

test('a slow paged load stays shared and the cache lifetime starts after completion', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const repository = await setup(t, product, url => {
    calls++;
    const second = url.searchParams.get('offset') === '500';
    now += second ? 12000 : 19000;
    return second ? [] : Array.from({length:500}, (_, i) => ({id:String(i), slug:'other-' + i, data:{brand:'Test'}}));
  }, 'slow');
  const pending = repository.getProducts();
  now += 31000;
  const [all, brands] = await Promise.all([pending, repository.getBrands()]);
  assert.equal(all.length, 501);
  assert.deepEqual(brands, ['Test']);
  assert.deepEqual(await repository.getProduct('detail'), product);
  assert.equal(calls, 2);
});

test('the initial product survives lagging reloads until the list catches up, then follows changes', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  let rows = [];
  const repository = await setup(t, product, () => rows, 'partial');
  assert.deepEqual(await repository.getProducts(), [product]);
  globalThis.document = {};
  globalThis.location.pathname = '/product/other';
  now += 31000;
  assert.equal(await repository.getProduct('other'), null);
  globalThis.location.pathname = path;
  assert.deepEqual(await repository.getProduct('detail'), product);
  rows = [{id:product.id, slug:product.slug, data:{...product, price:120}}];
  now += 31000;
  assert.equal((await repository.getProduct('detail')).price, 120);
  rows = [];
  now += 31000;
  assert.equal(await repository.getProduct('detail'), null);
});

test('a real server 404 survives a stale list across refreshes and allows later republication', async t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const row = {id:product.id, slug:product.slug, data:product};
  let rows = [row];
  const repository = await setup(t, null, () => rows, '404');
  assert.deepEqual(await repository.getProducts(), []);
  globalThis.document = {};
  now += 31000;
  assert.equal(await repository.getProduct('detail'), null);
  rows = [];
  now += 31000;
  assert.equal(await repository.getProduct('detail'), null);
  rows = [row];
  now += 31000;
  assert.deepEqual(await repository.getProduct('detail'), product);
});
