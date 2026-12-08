// Runs after the server-rendered gallery, independently of the app modules.
// Only observe the images the browser already selected. Never set src or srcset.
document.querySelectorAll('#route-view .product-gallery [data-product-image] > img').forEach(image => {
  const frame = image.parentElement;
  if (frame.dataset.imageState !== 'loading') return;

  function settle() {
    image.removeEventListener('load',settle);
    image.removeEventListener('error',settle);
    // Do not override the normal gallery after navigation or a source change.
    if (image.isConnected && frame.dataset.imageState === 'loading') {
      frame.dataset.imageState = image.naturalWidth ? 'loaded' : 'error';
    }
  }
  if (image.complete || !image.getAttribute('src')) settle();
  else {
    image.addEventListener('load',settle);
    image.addEventListener('error',settle);
  }
});
