window.OPTIKA_TEST = Object.freeze({enabled: true, fixture: true, contentPreview: false});
window.OPTIKA_ANALYTICS = Object.freeze({mode: 'disabled'});
window.OPTIKA_CONFIG = Object.freeze({commerce: {}, bookingUrl: null, pickupReservations: false, serviceBookings: false});

// Links and forms may also be installed by the original app after its first render.
function restrictLinks(root) {
  if (!root.querySelectorAll) return;
  const anchors = root.matches?.('a[href]') ? [root, ...root.querySelectorAll('a[href]')] : root.querySelectorAll('a[href]');
  for (const anchor of anchors) {
    const value = anchor.getAttribute('href');
    if (value && !value.startsWith('/') && !value.startsWith('#') || value?.startsWith('//')) {
      anchor.setAttribute('href','#');
      anchor.removeAttribute('target');
    }
  }
}
restrictLinks(document);
new MutationObserver(records => {
  for (const record of records) {
    if (record.type === 'attributes') restrictLinks(record.target);
    else for (const node of record.addedNodes) if (node.nodeType === 1) restrictLinks(node);
  }
}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});

function stop(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}
document.addEventListener('submit',stop,true);
document.addEventListener('click',event => {
  const el=event.target.closest?.('a,button');
  if (!el) return;
  if (el.matches('button[type=submit],[data-open-booking],[data-open-order],[data-pickup-reservation]')) return stop(event);
  if (!el.matches('a[href]')) return;
  const href=el.getAttribute('href');
  if (href === '#' || new URL(href,location.href).origin !== location.origin) stop(event);
},true);
