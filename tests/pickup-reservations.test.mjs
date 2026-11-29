import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {test} from 'node:test';
import {createTestPreview} from '../scripts/test-preview.mjs';
import {fixtureAdmin} from '../scripts/test-pickup-reservations.mjs';
import {fixtureCustomer,fixtureProducts} from './fixtures/test-catalog.mjs';
import {runtimeConfigurationScript} from '../server/runtime-config.mjs';

test('pickup reservation stays disabled until the build is explicitly configured', () => {
  assert.match(runtimeConfigurationScript('',{}),/pickupReservations:false/);
  assert.match(runtimeConfigurationScript('',{PICKUP_RESERVATIONS_ENABLED:'true'}),/pickupReservations:false/);
  const script = runtimeConfigurationScript('',{PICKUP_RESERVATIONS_ENABLED:'true',SUPABASE_SERVICE_ROLE_KEY:'fixture-key'});
  assert.match(script,/pickupReservations:true/);
  assert.doesNotMatch(script,/fixture-key/);
});

test('isolated customer and staff endpoints agree on the price, expiry and availability', async t => {
  let now = Date.parse('2026-11-29T17:00:00.000Z');
  const product = {...fixtureProducts[0]};
  const {server} = createTestPreview({staffPreview:true,products:[product],reservationClock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port;
  const post = (path,body,headers={}) => fetch(base+path,{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)
  });
  const request = '/api/pickup-reservations';
  const rpc = name => '/api/backend/rest/v1/rpc/optika_'+name+'_pickup_reservation';
  const list = '/api/backend/rest/v1/rpc/optika_list_pickup_reservations';
  const first = {...fixtureCustomer,request_id:randomUUID(),product_id:product.id,price:product.price-100};
  const second = {...first,request_id:randomUUID(),customer_phone:'+79990000001',price:product.price};
  const mismatched = await post(request,first);
  assert.equal(mismatched.status,409);
  assert.equal((await mismatched.json()).price,product.price);
  first.price = product.price;
  assert.equal((await post(request,{...first,accepted:false})).status,400);
  assert.equal((await post(request,first,{Origin:'https://example.invalid'})).status,403);
  assert.equal((await post(list,{})).status,401);
  assert.equal((await post(rpc('transition'),{reservation_id:first.request_id,action:'confirm'})).status,401);

  const acknowledgement = {id:first.request_id,price:product.price,status:'pending'};
  assert.deepEqual(await (await post(request,first)).json(),acknowledgement);
  assert.deepEqual(await (await post(request,first)).json(),acknowledgement);
  assert.equal((await post(request,{...first,customer_name:'Другое имя'})).status,409);
  assert.equal((await post(request,{...first,request_id:randomUUID()})).status,429);
  assert.equal((await post(request,second)).status,200);
  const login = await post('/api/backend/auth/v1/token?grant_type=password',fixtureAdmin);
  assert.equal(login.status,200);
  const auth = {Authorization:'Bearer '+(await login.json()).access_token};
  const rows = async () => (await post(list,{},auth)).json();
  assert.equal((await rows()).length,2);
  assert.equal((await rows()).find(item=>item.id===first.request_id).expires_at,null);

  product.price += 500;
  now += 60_000;
  const through = (id,action) => post(rpc('transition'),{reservation_id:id,action},auth);
  const confirmed = await (await through(first.request_id,'confirm')).json();
  assert.equal(confirmed.status,'confirmed');
  assert.equal(confirmed.price,acknowledgement.price);
  assert.equal(Date.parse(confirmed.confirmed_at),now);
  const expiry = Date.parse(confirmed.expires_at);
  assert.equal(expiry-now,86_400_000);
  const conflict = await through(second.request_id,'confirm');
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).message,'product_already_reserved');
  const third = {...first,request_id:randomUUID(),price:product.price};
  assert.equal((await post(request,third)).status,409);
  assert.deepEqual(await (await post(request,first)).json(),acknowledgement);
  now = expiry - 1;
  assert.equal((await (await through(first.request_id,'confirm')).json()).expires_at,confirmed.expires_at);
  now = expiry;
  assert.equal((await rows()).find(item=>item.id===first.request_id).status,'expired');
  assert.equal((await through(first.request_id,'complete')).status,409);
  assert.equal((await post(request,third)).status,200);
  assert.equal((await (await through(second.request_id,'confirm')).json()).status,'confirmed');
  assert.equal((await (await through(second.request_id,'cancel')).json()).status,'cancelled');
  assert.equal((await (await through(third.request_id,'confirm')).json()).status,'confirmed');
  assert.equal((await (await through(third.request_id,'complete')).json()).status,'completed');
  assert.equal((await (await fetch(base+'/__test/state')).text()).includes(fixtureCustomer.customer_phone),false);
});
