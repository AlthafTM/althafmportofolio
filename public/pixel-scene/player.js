(function () {
  "use strict";
  var canvas = document.getElementById("unity-canvas");
  var prepared = null, instance = null, starting = false, active = false;
  var objectURLs = [], lastProgress = 0;
  function notify(type, extra) {
    parent.postMessage(Object.assign({ source: "pixel-scene", type: type }, extra), location.origin);
  }
  function revokeURLs() { objectURLs.forEach(URL.revokeObjectURL); objectURLs = []; }
  function fail(error) { revokeURLs(); console.error("PixelScenePrototype:", error); notify("error"); }
  function preventGesture(event) { if (event.cancelable) event.preventDefault(); }
  canvas.addEventListener("contextmenu", function (event) { event.preventDefault(); });
  canvas.addEventListener("touchstart", preventGesture, { passive: false });
  canvas.addEventListener("touchmove", preventGesture, { passive: false });
  canvas.addEventListener("gesturestart", preventGesture, { passive: false });
  canvas.addEventListener("gesturechange", preventGesture, { passive: false });
  canvas.addEventListener("pointerdown", function () { canvas.focus({ preventScroll: true }); });
  async function download(asset, cache, onProgress) {
    var url = new URL(asset.url, location.href).href;
    var response = null, fromCache = false;
    if (cache) { try { response = await cache.match(url); fromCache = Boolean(response); } catch (error) {} }
    if (!response) {
      response = await fetch(url);
      if (!response.ok) throw Error("Download failed: " + response.status);
    }
    // GitHub Pages cannot set Brotli/gzip headers for Unity files. Ship gzip and
    // decompress explicitly with the browser's native streaming implementation.
    // A gzip magic check also handles hosts that already decode Content-Encoding.
    var reader = response.body.getReader(), chunks = [], received = 0;
    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      chunks.push(chunk.value); received += chunk.value.byteLength;
      onProgress(received);
    }
    var blob = new Blob(chunks, { type: asset.type });
    if (cache && !fromCache) {
      // Cache after reading so Cache Storage writes never backpressure the live download stream.
      cache.put(url, new Response(blob, { headers: { "Content-Type": asset.type } })).catch(function () {});
    }
    return blob;
  }
  async function unpack(blob, type) {
    var head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    var result = head[0] === 0x1f && head[1] === 0x8b ?
      await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).blob() : blob;
    var url = URL.createObjectURL(result.type === type ? result : new Blob([result], { type: type }));
    objectURLs.push(url);
    return url;
  }
  async function start() {
    if (!active || !prepared || starting || instance) return;
    starting = true;
    notify("starting");
    try {
      var manifest = prepared.manifest, blobs = prepared.blobs;
      prepared = null;
      var urls = await Promise.all(["scene.data", "scene.framework.js", "scene.wasm"].map(function (name) {
        var blob = blobs[name];
        blobs[name] = null;
        return unpack(blob, manifest[name].type);
      }));
      instance = await createUnityInstance(canvas, {
        arguments: [], dataUrl: urls[0], frameworkUrl: urls[1], codeUrl: urls[2],
        streamingAssetsUrl: "StreamingAssets", companyName: "althafm",
        productName: "PixelScenePrototype", productVersion: "0.1",
        devicePixelRatio: navigator.maxTouchPoints > 0 ? 1 : Math.min(devicePixelRatio || 1, 1.5),
        dataCaching: false,
        cacheControl: function () { return "no-store"; },
        showBanner: function (message, type) { if (type === "error") fail(message); },
        errorHandler: function (message) {
          if (/ResizeObserver loop/i.test(String(message))) return true;
          fail(message);
          return true;
        }
      }, function (value) { notify("progress", { value: 0.8 + value * 0.2 }); });
      revokeURLs();
      notify("ready");
    } catch (error) { fail(error); }
  }
  window.addEventListener("message", function (event) {
    if (event.source !== parent || event.origin !== location.origin || !event.data || event.data.source !== "portfolio") return;
    if (event.data.type === "visibility") {
      active = Boolean(event.data.visible);
      start();
    } else if (event.data.type === "fullscreen" && instance) {
      instance.SetFullscreen(1);
    }
  });
  (async function () {
    if (!navigator.gpu || !window.DecompressionStream) throw Error("Required browser features unavailable");
    var response = await fetch("build.json", { cache: "no-cache" });
    if (!response.ok) throw Error("Build manifest unavailable");
    var manifest = await response.json(), blobs = {}, loaded = {}, cache = null;
    try { cache = await caches.open("pixel-scene-v1"); } catch (error) {}
    var total = Object.values(manifest).reduce(function (sum, asset) { return sum + asset.size; }, 0);
    await Promise.all(Object.keys(manifest).map(async function (name) {
      blobs[name] = await download(manifest[name], cache, function (bytes) {
        loaded[name] = bytes;
        if (performance.now() - lastProgress >= 100) {
          lastProgress = performance.now();
          notify("progress", { value: Math.min(0.8, Object.values(loaded).reduce(function (sum, n) { return sum + n; }, 0) / total * 0.8) });
        }
      });
    }));
    if (cache) {
      var keep = new Set(Object.values(manifest).map(function (asset) { return new URL(asset.url, location.href).href; }));
      cache.keys().then(function (keys) {
        keys.forEach(function (req) { if (!keep.has(req.url)) cache.delete(req); });
      }).catch(function () {});
    }
    notify("progress", { value: 0.8 });
    prepared = { manifest: manifest, blobs: blobs };
    notify("prepared");
    start();
  })().catch(fail);
})();
