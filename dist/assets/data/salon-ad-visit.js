// Only the two approved entrance labels may leave the site. Other URL fields
// (including click IDs) are never copied into storage or Metrika parameters.
const entries = new Set(['recipe', 'local']);
const expected = {utm_source: 'yandex', utm_medium: 'cpc', utm_campaign: 'prescription_visit'};
const visitKey = 'optikim:salon-ad-visit:v1';
const inactivityLimit = 30 * 60 * 1000;

export function salonAdEntry(url) {
  if (url.pathname !== '/') return null;
  const fields = url.searchParams;
  for (const [name, value] of Object.entries(expected)) {
    if (fields.getAll(name).length !== 1 || fields.get(name) !== value) return null;
  }
  const variants = fields.getAll('utm_content');
  return variants.length === 1 && entries.has(variants[0]) ? variants[0] : null;
}

export function createSalonAdVisit(browser) {
  let current = null;
  let initialized = false;
  let previousEntrance = null;
  let storage;
  try { storage = browser?.sessionStorage; } catch { /* storage is optional */ }

  function save(value) {
    current = value;
    try {
      if (value) storage?.setItem(visitKey, JSON.stringify(value));
      else storage?.removeItem(visitKey);
    } catch { /* Keep same-page attribution when storage is unavailable. */ }
  }

  function touch() {
    if (!current) return null;
    const now = Date.now();
    if (!entries.has(current.entry) || !Number.isFinite(current.lastActive) ||
        current.lastActive > now || now - current.lastActive >= inactivityLimit) {
      save(null);
      return null;
    }
    save({entry: current.entry, lastActive: now});
    return current.entry;
  }

  // A back/forward navigation can restore an older, unrelated document in the
  // same tab. Only history entries visited with this source may restore it.
  function markHistory(entry) {
    const history = browser?.history;
    if (!history || (history.state?.salonAdEntry ?? null) === entry) return;
    const state = {...history.state};
    if (entry) state.salonAdEntry = entry;
    else delete state.salonAdEntry;
    try { history.replaceState(state, ''); } catch { /* Tracking stays optional. */ }
  }

  function navigate(url, historyTraversal = false) {
    const entry = salonAdEntry(url);
    const navigationType = browser?.performance?.getEntriesByType?.('navigation')?.[0]?.type;
    const restored = !initialized && (navigationType === 'reload' || navigationType === 'back_forward');
    if (!initialized) {
      if (restored) {
        try { current = JSON.parse(storage?.getItem(visitKey) || 'null'); } catch { current = null; }
      } else {
        save(null); // A new top-level navigation starts fresh, even in the same tab.
      }
    }
    if ((restored || historyTraversal) && current?.entry !== browser?.history?.state?.salonAdEntry) {
      save(null);
    }
    const tagged = Array.from(url.searchParams.keys()).some(key =>
      key.startsWith('utm_') || key === 'yclid' || key === 'gclid');
    if (entry && !restored && !historyTraversal && (!initialized || entry !== previousEntrance)) {
      save({entry, lastActive: Date.now()});
    } else if (tagged && (!entry || current?.entry !== entry)) {
      save(null);
    }
    initialized = true;
    previousEntrance = entry;
    const active = touch();
    markHistory(active);
    return active;
  }
  return {navigate, touch};
}
