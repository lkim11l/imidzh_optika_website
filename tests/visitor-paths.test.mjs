import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderPage, sitemap} from '../server/pages.mjs';
import {lensesPageHTML} from '../dist/assets/ui/lenses-page.js';
import {guidePageHTML} from '../dist/assets/ui/lens-guides.js';
import {createAnalytics,sanitizeAnalyticsURL} from '../dist/assets/analytics.js';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

const shell=await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
test('parents can see the child order requirements and get to the right service directly from the child panel',()=>{
 const panels=lensesPageHTML().match(/<details class="lens-detail"[\s\S]*?<\/details>/g);
 assert.equal(panels.length,9);
 const kids=panels.find(p=>p.includes('миопии для детей'));
 assert.ok(kids.includes('/lenses/kak-vybrat-linzy#children'));
 assert.ok(kids.includes('href="/lenses/hoya-miyosmart"'));
 assert.match(kids,/рецепт/);
 assert.match(kids,/детям.{0,30}не проводим|не проверяем зрение детям|проверки зрения детям.{0,12}нет/i);
 assert.equal(panels.filter(p=>p.includes('data-booking')).length,8);
});
test('repair has a contact path without forcing a prescription or a different service',()=>{
 const btn=shell.match(/<button[^>]*>Обсудить ремонт очков/)[0];
 assert.ok(!btn.includes('data-booking')&&!btn.includes('data-callback'));
});
test('the parent instruction provides an actionable path and the route is present at each service entry',()=>{
 const kids=guidePageHTML('/lenses/hoya-miyosmart');
 assert.ok(/<section id="parent-visit">[^]*?Нажмите «<(?:button|a) [^>]+>Обсудить заказ<\//.test(kids));
 for(const route of ['/proverka-zreniya','/lenses/progressivnye-linzy','/lenses/hoya-miyosmart']){
  const html=guidePageHTML(route);
  const header=html.match(/<header>[^]*?<\/header>/)[0];
  assert.ok(header.includes('1207435686'));assert.ok(header.includes('Лермонтовский проспект'));
  assert.ok(html.includes('ТЦ «Феникс», первый этаж'));
  assert.ok(header.includes('Лермонтовский проспект, 19, корп. 1, ТЦ «Феникс», первый этаж.'));
 }
});
test('all attributed reviews link to the salon and never a user profile',()=>{
 const links=[...shell.matchAll(/class="customer-review-source" href="([^"]+)"/g)].map(x=>x[1]);
 assert.equal(links.length,3);
 for(const href of links) assert.ok(href.includes('/1207435686/reviews/')&&!href.includes('/maps/user/'));
});
test('the first response to favorites is a private utility page rather than a missing model',()=>{
 const result=renderPage(shell,'/favorites',fixtureProducts);
 assert.equal(result.status,200);
 assert.ok(result.html.includes('<h1>То, что понравилось.</h1>'));
 assert.ok(!result.html.includes('Страница не найдена'));
 assert.ok(result.html.includes('name="robots" content="noindex,nofollow"'));
 assert.ok(!sitemap(fixtureProducts).includes('/favorites'));
});
test('a brand filter has the same selection in SSR, with the canonical for the category and escaped query',()=>{
 const products=fixtureProducts.map((p,i)=>({...p,brand:i===1?'Silhouette':'Example'}));
 const input=new URL('https://optikim.ru/catalog/optical?brand=Silhouette');
 const render=()=>renderPage(shell,'/catalog/optical',products,{}, {catalogURL:input}).html;
 const html=render();
 assert.ok(html.includes('/product/test-optical-two'));
 assert.ok(!html.includes('/product/test-optical-one'));
 assert.ok(!html.includes('/product/test-sunglasses-one'));
 assert.ok(html.includes('rel="canonical" href="https://optikim.ru/catalog/optical"'));
 input.searchParams.set('q','<b>frame</b>');const noMatch=render();
 assert.ok(!noMatch.includes('<b>frame</b>'));assert.ok(!noMatch.includes('data-product-id='));
});
test('analytics distinguishes two public paths without exposing private slugs or query strings',()=>{
 for(const path of ['/brands/silhouette','/delivery']){
  assert.equal(sanitizeAnalyticsURL(path+'?q=private#person'),'https://optikim.ru'+path);
  const a=createAnalytics({mode:'dry-run'});a.navigate(path);
  assert.notEqual(a.getEvents()[0].title,'Страница сайта');
 }
 assert.equal(sanitizeAnalyticsURL('/brands/not-safe?q=user'),'https://optikim.ru/other');
 assert.equal(sanitizeAnalyticsURL('/product/private-slug'),'https://optikim.ru/product');
});
test('general contact clicks and accepted pickup requests are separate, anonymous and deduplicated',()=>{
 const a=createAnalytics({mode:'dry-run'});a.navigate('/product/SECRET-123?q=NAME');
 assert.equal(a.trackSiteContact('phone'),true);
 assert.equal(a.trackSiteContact('private'),false);
 assert.equal(a.pickupRequestSuccess({accepted:false,requestId:'SECRET'}),false);
 assert.equal(a.pickupRequestSuccess({accepted:true,requestId:'SECRET'}),true);
 assert.equal(a.pickupRequestSuccess({accepted:true,requestId:'SECRET'}),false);
 assert.deepEqual(a.getEvents().filter(e=>e.type==='goal').map(e=>e.name),['site_contact_click','pickup_request_success']);
 assert.ok(!JSON.stringify(a.getEvents()).includes('SECRET'));
 const no=createAnalytics();assert.equal(no.trackSiteContact('telegram'),false);
 assert.equal(no.pickupRequestSuccess({accepted:true,requestId:'SECRET'}),false);
});

test('the about page keeps the salon invitation and opens the adult vision conditions',()=>{
 const about=renderPage(shell,'/about',fixtureProducts).html.match(/<div class="about-invitation">[^]*?<\/div>/)[0];
 assert.ok(about.includes('href="/#store"'));
 assert.ok(about.includes('href="/proverka-zreniya"'));
});
test('a service avoids evaluating the collection until relevant, including other-tab updates', async()=>{
 const {shopStore}=await import('../dist/assets/state/store.js');
 const old=globalThis.localStorage;
 const entries=new Map();
 try{
  globalThis.localStorage={getItem:key=>entries.get(key)};
  assert.equal(shopStore.hasSavedSelection(),false);
  entries.set('imidzh-optika:favorites:v1','["model"]');assert.equal(shopStore.hasSavedSelection(),true);
  entries.clear();entries.set('imidzh-optika:cart:v1','[{"id":"foo","quantity":1}]');assert.equal(shopStore.hasSavedSelection(),true);
  globalThis.localStorage={getItem(){throw new Error('blocked')}};
  assert.equal(shopStore.hasSavedSelection(),false);
 }finally{globalThis.localStorage=old;}
});
