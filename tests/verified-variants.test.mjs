import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureProducts} from './fixtures/test-catalog.mjs';
import {productCard} from '../dist/assets/ui/components.js';
import {productDetailHTML} from '../dist/assets/ui/product-detail.js';
import {renderPage} from '../server/pages.mjs';
import {readFileSync} from 'node:fs';

const shell=readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
const basic=fixtureProducts[0];
const shades=[
 ['2a53d3df-632c-4cb7-9785-e3413d39c55d','дымчато-сиреневый градиент','Линзы: фотохромные, '],
 ['44538f58-8015-4468-9b37-40c9faa53531','розово-сиреневый градиент','Цвет линз: '],
 ['f9e29b21-b135-4ea7-8d75-e68970e5029f','небесно-голубой градиент','Цвет линз: ']
];
const original={...basic,brand:'Renaissance',model:'RENAISSANCE LXI (61)',category:'sunglasses'};
test('the three archived editions distinguish lens shades alongside original card titles',()=>{
 for(const [id,shade,prefix] of shades){
  const model={...original,id,description:'Пример\n- '+prefix+shade+'\n- Ширина линзы: 56 мм'};
  const card=productCard(model);
  assert.ok(card.includes('<h3>'+model.model+'</h3>'));
  assert.ok(card.includes('Линзы — '+shade));
  assert.ok(productDetailHTML(model,[]).includes('Линзы — '+shade));
  for(const wrong of [{id:'other'},{brand:'New'},{model:'LXI'},{category:'optical'},{isMock:true},{description:'Слова '+shade},{description:model.description+'\n- Цвет линз: другой цвет'}]){
   assert.ok(!productCard({...model,...wrong}).includes('Линзы — '+shade));
  }
 }
});
const base={...basic,brand:'Silhouette',category:'optical'};
const variants=['CL 9040 52/19','CQ 6560 54/19','FK 7010 54/19','CR 7538 54/19'].map((key,i)=>({
 ...base,id:'id'+i,slug:'variant-'+i,model:'5515_'+key+' Sil_TMA_MUST_17',attributes:{'Цвет':['Черный','Серебро','Серебро','Золото'][i]},
 shortDescription:'Размер заушника\n150\nРазмер линзы\n'+(i===0?'52':'54')+'\nШирина переносицы\n19'
}));
test('5515 compares present editions by code and actual measurements, keeps all existing recommended products',()=>{
 for(const current of variants){
  const page=productDetailHTML(current,[basic],'',variants);
  assert.ok(page.includes('href="/product/'+basic.slug+'"'));
  const nav=page.match(/<nav class="model-editions"[^]*?<\/nav>/)?.[0];
  assert.ok(nav);assert.equal(nav.match(/href=/g).length,3);
  assert.ok(!nav.includes('/product/'+current.slug));
  for(const other of variants.filter(o=>o!==current)){
   assert.ok(nav.includes('/product/'+other.slug));
   assert.ok(nav.includes(other.model.slice(5,18).trim()));
  }
  assert.ok(renderPage(shell,'/product/'+current.slug,variants).html.includes(nav));
 }
});
test('no automatic linking of unrelated codes, missing products, duplicates, placeholders or conflicting dimensions',()=>{
 const [current,next]=variants;
 const render=others=>productDetailHTML(current,[],'',[current,...others]);
 assert.ok(render([next]).includes('class="model-editions"'));
 for(const changed of [{model:'FLX_09'},{brand:'Other'},{category:'sunglasses'},{isMock:true},{slug:''},{id:current.id},
  {model:next.model.replace('54/19','00/00')},{shortDescription:next.shortDescription.replace('54','53')},{shortDescription:''}]){
  assert.ok(!render([{...next,...changed}]).includes('class="model-editions"'));
 }
 assert.ok(!render([next,{...next,id:'dup',slug:'dup'}]).includes('class="model-editions"'));
 assert.ok(!render([]).includes('class="model-editions"'));
});
