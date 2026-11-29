// Usage: node scripts/test-pickup-reservations-sql.mjs <postgres-bin> <absolute-path-to-pg-package>
// Starts a disposable PostgreSQL cluster on a private Unix socket, never the working database.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const [bin, clientPackage] = process.argv.slice(2);
assert.ok(bin && clientPackage && isAbsolute(bin) && isAbsolute(clientPackage),
  'Specify absolute PostgreSQL bin and pg package paths');
const {Client} = createRequire(import.meta.url)(clientPackage);
const root = mkdtempSync(join(tmpdir(), 'pickup-pg-'));
const dataDir = join(root, 'data');
const env = {PATH: process.env.PATH, LANG: 'C', TZ: 'UTC'};
const run = (file, args) => execFileSync(join(bin, file), args, {env, encoding: 'utf8'});
const clients = [];
let started = false;
let checks = 0;

async function connect(applicationName) {
  const client = new Client({
    host: root, port: 5432, user: 'pickup_test', database: 'postgres', ssl: false,
    application_name: applicationName, connectionTimeoutMillis: 3000, statement_timeout: 4000,
  });
  await client.connect();
  clients.push(client);
  return client;
}

async function check(name, callback) {
  await callback();
  checks++;
  console.log('PASS', name);
}

async function as(client, role, work) {
  await client.query('set role ' + role);
  try {
    return await work();
  } finally {
    await client.query('reset role');
  }
}

const id = number => '60000000-0000-4000-8000-' + String(number).padStart(12, '0');
const published = id(100);
const administrator = id(200);
const name = 'Локальный покупатель';
const phone = number => '+7' + String(number).padStart(10, '0');
const scalar = async (client, sql, args = []) => (await client.query(sql, args)).rows[0].value;
const request = (client, key, item, price, customerPhone, customer = name, accepted = true) =>
  scalar(client, 'select public.optika_request_pickup_reservation($1,$2,$3,$4,$5,$6) as value',
    [key, item, price, customer, customerPhone, accepted]);
const list = client => scalar(client, 'select public.optika_list_pickup_reservations() as value');
const transition = (client, key, action) =>
  scalar(client, 'select public.optika_transition_pickup_reservation($1,$2) as value', [key, action]);
const reject = (work, code, message) => assert.rejects(work, error =>
  error.code === code && (!message || error.message === message));

