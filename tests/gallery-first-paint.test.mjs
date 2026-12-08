import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {renderPage} from '../server/pages.mjs';
import {compilePreservedStyles} from '../scripts/compile-preserved-styles.mjs';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

const shell = await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
const script = await readFile(new URL('../dist/assets/ui/gallery-first-paint.js',import.meta.url),'utf8');
const tag = '<script async src="/assets/ui/gallery-first-paint.js"></script>';

test('only a valid server-rendered product bypasses the intro and loads the helper after its gallery',async () => {
  const {css} = await compilePreservedStyles();
  assert.match(css.toString(),/\.site-intro\.is-skip\{display:none\}/);
  for (const item of fixtureProducts) {
    const {html,status}=renderPage(shell,'/product/'+item.slug,fixtureProducts);
    assert.equal(status,200);
    assert.ok(html.includes('class="site-intro is-skip"'));
    assert.equal(html.split(tag).length,2);
    assert.ok(html.indexOf('id="gallery-image"')>0 && html.indexOf(tag)>html.indexOf('id="gallery-image"'));
    assert.match(html,/<img id="gallery-image" [^>]*fetchpriority="high"[^>]*loading="eager"/);
    assert.ok(html.includes('<noscript>'));
  }
  for (const path of ['/','/catalog','/catalog/optical','/product/unpublished','/cart','/lenses']) {
    const {html}=renderPage(shell,path,fixtureProducts);
    assert.ok(!html.includes('gallery-first-paint') && html.includes('class="site-intro"'),path);
  }
});

function frame({complete=false,width=0,source='/image.webp',state='loading'}={}) {
  const listeners=new Map();
  const image={
    complete,naturalWidth:width,isConnected:true,parentElement:{dataset:{imageState:state}},
    getAttribute:key=>key==='src'?source:null,
    set src(_) { assert.fail('The initial handler must not request an image'); },
    set srcset(_) { assert.fail('Keep native source selection'); },
    addEventListener:(name,cb)=>listeners.set(name,cb),
    removeEventListener:(name,cb)=>{if(listeners.get(name)===cb)listeners.delete(name);}
  };
  return {image,listeners,data:image.parentElement.dataset};
}
function boot(...frames) {
  runInNewContext(script,{document:{querySelectorAll(selector) {
    assert.equal(selector,'#route-view .product-gallery [data-product-image] > img');
    return frames.map(f=>f.image);
  }}});
}

test('cached images and missing or broken sources settle immediately, including thumbnails',()=>{
  const photo=frame({complete:true,width:640}),thumb=frame({complete:true,width:160});
  const broken=frame({complete:true}),empty=frame({source:null});
  boot(photo,thumb,broken,empty);
  for(const item of [photo,thumb,broken,empty]){
    assert.equal(item.data.imageState,item.image.naturalWidth?'loaded':'error');
    assert.equal(item.listeners.size,0);
  }
  boot();
});

test('pending load and error branches release both listeners without retrying',()=>{
  for(const outcome of ['load','error']){
    const item=frame();
    boot(item);
    assert.equal(item.data.imageState,'loading');
    assert.equal(item.listeners.size,2);
    item.image.complete=true;
    item.image.naturalWidth=outcome==='load'?640:0;
    item.listeners.get(outcome)();
    assert.equal(item.data.imageState,outcome==='load'?'loaded':'error');
    assert.equal(item.listeners.size,0);
  }
});

test('late callbacks do not alter detached images or the state set by the application',()=>{
  const gone=frame(),handled=frame(),done=frame({complete:true,state:'loaded'});
  boot(gone,handled,done);
  gone.image.isConnected=false;
  handled.data.imageState='loaded';
  gone.listeners.get('error')();
  handled.listeners.get('error')();
  assert.equal(gone.data.imageState,'loading');
  assert.equal(handled.data.imageState,'loaded');
  assert.equal(done.data.imageState,'loaded');
  for(const item of [gone,handled,done])assert.equal(item.listeners.size,0);
});
