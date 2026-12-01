'use strict';

// Capacitor webDir(www/)에 런타임 정적 파일만 복사한다.
var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var WWW_DIR = path.join(ROOT, 'www');

var ROOT_FILES = [
  'index.html',
  'score-input.html',
  'alphatab.html',
  'songs.json',
];

var ASSET_DIRS = [
  'src',
  path.join('vendor', 'alphatab', 'dist'),
  path.join('vendor', 'musescore-general'),
];

var REQUIRED_OUTPUTS = [
  'index.html',
  'score-input.html',
  'alphatab.html',
  'songs.json',
  path.join('src', 'app.js'),
  path.join('src', 'native-bridge.js'),
];

function copyRecursive(src, dst) {
  var stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    var entries = fs.readdirSync(src);
    var stats = { files: 0, bytes: 0 };
    for (var i = 0; i < entries.length; i++) {
      var child = copyRecursive(path.join(src, entries[i]), path.join(dst, entries[i]));
      stats.files += child.files;
      stats.bytes += child.bytes;
    }
    return stats;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return { files: 1, bytes: stat.size };
}

function prepareCapWeb(rootDir) {
  var base = rootDir || ROOT;
  var outDir = path.join(base, 'www');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  var totalFiles = 0;
  var totalBytes = 0;

  for (var i = 0; i < ROOT_FILES.length; i++) {
    var relFile = ROOT_FILES[i];
    var srcFile = path.join(base, relFile);
    if (!fs.existsSync(srcFile)) {
      throw new Error('Missing required file: ' + relFile);
    }
    var dstFile = path.join(outDir, relFile);
    fs.copyFileSync(srcFile, dstFile);
    totalFiles += 1;
    totalBytes += fs.statSync(srcFile).size;
  }

  for (var j = 0; j < ASSET_DIRS.length; j++) {
    var relDir = ASSET_DIRS[j];
    var srcDir = path.join(base, relDir);
    if (!fs.existsSync(srcDir)) {
      throw new Error('Missing required directory: ' + relDir);
    }
    var copied = copyRecursive(srcDir, path.join(outDir, relDir));
    totalFiles += copied.files;
    totalBytes += copied.bytes;
  }

  for (var k = 0; k < REQUIRED_OUTPUTS.length; k++) {
    var req = REQUIRED_OUTPUTS[k];
    if (!fs.existsSync(path.join(outDir, req))) {
      throw new Error('Missing output file after prepare: www/' + req);
    }
  }

  return { files: totalFiles, bytes: totalBytes, outDir: outDir };
}

if (require.main === module) {
  var result = prepareCapWeb(ROOT);
  var mb = (result.bytes / (1024 * 1024)).toFixed(2);
  console.log('Prepared www/: ' + result.files + ' files (' + mb + ' MB)');
}

module.exports = { prepareCapWeb: prepareCapWeb };
