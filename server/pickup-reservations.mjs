import {supabaseConfig} from '../dist/assets/data/supabase-config.js';

export const reservationUUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxBodyBytes = 4096;
const unavailable = 'Бронь сейчас недоступна. Позвоните в салон: +7 (495) 641-66-76.';
const invalid = 'Проверьте имя, телефон и согласие на обработку данных.';

function validPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10000000 &&
    Number(value.toFixed(2)) === value;
}

export function reservationInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const {request_id,product_id,price,customer_name,customer_phone,accepted} = value;
  if (typeof request_id !== 'string' || !reservationUUID.test(request_id) ||
      typeof product_id !== 'string' || !reservationUUID.test(product_id) || !validPrice(price) ||
      typeof customer_name !== 'string' || customer_name.trim().length < 2 ||
      customer_name.length > 80 || /[\u0000-\u001f\u007f]/.test(customer_name) ||
      typeof customer_phone !== 'string' || !/^\+7\d{10}$/.test(customer_phone) || accepted !== true) return null;
  return {request_id:request_id.toLowerCase(),product_id:product_id.toLowerCase(),price,customer_name:customer_name.trim(),customer_phone,accepted};
}

export function createPickupReservationHandler({env=process.env,fetcher=fetch}={}) {
  return async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const reply = (status,body) => {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') {
      res.setHeader('Allow','POST');
      return reply(405,{error:'Метод недоступен.'});
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return reply(403,{error:'Запрос отклонён.'});
    if (req.headers.origin) {
      try {
        const from = new URL(req.headers.origin);
        if (from.host !== req.headers.host || !['http:','https:'].includes(from.protocol)) {
          return reply(403,{error:'Запрос отклонён.'});
        }
      } catch {
        return reply(403,{error:'Запрос отклонён.'});
      }
    }
    if (env.PICKUP_RESERVATIONS_ENABLED !== 'true' || !env.SUPABASE_SERVICE_ROLE_KEY) return reply(503,{error:unavailable});
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(415,{error:invalid});
    }
    if (Number(req.headers['content-length']) > maxBodyBytes) return reply(413,{error:invalid});
    const chunks = [];
    let size = 0;
    let payload;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBodyBytes) return reply(413,{error:invalid});
        chunks.push(chunk);
      }
      payload = reservationInput(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      return reply(400,{error:invalid});
    }
    if (!payload) return reply(400,{error:invalid});
    try {
      const base = env.SUPABASE_URL || supabaseConfig.url;
      const key = env.SUPABASE_SERVICE_ROLE_KEY;
      const response = await fetcher(base+'/rest/v1/rpc/optika_request_pickup_reservation',{
        method:'POST', headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(10000)
      });
      const result = await response.json().catch(()=>null);
      if (!response.ok) {
        if (result?.code === 'PT409' && result?.message === 'idempotency_key_conflict') {
          return reply(409,{error:'Этот номер запроса уже использован. Обновите карточку и повторите.'});
        }
        if (result?.code === '22023') return reply(400,{error:invalid});
        return reply(503,{error:unavailable});
      }
      if (result?.status === 'price_changed' && validPrice(result.price)) {
        return reply(409,{error:'Цена изменилась. Проверьте новую цену и подтвердите её.',price:result.price});
      }
      if (result?.status === 'unavailable') return reply(409,{error:'Эту модель сейчас нельзя забронировать.'});
      if (result?.status === 'rate_limited') {
        return reply(429,{error:'Запрос с этим телефоном уже отправлялся. Подождите или позвоните в салон.'});
      }
      if (result?.status !== 'pending' || result.id !== payload.request_id || result.price !== payload.price) {
        return reply(503,{error:'Не удалось подтвердить приём запроса. Повторите отправку.'});
      }
      return reply(200,{id:result.id,price:result.price,status:'pending'});
    } catch {
      return reply(503,{error:unavailable});
    }
  };
}
