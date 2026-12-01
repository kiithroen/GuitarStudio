'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var bridge = require('../src/native-bridge.js');
var prepare = require('../tools/prepare-cap-web.js');

function testIsNativePlatform() {
  assert.strictEqual(bridge.isNativePlatform(null), false);
  assert.strictEqual(bridge.isNativePlatform({}), false);
  assert.strictEqual(bridge.isNativePlatform({ isNativePlatform: function () { return false; } }), false);
  assert.strictEqual(bridge.isNativePlatform({ isNativePlatform: function () { return true; } }), true);
}

function testUtf8ToBase64() {
  var sample = '{"title":"기타 연습 & 테스트 123","notes":["도","레","미"]}';
  var encoded = bridge.utf8ToBase64(sample);
  var decoded = Buffer.from(encoded, 'base64').toString('utf8');
  assert.strictEqual(decoded, sample);
}

async function testExportJsonFile() {
  var writes = [];
  var shares = [];
  var nativeCap = {
    isNativePlatform: function () { return true; },
    Plugins: {
      Filesystem: {
        writeFile: async function (opts) {
          writes.push(opts);
          return { uri: 'file:///cache/' + opts.path };
        },
      },
      Share: {
        share: async function (opts) {
          shares.push(opts);
        },
      },
    },
  };

  await bridge.exportJsonFile('backup.json', '{"ok":true}', { capacitor: nativeCap });
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(writes[0].path, 'backup.json');
  assert.strictEqual(writes[0].directory, 'CACHE');
  assert.strictEqual(Buffer.from(writes[0].data, 'base64').toString('utf8'), '{"ok":true}');
  assert.strictEqual(shares.length, 1);
  assert.strictEqual(shares[0].url, 'file:///cache/backup.json');

  // 공유 창을 닫으면 오류 없이 shared:false, 그 밖의 공유 오류와 파일 쓰기 오류는 그대로 던진다
  function capWithShare(share, writeFile) {
    return {
      isNativePlatform: function () { return true; },
      Plugins: {
        Filesystem: { writeFile: writeFile || async function (opts) { return { uri: 'file:///cache/' + opts.path }; } },
        Share: { share: share },
      },
    };
  }
  var canceled = await bridge.exportJsonFile('backup.json', '{}', {
    capacitor: capWithShare(async function () { throw new Error('Share canceled'); }),
  });
  assert.deepStrictEqual(canceled, { shared: false });
  var shared = await bridge.exportJsonFile('backup.json', '{}', { capacitor: capWithShare(async function () {}) });
  assert.deepStrictEqual(shared, { shared: true });
  await assert.rejects(bridge.exportJsonFile('backup.json', '{}', {
    capacitor: capWithShare(async function () { throw new Error('Unsupported url'); }),
  }), /Unsupported url/);
  await assert.rejects(bridge.exportJsonFile('backup.json', '{}', {
    capacitor: capWithShare(async function () {}, async function () { throw new Error('disk full'); }),
  }), /disk full/);

  var webDownloads = [];
  await bridge.exportJsonFile('backup.json', '{"web":1}', {
    capacitor: { isNativePlatform: function () { return false; } },
    blobDownload: function (name, text) { webDownloads.push({ name: name, text: text }); },
  });
  assert.deepStrictEqual(webDownloads, [{ name: 'backup.json', text: '{"web":1}' }]);
}

function testOpenAlphaTabPage() {
  var loc = { href: '' };
  var opened = [];
  bridge.openAlphaTabPage('alphatab.html', {
    capacitor: { isNativePlatform: function () { return true; } },
    location: loc,
    open: function (url, target) { opened.push([url, target]); },
  });
  assert.strictEqual(loc.href, 'alphatab.html');
  assert.strictEqual(opened.length, 0);

  loc.href = '';
  bridge.openAlphaTabPage('alphatab.html', {
    capacitor: { isNativePlatform: function () { return false; } },
    location: loc,
    open: function (url, target) { opened.push([url, target]); },
  });
  assert.strictEqual(loc.href, '');
  assert.deepStrictEqual(opened, [['alphatab.html', '_blank']]);
}

