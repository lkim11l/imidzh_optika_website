import test from 'node:test';
import assert from 'node:assert/strict';
import {renderPickupReservations} from '../dist/assets/ui/admin-pickup-reservations.js';

const pending = {
  id: '1696c287-4771-437a-b957-55bfe8cb7786',
  product_id: 'frame-1',
  product_name: 'Silhouette <TMA>',
  price: 29797.5,
  customer_name: 'Анна & Со',
  customer_phone: '+79999990000',
  status: 'pending',
  created_at: '2026-11-29T15:04:00.000Z',
  confirmed_at: null,
  expires_at: null
};

function panel() {
  const refresh = {};
  const buttons = {};
  const checkbox = {checked: false, closest: () => article};
  const article = {
    querySelector: selector => selector.includes('set-aside') ? checkbox : buttons.confirm
  };
  const root = {
    innerHTML: '',
    querySelector: () => refresh,
    querySelectorAll: selector => {
      if (selector.includes('set-aside')) {
        checkbox.checked = false;
        return root.innerHTML.includes('data-reservation-set-aside') ? [checkbox] : [];
      }
      return Array.from(root.innerHTML.matchAll(/data-reservation-action="(\w+)" data-reservation-id="([^"]+)" ([^>]*)>/g),
        ([, action, id, properties]) => {
          const button = {
            dataset: {reservationAction: action, reservationId: id},
            disabled: properties.includes('disabled'),
            closest: () => article
          };
          buttons[action] = button;
          return button;
        });
    }
  };
  return {root, checkbox, refresh, buttons};
}

test('shows the saved price, phone, Moscow time and actions permitted by reservation status', async () => {
  const {root} = panel();
  const expired = {
    ...pending,
    id: '2c3216d4-7d98-4f96-852c-e85a8c7eb06d',
    confirmed_at: '2020-11-29T15:04:00.000Z',
    expires_at: '2020-11-30T15:04:00.000Z',
    status: 'confirmed'
  };
  const completed = {...expired, id: '3c3216d4-7d98-4f96-852c-e85a8c7eb06d', status: 'completed'};
  await renderPickupReservations(root, {
    message() {}, setBusy() {},
    send: async (path, options) => {
      assert.equal(path, '/rest/v1/rpc/optika_list_pickup_reservations');
      assert.deepEqual(options, {method: 'POST', authenticated: true, body: {}});
      return [pending, expired, completed];
    }
  });

  const [pendingCard, expiredCard, completedCard] = root.innerHTML.split('<article').slice(1);
  assert.match(pendingCard, /Silhouette &lt;TMA&gt;/);
  assert.match(pendingCard, /Анна &amp; Со/);
  assert.match(pendingCard, /29\s797,5\s₽/);
  assert.match(pendingCard, /href="tel:\+79999990000"/);
  assert.match(pendingCard, /29\.11\.2026,? 18:04 МСК|29\.11\.26,? 18:04 МСК/);
  assert.match(pendingCard, /data-reservation-action="confirm"[^>]* disabled/);
  assert.match(pendingCard, /data-reservation-action="cancel"/);
  assert.match(expiredCard, /Срок истёк/);
  assert.match(expiredCard, /Срок брони до.*18:04 МСК/);
  assert.match(completedCard, /Выдано/);
  assert.doesNotMatch(expiredCard + completedCard, /data-reservation-action/);
});

test('requires staff to set the product aside and serializes actions', async () => {
  const {root, checkbox, buttons, refresh} = panel();
  const messages = [];
  const busy = [];
  let transitions = 0;
  let lists = 0;
  const now = Date.now();
  const confirmed = {
    ...pending,
    status: 'confirmed',
    confirmed_at: new Date(now).toISOString(),
    expires_at: new Date(now + 86400000).toISOString()
  };
  let records = [pending];
  await renderPickupReservations(root, {
    message: value => messages.push(value),
    setBusy: value => busy.push(value),
    send: async (path, options) => {
      if (path.endsWith('optika_list_pickup_reservations')) {
        lists++;
        return records;
      }
      assert.equal(path, '/rest/v1/rpc/optika_transition_pickup_reservation');
      assert.deepEqual(options, {
        method: 'POST', authenticated: true,
        body: {reservation_id: pending.id, action: transitions ? 'complete' : 'confirm'}
      });
      records = [transitions ? {...confirmed, status: 'completed'} : confirmed];
      transitions++;
      return records[0];
    }
  });
  await buttons.confirm.onclick();
  assert.equal(transitions, 0);
  checkbox.checked = true;
  checkbox.onchange();
  assert.equal(buttons.confirm.disabled, false);
  await Promise.all([buttons.confirm.onclick(), buttons.confirm.onclick()]);
  assert.equal(transitions, 1);
  assert.match(messages.at(-1), /Бронь подтверждена/);
  assert.match(root.innerHTML, /Срок брони до/);
  assert.match(root.innerHTML, /data-reservation-action="complete"/);
  assert.doesNotMatch(root.innerHTML, /data-reservation-action="confirm"/);
  await buttons.complete.onclick();
  assert.equal(transitions, 2);
  assert.match(root.innerHTML, /Выдано/);
  assert.doesNotMatch(root.innerHTML, /data-reservation-action/);
  await refresh.onclick();
  assert.equal(lists, 2);
  assert.deepEqual(busy, [true, false, true, false]);
  assert.equal(root.innerHTML.match(/<article/g).length, 1);
});
