// A page's picture opened alone (#1527): the document `PictureView` shows
// it in, and the tap in the page that opens one. A WebView draws it, as it
// draws the page: an SVG too, which React Native's own Image can't, and
// drawn sharp as it is zoomed, where Image keeps the pixels of its first size.

/** A picture to show alone: its `data:` address, what it says, and the attachment it is, if one. */
export type OpenPicture = { src: string; alt: string };

/**
 * The picture a tap in the page asks for (`{ type: 'picture' }`), or null
 * for none. The page names one of its attachments, whose address the app
 * has; a diagram, which is no attachment, comes as the image it drew.
 */
export function pictureTapped(
  message: Record<string, unknown>,
  images: ReadonlyMap<string, string>,
): OpenPicture | null {
  if (message['type'] !== 'picture') return null;
  const alt = typeof message['alt'] === 'string' ? message['alt'] : '';
  const { id, src } = message;
  if (typeof id === 'string') {
    const kept = images.get(id);
    return kept === undefined ? null : { src: kept, alt };
  }
  return typeof src === 'string' && src.startsWith('data:image/svg+xml;') ? { src, alt } : null;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/**
 * `picture` alone on `background`, whole, in the middle. Nothing loads but
 * the picture, and none of the document's own scripts run: `PICTURE_SCRIPT`
 * is the app's, given outside it.
 */
export function pictureHtml(picture: OpenPicture, background: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=6, viewport-fit=cover">
<style>
html, body { margin: 0; height: 100%; background: ${escape(background)}; }
/* A double tap is the script's; dragging and pinching stay the system's. */
body { display: flex; touch-action: pan-x pan-y pinch-zoom;
  -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }
/* Auto margins centre it, and leave its start in reach once it is wider than the screen. */
img { margin: auto; flex: none; max-width: 100vw; max-height: 100vh; }
img.large { max-width: none; max-height: none; }
</style></head><body><img src="${escape(picture.src)}" alt="${escape(picture.alt)}"></body></html>`;
}

/**
 * A double tap shows the picture larger, about where it was tapped, and
 * another shows it whole again, which after a pinch it asks the app to do
 * (`whole`). Larger is a pixel of the picture to a pixel of the screen, and
 * at least 2.5 times as large.
 */
export const PICTURE_SCRIPT = `(function () {
  var img = document.querySelector('img');
  if (!img) return;
  var last = null;
  function whole() {
    img.classList.remove('large');
    img.style.width = '';
  }
  function larger(x, y) {
    var from = img.getBoundingClientRect();
    if (!from.width || !from.height) return;
    var acrossX = Math.min(Math.max((x - from.left) / from.width, 0), 1);
    var acrossY = Math.min(Math.max((y - from.top) / from.height, 0), 1);
    var sharp = img.naturalWidth / (window.devicePixelRatio || 1);
    img.style.width = Math.min(Math.max(from.width * 2.5, sharp), from.width * 8) + 'px';
    img.classList.add('large');
    var to = img.getBoundingClientRect();
    window.scrollTo(
      to.left + window.scrollX + acrossX * to.width - x,
      to.top + window.scrollY + acrossY * to.height - y
    );
  }
  // Touches, not clicks: iOS gives no click for the second of two quick taps.
  var down = null;
  document.addEventListener('touchstart', function (event) {
    var touch = event.touches[0];
    down = event.touches.length === 1
      ? { at: event.timeStamp, x: touch.clientX, y: touch.clientY }
      : null;
    if (!down) last = null;
  }, { passive: true });
  document.addEventListener('touchend', function (event) {
    var touch = event.changedTouches[0];
    var from = down;
    down = null;
    if (!from || event.touches.length || event.timeStamp - from.at > 250) return;
    if (Math.abs(touch.clientX - from.x) > 10 || Math.abs(touch.clientY - from.y) > 10) return;
    // The time between two taps is from one's end to the next's start.
    var quick = last && from.at - last.at < 350;
    var now = { at: event.timeStamp, x: touch.clientX, y: touch.clientY };
    var twice = quick && Math.abs(now.x - last.x) < 40 && Math.abs(now.y - last.y) < 40;
    last = twice ? null : now;
    if (!twice) return;
    // A script can't take back the system's own pinch: the app draws the picture afresh.
    if (window.visualViewport && window.visualViewport.scale > 1.01)
      window.ReactNativeWebView.postMessage('whole');
    else if (img.classList.contains('large')) whole();
    else larger(now.x, now.y);
  }, { passive: true });
})(); true;`;
