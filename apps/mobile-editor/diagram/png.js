// The phone's own part of its diagram frame (#1344): a diagram the frame
// drew, as SVG text, drawn again as a PNG on this page's canvas, on a white
// ground and `scale` times its size, for a public copy (ADR 0010), as the
// web's `diagramPng` draws it. Beside the web's host script in the frame's
// page (`diagramHost` in vite.config.ts), under its policy, which lets an
// image come only from a `data:` address.
//
// From the app (window messages): { type: 'png', id, svg, scale }.
// To the app (`wikistowPost`): { type: 'png', id, png, width }, the PNG as
//   base64 and the width it shows at, or { type: 'failed', id, error }.
(function () {
  window.addEventListener('message', function (event) {
    // Only the app's own messages, as the host script takes them.
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.type !== 'png' || typeof data.id !== 'number') return;
    var id = data.id;
    var scale = typeof data.scale === 'number' && data.scale > 0 ? data.scale : 1;
    function failed(error) {
      wikistowPost({ type: 'failed', id: id, error: String((error && error.message) || error) });
    }
    var image = new Image();
    image.onload = function () {
      try {
        var width = image.naturalWidth;
        var height = image.naturalHeight;
        if (!(width > 0 && height > 0)) throw new Error('The diagram has no size');
        var canvas = document.createElement('canvas');
        canvas.width = Math.ceil(width * scale);
        canvas.height = Math.ceil(height * scale);
        var context = canvas.getContext('2d');
        if (!context) throw new Error('No canvas to draw the diagram on');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        var url = canvas.toDataURL('image/png');
        var comma = url.indexOf(',');
        if (url.indexOf('data:image/png;base64,') !== 0) throw new Error('No PNG made');
        wikistowPost({ type: 'png', id: id, png: url.slice(comma + 1), width: width });
      } catch (error) {
        failed(error);
      }
    };
    image.onerror = function () {
      failed('The diagram could not be read as an image');
    };
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(String(data.svg));
  });
})();
