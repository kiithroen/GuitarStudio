(function (root) {
  'use strict';

  function getCapacitor(cap) {
    if (cap !== undefined) return cap;
    return typeof window !== 'undefined' && window.Capacitor ? window.Capacitor : null;
  }

  function isNativePlatform(cap) {
    var c = getCapacitor(cap);
    return Boolean(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform());
  }

  function utf8ToBase64(text) {
    if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
      var bytes = new TextEncoder().encode(text);
      var chunkSize = 0x8000;
      var binary = '';
      for (var i = 0; i < bytes.length; i += chunkSize) {
        var slice = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, slice);
      }
      return btoa(binary);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(text, 'utf8').toString('base64');
    }
    throw new Error('Base64 encoding unavailable');
  }

  function triggerBlobDownload(filename, jsonText) {
    var blob = new Blob([jsonText], { type: 'application/json' });
    var a = document.createElement('a');
    var url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function exportJsonFile(filename, jsonText, deps) {
    var d = deps || {};
    var cap = getCapacitor(d.capacitor);
    var plugins = cap && cap.Plugins ? cap.Plugins : null;
    if (isNativePlatform(cap) && plugins && plugins.Filesystem && plugins.Share) {
      var written = await plugins.Filesystem.writeFile({
        path: filename,
        data: utf8ToBase64(jsonText),
        directory: 'CACHE',
      });
      await plugins.Share.share({
        title: filename,
        url: written.uri,
        dialogTitle: filename,
      });
      return;
    }
    if (typeof d.blobDownload === 'function') {
      d.blobDownload(filename, jsonText);
      return;
    }
    triggerBlobDownload(filename, jsonText);
  }

  function openAlphaTabPage(url, deps) {
    var d = deps || {};
    var cap = getCapacitor(d.capacitor);
    var loc = d.location || (typeof location !== 'undefined' ? location : null);
    var winOpen = d.open || (typeof window !== 'undefined' ? window.open : null);
    if (isNativePlatform(cap)) {
      if (loc) loc.href = url;
      return;
    }
    if (typeof winOpen === 'function') {
      winOpen(url, '_blank');
    }
  }

  function initBackButton(options, deps) {
    var opts = options || {};
    var d = deps || {};
    var cap = getCapacitor(d.capacitor);
    var plugins = cap && cap.Plugins ? cap.Plugins : null;
    if (!isNativePlatform(cap) || !plugins || !plugins.App || typeof plugins.App.addListener !== 'function') {
      return null;
    }
    var loc = d.location || (typeof location !== 'undefined' ? location : null);
    var hist = d.history || (typeof history !== 'undefined' ? history : null);
    return plugins.App.addListener('backButton', function (ev) {
      if (typeof opts.onBack === 'function' && opts.onBack()) {
        return;
      }
      if (opts.fallbackHref) {
        if (loc) loc.href = opts.fallbackHref;
        return;
      }
      if (ev && ev.canGoBack) {
        if (hist && typeof hist.back === 'function') hist.back();
        return;
      }
      if (typeof plugins.App.exitApp === 'function') {
        plugins.App.exitApp();
      }
    });
  }

  var api = {
    isNativePlatform: isNativePlatform,
    utf8ToBase64: utf8ToBase64,
    exportJsonFile: exportJsonFile,
    openAlphaTabPage: openAlphaTabPage,
    initBackButton: initBackButton,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GuitarNative = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
