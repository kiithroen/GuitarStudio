(function(global){
  'use strict';
  // 샘플 음원(GuitarSampler): 악기마다 대표 음 샘플을 처음 쓸 때 받아 CacheStorage 에 두고, 가장 가까운 샘플을 재생 속도로 옮겨 쓴다.
  // 재생·폴백 규칙은 Docs/beginner-rhythm.md 의 오디오 출력 절.

  var CACHE_NAME = 'gs-samples-v1';
  var LOAD_TIMEOUT_MS = 15000;

  // 피아노: Akai 가 퍼블릭 도메인으로 공개한 Splendid Grand Piano(SFZ 매핑 kinwie)의 smpldsnds 배포본.
  var PIANO_MF_SAMPLES = [
    [40, 'MF E1'], [45, 'MF A1'], [48, 'MF C2'], [52, 'MF E2'], [55, 'MF G2'],
    [60, 'MF C3'], [64, 'MF E3'], [67, 'MF G3'], [72, 'MF C4'], [76, 'MF E4'],
    [79, 'MF G4'], [83, 'Mf B4'], [86, 'Mf D5'], [89, 'Mf F5'], [93, 'Mf A5']
  ];

  // 나일론 기타: MusyngKite(CC BY-SA 3.0)를 음마다 mp3 로 풀어 둔 gleitz/midi-js-soundfonts. 이름은 플랫 표기(Db4)다.
  // 3반음 간격이라 가장 가까운 샘플까지 1반음 안쪽만 옮긴다. 기타 음역(카포 포함)을 덮는지는 test-audio 가 확인한다.
  var GUITAR_NYLON_SAMPLES = [
    [40, 'E2'], [43, 'G2'], [46, 'Bb2'], [49, 'Db3'], [52, 'E3'], [55, 'G3'], [58, 'Bb3'],
    [61, 'Db4'], [64, 'E4'], [67, 'G4'], [70, 'Bb4'], [73, 'Db5'], [76, 'E5'], [79, 'G5'],
    [82, 'Bb5'], [85, 'Db6'], [88, 'E6'], [91, 'G6'], [94, 'Bb6']
  ];

  var INSTRUMENTS = {
    guitar: {
      baseUrl: 'https://gleitz.github.io/midi-js-soundfonts/MusyngKite/acoustic_guitar_nylon-mp3',
      formats: ['mp3'],
      samples: GUITAR_NYLON_SAMPLES
    },
    piano: {
      baseUrl: 'https://smpldsnds.github.io/sfzinstruments-splendid-grand-piano/samples',
      formats: ['ogg', 'm4a'],
      samples: PIANO_MF_SAMPLES
    }
  };

  var states = Object.create(null);
  var statusListeners = [];

  function ensureState(instrument){
    if (!states[instrument]){
      states[instrument] = { status: 'idle', buffers: [], promise: null };
    }
    return states[instrument];
  }

  function setStatus(instrument, next){
    var st = ensureState(instrument);
    if (st.status === next) return;
    st.status = next;
    statusListeners.slice().forEach(function(fn){
      try { fn(instrument, next); } catch (e){}
    });
  }

  function isSafariBrowser(){
    if (typeof navigator === 'undefined' || !navigator.userAgent) return false;
    var ua = navigator.userAgent;
    return /safari/i.test(ua) && !/chrome|chromium|crios|android|edg/i.test(ua);
  }

  function pickSampleFormat(formats){
    if (typeof document === 'undefined' || typeof document.createElement !== 'function'){
      return formats[0];
    }
    var audio = document.createElement('audio');
    if (!audio || typeof audio.canPlayType !== 'function') return formats[0];
    var skipOgg = isSafariBrowser();
    for (var i = 0; i < formats.length; i++){
      var fmt = formats[i];
      if (skipOgg && fmt === 'ogg') continue;
      var can = audio.canPlayType('audio/' + fmt);
      if (can === 'probably' || can === 'maybe') return fmt;
      if (fmt === 'm4a'){
        var canAac = audio.canPlayType('audio/aac');
        if (canAac === 'probably' || canAac === 'maybe') return fmt;
      }
    }
    return formats[0];
  }

  function decodeAudio(ctx, arrayBuf){
    return new Promise(function(resolve, reject){
      try {
        var ret = ctx.decodeAudioData(arrayBuf, resolve, reject);
        if (ret && typeof ret.then === 'function'){
          ret.then(resolve, reject);
        }
      } catch (err){
        reject(err);
      }
    });
  }

  function fetchArrayBufferWithCache(url, cache){
    var lookup = cache && typeof cache.match === 'function'
      ? cache.match(url).catch(function(){ return null; })
      : Promise.resolve(null);
    return lookup.then(function(cachedRes){
      if (cachedRes && typeof cachedRes.arrayBuffer === 'function'){
        return cachedRes.arrayBuffer();
      }
      if (typeof fetch !== 'function') return Promise.reject(new Error('fetch unavailable'));
      return fetch(url).then(function(res){
        if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
        if (cache && typeof cache.put === 'function' && typeof res.clone === 'function'){
          try {
            var putRet = cache.put(url, res.clone());
            if (putRet && typeof putRet.catch === 'function') putRet.catch(function(){});
          } catch (e){}
        }
        return res.arrayBuffer();
      });
    });
  }

  function preload(instrument, ctx){
    var spec = INSTRUMENTS[instrument];
    if (!spec) return Promise.resolve(false);
    var st = ensureState(instrument);
    if (st.status === 'ready' && st.buffers.length > 0) return Promise.resolve(true);
    if (st.promise) return st.promise;
    if (!ctx || typeof ctx.decodeAudioData !== 'function'){
      setStatus(instrument, 'error');
      return Promise.resolve(false);
    }

    setStatus(instrument, 'loading');
    var format = pickSampleFormat(spec.formats);
    var timedOut = false;
    var timerId = setTimeout(function(){
      timedOut = true;
      timerId = null;
      if (st.status === 'loading'){
        setStatus(instrument, st.buffers.length > 0 ? 'ready' : 'error');
      }
    }, LOAD_TIMEOUT_MS);

    var cachePromise = (typeof caches !== 'undefined' && caches && typeof caches.open === 'function')
      ? caches.open(CACHE_NAME).catch(function(){ return null; })
      : Promise.resolve(null);

    var promise = cachePromise.then(function(cache){
      var tasks = spec.samples.map(function(entry){
        var midi = entry[0];
        var name = entry[1];
        var url = spec.baseUrl + '/' + encodeURIComponent(name + '.' + format);
        return fetchArrayBufferWithCache(url, cache)
          .then(function(raw){ return decodeAudio(ctx, raw); })
          .then(function(decoded){
            if (!decoded) return;
            st.buffers.push({ midi: midi, buffer: decoded });
            st.buffers.sort(function(a, b){ return a.midi - b.midi; });
            if (timedOut || st.status === 'error'){
              setStatus(instrument, 'ready');
            }
          })
          .catch(function(){});
      });
      return Promise.all(tasks);
    }).then(function(){
      if (timerId !== null){
        clearTimeout(timerId);
        timerId = null;
      }
      st.promise = null;
      st.buffers.sort(function(a, b){ return a.midi - b.midi; });
      if (st.buffers.length > 0){
        setStatus(instrument, 'ready');
        return true;
      }
      setStatus(instrument, 'error');
      return false;
    }, function(){
      if (timerId !== null){
        clearTimeout(timerId);
        timerId = null;
      }
      st.promise = null;
      setStatus(instrument, st.buffers.length > 0 ? 'ready' : 'error');
      return st.buffers.length > 0;
    });

    st.promise = promise;
    return promise;
  }

  function getSampleForNote(instrument, midi){
    var st = states[instrument];
    if (!st || !st.buffers.length) return null;
    var best = st.buffers[0];
    var bestDist = Math.abs(best.midi - midi);
    for (var i = 1; i < st.buffers.length; i++){
      var cand = st.buffers[i];
      var dist = Math.abs(cand.midi - midi);
      if (dist < bestDist){
        best = cand;
        bestDist = dist;
      }
    }
    return {
      buffer: best.buffer,
      sampleMidi: best.midi,
      playbackRate: Math.pow(2, (midi - best.midi) / 12)
    };
  }

  function getStatus(instrument){
    var st = states[instrument];
    return st ? st.status : 'idle';
  }

  function isReady(instrument){
    var st = states[instrument];
    return !!(st && st.status === 'ready' && st.buffers.length > 0);
  }

  function onStatusChange(fn){
    if (typeof fn !== 'function') return function(){};
    statusListeners.push(fn);
    return function(){
      statusListeners = statusListeners.filter(function(item){ return item !== fn; });
    };
  }

  function setInstrumentBuffers(instrument, entries){
    var st = ensureState(instrument);
    st.promise = null;
    st.buffers = (entries || []).map(function(entry){
      return { midi: Number(entry.midi), buffer: entry.buffer };
    }).filter(function(entry){
      return Number.isFinite(entry.midi) && entry.buffer;
    }).sort(function(a, b){ return a.midi - b.midi; });
    setStatus(instrument, st.buffers.length > 0 ? 'ready' : 'idle');
  }

  function setInstrumentStatus(instrument, status){
    var st = ensureState(instrument);
    st.promise = null;
    setStatus(instrument, status || 'idle');
  }

  function reset(){
    Object.keys(states).forEach(function(inst){
      states[inst] = { status: 'idle', buffers: [], promise: null };
    });
  }

  var GuitarSampler = {
    CACHE_NAME: CACHE_NAME,
    LOAD_TIMEOUT_MS: LOAD_TIMEOUT_MS,
    INSTRUMENTS: INSTRUMENTS,
    preload: preload,
    getSampleForNote: getSampleForNote,
    getStatus: getStatus,
    isReady: isReady,
    onStatusChange: onStatusChange,
    setInstrumentBuffers: setInstrumentBuffers,
    setInstrumentStatus: setInstrumentStatus,
    reset: reset
  };

  global.GuitarSampler = GuitarSampler;
  if (typeof module !== 'undefined' && module.exports){
    module.exports = GuitarSampler;
  }
})(typeof window !== 'undefined' ? window : globalThis);
