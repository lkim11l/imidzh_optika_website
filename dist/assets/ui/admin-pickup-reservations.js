import {request} from '../data/supabase.js';
import {escapeHTML as esc} from './components.js';

const dateInMoscow = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow'
});
const rubles = new Intl.NumberFormat('ru-RU', {
  style: 'currency', currency: 'RUB', minimumFractionDigits: 0, maximumFractionDigits: 2
});
const statuses = new Map([
  ['pending', 'Ожидает подтверждения'],
  ['confirmed', 'Подтверждена'],
  ['completed', 'Выдано'],
  ['cancelled', 'Отменена'],
  ['expired', 'Срок истёк']
]);
const successMessages = {
  confirm: 'Бронь подтверждена. Сообщите покупателю цену и время окончания брони.',
  complete: 'Выдача отмечена.',
  cancel: 'Бронь отменена.'
};

function statusOf(row) {
  return row.status === 'confirmed' && Date.parse(row.expires_at) <= Date.now()
    ? 'expired'
    : row.status;
}

function actionsFor(status, id) {
  const button = (action, label, attributes = '') =>
    `<button type="button" data-reservation-action="${action}" data-reservation-id="${id}" ${attributes}>${label}</button>`;
  if (status === 'pending') {
    return `<div class="actions">
      <label class="check"><input type="checkbox" data-reservation-set-aside> Товар отложен в салоне</label>
      ${button('confirm', 'Подтвердить на 24 часа', 'class="primary" disabled')}
      ${button('cancel', 'Отменить бронь')}
    </div>`;
  }
  if (status === 'confirmed') {
    return `<div class="actions">
      ${button('complete', 'Отметить выдачу', 'class="primary"')}
      ${button('cancel', 'Отменить бронь')}
    </div>`;
  }
  return '';
}

function reservationCard(row) {
  const status = statusOf(row);
  const date = iso => `<time datetime="${esc(iso)}">${esc(dateInMoscow.format(new Date(iso)))} МСК</time>`;
  const phone = /^\+7\d{10}$/.test(row.customer_phone)
    ? `<a href="tel:${esc(row.customer_phone)}">${esc(row.customer_phone)}</a>`
    : esc(row.customer_phone);
  return `<article class="panel admin-order">
    <div class="heading"><h2>${esc(row.product_name)}</h2><span>№ ${esc(String(row.id).slice(0, 8).toUpperCase())}</span></div>
    <p><strong>${esc(statuses.get(status) || 'Неизвестный статус')}</strong> · ${esc(rubles.format(row.price))}</p>
    <p>${esc(row.customer_name)} · ${phone}</p>
    <p>Заявка получена ${date(row.created_at)}</p>
    ${row.confirmed_at ? `<p>Подтверждена ${date(row.confirmed_at)}. Срок брони до ${date(row.expires_at)}.</p>` : ''}
    ${actionsFor(status, esc(row.id))}
  </article>`;
}

export async function renderPickupReservations(root, {
  message, setBusy, isCurrent = () => true, send = request
}) {
  const rpc = (name, body) => send(`/rest/v1/rpc/${name}`, {
    method: 'POST', authenticated: true, body
  });
  const list = async () => {
    const result = await rpc('optika_list_pickup_reservations', {});
    if (!Array.isArray(result)) throw new Error('Не удалось загрузить список броней.');
    return result;
  };
  let rows = [];
  let inProgress = false;

  const render = (loadingFailed = false) => {
    if (!isCurrent()) return;
    root.innerHTML = `<div class="heading">
      <div><h1>Брони</h1><p>Отложите товар в салоне, подтвердите бронь и позвоните покупателю.</p></div>
      <button type="button" id="refresh-reservations">Обновить</button>
    </div>${loadingFailed ? '<p class="empty panel">Не удалось загрузить брони. Нажмите «Обновить», чтобы повторить.</p>' :
    rows.length ? rows.map(reservationCard).join('') : '<p class="empty panel">Броней пока нет.</p>'}`;
    root.querySelector('#refresh-reservations').onclick = load;
    root.querySelectorAll('[data-reservation-set-aside]').forEach(input => {
      input.onchange = () => {
        input.closest('article').querySelector('[data-reservation-action="confirm"]').disabled = !input.checked;
      };
    });
    root.querySelectorAll('[data-reservation-action]').forEach(button => {
      button.onclick = () => transition(button);
    });
  };

  async function load() {
    if (inProgress || !isCurrent()) return;
    inProgress = true;
    root.innerHTML = '<p role="status">Загружаем брони…</p>';
    message('');
    try {
      rows = await list();
      render();
    } catch {
      render(true);
    } finally {
      inProgress = false;
    }
  }

  async function transition(button) {
    if (inProgress || !isCurrent()) return;
    const {reservationAction: action, reservationId: id} = button.dataset;
    if (action === 'confirm' && !button.closest('article').querySelector('[data-reservation-set-aside]')?.checked) return;
    const row = rows.find(item => String(item.id) === id);
    if (!row) return;
    if (statusOf(row) === 'expired') {
      render();
      message('Срок брони истёк.');
      return;
    }
    inProgress = true;
    setBusy(true);
    message('Сохраняем статус брони…');
    let statusMessage = successMessages[action];
    try {
      const updated = await rpc('optika_transition_pickup_reservation', {reservation_id: row.id, action});
      if (!updated || updated.id !== row.id || !statuses.has(updated.status)) {
        throw new Error('Не удалось проверить статус брони. Обновите список.');
      }
      rows = rows.map(item => item.id === row.id ? updated : item);
    } catch (error) {
      statusMessage = error.message || 'Не удалось изменить статус брони. Обновите список.';
      if (isCurrent()) {
        try {
          rows = await list();
        } catch {
          statusMessage += ' Не удалось обновить список броней.';
        }
      }
    } finally {
      inProgress = false;
      setBusy(false);
      if (isCurrent()) {
        render();
        message(statusMessage);
      }
    }
  }

  await load();
}
