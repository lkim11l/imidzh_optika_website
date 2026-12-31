import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {createApp} from '../server/timeweb.mjs';
import seo from '../api/seo.mjs';

test('public service pages stay open without a catalogue, while inventory and sitemap return a retryable error',async()=>{
 const original=globalThis.fetch;
 let attempts=0;
 globalThis.fetch=async()=>{attempts++;return {ok:false,status:503}};
 async function get(page){
  const headers={};
  const res={setHeader:(key,value)=>headers[key]=value,end:body=>{res.body=body}};
  await seo({method:'GET',url:'/'+page,query:{page}},res);
  return {...res,headers};
 }
 try{
  for(const path of ['proverka-zreniya','lenses','lenses/hoya-miyosmart','lenses/progressivnye-linzy','lenses/kak-vybrat-linzy','delivery']){
   const response=await get(path);
   assert.equal(response.statusCode,200,path);
   assert.match(response.body,/name="robots" content="index,follow"/);
   assert.ok(response.body.includes('https://optikim.ru/'+path));
   assert.ok(response.body.includes('href="tel:+74956416676"'));
  }
  assert.equal(attempts,0);
  for(const path of ['catalog/optical','brands/silhouette','sitemap.xml','product/missing']){
   const response=await get(path);assert.equal(response.statusCode,503,path);
   assert.equal(response.headers['Retry-After'],'60');
  }
 }finally{globalThis.fetch=original}
});
test('direct GET and HEAD index aliases redirect to one canonical home and preserve tracking parameters',async()=>{
 const app=createApp({staging:true,seoHandler:async(req,res)=>res.end('OK')});
 app.listen(0,'127.0.0.1');await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 try{
  for(const method of ['GET','HEAD']){
   const r=await fetch(base+'/index.html?utm_medium=maps&x=a%20b',{method,redirect:'manual'});
   assert.equal(r.status,308);assert.equal(r.headers.get('location'),'/?utm_medium=maps&x=a%20b');
  }
  assert.equal((await fetch(base+'/',{redirect:'manual'})).status,200);
  const admin=await fetch(base+'/admin/index.html',{redirect:'manual'});assert.equal(admin.headers.get('location'),'/admin');
 }finally{app.closeAllConnections();await new Promise(r=>app.close(r))}
});
