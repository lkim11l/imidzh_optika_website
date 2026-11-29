-- Adds a manual pickup reservation workflow alongside the existing order requests.
begin;

create table public.optika_pickup_reservations (
  id uuid primary key,
  product_id uuid not null,
  product_name text not null,
  price numeric(14,2) not null check (price > 0 and price <= 10000000),
  customer_name text not null check (length(customer_name) between 2 and 80),
  customer_phone text not null check (customer_phone ~ '^\+7[0-9]{10}$'),
  consent boolean not null check (consent),
  consent_version text not null default 'pickup-reservation-v1',
  status text not null default 'pending'
    check (status in ('pending','confirmed','completed','cancelled','expired')),
  created_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz,
  expires_at timestamptz,
  constraint pickup_reservation_dates check (
    (
      confirmed_at is null and expires_at is null and status in ('pending','cancelled')
    ) or (
      confirmed_at is not null and expires_at is not null
      and status in ('confirmed','completed','cancelled','expired')
      and confirmed_at >= created_at and expires_at = confirmed_at + interval '24 hours'
    )
  )
);

alter table public.optika_pickup_reservations enable row level security;
revoke all on public.optika_pickup_reservations from public, anon, authenticated, service_role;

create unique index optika_pickup_reservation_one_confirmed
  on public.optika_pickup_reservations(product_id) where status = 'confirmed';
create index optika_pickup_reservation_phone_rate
  on public.optika_pickup_reservations(product_id, customer_phone, created_at desc);

create function public.optika_pickup_reservation_payload(
  reservation public.optika_pickup_reservations, at_time timestamptz
) returns jsonb
language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'id', reservation.id,
    'product_id', reservation.product_id,
    'product_name', reservation.product_name,
    'price', reservation.price,
    'customer_name', reservation.customer_name,
    'customer_phone', reservation.customer_phone,
    'status', case when reservation.status = 'confirmed' and reservation.expires_at <= at_time
      then 'expired' else reservation.status end,
    'created_at', reservation.created_at,
    'confirmed_at', reservation.confirmed_at,
    'expires_at', reservation.expires_at
  );
$$;
revoke all on function public.optika_pickup_reservation_payload(public.optika_pickup_reservations,timestamptz)
  from public, anon, authenticated, service_role;

create function public.optika_request_pickup_reservation(
  request_id uuid, product_id uuid, price numeric, customer_name text, customer_phone text, accepted boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  previous public.optika_pickup_reservations%rowtype;
  item public.optika_products%rowtype;
  normalized_name text := pg_catalog.btrim(customer_name);
  catalog_price numeric;
  catalog_name text;
  at_time timestamptz;
begin
  if request_id is null or product_id is null or price is null or price not between 0.01 and 10000000
    or pg_catalog.round(price, 2) <> price or accepted is distinct from true
    or normalized_name is null or pg_catalog.length(normalized_name) not between 2 and 80
    or normalized_name ~ '[[:cntrl:]]' or customer_phone is null or customer_phone !~ '^\+7[0-9]{10}$' then
    raise exception using errcode = '22023', message = 'invalid_pickup_reservation';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(request_id::text, 791327));
  select r.* into previous from public.optika_pickup_reservations r where r.id = request_id;
  if found then
    if previous.product_id is distinct from product_id or previous.price is distinct from price
      or previous.customer_name is distinct from normalized_name
      or previous.customer_phone is distinct from customer_phone then
      raise exception using errcode = 'PT409', message = 'idempotency_key_conflict';
    end if;
    -- A retry acknowledges the original request, without returning customer or staff data.
    return pg_catalog.jsonb_build_object('id', previous.id, 'price', previous.price, 'status', 'pending');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(product_id::text, 791328));
  select p.* into item from public.optika_products p
    where p.id = product_id::text and p.published and coalesce(p.data->>'isMock','false') = 'false'
      and pg_catalog.jsonb_typeof(p.data->'price') = 'number'
    for share;
  if not found then
    return pg_catalog.jsonb_build_object('status','unavailable');
  end if;

  at_time := pg_catalog.clock_timestamp();
  if exists (
    select 1 from public.optika_pickup_reservations r
    where r.product_id = $2 and r.status = 'confirmed' and r.expires_at > at_time
  ) then
    return pg_catalog.jsonb_build_object('status','unavailable');
  end if;
  if exists (
    select 1 from public.optika_pickup_reservations r
    where r.product_id = $2 and r.customer_phone = $5 and r.created_at > at_time - interval '5 minutes'
  ) then
    return pg_catalog.jsonb_build_object('status','rate_limited');
  end if;

  catalog_price := (item.data->>'price')::numeric;
  if catalog_price is null or catalog_price not between 0.01 and 10000000
    or pg_catalog.round(catalog_price, 2) <> catalog_price then
    return pg_catalog.jsonb_build_object('status','unavailable');
  end if;
  if catalog_price <> price then
    return pg_catalog.jsonb_build_object('status','price_changed','price',catalog_price);
  end if;

  catalog_name := pg_catalog.btrim(pg_catalog.concat_ws(' ', item.data->>'brand', item.data->>'model'));
  insert into public.optika_pickup_reservations(
    id, product_id, product_name, price, customer_name, customer_phone, consent, created_at
  ) values (
    request_id, product_id, coalesce(nullif(catalog_name,''), 'Товар ' || item.slug),
    catalog_price, normalized_name, customer_phone, true, at_time
  );
  return pg_catalog.jsonb_build_object('id', request_id, 'price', catalog_price, 'status', 'pending');
