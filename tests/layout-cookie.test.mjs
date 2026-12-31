import test from 'node:test';
import assert from 'node:assert/strict';
import {installCookieNotice} from '../dist/assets/ui/cookie-notice.js';

test('Cookie information follows the first block across SPA route replacements until explicit dismissal', t => {
  let notice, dismiss, refresh;
  const seen = new Map();
  const home = {hidden: false};
  const route = {hidden: true};
  const anchor = parent => ({
    after(node) {
      if (node.anchor) node.anchor.nextElementSibling = null;
      this.nextElementSibling = node;
      node.anchor = this;
      node.parentNode = parent;
    }
  });
  const hero = anchor(home);
  let serviceHeader = anchor(route);
  home.querySelector = selector => selector.includes('.hero') ? hero : null;
  route.querySelector = selector => selector.includes('header') ? serviceHeader : null;
  const body = {append(node) { node.parentNode = this; }};
  const originals = new Map();
  for (const [name, value] of Object.entries({
    document: {
      body, addEventListener() {},
      getElementById: id => ({home, 'route-view': route})[id],
      createElement() {
        notice = {
          setAttribute() {},
          querySelector: () => ({addEventListener: (type, fn) => { if (type === 'click') dismiss = fn; }}),
          remove() { this.parentNode = null; this.anchor.nextElementSibling = null; }
        };
        return notice;
      }
    },
    localStorage: {getItem: key => seen.get(key), setItem: (key, v) => seen.set(key, v)},
    MutationObserver: class {
      constructor(callback) { refresh = callback; }
      observe() {}
      disconnect() { refresh = null; }
    }
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable: true, value});
  }
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  installCookieNotice();
  assert.equal(visibleAfter(hero), true, 'notice must be in flow after home hero');
  home.hidden = true;
  route.hidden = false;
  refresh();
  assert.equal(visibleAfter(serviceHeader), true, 'must follow service header including all actions');
  serviceHeader = anchor(route);
  refresh();
  assert.equal(visibleAfter(serviceHeader), true, 'must survive a new route using the same container');
  assert.equal(seen.size, 0);
  dismiss();
  assert.equal(seen.get('imidzh-optika:cookie-notice:v1'), 'seen');
  assert.equal(refresh, null);
  assert.equal(notice.parentNode, null);
  installCookieNotice();
  assert.equal(refresh, null);
  assert.equal(notice.parentNode, null);

  function visibleAfter(target) { return target.nextElementSibling === notice; }
});
