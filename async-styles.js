(() => {
  for (const link of document.querySelectorAll('link[data-async-css]')) {
    if (link.sheet) link.media = 'all';
    else link.addEventListener('load', () => { link.media = 'all'; }, { once: true });
  }
})();
