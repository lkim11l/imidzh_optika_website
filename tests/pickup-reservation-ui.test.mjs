import test from 'node:test';
import assert from 'node:assert/strict';
import {pickupPhoneNumber, pickupReservationHTML} from '../dist/assets/ui/pickup-reservation.js';
import {productDetailHTML} from '../dist/assets/ui/product-detail.js';
import {fixtureProducts} from './fixtures/test-catalog.mjs';

test('pickup accepts a pasted or typed Russian number without replacing digits', () => {
  for (const value of ['+79990000019', '+7 (999) 000-00-19', '9990000019', '89990000019', '7 999 000 00 19']) {
    assert.equal(pickupPhoneNumber(value), '+79990000019');
  }
  for (const value of ['+7+79990000019', '+779990000019', '+19990000019', '+7999000001', '999000001', '9990000019#3']) {
    assert.equal(pickupPhoneNumber(value), null);
  }
});

test('server markup keeps the reservation hidden until enabled on an eligible product', () => {
  const product = fixtureProducts[0];
  const markup = pickupReservationHTML(product);
  assert.match(markup, /data-pickup-reservation hidden/);
  assert.match(markup, /24 часа/);
  assert.match(markup, /href="\/consent"/);
  assert.ok(pickupReservationHTML({...product,price:10000000}));
  for (const ineligible of [{isMock:true}, {id:'invalid'}, {price:0}, {price:10000000.01}, {price:20.001}]) {
    assert.equal(pickupReservationHTML({...product,...ineligible}), '');
  }
});

test('product detail and pickup dialog agree on a price with kopecks', () => {
  const markup = productDetailHTML({...fixtureProducts[0],price:1000.45},[]);
  assert.match(markup, /class="detail-price">1\s000,45\s₽<\/p>/);
  assert.match(markup, /data-pickup-price>1\s000,45\s₽<\/strong>/);
});