try {
  run('initdb', ['-D', dataDir, '-U', 'pickup_test', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  run('pg_ctl', ['-D', dataDir, '-l', join(root, 'postgres.log'),
    '-o', "-c listen_addresses='' -k '" + root + "' -p 5432", '-w', 'start']);
  started = true;
  const db = await connect('pickup-reservation-tests');
  console.log(await scalar(db, 'select version() as value'));
  await db.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
    $$;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public bool,
      file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(bucket_id text, name text);
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  for (const path of [
    '001_catalog.sql', '002_content_bookings.sql', '003_booking_email.sql', '004_fitting_requests.sql',
    '005_admin_delete.sql', '006_orders.sql', '007_service_bookings.sql', '008_pickup_reservations.sql',
  ]) {
    await db.query(readFileSync(new URL('../supabase/migrations/' + path, import.meta.url), 'utf8'));
  }
  await db.query('insert into auth.users values($1)', [administrator]);
  await db.query('insert into public.optika_admins values($1)', [administrator]);

  const product = (price, isMock = false) => ({
    brand: 'Test', model: 'Оправа', category: 'optical', gender: 'unisex',
    price, images: [{url: 'local.jpg'}], attributes: {}, isMock,
  });
  async function insertProduct(number, price, {mock = false, enabled = true} = {}) {
    await db.query('insert into public.optika_products(id,slug,published,data) values($1,$2,$3,$4)',
      [id(number), 'test-' + number, enabled, product(price, mock)]);
  }
  await insertProduct(100, 3999);
  await insertProduct(101, 3999, {mock: true});
  await insertProduct(102, 3999, {enabled: false});
  await insertProduct(103, 0);
  await insertProduct(104, 3999.001);
  await insertProduct(105, 7000);

  const send = (...args) => as(db, 'service_role', () => request(db, ...args));
  const admin = async (work, client = db) => {
    await client.query("select set_config('request.jwt.claim.sub',$1,false)", [administrator]);
    return as(client, 'authenticated', work);
  };

  await check('access is restricted to the seller role or an actual admin', async () => {
    for (const role of ['anon','authenticated']) {
      await as(db, role, () => reject(() => request(db, id(1), published, 3999, phone(1)), '42501'));
    }
    await as(db, 'authenticated', () => reject(() => list(db), '42501', 'reservation_admin_required'));
    await as(db, 'authenticated', () =>
      reject(() => transition(db, id(1), 'confirm'), '42501', 'reservation_admin_required'));
    await as(db, 'service_role', () => reject(() => list(db), '42501'));
    await as(db, 'service_role', () => reject(() => transition(db, id(1), 'confirm'), '42501'));
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await as(db, role, async () => {
        await reject(() => db.query('select * from public.optika_pickup_reservations'), '42501');
        await reject(() => db.query('insert into public.optika_pickup_reservations default values'), '42501');
        await reject(() => db.query('update public.optika_pickup_reservations set status=null'), '42501');
      });
    }
    await admin(() => reject(() => db.query('select * from public.optika_pickup_reservations'), '42501'));
    assert.deepEqual(await admin(() => list(db)), []);
  });

  await check('rejects bad names, phones, consent or prices', async () => {
    for (const args of [
      [id(1), published, 3999, phone(1), 'Ф'],
      [id(1), published, 3999, phone(1), 'Te\nст'],
      [id(1), published, 3999, '-1234'],
      [id(1), published, 3999, phone(1), name, false],
      [id(1), published, 'NaN', phone(1)],
      [id(1), published, 'Infinity', phone(1)],
      [id(1), published, 3999.003, phone(1)],
      [id(1), published, 0, phone(1)],
    ]) {
      await reject(() => send(...args), '22023', 'invalid_pickup_reservation');
    }
  });

  await check('unpublished, mock, invalid-price and missing catalogue entries cannot be booked', async () => {
    for (const item of [101,102,103,104,999]) {
      assert.deepEqual(await send(id(1), id(item), 3999, phone(1)), {status:'unavailable'});
    }
  });

  await check('price changes are quoted before any record is created', async () => {
    assert.deepEqual(await send(id(1), published, 3998, phone(1)), {status:'price_changed',price:3999});
    assert.deepEqual(await admin(() => list(db)), []);
  });

  await check('request ack is private and unchanged replay returns the original receipt', async () => {
    const expected = {id:id(1),price:3999,status:'pending'};
    assert.deepEqual(await send(id(1), published, 3999, phone(1)), expected);
    assert.deepEqual(await send(id(1), published, 3999, phone(1), ' ' + name + ' '), expected);
    await reject(() => send(id(1), published, 3999, phone(2)), 'PT409', 'idempotency_key_conflict');
    await reject(() => send(id(1), published, 4000, phone(1)), 'PT409', 'idempotency_key_conflict');
    assert.deepEqual(await send(id(2), published, 3999, phone(1)), {status:'rate_limited'});
    assert.equal((await admin(() => list(db))).length, 1);
  });

  await check('parallel retries and phone attempts do not insert duplicate requests', async () => {
    const first = await connect('pickup-first-request');
    const second = await connect('pickup-second-request');
    const item = id(105);
    const expected = {id:id(11),price:7000,status:'pending'};
    const [received, retried] = await Promise.all([first, second].map(client =>
      as(client, 'service_role', () => request(client, id(11), item, 7000, phone(11)))));
    assert.deepEqual(received, expected);
    assert.deepEqual(retried, expected);
    const attempts = await Promise.all([first, second].map((client, index) =>
      as(client, 'service_role', () => request(client, id(12 + index), item, 7000, phone(12)))));
    assert.deepEqual(attempts.map(result => result.status).sort(), ['pending','rate_limited']);
    const rows = await admin(() => list(db));
    assert.equal(rows.filter(row => row.product_id === item).length, 2);
  });

  await check('admin list has the frozen product name and valid contacts', async () => {
    const row = (await admin(() => list(db))).find(candidate => candidate.id === id(1));
    assert.equal(row.product_name, 'Test Оправа');
    assert.equal(row.customer_name, name);
    assert.equal(row.customer_phone, phone(1));
    assert.equal(row.confirmed_at, null);
    assert.equal(row.expires_at, null);
    assert.ok(Date.parse(row.created_at));
  });

  await check('confirmation freezes 24h and the request price, including a retry after a catalogue update', async () => {
    await db.query("update public.optika_products set data = jsonb_set(data,'{price}','4500') where id=$1", [published]);
    const row = await admin(() => transition(db, id(1), 'confirm'));
    assert.equal(row.status, 'confirmed');
    assert.equal(row.price, 3999);
    assert.equal(Date.parse(row.expires_at) - Date.parse(row.confirmed_at), 24 * 60 * 60 * 1000);
    assert.deepEqual(await admin(() => transition(db, id(1), 'confirm')), row);
    assert.deepEqual(await send(id(1), published, 3999, phone(1)), {id:id(1),price:3999,status:'pending'});
    assert.deepEqual(await send(id(2), published, 4500, phone(2)), {status:'unavailable'});
  });

  await check('completed reservation releases the slot', async () => {
    const row = await admin(() => transition(db, id(1), 'complete'));
    assert.equal(row.status, 'completed');
    assert.deepEqual(await admin(() => transition(db, id(1), 'complete')), row);
    await reject(() => admin(() => transition(db, id(1), 'cancel')), 'PT409', 'reservation_state_changed');
    assert.equal((await send(id(2), published, 4500, phone(2))).status, 'pending');
  });

  await check('different workers cannot confirm two active holds on the same product', async () => {
    assert.equal((await send(id(3), published, 4500, phone(3))).status, 'pending');
    const first = await connect('pickup-first-worker');
    const second = await connect('pickup-second-worker');
    for (const worker of [first,second]) {
      await worker.query("select set_config('request.jwt.claim.sub',$1,false)", [administrator]);
      await worker.query('set role authenticated');
    }
    await first.query('begin');
    await transition(first, id(2), 'confirm');
    const concurrent = transition(second, id(3), 'confirm').then(value => ({value}), error => ({error}));
    try {
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        waiting = await scalar(db, `select exists (select 1 from pg_stat_activity
          where application_name = 'pickup-second-worker' and wait_event_type = 'Lock') as value`);
        if (waiting) break;
        await delay(10);
      }
      assert.equal(waiting, true, 'second session reached the database lock while first hold was uncommitted');
    } finally {
      await first.query('commit');
    }
    const result = await concurrent;
    assert.equal(result.error?.code, 'PT409');
    assert.equal(result.error?.message, 'product_already_reserved');
    const rows = await admin(() => list(db));
    assert.equal(rows.filter(row => row.status === 'confirmed').length, 1);
    assert.equal(rows.find(row => row.id === id(3)).status, 'pending');
  });

  await check('expiration appears in the list and releases the slot without a scheduled job', async () => {
    await db.query(`update public.optika_pickup_reservations
      set created_at=now()-interval '26 hours',confirmed_at=now()-interval '25 hours',
      expires_at=now()-interval '1 hour' where id=$1`, [id(2)]);
    assert.equal((await admin(() => list(db))).find(row => row.id === id(2)).status, 'expired');
    await reject(() => admin(() => transition(db, id(2), 'complete')), 'PT409', 'reservation_state_changed');
    assert.equal((await send(id(4), published, 4500, phone(4))).status, 'pending');
    assert.equal((await admin(() => transition(db, id(3), 'confirm'))).status, 'confirmed');
    assert.equal(await scalar(db, 'select status as value from public.optika_pickup_reservations where id=$1', [id(2)]),
      'expired');
  });

  await check('cancelled and unpublished requests cannot be confirmed', async () => {
    await admin(() => transition(db, id(3), 'cancel'));
    const cancelled = await admin(() => transition(db, id(3), 'cancel'));
    assert.equal(cancelled.status, 'cancelled');
    await reject(() => admin(() => transition(db, id(3), 'confirm')), 'PT409', 'reservation_state_changed');
    await db.query('update public.optika_products set published=false where id=$1', [published]);
    await reject(() => admin(() => transition(db, id(4), 'confirm')), 'PT409', 'product_unavailable');
    await reject(() => admin(() => transition(db, id(99), 'confirm')), 'PT404', 'reservation_not_found');
  });

  await check('legacy pickup request still writes to its current table and mail queue', async () => {
    const value = await as(db, 'anon', () => scalar(db,
      'select public.optika_submit_order($1,$2,$3,true,$4,$5) as value',
      [id(10), name, phone(10), JSON.stringify([{id:id(105),quantity:1}]), JSON.stringify({method:'pickup'})]));
    assert.deepEqual(value, {id:id(10),total:7000});
    assert.equal(await scalar(db, 'select count(*)::int as value from public.optika_order_email where order_id=$1', [id(10)]), 1);
  });

  console.log(checks + ' SQL checks passed');
} finally {
  for (const client of clients.reverse()) await client.end();
  if (started) run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
  rmSync(root, {recursive: true, force: true});
}
