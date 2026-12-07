import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';

const bucket = 'optikim-indexnow-v1';
const transient = status => status === 408 || status === 429 || (status >= 500 && status < 600);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Only these generated diagnostics may reach the scheduler. Never forward the
// original transport error, endpoint, response body, credentials or object name.
export class IndexNowStoreError extends Error {
  constructor(code, status = null) {
    super('IndexNow storage unavailable');
    this.name = 'IndexNowStoreError';
    this.code = code;
    this.httpStatus = Number.isInteger(status) && status >= 100 && status < 600 ? status : null;
  }
}
const fail = (code, status) => new IndexNowStoreError('storage-' + code, status);
const transport = error => fail(['TimeoutError', 'AbortError'].includes(error?.name) ? 'timeout' : 'network');
const retryable = error => ['storage-timeout', 'storage-network'].includes(error.code) || transient(error.httpStatus);

function waitFor(response, attempt) {
  const retry = response?.headers?.get('retry-after');
  const ms = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
  // If the provider wants a longer pause, let the next scheduled cycle do it.
  return Math.max(attempt === 0 ? 120 : 360, ms || 0);
}

export async function openIndexNowStore(env, fetcher = fetch, {requireExisting = false} = {}) {
  let origin;
  try { origin = new URL(env.SUPABASE_URL); } catch { throw fail('config'); }
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' ||
      origin.search || origin.hash || typeof key !== 'string' || !key.trim() || /\s/.test(key)) throw fail('config');

  async function request(path, body, headers = {}) {
    try {
      return await fetcher(origin.origin + '/storage/v1/' + path, {
        method:body === undefined ? 'GET' : 'POST', redirect:'error', signal:AbortSignal.timeout(10000),
        headers:{apikey:key, Authorization:'Bearer ' + key, 'Cache-Control':'no-store',
          ...(body === undefined ? {} : {'Content-Type':'application/json'}), ...headers},
        body
      });
    } catch (error) { throw transport(error); }
  }

  // GETs and the read-only list POST are safe to retry. Missing is distinct
  // from forbidden, a broken gateway, an interrupted body or a malformed JSON.
  async function lookup(path, query, allowMissing = false) {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await request(path, query === undefined ? undefined : JSON.stringify(query));
        const status = response.status;
        if (allowMissing && status === 404) return {missing:true, status};
        if (allowMissing && status === 400) {
          const body = await response.json().catch(() => null);
          const isBucket = path.startsWith('bucket/');
          if (body?.code === (isBucket ? 'NoSuchBucket' : 'NoSuchKey') ||
              (String(body?.statusCode) === '404' && body?.message === (isBucket ? 'Bucket not found' : 'Object not found'))) {
            return {missing:true, status};
          }
        }
        if (!response.ok) throw fail('http', status);
        try { return {data:await response.json(), status}; }
        catch (error) { throw error instanceof SyntaxError ? fail('json', status) : transport(error); }
      } catch (error) {
        const pause = waitFor(response, attempt);
        if (attempt >= 2 || !retryable(error) || pause > 2000) throw error;
        await delay(pause);
      }
    }
  }

  let check = await lookup('bucket/' + bucket, undefined, true);
  if (check.missing) {
    if (requireExisting) throw fail('bucket', check.status);
    const created = await request('bucket', JSON.stringify({id:bucket, name:bucket, public:false}));
    if (!created.ok && created.status !== 409) throw fail('http', created.status);
    check = await lookup('bucket/' + bucket);
  }
  if (check.data?.id !== bucket || check.data.public !== false) throw fail('bucket', check.status);

  let revision;
  async function read() {
    revision = undefined;
    const {data:list, status} = await lookup('object/list/' + bucket,
      {prefix:'', limit:1, offset:0, sortBy:{column:'name', order:'desc'}});
    if (!Array.isArray(list) || list.length > 1) throw fail('list', status);
    if (!list.length) {
      if (requireExisting) throw fail('list', status);
      revision = 0;
      return null;
    }
    const name = list[0]?.name;
    if (typeof name !== 'string' || !/^\d{12}\.json$/.test(name) || name === '000000000000.json') throw fail('list', status);
    const snapshot = await lookup('object/authenticated/' + bucket + '/' + name);
    if (!object(snapshot.data)) throw fail('object', snapshot.status);
    // Old snapshots have no write ID. Neither format changes the scheduler state.
    const {_indexnowWriteId, ...state} = snapshot.data;
    revision = Number(name.slice(0, 12));
    return state;
  }

  async function save(state) {
    if (!Number.isSafeInteger(revision) || revision >= 999999999999) throw fail('revision');
    if (!object(state)) throw fail('object');
    const next = revision + 1;
    revision = undefined; // No second write until ownership of this revision is established.
    const path = bucket + '/' + String(next).padStart(12, '0') + '.json';
    const nonce = randomUUID();
    let payload;
    try { payload = JSON.stringify({...state, _indexnowWriteId:nonce}); }
    catch { throw fail('object'); }

    // Never upsert. If the server may have committed but the acknowledgement
    // was lost, verify this exact writer AND the complete payload at this key.
    // A second upload is allowed only after explicit absence, with the same ID.
    for (let attempt = 0; ; attempt++) {
      let response, reason;
      try {
        response = await request('object/' + path, payload, {'x-upsert':'false'});
      } catch (error) { reason = error; }
      if (response) {
        const status = response.status;
        if (response.ok) {
          const receipt = await response.json().catch(() => null);
          if ([200, 201].includes(status) && receipt?.Key === path) break;
          reason = fail('receipt', status);
        } else if (status === 409 || status === 400) {
          const body = await response.json().catch(() => null);
          if (status !== 409 && ![body?.error, body?.code].some(value =>
            ['Duplicate', 'ResourceAlreadyExists', 'KeyAlreadyExists'].includes(value))) throw fail('http', status);
          reason = fail('conflict', status);
        } else {
          if (!transient(status)) throw fail('http', status);
          reason = fail('http', status);
        }
      }

      const found = await lookup('object/authenticated/' + path, undefined, true);
      if (!found.missing) {
        if (found.data?._indexnowWriteId !== nonce) throw fail('conflict', reason.httpStatus);
        if (!isDeepStrictEqual(found.data, JSON.parse(payload))) throw fail('object', found.status);
        break;
      }
      const pause = waitFor(response, attempt);
      if (attempt || !retryable(reason) || pause > 2000) throw reason;
      await delay(pause);
    }
    revision = next;
  }
  return {read, save};
}
