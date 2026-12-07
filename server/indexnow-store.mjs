// One immutable object per checkpoint. A write can only claim the exact next
// number after a successful read. Two workers cannot both win the same number.
const bucket = 'optikim-indexnow-v1';
const unavailable = () => Error('IndexNow storage unavailable');

export async function openIndexNowStore(env, fetcher = fetch) {
  let origin;
  try { origin = new URL(env.SUPABASE_URL); } catch { throw unavailable(); }
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' ||
      origin.search || origin.hash || typeof key !== 'string' || !key.trim() || /\s/.test(key)) throw unavailable();

  async function request(path, data, headers = {}) {
    try {
      return await fetcher(origin.origin + '/storage/v1/' + path, {
        method:data === undefined ? 'GET' : 'POST', redirect:'error', signal:AbortSignal.timeout(10000),
        headers:{apikey:key, Authorization:'Bearer ' + key, 'Cache-Control':'no-store',
          ...(data === undefined ? {} : {'Content-Type':'application/json'}), ...headers},
        body:data === undefined ? undefined : JSON.stringify(data)
      });
    } catch { throw unavailable(); } // Never surface credentials, URLs or response bodies in errors.
  }
  async function json(response) {
    if (!response.ok) throw unavailable();
    try { return await response.json(); } catch { throw unavailable(); }
  }

  let check = await request('bucket/' + bucket);
  // Older Storage releases can wrap a missing bucket in HTTP 400.
  const cause = check.status === 400 ? await check.json().catch(() => null) : null;
  if (check.status === 404 || (check.status === 400 && (cause?.code === 'NoSuchBucket' ||
      (String(cause?.statusCode) === '404' && cause?.message === 'Bucket not found')))) {
    const created = await request('bucket', {id:bucket, name:bucket, public:false});
    if (!created.ok && created.status !== 409) throw unavailable();
    check = await request('bucket/' + bucket);
  }
  const info = await json(check);
  if (info?.id !== bucket || info.public !== false) throw unavailable();

  let revision;
  async function read() {
    revision = undefined;
    const list = await json(await request('object/list/' + bucket,
      {prefix:'', limit:1, offset:0, sortBy:{column:'name', order:'desc'}}));
    if (!Array.isArray(list) || list.length > 1) throw unavailable();
    if (!list.length) {
      revision = 0;
      return null;
    }
    const name = list[0]?.name;
    if (typeof name !== 'string' || !/^\d{12}\.json$/.test(name) || name === '000000000000.json') throw unavailable();
    const state = await json(await request('object/authenticated/' + bucket + '/' + name));
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw unavailable();
    revision = Number(name.slice(0, 12));
    return state;
  }
  async function save(state) {
    if (!Number.isSafeInteger(revision) || revision >= 999999999999 ||
        !state || typeof state !== 'object' || Array.isArray(state)) throw unavailable();
    const next = revision + 1;
    revision = undefined; // Failed/ambiguous writes require rereading the latest checkpoint.
    const path = bucket + '/' + String(next).padStart(12, '0') + '.json';
    const response = await request('object/' + path, state, {'x-upsert':'false'});
    if (![200, 201].includes(response.status)) throw unavailable();
    const receipt = await json(response);
    if (receipt?.Key !== path) throw unavailable();
    revision = next;
  }
  return {read, save};
}
