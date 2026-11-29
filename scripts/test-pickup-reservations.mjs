import {createPickupReservationHandler} from '../server/pickup-reservations.mjs';

const day = 24 * 60 * 60 * 1000;
const token = 'local-pickup-fixture-admin';
export const fixtureAdmin = Object.freeze({email:'test@example.invalid',password:'pickup-test'});

export function createPickupReservationFixtures(products, now = Date.now) {
  const reservations = new Map();
  const isHeld = (row, time) => row.status === 'confirmed' && Date.parse(row.expires_at) > time;
  const held = (productId, time) => [...reservations.values()].some(({row}) =>
    row.product_id === productId && isHeld(row, time));
  const list = () => [...reservations.values()].reverse().map(({row}) => ({
    ...row,
    status:row.status === 'confirmed' && !isHeld(row, now()) ? 'expired' : row.status
  }));
  const handler = createPickupReservationHandler({
    env:{PICKUP_RESERVATIONS_ENABLED:'true',SUPABASE_SERVICE_ROLE_KEY:'fixture-only',SUPABASE_URL:'http://127.0.0.1'},
    fetcher:async (_url, {body}) => {
      const input = JSON.parse(body);
      const {request_id:id,product_id,price,customer_name,customer_phone} = input;
      const previous = reservations.get(id);
      const ack = {id,price,status:'pending'};
      if (previous) {
        if (previous.body !== body) {
          return Response.json({code:'PT409',message:'idempotency_key_conflict'},{status:409});
        }
        return Response.json(ack);
      }
      const product = products.find(item => item.id === product_id && !item.isMock);
      const time = now();
      if (!product || !product.price || held(product_id, time)) return Response.json({status:'unavailable'});
      const recent = [...reservations.values()].some(({row}) => row.product_id === product_id &&
        row.customer_phone === customer_phone && Date.parse(row.created_at) > time - 300000);
      if (recent) return Response.json({status:'rate_limited'});
      if (price !== product.price) return Response.json({status:'price_changed',price:product.price});
      const row = {
        ...ack,product_id,product_name:product.brand+' '+product.model,customer_name,customer_phone,
        created_at:new Date(time).toISOString(),confirmed_at:null,expires_at:null
      };
      reservations.set(id,{body,row});
      return Response.json(ack);
    }
  });
  function transition({reservation_id,action}) {
    const entry = reservations.get(reservation_id);
    const conflict = message => ({status:409,body:{code:'PT409',message}});
    if (!entry) return {status:404,body:{code:'PT404',message:'reservation_not_found'}};
    const {row} = entry;
    const time = now();
    const nextStatus = {confirm:'confirmed',cancel:'cancelled',complete:'completed'}[action];
    if (!nextStatus) return {status:400,body:{code:'22023',message:'invalid_reservation_transition'}};
    if (row.status === nextStatus && (nextStatus !== 'confirmed' || isHeld(row,time))) return {status:200,body:row};
    if (action === 'confirm' && row.status === 'pending') {
      if (held(row.product_id,time)) return conflict('product_already_reserved');
      row.confirmed_at = new Date(time).toISOString();
      row.expires_at = new Date(time + day).toISOString();
    } else if (!(action === 'cancel' && row.status === 'pending') &&
        !(['cancel','complete'].includes(action) && isHeld(row,time))) {
      return conflict('reservation_state_changed');
    }
    row.status = nextStatus;
    return {status:200,body:row};
  }
  return {
    handler,list,transition,reset:()=>reservations.clear(),
    authorized:req => req.headers.authorization === 'Bearer '+token,
    signIn:input => input.email === fixtureAdmin.email && input.password === fixtureAdmin.password
      ? {access_token:token,refresh_token:'local-fixture-refresh',expires_in:3600,user:{id:'20000000-0000-4000-8000-000000000001',email:fixtureAdmin.email}} : null
  };
}