end;
$$;
revoke all on function public.optika_request_pickup_reservation(uuid,uuid,numeric,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.optika_request_pickup_reservation(uuid,uuid,numeric,text,text,boolean) to service_role;

create function public.optika_list_pickup_reservations() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.optika_is_admin(), false) then
    raise exception using errcode = '42501', message = 'reservation_admin_required';
  end if;
  return (
    select coalesce(
      pg_catalog.jsonb_agg(public.optika_pickup_reservation_payload(r, pg_catalog.statement_timestamp())
        order by r.created_at desc, r.id desc), '[]'::jsonb
    )
    from public.optika_pickup_reservations r
  );
end;
$$;
revoke all on function public.optika_list_pickup_reservations() from public, anon, authenticated, service_role;
grant execute on function public.optika_list_pickup_reservations() to authenticated;

create function public.optika_transition_pickup_reservation(reservation_id uuid, action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  reservation public.optika_pickup_reservations%rowtype;
  target_product uuid;
  at_time timestamptz;
begin
  if not coalesce(public.optika_is_admin(), false) then
    raise exception using errcode = '42501', message = 'reservation_admin_required';
  end if;
  if reservation_id is null or action is null or action not in ('confirm','cancel','complete') then
    raise exception using errcode = '22023', message = 'invalid_reservation_transition';
  end if;

  select r.product_id into target_product from public.optika_pickup_reservations r where r.id = reservation_id;
  if not found then
    raise exception using errcode = 'PT404', message = 'reservation_not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target_product::text, 791328));
  select r.* into strict reservation
    from public.optika_pickup_reservations r where r.id = reservation_id for update;
  at_time := pg_catalog.clock_timestamp();

  if (action = 'confirm' and reservation.status = 'confirmed' and reservation.expires_at > at_time)
    or (action = 'cancel' and reservation.status = 'cancelled')
    or (action = 'complete' and reservation.status = 'completed') then
    return public.optika_pickup_reservation_payload(reservation, at_time);
  end if;

  if action = 'confirm' and reservation.status = 'pending' then
    perform 1 from public.optika_products p
      where p.id = target_product::text and p.published and coalesce(p.data->>'isMock','false') = 'false'
      for share;
    if not found then
      raise exception using errcode = 'PT409', message = 'product_unavailable';
    end if;
    -- Re-read the clock after waiting for the product record. Expired holds cannot block this SKU.
    at_time := pg_catalog.clock_timestamp();
    update public.optika_pickup_reservations r set status = 'expired'
      where r.product_id = target_product and r.status = 'confirmed' and r.expires_at <= at_time;
    if exists (
      select 1 from public.optika_pickup_reservations r where r.product_id = target_product and r.status = 'confirmed'
    ) then
      raise exception using errcode = 'PT409', message = 'product_already_reserved';
    end if;
    update public.optika_pickup_reservations r
      set status = 'confirmed', confirmed_at = at_time, expires_at = at_time + interval '24 hours'
      where r.id = reservation_id returning r.* into reservation;
  elsif action = 'cancel' and (
    reservation.status = 'pending' or (reservation.status = 'confirmed' and reservation.expires_at > at_time)
  ) then
    update public.optika_pickup_reservations r set status = 'cancelled'
      where r.id = reservation_id returning r.* into reservation;
  elsif action = 'complete' and reservation.status = 'confirmed' and reservation.expires_at > at_time then
    update public.optika_pickup_reservations r set status = 'completed'
      where r.id = reservation_id returning r.* into reservation;
  else
    raise exception using errcode = 'PT409', message = 'reservation_state_changed';
  end if;

  return public.optika_pickup_reservation_payload(reservation, at_time);
end;
$$;
revoke all on function public.optika_transition_pickup_reservation(uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.optika_transition_pickup_reservation(uuid,text) to authenticated;

notify pgrst,'reload schema';
commit;
