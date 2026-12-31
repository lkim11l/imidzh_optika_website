import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pageMetadata, productSchema, siteURL} from '../dist/assets/data/seo.js';
import {publicPaths, renderPage} from '../server/pages.mjs';

const shell = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
const path = '/product/frame-b';
const frame = {
  id:'fixture-1', slug:'frame-b', brand:'TEST', model:'Frame B 54/18',
  category:'optical', price:17650, images:[{src:'/fixture-b.webp',alt:'Оправа'}],
  shortDescription:'', description:'', attributes:{}
};
const description = data => pageMetadata(path, {...frame, ...data}).description;

test('a complete sentence wins over a fragment of the following sentence', () => {
  const copy = 'Оправа с тонкими дужками. ' + 'Примеряем следующую модель '.repeat(20);
  const snippet = description({description:copy});
  assert.match(snippet, /Оправа с тонкими дужками\./);
  assert.doesNotMatch(snippet, /Примеряем/);
  assert.ok(snippet.length <= 300);
});

test('a long spec list keeps complete rows and never splits a size or a unit', () => {
  const rows = Array.from({length:18}, (_, i) => 'Ширина линзы ' + (50 + i) + ' мм');
  const snippet = description({shortDescription:rows.join('\n')});
  assert.match(snippet, /Ширина линзы 50 мм/);
  assert.match(snippet, /\d+ мм[. …]*$/);
  assert.ok(snippet.length <= 300);
});

test('unpunctuated text ends at a whole word, even next to an emoji', () => {
  const snippet = description({description:'многогранная 🟢 оправа '.repeat(25)});
  assert.match(snippet, /многогранная 🟢 оправа/);
  assert.match(snippet, /(?:многогранная|🟢|оправа)[. …]*$/);
  assert.equal(snippet.isWellFormed(), true);
  assert.ok(snippet.length <= 300);
});

test('when the copy fits, a trailing stock phrase cannot displace or cut it', () => {
  const copy = 'Лёгкая оправа. '.repeat(17).trim();
  const snippet = description({description:copy});
  assert.ok(snippet.endsWith(copy));
  assert.ok(snippet.length <= 300);
});

test('a single overlong catalogue token is not partially exposed as a model code', () => {
  const snippet = description({description:'Ж'.repeat(350)});
  assert.match(snippet, /TEST Frame B 54\/18/);
  assert.doesNotMatch(snippet, /Ж/);
  assert.ok(snippet.length <= 300);
});

test('a long product entry prefers its actual specs over references to another model', () => {
  const item = {...frame, model:'FLX_09', shortDescription:'Ширина линзы 54 мм\nПереносица 16 мм',
    description:'Ранее выпускали FLX_08. ' + 'Дальнейшие подробности. '.repeat(20)};
  const meta = pageMetadata(path, item);
  assert.match(meta.description, /FLX_09.*54 мм.*16 мм\./);
  assert.doesNotMatch(meta.description, /FLX_08/);
  assert.equal(productSchema(item).description, item.description);
});

test('zero lens placeholders in the specs do not change product codes and real sizes', () => {
  for (const line of ['Размер линзы: 0;', 'Размер линзы\n0']) {
    const item = {...frame, model:'8720 6040 00/00 SG',
      shortDescription:'Размер заушника 135\n' + line + '\nЦвет серый'};
    const meta = pageMetadata(path, item);
    assert.doesNotMatch(meta.description, /Размер линзы/i);
    assert.match(meta.description, /8720 6040 00\/00 SG.*135.*Цвет серый/);
    assert.equal(productSchema(item).description, item.shortDescription);
  }
  assert.match(description({shortDescription:'Размер линзы: 52;'}), /Размер линзы: 52/);
});

test('oversized codes can never produce a split identifier or an oversized description', () => {
  const item = {...frame, model:'Ж'.repeat(320)};
  const meta = pageMetadata(path, item);
  assert.ok(meta.description.length > 0 && meta.description.length <= 300);
  assert.doesNotMatch(meta.description, /Ж/);
  assert.ok(meta.title.includes(item.model));
  assert.equal(productSchema(item).model, item.model);
});