function testInitBackButton() {
  var listeners = [];
  var exited = 0;
  var cap = {
    isNativePlatform: function () { return true; },
    Plugins: {
      App: {
        addListener: function (event, cb) {
          listeners.push({ event: event, cb: cb });
          return { remove: function () {} };
        },
        exitApp: function () { exited += 1; },
      },
    },
  };

  // 1) onBack이 true를 반환하면 소비
  var consumed = 0;
  bridge.initBackButton({
    onBack: function () { consumed += 1; return true; },
  }, { capacitor: cap });
  assert.strictEqual(listeners.length, 1);
  assert.strictEqual(listeners[0].event, 'backButton');
  listeners[0].cb({ canGoBack: false });
  assert.strictEqual(consumed, 1);
  assert.strictEqual(exited, 0);

  // 2) 하위 화면(fallbackHref): 앞 기록이 있으면 history.back(), 없으면 replace로 기록을 쌓지 않고 돌아간다
  var replaced = [];
  var subBacked = 0;
  var loc = { href: '', replace: function (url) { replaced.push(url); } };
  bridge.initBackButton({ fallbackHref: 'index.html' }, {
    capacitor: cap, location: loc, history: { length: 3, back: function () { subBacked += 1; } },
  });
  listeners[1].cb({ canGoBack: true });
  assert.strictEqual(subBacked, 1);
  assert.deepStrictEqual(replaced, []);
  listeners[1].cb({ canGoBack: false });
  assert.deepStrictEqual(replaced, ['index.html']);
  assert.strictEqual(loc.href, '', 'returning to the practice screen never pushes a history entry');
  assert.strictEqual(exited, 0);

  // 3) 첫 화면(fallbackHref 없음): 앞 기록이 있어도 history.back()으로 하위 화면에 되돌아가지 않고 앱을 닫는다
  var backed = 0;
  bridge.initBackButton({ onBack: function () { return false; } }, {
    capacitor: cap,
    history: { length: 3, back: function () { backed += 1; } },
  });
  listeners[2].cb({ canGoBack: true });
  assert.strictEqual(backed, 0);
  assert.strictEqual(exited, 1);
  listeners[2].cb({ canGoBack: false });
  assert.strictEqual(exited, 2);
}

function testReturnToPage() {
  var replaced = [];
  var backed = 0;
  var loc = { href: '', replace: function (url) { replaced.push(url); } };
  bridge.returnToPage('index.html', undefined, { location: loc, history: { length: 2, back: function () { backed += 1; } } });
  assert.strictEqual(backed, 1, 'without canGoBack, history.length > 1 goes back');
  bridge.returnToPage('index.html', undefined, { location: loc, history: { length: 1, back: function () { backed += 1; } } });
  assert.strictEqual(backed, 1);
  assert.deepStrictEqual(replaced, ['index.html'], 'a first page replaces itself with the practice screen');
}

function testPrepareCapWeb() {
  var root = path.resolve(__dirname, '..');
  var result = prepare.prepareCapWeb(root);
  assert.ok(result.files > 0);
  var www = path.join(root, 'www');
  assert.ok(fs.existsSync(path.join(www, 'index.html')));
  assert.ok(fs.existsSync(path.join(www, 'score-input.html')));
  assert.ok(fs.existsSync(path.join(www, 'alphatab.html')));
  assert.ok(fs.existsSync(path.join(www, 'songs.json')));
  assert.ok(fs.existsSync(path.join(www, 'src', 'native-bridge.js')));
  assert.strictEqual(fs.existsSync(path.join(www, 'test')), false);
  assert.strictEqual(fs.existsSync(path.join(www, 'node_modules')), false);
}

async function run() {
  testIsNativePlatform();
  testUtf8ToBase64();
  await testExportJsonFile();
  testOpenAlphaTabPage();
  testInitBackButton();
  testReturnToPage();
  testPrepareCapWeb();
  console.log('test-native-bridge: all passed');
}

run().catch(function (err) {
  console.error(err);
  process.exit(1);
});
