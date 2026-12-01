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

  // 2) fallbackHref가 있으면 이동
  var loc = { href: '' };
  bridge.initBackButton({ fallbackHref: 'index.html' }, { capacitor: cap, location: loc });
  listeners[1].cb({ canGoBack: true });
  assert.strictEqual(loc.href, 'index.html');

  // 3) canGoBack이면 history.back(), 아니면 exitApp()
  var backed = 0;
  bridge.initBackButton({}, {
    capacitor: cap,
    history: { back: function () { backed += 1; } },
  });
  listeners[2].cb({ canGoBack: true });
  assert.strictEqual(backed, 1);
  assert.strictEqual(exited, 0);
  listeners[2].cb({ canGoBack: false });
  assert.strictEqual(exited, 1);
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
  testPrepareCapWeb();
  console.log('test-native-bridge: all passed');
}

run().catch(function (err) {
  console.error(err);
  process.exit(1);
});
