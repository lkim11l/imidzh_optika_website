import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {supabaseConfig} from '../dist/assets/data/supabase-config.js';
import {renderYandexFeed} from '../server/yandex-feed-xml.mjs';

const template = readFileSync(new URL('../dist/feeds/silhouette-five.xml', import.meta.url), 'utf8');
const at = Date.parse('2026-12-07T22:03:04.567Z');
const file = '2fb46296-aaa1-46ae-830e-902621d0bbae.png';
const storage = supabaseConfig.url + '/storage/v1/object/public/optika-products/';
const item = {
  id:'307683f7-6135-42d1-afd3-1a9b87e68eb2', slug:'new-model', category:'optical',
  brand:'Fresh', model:'NY 28', price:24500, images:[{src:storage + file}]
};
const render = (changes = {}) => renderYandexFeed([{...item, ...changes}], template, at);
const textOf = (xml, tag) => xml.match(new RegExp('<' + tag + '>([^<]+)</' + tag + '>'))?.[1];

test('YML uses the Moscow date, a stable compact ID and the current site photo proxy', () => {
  const xml = render();
  assert.match(xml, /<yml_catalog date="2026-12-08T01:03:04\+03:00">/);
  assert.match(xml, /<offer id="307683f7613542d1afd3" available="true">/);
  assert.match(xml, /<url>https:\/\/optikim\.ru\/product\/new-model<\/url>/);
  assert.equal(textOf(xml, 'picture'), 'https://optikim.ru/api/product-image?file=' + file + '&amp;w=640');
  assert.equal(textOf(xml, 'categoryId'), '2');
  assert.equal(textOf(xml, 'price'), '24500');
  assert.equal(render({images:[{src:'/api/product-image?file=' + file + '&w=320'}]}), xml);
  assert.equal(render({images:[{src:storage + file + '?cache=1'}]}), xml);
  assert.equal(render(), xml);
});

test('YML preserves all original offer fields, including the long pilot IDs and the original texts', () => {
  const blocks = [...template.matchAll(/<offer id="([^"]+)"[^>]*>[\s\S]*?<\/offer>/g)];
  const products = blocks.map(([block]) => {
    const slug = textOf(block,'url').split('/').pop();
    const id = slug.slice(-32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
    const brand = textOf(block,'vendor').replaceAll('&amp;','&');
    const model = textOf(block,'name').replaceAll('&amp;','&')
      .replace(/^(Оправа для очков|Солнцезащитные очки) /, '').slice(brand.length + 1);
    return {id, slug, model, brand,
      category:textOf(block,'categoryId') === '1' ? 'sunglasses' : 'optical',
      price:Number(textOf(block,'price')), images:[{src:textOf(block,'picture').replaceAll('&amp;','&')}]};
  });
  assert.equal(blocks.filter(([, id]) => id.length === 36).length, 5);
  const xml = renderYandexFeed(products, template, at);
  const stripDate = s => s.replace(/date="[^"]+"/, 'date=""').trim();
  assert.equal(stripDate(xml) === stripDate(template), true, 'Original YML differs apart from the timestamp');
  const pilot = blocks.findIndex(([,id]) => id.length === 36);
  const changed = renderYandexFeed([{...products[pilot], slug:'moved', price:18750, images:item.images}], template, at);
  assert.ok(changed.includes('<offer id="' + blocks[pilot][1] + '"'));
  assert.ok(changed.includes('<name>' + textOf(blocks[pilot][0],'name') + '</name>'));
  assert.equal(textOf(changed,'price'), '18750');
  assert.equal(textOf(changed,'categoryId'), textOf(blocks[pilot][0],'categoryId'));
  assert.equal(textOf(changed,'picture'), textOf(render(),'picture'));
  assert.match(changed, /<url>https:\/\/optikim\.ru\/product\/moved<\/url>/);
  assert.equal((changed.match(/<offer /g) || []).length, 1);
  for (const [change, title] of [
    [{category:'optical'}, textOf(blocks[pilot][0],'name').replace('Солнцезащитные очки', 'Оправа для очков')],
    [{brand:'Other'}, 'Солнцезащитные очки Other ' + products[pilot].model],
    [{model:'Next Edition'}, 'Солнцезащитные очки ' + products[pilot].brand + ' Next Edition']
  ]) {
    const updated = renderYandexFeed([{...products[pilot], ...change}],template,at);
    assert.ok(updated.includes('<offer id="' + blocks[pilot][1] + '"'));
    assert.ok(updated.includes('<name>' + title + '</name>'));
    assert.equal(textOf(updated,'description'), title + '.');
  }
});

test('YML removes trailing promotional labels, repeats and internal fields and escapes text exactly once', () => {
  const xml = render({
    brand:'X + Y & Z', model:'A1 <55> X + Y & Z Новинка! БЕСТСЕЛЛЕР', category:'sunglasses',
    description:'private text', notes:'not for export', attributes:{
      'Форма':'"Круг" & <овал>', 'Материал оправы':'0', 'Цвет':"Розовый 'А'", 'Закупка':'999'
    }
  });
  const offer = xml.slice(xml.indexOf('<offer '));
  const name = 'Солнцезащитные очки X + Y &amp; Z A1 &lt;55&gt;';
  assert.equal(textOf(offer,'name'), name);
  assert.equal(textOf(offer,'vendor'), 'X + Y &amp; Z');
  assert.equal(textOf(offer,'description'), name + '. Форма: &quot;Круг&quot; &amp; &lt;овал&gt;. Цвет: Розовый &apos;А&apos;.');
  assert.doesNotMatch(offer, /private text|not for export|Закупка|БЕСТСЕЛЛЕР|Новинка|Материал оправы|&amp;amp;/);
});

test('Malformed, incomplete and unpublished rows fail the complete YML generation', () => {
  const valid = {...item, id:'00112233-4455-6677-8899-aabbccddeeff', slug:'first'};
  for (const change of [
    {id:'missing'}, {slug:'../x'}, {slug:'x?y=1'}, {price:NaN}, {price:0}, {price:-1},
    {price:'5'}, {price:1.234}, {brand:'  '}, {model:'bad\u0000value'}, {category:'unknown'},
    {model:'x'.repeat(155)}, {isMock:true}, {published:false}, {images:[]}, {images:[{}]},
    {images:[{src:'https://evil.test/storage/v1/object/public/optika-products/' + file}]},
    {images:[{src:'https://evil.test/api/product-image?file=' + file}]},
    {images:[{src:'/api/product-image?file=../../private.jpg'}]},
    {images:[{src:'/api/product-image?file=' + file + '&file=other'}]}
  ]) assert.throws(() => renderYandexFeed([valid, {...item,...change}], template, at));
  for (const bad of [[], null, [null], [{...item},null]]) assert.throws(() => renderYandexFeed(bad,template,at));
  assert.throws(() => renderYandexFeed([item],template,NaN));
});

test('YML rejects duplicate addresses, duplicate IDs, compact-ID collisions and damaged templates', () => {
  for (const change of [{slug:'different'}, {id:'00112233-4455-6677-8899-aabbccddeeff'},
    {slug:'another',id:'307683f7-6135-42d1-afd3-000000000000'}]) {
    assert.throws(() => renderYandexFeed([item,{...item,...change}],template,at));
  }
  for (const bad of [null, '', '<shop/>', template.slice(0,-50), template.replace('<name>Оптика','<name>Other'),
    template.replace('<offers>', '<offers><offer id="1"></offer>'), template.replace('<description>', '<description><script/>'),
    template.replace('</description>', '&broken;</description>')]) {
    assert.throws(() => renderYandexFeed([item],bad,at));
  }
});
