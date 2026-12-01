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

  // @capacitor/share 는 사용자가 공유 창을 닫으면 "Share canceled" 로 reject 한다.
  function isShareCanceled(error) {
    var message = error && (error.message || error.errorMessage);
    return typeof message === 'string' && /cancel/i.test(message);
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
      try {
        await plugins.Share.share({
          title: filename,
          url: written.uri,
          dialogTitle: filename,
        });
      } catch (error) {
        // 공유 창을 그냥 닫은 것은 실패가 아니다.
        if (isShareCanceled(error)) return { shared: false };
        throw error;
      }
      return { shared: true };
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

  // 하위 화면(alphaTab 보기·악보 입력)에서 연습 화면으로 돌아간다. 앞 기록이 있으면 history.back() 으로 되돌아가고,
  // 없으면 location.replace 로 바꿔 기록을 쌓지 않는다. canGoBack 을 모르면 history.length 로 판단한다.
  function returnToPage(href, canGoBack, deps) {
    var d = deps || {};
    var loc = d.location || (typeof location !== 'undefined' ? location : null);
    var hist = d.history || (typeof history !== 'undefined' ? history : null);
    var hasBack = typeof canGoBack === 'boolean' ? canGoBack : Boolean(hist && hist.length > 1);
    if (hasBack && hist && typeof hist.back === 'function') {
      hist.back();
      return;
    }
    if (!loc) return;
    if (typeof loc.replace === 'function') loc.replace(href);
    else loc.href = href;
  }

  // 하드웨어 뒤로가기. onBack 이 true 를 돌려주면 그 화면이 처리한 것이다.
  // fallbackHref 가 있으면 하위 화면이라 returnToPage 로 돌아가고, 없으면 첫 화면이라 앱을 닫는다.
  // 첫 화면에서 history.back() 을 쓰면 앞서 다녀온 하위 화면으로 되돌아가 앱을 닫을 수 없다.
  function initBackButton(options, deps) {
    var opts = options || {};
    var d = deps || {};
    var cap = getCapacitor(d.capacitor);
    var plugins = cap && cap.Plugins ? cap.Plugins : null;
    if (!isNativePlatform(cap) || !plugins || !plugins.App || typeof plugins.App.addListener !== 'function') {
      return null;
    }
    return plugins.App.addListener('backButton', function (ev) {
      if (typeof opts.onBack === 'function' && opts.onBack()) {
        return;
      }
      if (opts.fallbackHref) {
        returnToPage(opts.fallbackHref, Boolean(ev && ev.canGoBack), d);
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
    returnToPage: returnToPage,
    initBackButton: initBackButton,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GuitarNative = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