test('a standalone heading repeated in catalogue copy only appears once in the preview', () => {
  const text = 'TEST Frame B 54/18\nЛёгкая оправа. ' + 'Другие параметры. '.repeat(20);
  const meta = description({description:text});
  assert.equal(meta.match(/TEST Frame B 54\/18/g)?.length, 1);
  assert.match(meta, /Лёгкая оправа\./);
});

test('plain text previews omit leftover emphasis markers without losing a code suffix', () => {
  const item = {...frame, model:'TF853 28E *3', shortDescription:'Размеры:** 60–13–145 мм.'};
  const meta = pageMetadata(path, item);
  assert.match(meta.description, /TF853 28E \*3/);
  assert.match(meta.description, /60–13–145 мм/);
  assert.doesNotMatch(meta.description, /\*\*/);
  assert.equal(productSchema(item).description, item.shortDescription);
});

test('empty copy uses only known public characteristics and keeps the model intact', () => {
  const item = {...frame, shortDescription:'  ', attributes:{
    'Цвет':'Серебро', 'Форма':'Бабочка', 'Материал оправы':'Титан+пластик',
    'Внутренняя заметка':'закрытое поле', 'Размер линзы':'0 мм'
  }};
  const before = structuredClone(item);
  const meta = pageMetadata(path, item);
  assert.match(meta.description, /TEST Frame B 54\/18/);
  for (const value of ['Серебро', 'Бабочка', 'Титан+пластик']) {
    assert.ok(meta.description.includes(value), value);
  }
  assert.doesNotMatch(meta.description, /закрытое поле|0 мм|в наличии/i);
  assert.equal(meta.path, path);
  assert.equal(meta.index, true);
  assert.equal(pageMetadata(path, {...item, isMock:true}).index, false);
  assert.deepEqual(productSchema(item).offers, {
    '@type':'Offer', url:siteURL + path, price:17650, priceCurrency:'RUB'
  });
  assert.deepEqual(item, before);
});

test('no usable copy or properties still gives a category without guessing characteristics', () => {
  const snippet = description({attributes:{'Цвет':' ', 'Форма':null, 'Материал оправы':'—'}});
  assert.match(snippet, /оправы для зрения/i);
  assert.doesNotMatch(snippet, /Цвет|Форма|Материал|undefined|null/);
});

test('the HTML description and social preview use the same text without mutating the product', () => {
  const text = 'Лёгкая оправа. ' + 'Сохраняем текст полностью. '.repeat(20);
  const item = {...frame, description:text};
  const meta = pageMetadata(path, item);
  const {html} = renderPage(shell, path, [item]);
  assert.ok(html.includes('<meta name="description" content="' + meta.description + '"'));
  assert.ok(html.includes('<meta property="og:description" content="' + meta.description + '"'));
  assert.ok(html.includes(text));
  assert.equal(productSchema(item).description, text);
});

test('metadata supplies the same preview as the server on every public route', () => {
  const products = [{...frame, brand:'Silhouette', model:'5599 HY 8540'}];
  for (const entry of publicPaths) {
    const route = '/' + entry;
    const meta = pageMetadata(route, undefined, products);
    const {html} = renderPage(shell, route, products);
    const preview = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    assert.ok(meta.image, route);
    assert.equal(new URL(meta.image, siteURL).href, preview, route);
    if (route === '/brands/silhouette') assert.equal(preview, siteURL + '/fixture-b.webp');
  }
});

test('a product uses its own photo or the same fallback as a page without a product', () => {
  assert.equal(pageMetadata(path, frame).image, '/fixture-b.webp');
  const noPhoto = pageMetadata(path, {...frame, images:[]});
  assert.ok(noPhoto.image);
  assert.equal(noPhoto.image, pageMetadata('/').image);
});
