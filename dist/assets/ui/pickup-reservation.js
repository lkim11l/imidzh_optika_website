import {escapeHTML} from './components.js';

const endpoint = '/api/pickup-reservations';
const availablePrice = price => typeof price === 'number' && price > 0 &&
  price <= 10000000 && Number(price.toFixed(2)) === price;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const canReserve = product => !product.isMock && typeof product.id === 'string' && uuid.test(product.id) && availablePrice(product.price);
const money = new Intl.NumberFormat('ru-RU', {
  style:'currency', currency:'RUB', minimumFractionDigits:0, maximumFractionDigits:2
});
const submitText = 'Отправить запрос на бронь';

export const formatPickupPrice = price => money.format(price);

export function pickupPhoneNumber(value) {
  const number = value.trim();
  if (!/^\+?[\d\s()-]+$/.test(number)) return null;

  const digits = number.replace(/\D/g, '');
  if (number.startsWith('+')) return /^7\d{10}$/.test(digits) ? '+'+digits : null;
  if (/^\d{10}$/.test(digits)) return '+7'+digits;
  return /^[78]\d{10}$/.test(digits) ? '+7'+digits.slice(1) : null;
}

export function pickupReservationHTML(product) {
  if (!canReserve(product)) return '';

  return `<div class="pickup-reservation" data-pickup-reservation hidden>
    <button type="button" class="button secondary pickup-reservation-button" data-pickup-open aria-haspopup="dialog" aria-controls="pickup-dialog">Забронировать для самовывоза</button>
    <dialog id="pickup-dialog" aria-labelledby="pickup-title" aria-describedby="pickup-terms">
      <button type="button" class="close" data-pickup-close aria-label="Закрыть">×</button>
      <h2 id="pickup-title">Бронь для самовывоза</h2>
      <p class="pickup-model">${escapeHTML(product.brand)} ${escapeHTML(product.model)}</p>
      <div class="pickup-summary">
        <p>Цена при самовывозе <strong data-pickup-price>${formatPickupPrice(product.price)}</strong></p>
        <p>Москва, Лермонтовский проспект, 19, корп. 1, ТЦ «Феникс», 1-й этаж.</p>
      </div>
      <p id="pickup-terms">Цена фиксируется при отправке запроса. Дождитесь звонка сотрудника салона. После подтверждения товар будет ждать вас 24 часа.</p>
      <form method="post" action="${endpoint}" data-pickup-form>
        <label>Как к вам обращаться<input name="customer_name" autocomplete="given-name" minlength="2" maxlength="80" required></label>
        <label>Телефон<input name="customer_phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="24" placeholder="+7 (___) ___-__-__" required></label>
        <div class="pickup-consent">
          <label class="booking-consent"><input type="checkbox" name="accepted" required>Согласен на обработку имени и телефона для связи по этой заявке.</label>
          <a href="/consent" target="_blank" rel="noopener noreferrer">Согласие на обработку персональных данных</a>
        </div>
        <p class="pickup-status" role="status" data-pickup-status></p>
        <button type="submit" class="button" data-pickup-submit>${submitText}</button>
      </form>
      <div data-pickup-success hidden>
        <h3 tabindex="-1">Запрос на бронь принят</h3>
        <p>Номер заявки <strong data-pickup-number></strong></p>
        <p>Ожидайте подтверждения от сотрудника салона.</p>
        <button type="button" class="button" data-pickup-done>Понятно</button>
      </div>
    </dialog>
  </div>`;
}

export function mountPickupReservation(root, product, {
  enabled, openDialog, onAccepted = () => {}, send = fetch, newRequestId = () => crypto.randomUUID()
}) {
  const block = root.querySelector('[data-pickup-reservation]');
  if (!block || !enabled) return null;

  const dialog = block.querySelector('dialog');
  const trigger = block.querySelector('[data-pickup-open]');
  const closeButton = dialog.querySelector('[data-pickup-close]');
  const form = dialog.querySelector('form');
  const name = form.elements.customer_name;
  const phone = form.elements.customer_phone;
  const consent = form.elements.accepted;
  const status = form.querySelector('[data-pickup-status]');
  const submit = form.querySelector('[data-pickup-submit]');
  const price = dialog.querySelector('[data-pickup-price]');
  const success = dialog.querySelector('[data-pickup-success]');
  const successHeading = success.querySelector('h3');
  const controls = [closeButton, name, phone, consent, submit];
  let currentPrice = product.price;
  let requestId;
  let busy = false;
  let accepted = false;
  let disposed = false;
  let changedPrice = false;

  function setBusy(value) {
    busy = value;
    controls.forEach(control => { control.disabled = value; });
    submit.textContent = value ? 'Отправляем…' : changedPrice ? 'Подтвердить новую цену и отправить' : submitText;
  }

  trigger.addEventListener('click', () => {
    if (dialog.open) return;
    openDialog(dialog);
    if (dialog.open) (accepted ? successHeading : name).focus();
  });
  closeButton.addEventListener('click', () => {
    if (!busy) dialog.close();
  });
  dialog.querySelector('[data-pickup-done]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!disposed) trigger.focus();
  });
  form.addEventListener('input', event => {
    requestId = undefined;
    if (event.target === name) name.setCustomValidity('');
    if (event.target === phone) phone.setCustomValidity('');
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || accepted || disposed) return;

    const customerName = name.value.trim();
    const customerPhone = pickupPhoneNumber(phone.value);
    name.setCustomValidity(customerName.length < 2 ? 'Введите имя из двух или более символов.' : '');
    phone.setCustomValidity(customerPhone ? '' : 'Введите российский номер телефона, например +7 (999) 000-00-00.');
    if (!form.reportValidity()) return;

    setBusy(true);
    status.textContent = '';
    let afterSubmit = submit;
    try {
      requestId ??= newRequestId();
      const response = await send(endpoint, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          request_id:requestId,
          product_id:product.id,
          price:currentPrice,
          customer_name:customerName,
          customer_phone:customerPhone,
          accepted:consent.checked
        }),
        signal:AbortSignal.timeout(20000)
      });
      const result = await response.json().catch(() => null);
      if (disposed) return;

      if (response.status === 409 && availablePrice(result?.price) && result.price !== currentPrice) {
        currentPrice = result.price;
        changedPrice = true;
        requestId = undefined;
        price.textContent = formatPickupPrice(currentPrice);
        status.textContent = `Цена изменилась. Новая цена ${price.textContent}. Проверьте её и подтвердите отправку.`;
      } else if (response.ok && result?.status === 'pending' && result.id === requestId && result.price === currentPrice) {
        accepted = true;
        form.reset();
        form.hidden = true;
        success.querySelector('[data-pickup-number]').textContent = '№ '+result.id.slice(0,8).toUpperCase();
        success.hidden = false;
        afterSubmit = successHeading;
        // Measurement cannot turn an accepted request into an error or trigger a retry.
        try { Promise.resolve(onAccepted({accepted:true, requestId:result.id})).catch(() => {}); }
        catch {}
      } else {
        status.textContent = typeof result?.error === 'string' && result.error ? result.error :
          'Не удалось проверить, получен ли запрос. Повторите отправку.';
      }
    } catch {
      if (!disposed) status.textContent = 'Не удалось проверить, получен ли запрос. Повторите отправку.';
    } finally {
      if (!disposed) {
        setBusy(false);
        if (dialog.open) afterSubmit.focus();
      }
    }
  });

  block.hidden = false;
  return {dispose() {
    disposed = true;
    dialog.close();
    block.hidden = true;
  }};
}
