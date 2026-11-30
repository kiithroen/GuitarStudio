'use strict';

  var $ = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };

  // ---------- 기본 내장 클래식 기타 동요 / 교본 명곡 (songs.json 단일 소스에서 로드)
  var BUILTIN_SONGS = [];
  var BUILTIN_LEVEL_NAMES = { 1: '입문', 2: '초급', 3: '초중급', 4: '중급', 5: '중상급' };

  // ---------- 저장 오류 안내
  var STORAGE_ERROR_MESSAGE = '로컬 저장소에 저장하지 못했습니다. 브라우저 저장 공간 및 권한 설정을 확인하세요.';
  function reportStorageError(){
    var status = $('#storageStatus');
    if (status){
      status.textContent = STORAGE_ERROR_MESSAGE;
      status.hidden = false;
    }
  }
  function clearStorageError(){
    var status = $('#storageStatus');
    if (status) status.hidden = true;
  }
  function makeBlankBars(count){
    return new Array(count || 4).fill(null).map(function(){ return { chord: '', note: '', memo: '', w: 1 }; });
  }
  function cloneSystemBars(bars){
    return (bars || []).map(function(b){
      return { chord: '', note: '', memo: '', w: (typeof b.w === 'number' && b.w > 0 ? b.w : 1) };
    });
  }
  function cloneSystemsLayout(systems){
    if (!Array.isArray(systems) || !systems.length){
      return [
        { x: 0.08, y: 0.14, w: 0.84, h: 0.18, bars: makeBlankBars(4) },
        { x: 0.08, y: 0.42, w: 0.84, h: 0.18, bars: makeBlankBars(4) }
      ];
    }
    return systems.map(function(sys){
      return {
        x: sys.x,
        y: sys.y,
        w: sys.w,
        h: sys.h,
        bars: cloneSystemBars(sys.bars)
      };
    });
  }

  function ensurePdfPageSystems(song){
    if (!song || song.type !== 'image' || !Array.isArray(song.pdfPages) || song.pdfPages.length <= 1) return;
    var count = song.pdfPages.length;
    var curIdx = Math.max(0, Math.min(count - 1, Number(song.curPageIdx) || 0));
    song.curPageIdx = curIdx;
    if (!Array.isArray(song.pageSystems)){
      song.pageSystems = new Array(count).fill(null);
    }
    song.pageSystems[curIdx] = Array.isArray(song.systems) ? song.systems : cloneSystemsLayout(null);
    song.systems = song.pageSystems[curIdx];
    for (var i = 0; i < count; i++){
      if (!Array.isArray(song.pageSystems[i])){
        song.pageSystems[i] = cloneSystemsLayout(song.systems);
      }
    }
  }

  async function persistImageSong(song){
    if (!song || song.type !== 'image'){ reportStorageError(); return false; }
    ensurePdfPageSystems(song);
    try { await dbSaveImageSong(song); return true; }
    catch (error){ reportStorageError(error); return false; }
  }
  async function applyImageSongUpdate(targetSong, candidate){
    if (!await persistImageSong(candidate)) return false;
    Object.assign(targetSong, candidate);
    var cs = imageSongs.find(function(s){ return s.id === candidate.id; });
    if (cs && cs !== targetSong) Object.assign(cs, candidate);
    var allSong = allSongs.find(function(s){ return s.id === candidate.id; });
    if (allSong && allSong !== targetSong) Object.assign(allSong, candidate);
    return true;
  }
  async function removePersistedImageSong(id){
    try { await dbDeleteImageSong(id); return true; }
    catch (error){ reportStorageError(error); return false; }
  }

  // ---------- 앱 전역 상태
  var imageSongs = [];
  var allSongs = [];
  var curSong = null;
  var curMeasureIdx = 0;
  var curBeatIdx = 0;
  var curSubIdx = 0;
  var songSessionStates = Object.create(null);

  appState.isCompactPractice = false;

  function curCapo(){
    return curSong ? getSongCapo(curSong) : 0;
  }


  // 이미지 악보 편집 상태
  var imgEditMode = true;
  var dragCreate = null;
  var selectedImgBar = null; // { sysIdx, barIdx }

  var isPlaying = false;
  var playSession = null;

  // ---------- 유틸 함수
  function tempoName(b){
    if (b < 45) return 'Grave';
    if (b < 60) return 'Largo';
    if (b < 68) return 'Larghetto';
    if (b < 78) return 'Adagio';
    if (b < 108) return 'Andante';
    if (b < 124) return 'Moderato';
    if (b < 156) return 'Allegro';
    return 'Vivace';
  }
  function fmtDate(ts){
    var d = new Date(ts), p = function(n){ return (n < 10 ? '0' : '') + n; };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function getSongDefaultBpm(song){
    return clampBpm(song && song.bpm, DEFAULT_BPM);
  }
  function getSongTargetBpm(song){
    var defBpm = getSongDefaultBpm(song);
    if (!song || !song.id || !appState.tempoTargets) return defBpm;
    if (!Object.prototype.hasOwnProperty.call(appState.tempoTargets, song.id)) return defBpm;
    return clampBpm(appState.tempoTargets[song.id], defBpm);
  }
  function setSongTargetBpm(song, nextBpm){
    if (!song || !song.id) return;
    var defBpm = getSongDefaultBpm(song);
    var clamped = clampBpm(nextBpm, defBpm);
    if (!appState.tempoTargets || typeof appState.tempoTargets !== 'object') appState.tempoTargets = {};
    if (clamped === defBpm) delete appState.tempoTargets[song.id];
    else appState.tempoTargets[song.id] = clamped;
    syncTempoRampUI();
    saveAppState();
  }
  function setTempoRampStep(step){
    var val = Number(step);
    appState.tempoRampStep = TEMPO_RAMP_STEPS.indexOf(val) >= 0 ? val : 0;
    syncTempoRampUI();
    saveAppState();
  }

  function safeAppStateForPersistence(){
    var stored = Object.assign({}, appState);
    var cleanTargets = {};
    if (appState.tempoTargets && typeof appState.tempoTargets === 'object'){
      Object.keys(appState.tempoTargets).forEach(function(id){
        if (scoreDrafts && scoreDrafts.status(id).temporary) return;
        cleanTargets[id] = appState.tempoTargets[id];
      });
    }
    stored.tempoTargets = cleanTargets;
    var draftStatus = curSong && curSong.type === 'structured' && scoreDrafts
      ? scoreDrafts.status(curSong.id)
      : {dirty:false,temporary:false};
    var isUnpersistedSong = !!(curSong && curSong.type === 'structured' && (draftStatus.dirty || draftStatus.temporary));
    if (isUnpersistedSong){
      var persisted = ls.get('gs.state', {});
      var sources = BUILTIN_SONGS.concat(sheetSongs).concat(imageSongs);
      var persistedSong = sources.find(function(song){ return song.id === (persisted && persisted.lastSongId); });
      if (persistedSong){
        stored.lastSongId = persistedSong.id;
        stored.beats = persisted.beats || persistedSong.beats || 4;
        stored.bpm = persisted.bpm || persistedSong.bpm || 64;
        stored.loopStart = persisted.loopStart || 1;
        stored.loopEnd = persisted.loopEnd || getMeasureCount(persistedSong);
      } else {
        var fallback = BUILTIN_SONGS[0] || sheetSongs[0] || imageSongs[0] || null;
        stored.lastSongId = fallback ? fallback.id : '';
        if (fallback){
          stored.beats = fallback.beats || 4;
          stored.bpm = Number(fallback.bpm) || 64;
          stored.loopStart = 1;
          stored.loopEnd = getMeasureCount(fallback);
        } else {
          stored.beats = 4;
          stored.bpm = 64;
          stored.loopStart = 1;
          stored.loopEnd = 1;
        }
      }
    }
    return stored;
  }

  function rememberCurrentSession(){
    if (!curSong) return;
    songSessionStates[curSong.id] = {
      bpm:appState.bpm,
      loopStart:appState.loopStart,
      loopEnd:appState.loopEnd,
      measure:curMeasureIdx,
      beat:curBeatIdx
    };
  }

  function syncLoopInputs(total){
    var count = total != null ? total : getMeasureCount(curSong);
    if ($('#loopStart')){
      $('#loopStart').max = count;
      $('#loopStart').value = appState.loopStart;
    }
    if ($('#loopEnd')){
      $('#loopEnd').max = count;
      $('#loopEnd').value = appState.loopEnd;
    }
  }

  function ensureMeasureInLoop(mIdx){
    if (mIdx + 1 < appState.loopStart || mIdx + 1 > appState.loopEnd){
      var total = getMeasureCount(curSong);
      appState.loopStart = mIdx + 1;
      appState.loopEnd = total;
      syncLoopInputs(total);
      updateLoopClasses();
      return true;
    }
    return false;
  }

  function restoreSongSession(song){
    var snapshot = song && songSessionStates[song.id];
    if (!snapshot || !song) return false;
    var count = Math.max(1, getMeasureCount(song));
    appState.bpm = clampBpm(snapshot.bpm, Number(song.bpm) || 64);
    appState.loopStart = Math.max(1, Math.min(count, Number(snapshot.loopStart) || 1));
    appState.loopEnd = Math.max(appState.loopStart, Math.min(count, Number(snapshot.loopEnd) || count));
    curMeasureIdx = Math.max(0, Math.min(count - 1, Number(snapshot.measure) || 0));
    curBeatIdx = Math.max(0, Math.min((song.beats || 1) - 1, Number(snapshot.beat) || 0));
    syncLoopInputs(count);
    syncConsoleUI();
    updateLoopClasses();
    updateActiveCursor(curMeasureIdx, curBeatIdx, false);
    return true;
  }

  function saveAppState(){
    if (curSong){
      rememberCurrentSession();
      curSong.lastBpm = appState.bpm;
      curSong.lastLoopStart = appState.loopStart;
      curSong.lastLoopEnd = appState.loopEnd;
      curSong.lastPracticedAt = Date.now();
      if (curSong.type === 'image') persistImageSong(curSong);
      else if (!(scoreDrafts && scoreDrafts.status(curSong.id).dirty) && !(scoreDrafts && scoreDrafts.status(curSong.id).temporary)) ls.set('gs.builtinMeta.' + curSong.id, {
        bpm: curSong.lastBpm,
        loopStart: curSong.lastLoopStart,
        loopEnd: curSong.lastLoopEnd,
        ytUrl: curSong.ytUrl || '',
        at: curSong.lastPracticedAt
      });
    }
    ls.set('gs.state', safeAppStateForPersistence());
  }

  // ---------- 악보 렌더링: 1) 내장/텍스트 구조화 악보
  function renderSong(){
    if (!curSong) return;
    if (curSong.type === 'structured' && Array.isArray(curSong.measures)){
      var tokenMeasures = curSong.measures.map(function(measure){
        return {
          chord: measure.chord || '-',
          chords: measure.chords || [],
          autoChord: !!measure.autoChord,
          notes: (measure.beats || []).map(function(beat){ return beat && beat.tok != null ? beat.tok : ''; }),
          lyric: measure.lyric || ''
        };
      });
      var tokenSource = serializeScoreMeasures(tokenMeasures, '\n');
      var reparsedSong = parseScore(tokenSource, curSong.beats || 4);
      curSong.measures = reparsedSong.measures;
      if (reparsedSong.errors.length && $('#phaseTxt')){
        var sourceError = reparsedSong.errors[0];
        $('#phaseTxt').textContent = '악보 확인 필요 · ' + (sourceError.measure ? sourceError.measure + '마디 ' : '') + (sourceError.beat ? sourceError.beat + '박: ' : '') + sourceError.message;
      }
    }
    var uncertainBadgeEl = $('#uncertainBadge');
    if (uncertainBadgeEl){
      var uncertainCount = curSong.type === 'structured' && Array.isArray(curSong.measures) ? countUncertainBeats(curSong.measures) : 0;
      uncertainBadgeEl.hidden = uncertainCount === 0;
      if (uncertainCount > 0) uncertainBadgeEl.textContent = '확인 ' + uncertainCount + '곳';
    }
    var songCapo = getSongCapo(curSong);
    var capoBadgeEl = $('#capoBadge');
    if (capoBadgeEl){
      capoBadgeEl.hidden = songCapo === 0;
      capoBadgeEl.textContent = '카포 ' + songCapo;
      capoBadgeEl.title = '타브·지판은 카포 기준 프렛 · 소리 ' + songCapo + '반음 위';
    }
    $('#scoreTitle').textContent = curSong.title;
    $('#scoreTypeBadge').textContent = curSong.badge || (curSong.type === 'image' ? '교본 사진/PDF 악보' : '텍스트 악보');
    var canRenameOrDelete = curSong.type === 'image';
    $('#deleteSongBtn').hidden = !canRenameOrDelete;
    $('#deleteSongBtn').textContent = '삭제';
    if ($('#renameSongBtn')) $('#renameSongBtn').hidden = !canRenameOrDelete;
    if ($('#renameScoreTitleBtn')) $('#renameScoreTitleBtn').hidden = !canRenameOrDelete;
    if (canRenameOrDelete){
      $('#scoreTitle').title = '클릭하여 악보 이름 변경';
      $('#scoreTitle').style.cursor = 'pointer';
    } else {
      $('#scoreTitle').title = '';
      $('#scoreTitle').style.cursor = 'default';
    }

    // 곡별 저장된 설정 복원
    var savedMeta = (curSong.builtin || curSong.fromSheet) ? ls.get('gs.builtinMeta.' + curSong.id, null) : curSong;
    var totalM = getMeasureCount(curSong);
    appState.beats = curSong.beats || 4;
    var defaultBpm = Number(curSong.bpm) || 64;
    appState.bpm = defaultBpm;
    appState.loopStart = Math.min(totalM, Math.max(1, (savedMeta && savedMeta.loopStart) || 1));
    appState.loopEnd = Math.min(totalM, Math.max(appState.loopStart, (savedMeta && savedMeta.loopEnd) || totalM));
    if (savedMeta && savedMeta.ytUrl) curSong.ytUrl = savedMeta.ytUrl;

    syncLoopInputs(totalM);

    if (savedMeta && savedMeta.at){
      $('#resumeBanner').hidden = false;
      var lastPracticedBpm = savedMeta.bpm || defaultBpm;
      $('#resumeText').textContent = '이어가기 안내: 마지막 연습 ' + fmtDate(savedMeta.at) + ' (당시 ' + lastPracticedBpm + ' BPM) · 구간 ' + appState.loopStart + '~' + appState.loopEnd + '마디';
    } else {
      $('#resumeBanner').hidden = true;
    }

    if ($('#songSelect') && curSong && $('#songSelect').value !== curSong.id){
      $('#songSelect').value = curSong.id;
    }
    if ($('#compactSongSelect') && curSong && $('#compactSongSelect').value !== curSong.id){
      $('#compactSongSelect').value = curSong.id;
    }

    syncConsoleUI();
    renderYoutubePanel();

    if (curSong.type === 'structured'){
      $('#structuredScoreWrap').hidden = false;
      $('#imageScoreWrap').hidden = true;
      $('#editBarMetaBtn').hidden = true;
      syncScoreModeUI();
      renderStructuredMeasures();
      if (scoreEditorHooks) scoreEditorHooks.refreshStatus();
    } else {
      $('#structuredScoreWrap').hidden = true;
      $('#imageScoreWrap').hidden = false;
      $('#editBarMetaBtn').hidden = false;
      syncScoreModeUI();
      renderImageScore();
      if (scoreEditorHooks) scoreEditorHooks.refreshStatus();
    }

    curMeasureIdx = appState.loopStart - 1;
    curBeatIdx = 0;
    updateActiveCursor(curMeasureIdx, 0, false);
  }

  function getMeasureCount(song){
    if (!song) return 1;
    if (song.type === 'structured') return song.measures.length;
    var cnt = 0;
    (song.systems || []).forEach(function(sys){ cnt += sys.bars.length; });
    return Math.max(1, cnt);
  }

  function getOctaveLabel(midi){
    if (midi == null) return '';
    var oct = Math.floor(midi / 12) - 1;
    if (oct <= 2) return '저음';
    if (oct === 3) return '낮은';
    if (oct === 4) return (midi === 60 ? '가온' : '중간');
    if (oct === 5) return '높은';
    return '고음';
  }

  // ---------- 오선 층 (보기 '둘 다'·'오선'): 규칙은 Docs/staff-notation.md 의 연습 화면 절
  var staffView = { layout:null, key:0, observer:null, timer:null };

  function isStaffViewOn(){
    return (appState.scoreView === 'both' || appState.scoreView === 'staff') && typeof GuitarStaffLayout !== 'undefined' && typeof GuitarStaffSvg !== 'undefined';
  }

  // 곡마다 한 번. 오류면 null(오선 층만 그리지 않고 TAB은 그대로)
  function computeStaffLayout(){
    if (!curSong || curSong.type !== 'structured' || !Array.isArray(curSong.measures)) return null;
    var key = Number.isInteger(curSong.key) && curSong.key >= -5 && curSong.key <= 5 ? curSong.key : 0;
    var result = GuitarStaffLayout.layoutScore(serializeScoreMeasures(curSong.measures, '\n'), curSong.beats, key);
    if (!result || result.error || !result.measures || result.measures.length !== curSong.measures.length) return null;
    staffView.key = key;
    return result;
  }

  function staffHeaderFor(mIdx){
    return { key:staffView.key, time:mIdx === 0 ? staffView.layout.time : null };
  }

  // x = (칸 + unit/12 + 1/(2d)) × 칸 폭. d 는 그 칸의 나눈 수, unit 이 d 분할의 조각 시작이 아니면 그 시작인 가장 작은 나눈 수로 바꾼다.
  function staffXAt(measure, cellWidth){
    return function(cell, unit){
      var beat = measure.beats[cell];
      var d = beat && beat.isSubdivided && beat.subNotes && beat.subNotes.length > 1 ? beat.subNotes.length : 1;
      if ((unit * d) % 12 !== 0){
        for (d = 1; d < 12 && (unit * d) % 12 !== 0; d++);
      }
      return (cell + unit / 12 + 1 / (2 * d)) * cellWidth;
    };
  }

  // 카드가 붙은 뒤 실제 폭을 재서 오선 층만 그린다. 폭이 그대로면 다시 그리지 않는다.
  function drawStaffLayers(){
    if (!staffView.layout) return;
    var layers = $$('#measuresGrid .tab-staff-layer');
    var widths = layers.map(function(layer){ return layer.getBoundingClientRect().width; });
    var redrawn = false;
    layers.forEach(function(layer, index){
      var width = widths[index];
      if (!(width > 0) || layer.__drawnWidth === width) return;
      var mIdx = Number(layer.dataset.m);
      var measure = curSong.measures[mIdx];
      var layout = staffView.layout.measures[mIdx];
      if (!measure || !layout) return;
      var svg = '';
      try {
        svg = GuitarStaffSvg.renderMeasure(layout, {
          width:width, leftPad:0, header:null, xAt:staffXAt(measure, width / curSong.beats)
        });
      } catch (error) {
        svg = '';
      }
      layer.innerHTML = svg;
      layer.__drawnWidth = width;
      redrawn = true;
    });
    if (redrawn) applyActiveSubdivision(curMeasureIdx, curBeatIdx, curSubIdx);
  }

  // ---------- 마디 폭: 규칙은 Docs/ui.md 의 마디 폭 절
  var MEASURE_TAB_SPLIT_WIDTH = 48;          // TAB: 칸 안 분할 하나의 폭
  var MEASURE_TAB_SIDE_WIDTH = 56;           // TAB: 줄 이름 열과 카드 안쪽 여백
  var MEASURE_CARD_SIDE_WIDTH = 32;          // 카드 보기: 카드 안쪽 여백
  var MEASURE_CARD_BEAT_WIDTHS = [[3, 108], [2, 88], [0, 68]]; // 카드 보기: [그 마디의 최대 분할 수 이상, 칸 폭]
  var MEASURE_MIN_WIDTH_TAB = [[9, 560], [8, 460], [6, 330], [0, 250]]; // [칸 수 이상, 마디 기본 폭]
  var MEASURE_MIN_WIDTH_CARD = [[9, 560], [8, 460], [6, 340], [0, 260]];
  var MEASURE_WIDTH_PERCENTILE = 0.9;        // 기준 열 폭: 마디의 이 비율이 들어가는 폭
  var MEASURE_DENSE_RATIO = 1.15;            // 마디 축소 임계치: 전체 격자 폭 대비 필요 폭 비율
  var measureView = { base:0, needs:[], cols:0 };

  function pickByThreshold(table, value){
    for (var i = 0; i < table.length; i++){
      if (value >= table[i][0]) return table[i][1];
    }
    return table[table.length - 1][1];
  }

  function measureMaxSplit(measure){
    return (measure.beats || []).reduce(function(max, beat){
      return Math.max(max, beat.subNotes && beat.subNotes.length || 1);
    }, 1);
  }

  // 마디 하나가 겹침 없이 그려지는 데 필요한 폭(px). 그 마디 자신의 최대 분할로 정한다.
  function measureNeedWidth(measure, beats, isTab){
    var split = measureMaxSplit(measure);
    if (isTab){
      return Math.max(pickByThreshold(MEASURE_MIN_WIDTH_TAB, beats), beats * split * MEASURE_TAB_SPLIT_WIDTH + MEASURE_TAB_SIDE_WIDTH);
    }
    return Math.max(pickByThreshold(MEASURE_MIN_WIDTH_CARD, beats), beats * pickByThreshold(MEASURE_CARD_BEAT_WIDTHS, split) + MEASURE_CARD_SIDE_WIDTH);
  }

  // 작은 순으로 놓은 필요 폭의 90% 자리 값
  function measureBaseWidth(needs){
    var sorted = needs.slice().sort(function(a, b){ return a - b; });
    return sorted[Math.max(0, Math.ceil(MEASURE_WIDTH_PERCENTILE * sorted.length) - 1)];
  }

  // 지금 격자의 실제 열 수. auto-fill 의 계산된 열 목록(px 값들)을 센다. 격자가 안 보이면 열 폭이 px 로 풀리지 않아 1열로 본다.
  function gridColumnCount(grid){
    var tracks = String(getComputedStyle(grid).gridTemplateColumns || '').split(' ').filter(Boolean);
    var resolved = tracks.length > 0 && tracks.every(function(track){ return /^[0-9.]+px$/.test(track); });
    return resolved ? tracks.length : 1;
  }

  // 기준 폭보다 넓은 마디는 열을 더 걸친다. 열 수 이상이면 한 줄 전체로 막는다: auto-fill 격자에서 열 수보다 큰 span 은
  // 보이지 않는 열을 만들어 가로로 넘친다.
  function applyMeasureSpans(){
    var grid = $('#measuresGrid');
    if (!grid || !measureView.needs.length || !(measureView.base > 0)) return;
    // 이미 붙은 span 이 암시 열을 만들어 열 수가 부풀어 보이니, 세기 전에 모든 걸침을 지운다.
    for (var c = 0; c < grid.children.length; c++) grid.children[c].style.gridColumn = '';
    var cols = gridColumnCount(grid);
    measureView.cols = cols;
    grid.dataset.cols = cols;
    var gw = grid.clientWidth;
    for (var i = 0; i < grid.children.length && i < measureView.needs.length; i++){
      var k = Math.ceil(measureView.needs[i] / measureView.base);
      grid.children[i].style.gridColumn = k <= 1 ? '' : (k >= cols ? '1 / -1' : 'span ' + k);
      grid.children[i].classList.toggle('is-dense', gw > 0 && measureView.needs[i] > gw * MEASURE_DENSE_RATIO);
    }
  }

  // 격자 폭이 바뀌면(창 크기·콤팩트 뷰) 열 걸침을 다시 셈하고, 오선 층이 있으면 새 폭으로 다시 그린다.
  // 열 걸침은 관측 콜백 안에서 바꾸지 않고 한 박자 뒤에 바꾼다(콜백 안에서 크기를 바꾸면 ResizeObserver 루프 오류가 난다).
  function watchGridResize(grid){
    if (staffView.observer || typeof ResizeObserver === 'undefined') return;
    var lastWidth = -1;
    var spanTimer = 0;
    staffView.observer = new ResizeObserver(function(){
      if (grid.clientWidth !== lastWidth){
        lastWidth = grid.clientWidth;
        clearTimeout(spanTimer);
        spanTimer = setTimeout(applyMeasureSpans, 0);
      }
      clearTimeout(staffView.timer);
      staffView.timer = setTimeout(drawStaffLayers, 120);
    });
    staffView.observer.observe(grid);
  }

  // TAB 알약 안 프렛 글자. 왼손·오른손 운지와 주법은 원문에 적힌 것만 넣는다(buildFretLabel 이 모양을 만든다).
  // 유지 알약(고스트)은 이미 친 음의 표시라 오른손 글자는 넣지 않는다(skipRightHand).
  // 유지 알약(isHeld)은 다시 치지 않으니 오른손과 아포얀도 색을 빼고 왼손만 남긴다. 하모닉스는 손 위치 표시라 유지 알약에도 남긴다.
  function appendPillFretLabel(pill, note, token, componentIndex, isHeld){
    var art = null;
    if (note.explicitArticulation && note.articulation === 'harmonic') art = 'harmonic';
    else if (!isHeld && note.explicitArticulation && note.articulation === 'apoyando') art = note.articulation;
    else if (!isHeld && note.explicitArticulation && note.articulation === 'slur') art = 'slur';
    else if (!isHeld && note.explicitArticulation && note.articulation === 'slide') art = 'slide';
    pill.appendChild(buildFretLabel({
      fret: note.fret != null ? note.fret : 0,
      lh: getExplicitLeftHand(token, componentIndex),
      rh: isHeld ? null : (getExplicitRightHand(token, componentIndex) || null),
      art: art,
      slurType: art === 'slur' ? note.slurType : undefined,
      slideType: art === 'slide' ? note.slideType : undefined
    }));
  }

  // 롤(~) 화음의 세로 물결선 하나를 격자에 붙인다. strs: 그 화음 구성음의 줄 번호, centerCss: 알약 가운데 x(CSS 값). 규칙은 Docs/ui.md.
  function appendRollMark(gridEl, strs, centerCss){
    var nums = (strs || []).filter(function(n){ return typeof n === 'number' && n > 0; });
    if (nums.length < 2) return;
    var minStr = Math.min.apply(null, nums), maxStr = Math.max.apply(null, nums);
    var mark = buildRollMark();
    mark.style.top = 'calc(' + ((minStr - 1) * 20) + '% - 8px)';
    mark.style.height = 'calc(' + ((maxStr - minStr) * 20) + '% + 16px)';
    mark.style.left = 'calc(' + centerCss + ' - 19px)';
    gridEl.appendChild(mark);
  }

  function chordNoteStrs(notes){
    return (notes || []).map(function(cn){ return cn && cn.str; });
  }

  function effectiveChordAtBeat(measure, beatIndex){
    if (!measure) return '';
    var targetBeat = beatIndex + 1;
    if (measure.beats && measure.beats[beatIndex] && measure.beats[beatIndex].chord !== undefined){
      return measure.beats[beatIndex].chord || '';
    }
    if (measure.chords && measure.chords.length){
      var found = null;
      for (var i = 0; i < measure.chords.length; i++){
        var c = measure.chords[i];
        if (c && c.beat <= targetBeat){
          found = c.chord || '';
        }
      }
      if (found !== null) return found;
    }
    return measure.chord || '';
  }

  function buildMeasureChordsBar(m, bpb, isTab, sideWidth){
    if (!m.chord && (!m.chords || !m.chords.length)) return null;

    var bar = document.createElement('div');
    bar.className = 'measure-chords-bar';

    if (isTab){
      var spacer = document.createElement('div');
      spacer.className = 'chords-side-spacer';
      if (sideWidth) spacer.style.width = sideWidth;
      bar.appendChild(spacer);
    }

    var row = document.createElement('div');
    row.className = 'measure-chords-row';
    row.style.setProperty('--bpb', bpb);

    for (var b = 0; b < bpb; b++){
      var slot = document.createElement('div');
      slot.className = 'chord-slot';
      slot.dataset.b = b;

      var chordEntry = null;
      if (m.chords && m.chords.length){
        for (var ci = 0; ci < m.chords.length; ci++){
          if (m.chords[ci] && m.chords[ci].beat === b + 1){
            chordEntry = m.chords[ci];
            break;
          }
        }
      }
      if (!chordEntry && b === 0 && m.chord){
        chordEntry = { chord: m.chord, autoChord: !!m.autoChord };
      }

      if (chordEntry && chordEntry.chord){
        (function(entry){
          var chordName = entry.chord;
          var isAuto = !!entry.autoChord;
          var chordEl = document.createElement('span');
          chordEl.className = 'm-chord' + (isAuto ? ' auto-chord' : '');
          chordEl.textContent = chordName + (isAuto ? ' (자동)' : '');
          chordEl.title = isAuto
            ? '멜로디 구성음과 곡의 조성을 분석해 자동 추론된 반주 코드입니다'
            : (chordName + ' (클릭: 화음 미리듣기)');
          chordEl.addEventListener('click', function(e){
            e.stopPropagation();
            highlightFretboard(chordName, null, true);
            if (typeof playChordPreview === 'function') playChordPreview(chordName);
          });
          slot.appendChild(chordEl);
        })(chordEntry);
      }

      row.appendChild(slot);
    }

    bar.appendChild(row);
    return bar;
  }

  function isArpGroupStart(bpb, bIdx){
    return ((bpb === 9 || bpb === 6) && (bIdx === 3 || bIdx === 6)) || (bpb === 8 && bIdx === 4);
  }

  function createRestOrHoldDash(isHold, leftPct, withTitle){
    var dash = document.createElement('span');
    dash.className = 'tab-rest-dash ' + (isHold ? 'tab-hold-mark' : 'tab-rest-mark');
    dash.textContent = isHold ? '—' : 'r';
    if (withTitle) dash.title = isHold ? '앞 음을 다시 치지 않고 유지' : '쉼';
    if (leftPct){
      dash.style.position = 'absolute';
      dash.style.left = leftPct;
      dash.style.top = '50%';
      dash.style.transform = 'translate(-50%, -50%)';
      dash.style.opacity = '0.4';
    }
    return dash;
  }

  function appendHeldFretPills(gridEl, startUnits, leftPct, subIdx){
    if (typeof GuitarRhythm === 'undefined') return;
    GuitarRhythm.getSoundingNotes(curSong.measures, startUnits).forEach(function(record){
      var heldNote = record.note;
      if (!heldNote.str) return;
      var heldPill = document.createElement('span');
      heldPill.className = 'tab-fret-pill note-fret tab-held-fret';
      heldPill.dataset.sub = String(subIdx != null ? subIdx : 0);
      heldPill.style.top = ((heldNote.str - 1) * 20) + '%';
      if (leftPct){
        heldPill.style.position = 'absolute';
        heldPill.style.left = leftPct;
        heldPill.style.transform = 'translate(-50%, -50%)';
      }
      appendPillFretLabel(heldPill, heldNote, heldNote.tok || heldNote.customTok || heldNote.en, undefined, true);
      gridEl.appendChild(heldPill);
    });
  }

  function createTabPill(note, token, componentIndex, opts){
    var pill = document.createElement('span');
    pill.className = 'tab-fret-pill note-fret';
    pill.dataset.sub = String(opts && opts.subIdx != null ? opts.subIdx : 0);
    pill.style.top = ((note.str - 1) * 20) + '%';
    if (opts && opts.leftPct){
      pill.style.position = 'absolute';
      pill.style.left = opts.leftPct;
      pill.style.transform = opts.transform || 'translate(-50%, -50%)';
    } else if (opts && opts.left){
      pill.style.left = opts.left;
    }
    appendPillFretLabel(pill, note, token, componentIndex);
    return pill;
  }

  function bindStructuredBeatClick(cell, mIdx, bIdx){
    cell.addEventListener('click', function(e){
      if (e.shiftKey) return;
      e.stopPropagation();
      curMeasureIdx = mIdx;
      curBeatIdx = bIdx;
      ensureMeasureInLoop(mIdx);
      saveAppState();
      updateActiveCursor(mIdx, bIdx, !isPlaying);
    });
  }

  function populateSubdividedTabGrid(gridEl, subNotes){
    var numSubs = subNotes.length;
    subNotes.forEach(function(sn, sIdx){
      var leftPct = (((sIdx + 0.5) / numSubs) * 100) + '%';
      var subToken = sn.tok || sn.customTok || sn.en;
      var isHold = sn.kind === 'hold' || sn.tok === '-';
      if (isHold || sn.kind === 'rest' || GuitarNotation.isRestToken(sn.tok)){
        gridEl.appendChild(createRestOrHoldDash(isHold, leftPct, true));
        if (isHold) appendHeldFretPills(gridEl, sn.startUnits, leftPct, sIdx);
      } else if (sn.chordNotes && sn.chordNotes.length > 2){
        sn.chordNotes.forEach(function(cn, componentIndex){
          if (cn && cn.str) gridEl.appendChild(createTabPill(cn, subToken, componentIndex, { leftPct: leftPct, subIdx: sIdx }));
        });
        if (sn.rolled) appendRollMark(gridEl, chordNoteStrs(sn.chordNotes), leftPct);
      } else if (sn.chordNotes && sn.chordNotes.length === 2){
        var subBass = getExplicitBass(sn);
        var pairSameStr = !!(subBass && subBass.str && sn.str && subBass.str === sn.str);
        var pairSameFret = pairSameStr && subBass.fret === sn.fret;
        var pairBassTransform = pairSameStr && !pairSameFret ? 'translate(-85%, -50%)' : null;
        var pairMelTransform = pairSameStr && !pairSameFret ? 'translate(-15%, -50%)' : null;
        if (subBass && subBass.midi && subBass.str) gridEl.appendChild(createTabPill(subBass, subToken, 0, { leftPct: leftPct, transform: pairBassTransform, subIdx: sIdx }));
        if (sn.midi && !pairSameFret && sn.str) gridEl.appendChild(createTabPill(sn, subToken, 1, { leftPct: leftPct, transform: pairMelTransform, subIdx: sIdx }));
        if (sn.rolled) appendRollMark(gridEl, chordNoteStrs(sn.chordNotes), leftPct);
      } else if (sn.midi && sn.str){
        gridEl.appendChild(createTabPill(sn, subToken, 0, { leftPct: leftPct, subIdx: sIdx }));
      }
    });
  }

  function populateTabBeatGrid(gridEl, b, beatToken){
    if (b.kind === 'rest' || b.kind === 'hold'){
      var isHold = b.kind === 'hold';
      gridEl.appendChild(createRestOrHoldDash(isHold, null, true));
      if (isHold) appendHeldFretPills(gridEl, b.startUnits, null);
      return;
    }
    if (!b.isSubdivided && b.chordNotes && b.chordNotes.length > 2){
      b.chordNotes.forEach(function(cn, cnIdx){
        if (cn.str) gridEl.appendChild(createTabPill(cn, beatToken, cnIdx));
      });
      if (b.rolled) appendRollMark(gridEl, chordNoteStrs(b.chordNotes), '50%');
      return;
    }
    if (b.isSubdivided && b.subNotes && b.subNotes.length > 1){
      populateSubdividedTabGrid(gridEl, b.subNotes);
      return;
    }
    var effBass = getExplicitBass(b);
    var hasBass = !!(effBass && effBass.str);
    var hasMel = !!(b.midi && b.str);
    var sameStr = hasBass && hasMel && (effBass.str === b.str);
    var sameFret = sameStr && (effBass.fret === b.fret);
    var diffFret = sameStr && (effBass.fret !== b.fret);

    if (hasBass) gridEl.appendChild(createTabPill(effBass, beatToken, 0, diffFret ? { left: '38%' } : null));
    if (hasMel){
      if (!sameFret){
        gridEl.appendChild(createTabPill(b, beatToken, b.chordNotes && b.chordNotes.length >= 2 ? 1 : 0, diffFret ? { left: '62%' } : null));
      }
      if (b.rolled) appendRollMark(gridEl, chordNoteStrs(b.chordNotes), diffFret ? '38%' : '50%');
    } else if (!hasBass && b.kind !== 'skip'){
      gridEl.appendChild(createRestOrHoldDash(b.kind === 'hold', null, false));
    }
  }

  function buildTabBeatCell(m, mIdx, b, bIdx, bpb){
    var cell = document.createElement('div');
    var extraCls = ' tab-cell';
    var uniformArticulation = getUniformBeatArticulation(b);
    if (isArpGroupStart(bpb, bIdx)) extraCls += ' arp-group-start';
    if (b.uncertain) extraCls += ' is-uncertain';
    if (b.kind === 'skip') extraCls += ' slot-skip';
    cell.className = 'beat-cell' + extraCls;
    cell.dataset.m = mIdx;
    cell.dataset.b = bIdx;

    var beatToken = b.tok || b.customTok || b.en;
    var pitchLabel = formatBeatPitchLabel(b, {compact:false, chord:cleanChordToken(effectiveChordAtBeat(m, bIdx))});
    var articDesc = uniformArticulation === 'apoyando' ? ' [악보 지정 아포얀도]' : '';
    var tabDurationInfo = getBeatDurationInfo(m.beats, bIdx, bpb);
    cell.title = m.no + '마디 ' + (bIdx + 1) + '박' + (pitchLabel ? ': ' + pitchLabel : '') +
      (pitchLabel && tabDurationInfo.durName && tabDurationInfo.kind !== 'rest' && tabDurationInfo.kind !== 'hold' && tabDurationInfo.kind !== 'skip' ? ' · 길이: ' + tabDurationInfo.durName : '') +
      articDesc + ' (클릭: 운지 보기 및 음 듣기)' + (b.uncertain ? ' · 확인 필요(?)' : '');

    var topRow = document.createElement('div');
    topRow.className = 'tab-cell-top';
    if (b.midi || (b.isSubdivided && b.subNotes) || b.kind === 'rest' || b.kind === 'hold'){
      var solfegeWrap = document.createElement('span');
      solfegeWrap.className = 'tab-cell-solfege-wrap';
      var enEl = document.createElement('span');
      enEl.className = 'tab-cell-en';
      enEl.textContent = formatBeatPitchLabel(b, {compact:true, chord:cleanChordToken(effectiveChordAtBeat(m, bIdx))});
      if (enEl.textContent){
        solfegeWrap.appendChild(enEl);
        topRow.appendChild(solfegeWrap);
      }
    }
    cell.appendChild(topRow);

    var gridEl = document.createElement('div');
    gridEl.className = 'tab-cell-grid';
    populateTabBeatGrid(gridEl, b, beatToken);
    cell.appendChild(gridEl);

    bindStructuredBeatClick(cell, mIdx, bIdx);
    return cell;
  }

  function formatCardDisplayPitch(p, isSolfege){
    if (p.kind === 'rest' || GuitarNotation.isRestToken(p.tok)) return '쉼';
    if (p.kind === 'hold' || p.ko === '유지') return '유지';
    if (p.chordNotes && p.chordNotes.length >= 2){
      return p.chordNotes.map(function(c){ return isSolfege ? c.ko : (c.en ? c.en.replace(/\d+$/, '') : c.ko); }).join('+');
    }
    return isSolfege ? p.ko : (p.en ? p.en.replace(/\d+$/, '') : p.ko);
  }

  function buildCardBeatCell(m, mIdx, b, bIdx, bpb){
    var durInfo = getBeatDurationInfo(m.beats, bIdx, bpb);
    var cell = document.createElement('div');
    var extraCls = '';
    var uniformArticulation = getUniformBeatArticulation(b);
    if (isArpGroupStart(bpb, bIdx)) extraCls += ' arp-group-start';
    var mainKind = b.kind || (b.midi ? 'note' : 'rest');
    var pitchLabel = formatBeatPitchLabel(b, {compact:false, chord:cleanChordToken(effectiveChordAtBeat(m, bIdx))});
    if (mainKind === 'rest') extraCls += ' is-rest';
    if (mainKind === 'skip') extraCls += ' slot-skip';
    if (b.uncertain) extraCls += ' is-uncertain';
    cell.className = 'beat-cell' + extraCls;
    cell.dataset.m = mIdx;
    cell.dataset.b = bIdx;

    var articDesc = uniformArticulation === 'apoyando' ? ' [악보 지정 아포얀도]' : '';
    cell.title = m.no + '마디 ' + (bIdx + 1) + '박: ' +
      (mainKind === 'rest' ? '쉼' : (mainKind === 'hold' ? '유지' : (mainKind === 'skip' ? '빈칸' : (pitchLabel + ' · ' + durInfo.durName)))) +
      (durInfo.kind === 'group' ? ' · 분할별 길이: ' + durInfo.durName : '') +
      articDesc + ' (클릭: 음 듣기 및 지판 확인)' + (b.uncertain ? ' · 확인 필요(?)' : '');

    var rhythmHead = document.createElement('div');
    rhythmHead.className = 'b-rhythm-head';
    var idxBadge = document.createElement('span');
    idxBadge.className = 'b-idx-badge';
    idxBadge.textContent = (bIdx + 1) + '박';
    rhythmHead.appendChild(idxBadge);
    if (b.midi || (b.isSubdivided && b.subNotes)){
      var durBadge = document.createElement('span');
      durBadge.className = 'b-dur-badge';
      durBadge.innerHTML = durInfo.svg || '';
      if (!durInfo.svg) durBadge.textContent = durInfo.label || durInfo.durName;
      durBadge.title = durInfo.durName;
      rhythmHead.appendChild(durBadge);
    }
    cell.appendChild(rhythmHead);

    var isSolfege = appState.notationMode === 'solfege';
    var koEl = document.createElement('span');
    if (b.midi || (b.isSubdivided && b.subNotes)){
      koEl.className = 'b-ko-main';
      if (b.isSubdivided && b.subNotes){
        koEl.textContent = b.subNotes.map(function(sn){ return formatCardDisplayPitch(sn, isSolfege); }).join(' · ');
      } else {
        koEl.textContent = formatCardDisplayPitch(b, isSolfege);
      }
      var koLen = koEl.textContent.length;
      if (koLen >= 7) koEl.classList.add('b-ko-ultra');
      else if (koLen >= 5) koEl.classList.add('b-ko-dense');
      cell.appendChild(koEl);

      var subEl = document.createElement('span');
      subEl.className = 'b-note-sub';
      subEl.textContent = (!b.isSubdivided && (!b.chordNotes || b.chordNotes.length < 2) ? getOctaveLabel(b.midi) + ' ' : '') + pitchLabel;
      cell.appendChild(subEl);

      var rightHandLabel = getBeatRightHandLabel(b);
      if (rightHandLabel){
        var rightHandEl = document.createElement('span');
        rightHandEl.className = 'b-right-hand';
        rightHandEl.textContent = rightHandLabel;
        cell.appendChild(rightHandEl);
      }
    } else if (mainKind === 'hold'){
      koEl.className = 'b-ko-main b-hold-label';
      koEl.textContent = '유지';
      cell.appendChild(koEl);
    } else if (mainKind === 'skip'){
      koEl.className = 'b-ko-main b-skip-label';
      koEl.textContent = '빈칸';
      koEl.title = '시간이 흐르지 않는 칸';
      cell.appendChild(koEl);
    } else {
      koEl.className = 'b-ko-main b-rest-sym';
      koEl.textContent = '쉼';
      koEl.title = durInfo.durName;
      cell.appendChild(koEl);
    }

    bindStructuredBeatClick(cell, mIdx, bIdx);
    return cell;
  }

  function buildStructuredMeasureHeader(m, mIdx){
    var head = document.createElement('div');
    head.className = 'm-head';
    var num = document.createElement('span');
    num.className = 'm-num';
    num.textContent = m.no + '마디';
    head.appendChild(num);
    if (m.lyric){
      var lyr = document.createElement('span');
      lyr.className = 'm-lyric';
      lyr.textContent = m.lyric;
      lyr.title = m.lyric;
      head.appendChild(lyr);
    }
    if (scoreEditorHooks) scoreEditorHooks.appendMeasureEditButton(head, mIdx);
    return head;
  }

  function buildTabStaveSide(mIdx){
    var side = document.createElement('div');
    side.className = 'tab-stave-side';
    var sideTitle = document.createElement('div');
    sideTitle.className = 'tab-badge-title';
    sideTitle.textContent = 'TAB';
    var strNames = document.createElement('div');
    strNames.className = 'tab-str-names';
    ['1E', '2B', '3G', '4D', '5A', '6E'].forEach(function(s, idx){
      var sn = document.createElement('span');
      sn.textContent = s;
      sn.style.top = (idx * 20) + '%';
      strNames.appendChild(sn);
    });
    if (staffView.layout){
      var staffHeader = staffHeaderFor(mIdx);
      var headerBox = document.createElement('div');
      headerBox.className = 'tab-staff-head';
      headerBox.innerHTML = GuitarStaffSvg.renderHeader(staffHeader);
      side.appendChild(headerBox);
      side.style.width = Math.max(36, GuitarStaffSvg.headerWidth(staffHeader)) + 'px';
    }
    side.appendChild(sideTitle);
    side.appendChild(strNames);
    return side;
  }

  function collectMeasureChords(m, chordsSet){
    if (m.chords && m.chords.length){
      m.chords.forEach(function(c){
        if (c && c.chord && chordsSet.indexOf(c.chord) < 0) chordsSet.push(c.chord);
      });
    } else if (m.chord && chordsSet.indexOf(m.chord) < 0){
      chordsSet.push(m.chord);
    }
  }

  function buildStructuredMeasureCard(m, mIdx, isTab){
    var card = document.createElement('div');
    card.className = 'measure-card' + (isTab ? ' tab-mode' : '');
    if (isTab && staffView.layout){
      card.classList.add('staff-on');
      if (appState.scoreView === 'staff') card.classList.add('tab-off');
      card.style.setProperty('--staff-h', GuitarStaffSvg.STAFF_HEIGHT + 'px');
    }
    card.dataset.m = mIdx;
    card.classList.toggle('in-loop', (mIdx + 1) >= appState.loopStart && (mIdx + 1) <= appState.loopEnd);
    card.appendChild(buildStructuredMeasureHeader(m, mIdx));

    var bpb = curSong.beats;
    if (isTab){
      var staveWrap = document.createElement('div');
      staveWrap.className = 'tab-stave-wrap';
      var side = buildTabStaveSide(mIdx);
      staveWrap.appendChild(side);

      var body = document.createElement('div');
      body.className = 'tab-stave-body';
      if (staffView.layout){
        var staffLayer = document.createElement('div');
        staffLayer.className = 'tab-staff-layer';
        staffLayer.dataset.m = mIdx;
        body.appendChild(staffLayer);
      }

      var linesBg = document.createElement('div');
      linesBg.className = 'tab-lines-bg';
      for (var l = 0; l < 6; l++){
        var lh = document.createElement('div');
        lh.className = 'tab-line-h';
        lh.style.top = (l * 20) + '%';
        linesBg.appendChild(lh);
      }
      body.appendChild(linesBg);

      var beatsRow = document.createElement('div');
      beatsRow.className = 'beats-row tab-mode';
      beatsRow.style.setProperty('--bpb', bpb);
      m.beats.forEach(function(b, bIdx){ beatsRow.appendChild(buildTabBeatCell(m, mIdx, b, bIdx, bpb)); });
      body.appendChild(beatsRow);
      staveWrap.appendChild(body);

      var chordsBar = buildMeasureChordsBar(m, bpb, true, side.style.width);
      if (chordsBar) card.appendChild(chordsBar);
      card.appendChild(staveWrap);
    } else {
      var cardBeatsRow = document.createElement('div');
      cardBeatsRow.className = 'beats-row';
      cardBeatsRow.style.setProperty('--bpb', bpb);
      m.beats.forEach(function(b, bIdx){ cardBeatsRow.appendChild(buildCardBeatCell(m, mIdx, b, bIdx, bpb)); });

      var cardChordsBar = buildMeasureChordsBar(m, bpb, false);
      if (cardChordsBar) card.appendChild(cardChordsBar);
      card.appendChild(cardBeatsRow);
    }

    card.addEventListener('click', function(e){
      if (e.shiftKey){
        appState.loopEnd = Math.max(appState.loopStart, mIdx + 1);
        syncLoopInputs();
        updateLoopClasses();
      } else {
        curMeasureIdx = mIdx;
        curBeatIdx = 0;
        ensureMeasureInLoop(mIdx);
      }
      saveAppState();
      updateActiveCursor(curMeasureIdx, curBeatIdx, false);
    });

    return card;
  }

  function renderStructuredMeasures(){
    var grid = $('#measuresGrid');
    grid.textContent = '';
    var isTab = (appState.scoreView !== 'card');
    staffView.layout = (isTab && isStaffViewOn()) ? computeStaffLayout() : null;
    measureView.needs = curSong.measures.map(function(measure){ return measureNeedWidth(measure, curSong.beats, isTab); });
    measureView.base = measureBaseWidth(measureView.needs);
    grid.style.gridTemplateColumns = 'repeat(auto-fill,minmax(min(' + measureView.base + 'px,100%),1fr))';
    var chordsSet = [];

    curSong.measures.forEach(function(m, mIdx){
      collectMeasureChords(m, chordsSet);
      grid.appendChild(buildStructuredMeasureCard(m, mIdx, isTab));
    });

    renderChordCards(chordsSet);
    applyMeasureSpans();
    watchGridResize(grid);
    if (staffView.layout) drawStaffLayers();
  }

  // ---------- 악보 렌더링: 2) 이미지 / PDF 악보 + 마디 그리드 매퍼 (B안 주력)
  function renderImageScore(){
    ensurePdfPageSystems(curSong);
    var img = $('#scoreImg');
    img.src = curSong.imageDataUrl;
    $('#pdfPageCtrl').hidden = !(curSong.pdfPages && curSong.pdfPages.length > 1);
    if (curSong.pdfPages && curSong.pdfPages.length > 1){
      $('#pdfPageTxt').textContent = (curSong.curPageIdx + 1) + ' / ' + curSong.pdfPages.length;
    }
    renderImageSystemsOverlay();
  }

  function createOverlaySysButton(label, title, onClick, isDanger){
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    if (title) btn.title = title;
    btn.style.cssText = 'border:0;background:' + (isDanger ? '#c03f2a' : 'rgba(0,0,0,.35)') + ';color:#fff;border-radius:3px;padding:1px 6px;font-size:11px';
    btn.addEventListener('click', function(e){
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function renderImageSystemsOverlay(){
    var host = $('#systemsOverlay');
    host.textContent = '';
    if (!curSong || curSong.type !== 'image') return;

    var systems = curSong.systems || [];
    var globalBarNo = 1;
    var chordsSet = [];

    systems.forEach(function(sys, sysIdx){
      var box = document.createElement('div');
      box.className = 'sys-box' + (imgEditMode ? '' : ' playing-mode');
      box.dataset.sys = sysIdx;
      box.style.left = (sys.x * 100) + '%';
      box.style.top = (sys.y * 100) + '%';
      box.style.width = (sys.w * 100) + '%';
      box.style.height = (sys.h * 100) + '%';

      if (imgEditMode){
        var lbl = document.createElement('div');
        lbl.className = 'sys-label';

        var grip = document.createElement('span');
        grip.className = 'sys-drag-grip';
        grip.dataset.action = 'move-sys';
        grip.dataset.sys = sysIdx;
        grip.title = '드래그하여 이 줄 전체 위치를 이동합니다';
        grip.textContent = ':: 이동 · ' + (sysIdx + 1) + '번째 줄 (' + sys.bars.length + '마디)';
        lbl.appendChild(grip);

        lbl.appendChild(createOverlaySysButton('-마디', '', function(){
          if (sys.bars.length > 1){ sys.bars.pop(); syncAfterImageGridChange(); }
        }));
        lbl.appendChild(createOverlaySysButton('+마디', '', function(){
          if (sys.bars.length < 10){ sys.bars.push({ chord: '', note: '', memo: '', w: 1 }); syncAfterImageGridChange(); }
        }));
        lbl.appendChild(createOverlaySysButton('마디 감지', '이 줄 안에서 마디선을 자동으로 감지합니다', function(){
          triggerDetectBarlines(sysIdx);
        }));
        lbl.appendChild(createOverlaySysButton('균등 간격', '마디 간격을 똑같이 초기화합니다', function(){
          sys.bars.forEach(function(b){ b.w = 1; });
          syncAfterImageGridChange();
        }));
        lbl.appendChild(createOverlaySysButton('줄 복제', '이 줄의 크기와 마디 구조를 복사하여 아래에 새 줄을 추가합니다', function(){
          duplicateSystem(sysIdx);
        }));
        lbl.appendChild(createOverlaySysButton('줄 삭제', '', function(){
          curSong.systems.splice(sysIdx, 1);
          syncAfterImageGridChange();
        }, true));
        box.appendChild(lbl);

        // 좌/우/하/우하단 크기 조절 핸들
        ['w', 'e', 's', 'se'].forEach(function(dir){
          var hd = document.createElement('div');
          hd.className = 'sys-resize-handle sys-resize-' + dir;
          hd.dataset.action = 'resize-' + dir;
          hd.dataset.sys = sysIdx;
          hd.title = '드래그하여 줄 영역 크기를 조절합니다';
          box.appendChild(hd);
        });
      }

      sys.bars.forEach(function(bar, barIdx){
        if (typeof bar.w !== 'number' || bar.w <= 0) bar.w = 1;
        var gIdx = globalBarNo - 1;
        if (bar.chord && chordsSet.indexOf(bar.chord) < 0) chordsSet.push(bar.chord);

        var cell = document.createElement('div');
        cell.className = 'img-bar-cell';
        cell.style.flexGrow = String(bar.w);
        cell.dataset.m = gIdx;
        cell.dataset.sys = sysIdx;
        cell.dataset.bar = barIdx;
        if (globalBarNo >= appState.loopStart && globalBarNo <= appState.loopEnd){
          cell.classList.add('in-loop');
        }

        var top = document.createElement('div');
        top.className = 'img-bar-top';
        var noSpan = document.createElement('span');
        noSpan.className = 'img-bar-no';
        noSpan.textContent = globalBarNo;
        top.appendChild(noSpan);

        if (bar.chord){
          var chSpan = document.createElement('span');
          chSpan.className = 'img-bar-chord';
          chSpan.textContent = bar.chord;
          top.appendChild(chSpan);
        }
        cell.appendChild(top);

        if (bar.memo){
          var memoSpan = document.createElement('div');
          memoSpan.className = 'img-bar-memo';
          memoSpan.textContent = bar.memo;
          cell.appendChild(memoSpan);
        }

        // 마디 사이 경계선 좌우 이동 핸들 (마지막 마디 제외)
        if (imgEditMode && barIdx < sys.bars.length - 1){
          var divGrip = document.createElement('div');
          divGrip.className = 'bar-divider-grip';
          divGrip.dataset.action = 'move-divider';
          divGrip.dataset.sys = sysIdx;
          divGrip.dataset.bar = barIdx;
          divGrip.title = '좌우로 드래그하여 마디 경계선을 옮깁니다';
          cell.appendChild(divGrip);
        }

        cell.addEventListener('click', (function(targetGlobalIdx, sI, bI){
          return function(e){
            if (e.target.closest('.bar-divider-grip')) return;
            e.stopPropagation();
            selectedImgBar = { sysIdx: sI, barIdx: bI, globalIdx: targetGlobalIdx };
            if (e.shiftKey){
              appState.loopEnd = Math.max(appState.loopStart, targetGlobalIdx + 1);
              syncLoopInputs();
            } else {
              curMeasureIdx = targetGlobalIdx;
              curBeatIdx = 0;
            }
            updateLoopClasses();
            updateActiveCursor(curMeasureIdx, 0, true);
          };
        })(gIdx, sysIdx, barIdx));

        cell.addEventListener('dblclick', (function(sI, bI, gI){
          return function(e){
            if (e.target.closest('.bar-divider-grip')) return;
            e.stopPropagation();
            selectedImgBar = { sysIdx: sI, barIdx: bI, globalIdx: gI };
            openBarEditModal();
          };
        })(sysIdx, barIdx, gIdx));

        box.appendChild(cell);
        globalBarNo++;
      });

      host.appendChild(box);
    });

    renderChordCards(chordsSet.length ? chordsSet : ['C', 'G7', 'F', 'Am']);
  }

  function syncAfterImageGridChange(){
    var total = getMeasureCount(curSong);
    appState.loopStart = 1;
    appState.loopEnd = total;
    syncLoopInputs(total);
    persistImageSong(curSong);
    renderImageSystemsOverlay();
  }

  // 이미지 위에서 줄 이동 / 크기 조절 / 마디 경계선 드래그 / 새 줄 그리기 통합 처리
  (function initImageDragMapper(){
    var cont = $('#imgContainer');
    var previewBox = null;
    var activeOp = null;

    function relPos(e){
      var rect = cont.getBoundingClientRect();
      var cx = (e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX);
      var cy = (e.touches && e.touches[0] ? e.touches[0].clientY : e.clientY);
      return {
        x: Math.max(0, Math.min(1, (cx - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (cy - rect.top) / rect.height)),
        pxW: rect.width,
        pxH: rect.height
      };
    }

    cont.addEventListener('pointerdown', function(e){
      if (!imgEditMode || !curSong || curSong.type !== 'image') return;
      var actEl = e.target.closest('[data-action]');
      var p = relPos(e);

      if (actEl){
        e.preventDefault();
        e.stopPropagation();
        var act = actEl.dataset.action;
        var sIdx = Number(actEl.dataset.sys);
        var sys = curSong.systems[sIdx];
        if (!sys) return;

        if (act === 'move-divider'){
          var bIdx = Number(actEl.dataset.bar);
          var totalW = sys.bars.reduce(function(sum, b){ return sum + (b.w || 1); }, 0);
          activeOp = {
            type: 'divider',
            sys: sys,
            sIdx: sIdx,
            bIdx: bIdx,
            startX: p.x,
            sysW: sys.w,
            totalW: totalW,
            wLeft0: sys.bars[bIdx].w || 1,
            wRight0: sys.bars[bIdx + 1].w || 1
          };
        } else {
          activeOp = {
            type: act,
            sys: sys,
            sIdx: sIdx,
            startX: p.x,
            startY: p.y,
            x0: sys.x,
            y0: sys.y,
            w0: sys.w,
            h0: sys.h
          };
        }
        return;
      }

      if (e.target.closest('.sys-box')) return;
      dragCreate = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      previewBox = document.createElement('div');
      previewBox.className = 'sys-box';
      $('#systemsOverlay').appendChild(previewBox);
    });

    window.addEventListener('pointermove', function(e){
      if (activeOp){
        e.preventDefault();
        var p = relPos(e);
        var dx = p.x - activeOp.startX;
        var dy = p.y - activeOp.startY;
        var sys = activeOp.sys;
        var boxEl = $('#systemsOverlay .sys-box[data-sys="' + activeOp.sIdx + '"]');

        if (activeOp.type === 'move-sys'){
          sys.x = Math.max(0, Math.min(1 - sys.w, +(activeOp.x0 + dx).toFixed(4)));
          sys.y = Math.max(0.02, Math.min(1 - sys.h, +(activeOp.y0 + dy).toFixed(4)));
          if (boxEl){
            boxEl.style.left = (sys.x * 100) + '%';
            boxEl.style.top = (sys.y * 100) + '%';
          }
        } else if (activeOp.type === 'resize-e'){
          sys.w = Math.max(0.10, Math.min(1 - sys.x, +(activeOp.w0 + dx).toFixed(4)));
          if (boxEl) boxEl.style.width = (sys.w * 100) + '%';
        } else if (activeOp.type === 'resize-w'){
          var maxRight = activeOp.x0 + activeOp.w0 - 0.10;
          var newX = Math.max(0, Math.min(maxRight, +(activeOp.x0 + dx).toFixed(4)));
          sys.w = +(activeOp.w0 + (activeOp.x0 - newX)).toFixed(4);
          sys.x = newX;
          if (boxEl){
            boxEl.style.left = (sys.x * 100) + '%';
            boxEl.style.width = (sys.w * 100) + '%';
          }
        } else if (activeOp.type === 'resize-s'){
          sys.h = Math.max(0.05, Math.min(1 - sys.y, +(activeOp.h0 + dy).toFixed(4)));
          if (boxEl) boxEl.style.height = (sys.h * 100) + '%';
        } else if (activeOp.type === 'resize-se'){
          sys.w = Math.max(0.10, Math.min(1 - sys.x, +(activeOp.w0 + dx).toFixed(4)));
          sys.h = Math.max(0.05, Math.min(1 - sys.y, +(activeOp.h0 + dy).toFixed(4)));
          if (boxEl){
            boxEl.style.width = (sys.w * 100) + '%';
            boxEl.style.height = (sys.h * 100) + '%';
          }
        } else if (activeOp.type === 'divider'){
          var deltaWeight = (dx / activeOp.sysW) * activeOp.totalW;
          var pairSum = activeOp.wLeft0 + activeOp.wRight0;
          var newLeft = Math.max(0.15, Math.min(pairSum - 0.15, activeOp.wLeft0 + deltaWeight));
          var newRight = pairSum - newLeft;
          sys.bars[activeOp.bIdx].w = +newLeft.toFixed(4);
          sys.bars[activeOp.bIdx + 1].w = +newRight.toFixed(4);
          if (boxEl){
            var cells = boxEl.querySelectorAll('.img-bar-cell');
            if (cells[activeOp.bIdx]) cells[activeOp.bIdx].style.flexGrow = String(sys.bars[activeOp.bIdx].w);
            if (cells[activeOp.bIdx + 1]) cells[activeOp.bIdx + 1].style.flexGrow = String(sys.bars[activeOp.bIdx + 1].w);
          }
        }
        return;
      }

      if (!dragCreate || !previewBox) return;
      var p2 = relPos(e);
      dragCreate.x1 = p2.x;
      dragCreate.y1 = p2.y;
      var x = Math.min(dragCreate.x0, dragCreate.x1);
      var y = Math.min(dragCreate.y0, dragCreate.y1);
      var w = Math.abs(dragCreate.x1 - dragCreate.x0);
      var h = Math.abs(dragCreate.y1 - dragCreate.y0);
      previewBox.style.left = (x * 100) + '%';
      previewBox.style.top = (y * 100) + '%';
      previewBox.style.width = (w * 100) + '%';
      previewBox.style.height = (h * 100) + '%';
    });

    window.addEventListener('pointerup', function(){
      if (activeOp){
        activeOp = null;
        persistImageSong(curSong);
        renderImageSystemsOverlay();
        return;
      }
      if (!dragCreate) return;
      var x = Math.min(dragCreate.x0, dragCreate.x1);
      var y = Math.min(dragCreate.y0, dragCreate.y1);
      var w = Math.abs(dragCreate.x1 - dragCreate.x0);
      var h = Math.abs(dragCreate.y1 - dragCreate.y0);
      dragCreate = null;
      if (previewBox){ previewBox.remove(); previewBox = null; }
      if (w > 0.12 && h > 0.04){
        curSong.systems.push({
          x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4),
          bars: makeBlankBars(4)
        });
        syncAfterImageGridChange();
      }
    });
  })();

  // ---------- 활성 마디/박자 커서 이동 및 지판 동기화
  function updateLoopClasses(){
    $$('#measuresGrid .measure-card, #systemsOverlay .img-bar-cell').forEach(function(el){
      var m = Number(el.dataset.m) + 1;
      el.classList.toggle('in-loop', m >= appState.loopStart && m <= appState.loopEnd);
    });
  }

  function getFlatImageBar(globalIdx){
    if (!curSong || curSong.type !== 'image') return null;
    var idx = 0;
    for (var s = 0; s < curSong.systems.length; s++){
      var bars = curSong.systems[s].bars;
      for (var b = 0; b < bars.length; b++){
        if (idx === globalIdx) return bars[b];
        idx++;
      }
    }
    return null;
  }

  // 현재 연주 중인 마디를 스크롤 창 상단(~16%)에 배치하여 아래쪽 다음 줄들을 항상 미리 보여주고,
  // 줄의 마지막 마디 중반을 지나면 다음 줄로 살짝 미리 선행 스크롤합니다.
  function scrollScoreLookAhead(containerEl, activeEl, nextEl, beatRatio){
    if (!containerEl || !activeEl) return;
    var cRect = containerEl.getBoundingClientRect();
    if (!cRect.height) return;
    var aRect = activeEl.getBoundingClientRect();
    var activeTopInScroll = (aRect.top - cRect.top) + containerEl.scrollTop;

    // 상단 여백을 약 15%(최대 44px)만 남겨 아래쪽 85% 영역에 다음 2~3줄이 항상 보이게 유지
    // 콤팩트 모드에서는 2줄(2단) 악보가 잘리지 않고 온전히 다 들어오도록 상단 오프셋을 2px로 고정
    var isCompact = document.body.classList.contains('practice-compact');
    var topAnchor = isCompact ? 2 : Math.min(44, Math.max(10, cRect.height * 0.15));
    var targetScroll = activeTopInScroll - topAnchor;

    // 다음 마디가 아래 줄(개행)에 있고, 현재 마디의 절반 이상 진행되었을 때 미리 선행 스크롤 (콤팩트 모드에서는 마디 행 점프 시에만 정렬)
    if (nextEl && !isCompact){
      var nRect = nextEl.getBoundingClientRect();
      var rowDelta = nRect.top - aRect.top;
      if (rowDelta > aRect.height * 0.5 && beatRatio >= 0.4){
        var preProgress = Math.min(1, (beatRatio - 0.4) / 0.6);
        // 현재 마디가 상단 밖으로 잘리지 않는 선(최대 rowDelta의 42%)에서 미리 아래로 스크롤
        targetScroll += Math.min(topAnchor - 4, rowDelta * 0.42) * preProgress;
      }
    }

    targetScroll = Math.max(0, targetScroll);
    if (Math.abs(containerEl.scrollTop - targetScroll) > 4){
      containerEl.scrollTo({ top: targetScroll, behavior: 'smooth' });
    }
  }

  function highlightSubFretboard(m, bIdx, part){
    var target = part;
    if (target && target.kind === 'hold' && typeof GuitarRhythm !== 'undefined'){
      target = GuitarRhythm.resolveHold(curSong.measures, target);
    } else if (target && (target.kind === 'rest' || target.kind === 'skip')){
      target = null;
    }
    var effChord = effectiveChordAtBeat(m, bIdx);
    highlightFretboard(effChord, target, false, m ? m.autoChord : false, bIdx);
    return effChord;
  }

  // 타브 알약과 오선 음표의 현재 분할 조각 강조 및 이미 친 분할 딤드 처리를 갱신한다(카드 보기 제외).
  function applyActiveSubdivision(mIdx, bIdx, subIdx){
    curSubIdx = Math.max(0, Number(subIdx) || 0);
    $$('.active-sub').forEach(function(el){ el.classList.remove('active-sub'); });
    $$('.past-sub').forEach(function(el){ el.classList.remove('past-sub'); });
    if (!curSong || curSong.type !== 'structured' || appState.scoreView === 'card') return;

    var cell = $('#measuresGrid .beat-cell.tab-cell[data-m="' + mIdx + '"][data-b="' + bIdx + '"]');
    if (cell){
      Array.prototype.forEach.call(cell.querySelectorAll('.tab-fret-pill'), function(pill){
        if (!pill.classList.contains('note-fret') || !pill.dataset || pill.dataset.sub == null) return;
        var pillSub = Number(pill.dataset.sub);
        if (pillSub === curSubIdx) pill.classList.add('active-sub');
        else if (pillSub < curSubIdx) pill.classList.add('past-sub');
      });
    }

    var m = curSong.measures && curSong.measures[mIdx];
    var mLayout = staffView.layout && staffView.layout.measures ? staffView.layout.measures[mIdx] : null;
    var staffLayer = m && mLayout ? $('#measuresGrid .measure-card[data-m="' + mIdx + '"] .tab-staff-layer') : null;
    if (staffLayer && Array.isArray(mLayout.items)){
      var beatObj = m.beats ? m.beats[bIdx] : null;
      var numSubs = (beatObj && beatObj.isSubdivided && beatObj.subNotes && beatObj.subNotes.length > 1) ? beatObj.subNotes.length : 1;
      var beatStartU = bIdx * 12;
      var posUnits = beatStartU + Math.round(curSubIdx * (12 / numSubs));
      var markActiveStaff = function(el){
        var itemIdx = Number(el.getAttribute('data-item'));
        var item = mLayout.items[itemIdx];
        if (!item) return;
        var startU = item.cell * 12 + item.unit;
        var endU = startU + (item.lengthUnits || 12);
        if (posUnits >= startU && posUnits < endU) el.classList.add('active-sub');
        else if (startU >= beatStartU && endU <= posUnits) el.classList.add('past-sub');
      };
      Array.prototype.forEach.call(staffLayer.querySelectorAll('.st-chord'), markActiveStaff);
      Array.prototype.forEach.call(staffLayer.querySelectorAll('.st-rest'), markActiveStaff);
    }
  }

  function updateActiveCursor(mIdx, bIdx, playPreviewSound, beatFraction){
    $$('.active-bar').forEach(function(el){ el.classList.remove('active-bar'); });
    $$('.active-beat').forEach(function(el){ el.classList.remove('active-beat'); });
    $$('.active-sub').forEach(function(el){ el.classList.remove('active-sub'); });
    $$('.past-sub').forEach(function(el){ el.classList.remove('past-sub'); });
    $$('.img-playhead').forEach(function(el){ el.remove(); });

    if (!curSong) return;
    var bpb = Math.max(1, Number(appState.beats) || 4);
    var prog = beatFraction != null ? beatFraction : (bIdx / bpb);

    if (curSong.type === 'structured'){
      var m = curSong.measures[mIdx];
      if (!m) return;
      var card = $('#measuresGrid .measure-card[data-m="' + mIdx + '"]');
      var nextCard = $('#measuresGrid .measure-card[data-m="' + (mIdx + 1) + '"]');
      if (card){
        card.classList.add('active-bar');
        scrollScoreLookAhead($('#structuredScoreWrap'), card, nextCard, prog);
      }
      var cell = $('#measuresGrid .beat-cell[data-m="' + mIdx + '"][data-b="' + bIdx + '"]');
      if (cell) cell.classList.add('active-beat');
      applyActiveSubdivision(mIdx, bIdx, 0);

      var beatObj = m.beats[bIdx];
      var targetForFb = (beatObj && beatObj.isSubdivided && beatObj.subNotes)
        ? beatObj.subNotes[0]
        : beatObj;
      var effChord = highlightSubFretboard(m, bIdx, targetForFb);
      updateCompactStatusBadge(mIdx, bIdx, effChord);
      if (playPreviewSound){
        ensureAudioCtx();
        var nowT = actx.currentTime;
        if (typeof stopGuitarNotes === 'function') stopGuitarNotes(nowT);
        var songCapo = getSongCapo(curSong);
        if (beatObj && typeof scheduleBeatGuide === 'function'){
          var previewEndMeasure = Math.min(getMeasureCount(curSong) - 1, appState.loopEnd - 1);
          var previewRemainingSlots = GuitarRhythm.countPlayableSlots(curSong.measures, mIdx, bIdx, previewEndMeasure);
          scheduleBeatGuide(beatObj, {
            startTime:nowT,
            slotDuration:60 / appState.bpm,
            measures:curSong.measures,
            resumeHold:true,
            maxDurationSlots:previewRemainingSlots,
            capo:songCapo
          });
        }
      }
    } else {
      var imgCell = $('#systemsOverlay .img-bar-cell[data-m="' + mIdx + '"]');
      var nextImgCell = $('#systemsOverlay .img-bar-cell[data-m="' + (mIdx + 1) + '"]');
      if (imgCell){
        imgCell.classList.add('active-bar');
        var ph = document.createElement('div');
        ph.className = 'img-playhead';
        ph.style.left = Math.min(98, Math.max(0, prog * 100)) + '%';
        imgCell.appendChild(ph);
        scrollScoreLookAhead($('#imgStageScroll'), imgCell, nextImgCell, prog);
      }
      var barData = getFlatImageBar(mIdx);
      updateCompactStatusBadge(mIdx, bIdx, barData && barData.chord ? barData.chord : '');
      var parsedNote = barData && barData.note ? parseNoteToken(barData.note, 0) : null;
      highlightFretboard(barData && barData.chord ? barData.chord : '', parsedNote, false, false, bIdx);
      if (playPreviewSound && parsedNote && parsedNote.midi){
        var songCapo = getSongCapo(curSong);
        playGuitarNote(soundingMidi(parsedNote.midi, songCapo), 0.75, null, null, null, parsedNote.pos && parsedNote.pos.str);
      }
    }
  }

  // 재생 시작 칸이 빈칸(시간 0)이면 구간 안에서 다음 소리 나는 칸으로 옮기고, 구간 끝까지 없으면 구간 시작으로 간다.
  // 빈칸에서 그대로 시작하면 남은 칸이 모두 빈칸일 때 소리 없이 끝나거나 완주 횟수만 올라간다.
  function seekPastSkipBeats(startM, endM){
    if (!curSong || curSong.type !== 'structured') return;
    var next = nextSoundingBeat(curMeasureIdx, curBeatIdx, endM);
    curMeasureIdx = next ? next.m : startM;
    curBeatIdx = next ? next.b : 0;
  }

  // (mIdx, bIdx)부터 endM 마디 끝까지에서 처음 소리 나는(빈칸이 아닌) 칸. 없으면 null. 이미지 악보는 그 자리 그대로다.
  function nextSoundingBeat(mIdx, bIdx, endM){
    if (!curSong || curSong.type !== 'structured') return { m: mIdx, b: bIdx };
    for (var m = mIdx; m <= endM; m++){
      var measure = curSong.measures[m];
      if (!measure) break;
      for (var b = m === mIdx ? bIdx : 0; b < measure.beats.length; b++){
        if (!GuitarRhythm.isSkipBeat(measure.beats[b])) return { m: m, b: b };
      }
    }
    return null;
  }

  // ---------- 메트로놈 재생 루프 (카운트인 + 마디 진행 + 구간 반복 + 템포 점진적 올리기)
  var COUNT_IN_MIN_SECONDS = 2; // 처음 시작할 때 카운트인이 넘겨야 하는 길이(초). 이 길이를 넘기는 가장 적은 마디 수만큼 센다

  // 처음 시작할 때의 카운트인 마디 수: 시작 템포의 한 마디 길이로 COUNT_IN_MIN_SECONDS 를 넘기는 가장 적은 마디 수(적어도 1).
  function countInBarsAtStart(bpb, bpm){
    var barSeconds = bpb * 60 / bpm;
    return Math.max(1, Math.ceil(COUNT_IN_MIN_SECONDS / barSeconds - 1e-9));
  }

  // 마디 mIdx 에서 bIdx 앞이 모두 빈칸이면 그 칸 수(못갖춘마디의 비어 있는 앞 박), 아니면 0.
  function leadingSkipBeats(mIdx, bIdx){
    var measure = curSong && curSong.type === 'structured' ? curSong.measures[mIdx] : null;
    if (!measure) return 0;
    for (var b = 0; b < bIdx; b++){ if (!GuitarRhythm.isSkipBeat(measure.beats[b])) return 0; }
    return bIdx;
  }

  // 마디 mIdx 끝에 이어진 빈칸 수(짧은 마디의 비어 있는 뒤 박).
  function trailingSkipBeats(mIdx){
    var measure = curSong && curSong.type === 'structured' ? curSong.measures[mIdx] : null;
    if (!measure) return 0;
    var count = 0;
    for (var b = measure.beats.length - 1; b >= 0 && GuitarRhythm.isSkipBeat(measure.beats[b]); b--) count++;
    return count;
  }

  // 카운트인으로 칠 박들의 마디 안 위치(0 = 강박). 끝 마디의 비어 있는 뒤 박, 카운트인 마디들, 시작 마디의 비어 있는 앞 박 순서다.
  // 앞뒤 빈칸만큼 박을 더 쳐서 끝 마디가 제 길이를 갖고 못갖춘마디의 첫 음이 마디 안 제자리 박에 온다.
  function countInBeatPositions(bpb, bars, trailingPad, leadingPad){
    var positions = [];
    for (var p = bpb - trailingPad; p < bpb; p++) positions.push(p);
    for (var bar = 0; bar < bars; bar++) for (var q = 0; q < bpb; q++) positions.push(q);
    for (var r = 0; r < leadingPad; r++) positions.push(r);
    return positions;
  }

  function startPractice(){
    if (isPlaying) return;
    if (curSong && curSong.type === 'structured'){
      var validation = validateScore(serializeScoreMeasures(curSong.measures, '\n'), curSong.beats || appState.beats);
      if (validation.errors.length){
        var firstError = validation.errors[0];
        $('#phaseTxt').textContent = '재생할 수 없는 악보 · ' + (firstError.measure ? firstError.measure + '마디 ' : '') + (firstError.beat ? firstError.beat + '박: ' : '') + firstError.message;
        return;
      }
    }
    ensureAudioCtx();
    if (typeof stopGuitarNotes === 'function') stopGuitarNotes(actx.currentTime);
    warmKsCache(curSong);

    var bpb = appState.beats;
    var spb = 60 / appState.bpm;
    var startM = Math.max(0, appState.loopStart - 1);
    var endM = Math.min(getMeasureCount(curSong) - 1, appState.loopEnd - 1);

    if (curMeasureIdx < startM || curMeasureIdx > endM){
      curMeasureIdx = startM;
      curBeatIdx = 0;
    } else {
      curBeatIdx = Math.max(0, Math.min(bpb - 1, curBeatIdx || 0));
    }
    seekPastSkipBeats(startM, endM);

    var countIn = appState.clickMode !== 'off';
    var countInPositions = countIn ? countInBeatPositions(bpb, countInBarsAtStart(bpb, appState.bpm), 0, leadingSkipBeats(curMeasureIdx, curBeatIdx)) : [];
    playSession = {
      startTime: actx.currentTime + 0.15,
      measureStartTime: actx.currentTime + 0.15 + countInPositions.length * spb,
      nextBeatTime: actx.currentTime + 0.15,
      spb: spb,
      bpb: bpb,
      inCountIn: countIn,
      countInBeat: 0,
      countInPositions: countInPositions,
      countInTarget: { m: curMeasureIdx, b: curBeatIdx },
      mIdx: curMeasureIdx,
      bIdx: curBeatIdx,
      loopCompleted: 0,
      wasBelowTarget: appState.bpm < getSongTargetBpm(curSong),
      reachedTarget: false,
      resumeNextHold: true
    };

    isPlaying = true;
    syncCompactPlayButtons();
    $('#loopCountBadge').textContent = '1바퀴';
    syncTempoRampUI();
  }

  function syncCompactPlayButtons(){
    var active = isPlaying;
    if ($('#playBtn')){
      $('#playBtn').textContent = isPlaying ? '연습 정지' : '연습 시작';
      $('#playBtn').classList.toggle('running', active);
    }
    if ($('#compactPlayBtn')){
      $('#compactPlayBtn').textContent = isPlaying ? '⏹ 정지' : '▶ 시작';
      $('#compactPlayBtn').title = isPlaying ? '연습 정지 (단축키: Space)' : '연습 시작 (단축키: Space)';
      $('#compactPlayBtn').classList.toggle('danger', active);
      $('#compactPlayBtn').classList.toggle('primary', !active);
      $('#compactPlayBtn').classList.toggle('running', active);
    }
  }

  function setCompactPractice(active){
    appState.isCompactPractice = !!active;
    document.body.classList.toggle('practice-compact', appState.isCompactPractice);
    if ($('#toggleCompactBtn')){
      $('#toggleCompactBtn').textContent = appState.isCompactPractice ? '일반 뷰' : '콤팩트 뷰';
      $('#toggleCompactBtn').title = appState.isCompactPractice ? '모든 악보 정보 및 설정 보기 (단축키: P / Esc)' : '악보 2줄과 실시간 지판만 보는 콤팩트 집중 모드 (단축키: P / Esc)';
      $('#toggleCompactBtn').classList.toggle('active', appState.isCompactPractice);
    }
    syncCompactPlayButtons();
    syncScoreModeUI();
    if (appState.isCompactPractice && curSong){
      if (curSong.type === 'structured'){
        var card = $('#measuresGrid .measure-card[data-m="' + curMeasureIdx + '"]');
        var nextCard = $('#measuresGrid .measure-card[data-m="' + (curMeasureIdx + 1) + '"]');
        if (card) scrollScoreLookAhead($('#structuredScoreWrap'), card, nextCard, 0);
      } else {
        var imgCell = $('#systemsOverlay .img-bar-cell[data-m="' + curMeasureIdx + '"]');
        var nextImgCell = $('#systemsOverlay .img-bar-cell[data-m="' + (curMeasureIdx + 1) + '"]');
        if (imgCell) scrollScoreLookAhead($('#imgStageScroll'), imgCell, nextImgCell, 0);
      }
    }
  }

  function stopPractice(){
    if (typeof stopGuitarNotes === 'function') stopGuitarNotes();
    if (!isPlaying){
      syncCompactPlayButtons();
      playSession = null;
      return;
    }
    isPlaying = false;
    playSession = null;
    syncCompactPlayButtons();
    showCountInRemaining(0);
    var stopChord = '';
    if (curSong){
      if (curSong.type === 'structured' && curSong.measures && curSong.measures[curMeasureIdx]){
        var stopM = curSong.measures[curMeasureIdx];
        var stopBeat = stopM.beats && stopM.beats[curBeatIdx];
        applyActiveSubdivision(curMeasureIdx, curBeatIdx, 0);
        stopChord = highlightSubFretboard(stopM, curBeatIdx, (stopBeat && stopBeat.isSubdivided && stopBeat.subNotes) ? stopBeat.subNotes[0] : stopBeat);
      } else if (curSong.type === 'image'){
        var stopBar = getFlatImageBar(curMeasureIdx);
        stopChord = stopBar && stopBar.chord ? stopBar.chord : '';
      }
    }
    updateCompactStatusBadge(curMeasureIdx, curBeatIdx, stopChord);
    if ($('#loopCountBadge')) $('#loopCountBadge').textContent = '0바퀴';
    syncTempoRampUI();
    $('#phaseTxt').textContent = '정지됨 · 마디를 클릭하여 계속 연습';
    setLeds(-1);
    saveAppState();
  }

  function updateCompactStatusBadge(mIdx, bIdx, chord){
    if ($('#compactStatusBadge')){
      $('#compactStatusBadge').textContent = appState.bpm + ' BPM · ' + (mIdx + 1) + '마디 ' + (bIdx + 1) + '박' + (chord ? ' [' + chord + ']' : '');
    }
  }

  function resetToFirstMeasure(){
    var wasPlaying = isPlaying;
    if (wasPlaying) stopPractice();
    curMeasureIdx = 0;
    curBeatIdx = 0;
    if (appState.loopStart > 1){
      appState.loopStart = 1;
      appState.loopEnd = getMeasureCount(curSong);
      syncLoopInputs();
      updateLoopClasses();
    }
    saveAppState();
    updateActiveCursor(0, 0, !wasPlaying);
    if ($('#structuredScoreWrap')){
      $('#structuredScoreWrap').scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }
    if ($('#imgStageScroll')){
      $('#imgStageScroll').scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }
    if (wasPlaying){
      startPractice();
    }
  }

  function getAudioHardwareLatencySec(){
    if (!actx) return 0;
    return (actx.outputLatency || 0.025) + (actx.baseLatency || 0.010) + ((appState.audioOffsetMs || 0) / 1000);
  }

  // 카운트인 동안 첫 음까지 남은 박 수(마지막 카운트인 박이 1)를 상태 줄, 콤팩트 상태 배지, 첫 음이 있는 마디 카드의 배지에 보인다.
  // remaining 이 0 이하면 카드 배지를 지운다(상태 줄은 재생 화면 동기화가 덮어쓴다).
  var countInBadge = null, countInBadgeNumber = null;
  function showCountInRemaining(remaining, target, bpmVal){
    if (!(remaining > 0)){
      if (countInBadge) countInBadge.remove();
      return;
    }
    var displayBpm = bpmVal || appState.bpm;
    $('#phaseTxt').textContent = '카운트인 · 첫 음까지 ' + remaining + '박 (' + displayBpm + ' BPM)';
    if ($('#compactStatusBadge')) $('#compactStatusBadge').textContent = displayBpm + ' BPM · 첫 음까지 ' + remaining;
    var card = target && curSong && curSong.type === 'structured' ? $('#measuresGrid .measure-card[data-m="' + target.m + '"]') : null;
    if (!card){
      if (countInBadge) countInBadge.remove();
      return;
    }
    if (!countInBadge){
      countInBadge = document.createElement('span');
      countInBadge.className = 'count-in-badge';
      countInBadge.title = '첫 음까지 남은 박';
      var label = document.createElement('span');
      label.textContent = '첫 음까지';
      countInBadgeNumber = document.createElement('b');
      countInBadge.appendChild(label);
      countInBadge.appendChild(countInBadgeNumber);
    }
    if (countInBadge.parentNode !== card) card.appendChild(countInBadge);
    countInBadgeNumber.textContent = String(remaining);
  }

  // 카운트인 박 하나의 화면 동기화(오디오 출력 지연 보정): 첫 박에서 커서를 첫 음 칸으로 옮기고, LED는 박 위치를, 배지는 남은 박 수를 보인다.
  function scheduleCountInBeatUi(session, beatTime, position, remaining, target, moveCursor, bpmVal, loopNum){
    var delay = Math.max(0, (beatTime + getAudioHardwareLatencySec() - actx.currentTime) * 1000);
    setTimeout(function(){
      if (playSession !== session) return;
      if (moveCursor){
        curMeasureIdx = target.m;
        curBeatIdx = target.b;
        updateActiveCursor(target.m, target.b, false, 0);
      }
      setLeds(position);
      if ($('#loopCountBadge') && loopNum) $('#loopCountBadge').textContent = loopNum + '바퀴';
      showCountInRemaining(remaining, target, bpmVal);
    }, delay);
  }

  function schedulerTick(){
    if (!isPlaying || !playSession || !actx) return;
    var s = playSession;
    var now = actx.currentTime;

    while (!s.endScheduled && s.nextBeatTime < now + 0.08){
      var t = s.nextBeatTime;
      if (s.inCountIn){
        var countInPos = s.countInPositions[s.countInBeat];
        if (appState.clickMode !== 'off'){
          scheduleMetronomeClick(t, countInPos === 0, s.bpb === 9 && countInPos % 3 !== 0);
        }
        scheduleCountInBeatUi(s, t, countInPos, s.countInPositions.length - s.countInBeat, s.countInTarget, s.countInBeat === 0, appState.bpm, s.loopCompleted + 1);
        s.countInBeat++;
        s.nextBeatTime += s.spb;
        if (s.countInBeat >= s.countInPositions.length){
          s.inCountIn = false;
          s.measureStartTime = s.nextBeatTime;
        }
      } else {
        // 빈칸 칸은 클릭·가이드음·화면 동기화 없이, 시간도 더하지 않고 다음 칸으로 넘어간다.
        var curBeatForSkip = curSong.type === 'structured' && curSong.measures[s.mIdx] ? curSong.measures[s.mIdx].beats[s.bIdx] : null;
        var skipBeat = GuitarRhythm.isSkipBeat(curBeatForSkip);
        if (!skipBeat){
          var isFirstBeat = s.bIdx === 0;
          var isTripletSub = (s.bpb === 9 && s.bIdx % 3 !== 0);
          if (appState.clickMode === 'all'){
            scheduleMetronomeClick(t, isFirstBeat, isTripletSub);
          }
          var m = curSong.type === 'structured' ? curSong.measures[s.mIdx] : null;

          // 구조화 악보의 명시 리듬과 음표 길이를 공통 가이드 스케줄러로 처리
          if (appState.guideSound){
            var songCapo = getSongCapo(curSong);
            if (curSong.type === 'structured'){
              if (m && m.beats[s.bIdx]){
                var bObj = m.beats[s.bIdx];
                var loopEndMeasure = Math.min(getMeasureCount(curSong) - 1, appState.loopEnd - 1);
                var remainingSlots = GuitarRhythm.countPlayableSlots(curSong.measures, s.mIdx, s.bIdx, loopEndMeasure);
                scheduleBeatGuide(bObj, {
                  startTime:t,
                  slotDuration:s.spb,
                  measures:curSong.measures,
                  resumeHold:s.resumeNextHold || (s.mIdx === Math.max(0, appState.loopStart - 1) && m.beats.slice(0, s.bIdx).every(GuitarRhythm.isSkipBeat)),
                  maxDurationSlots:remainingSlots,
                  capo:songCapo
                });
                s.resumeNextHold = false;
              }
            } else if (isFirstBeat){
              var bar = getFlatImageBar(s.mIdx);
              if (bar && bar.note){
                var pn = parseNoteToken(bar.note, 0);
                if (pn && pn.midi) playGuitarNote(soundingMidi(pn.midi, songCapo), s.spb * 1.2, t, 1.0, null, pn.pos && pn.pos.str);
              }
            }
          }

          // UI 동기화 예약 (WebAudio 하드웨어 버퍼 출력 지연 baseLatency + outputLatency + 블루투스 오프셋 보정)
          (function(mI, bI, loopCnt, beatTime, spbVal, bpmVal, curBObj, curM){
            var hwLat = getAudioHardwareLatencySec();
            var delay = Math.max(0, (beatTime + hwLat - actx.currentTime) * 1000);
            setTimeout(function(){
              if (playSession !== s) return;
              showCountInRemaining(0);
              curMeasureIdx = mI;
              curBeatIdx = bI;
              setLeds(bI);
              $('#phaseTxt').textContent = (mI + 1) + '마디 · ' + (bI + 1) + '/' + appState.beats + '박 진행 중 (' + bpmVal + ' BPM)';
              updateActiveCursor(mI, bI, false, bI / appState.beats);
              $('#loopCountBadge').textContent = (loopCnt + 1) + '바퀴';
            }, delay);

            if (curBObj && curBObj.isSubdivided && curBObj.subNotes && curBObj.subNotes.length > 1){
              var numSubs = curBObj.subNotes.length;
              var subStepMs = (spbVal / numSubs) * 1000;
              curBObj.subNotes.forEach(function(sn, sIdx){
                if (sIdx > 0){
                  var subDelay = Math.max(0, delay + (sIdx * subStepMs));
                  setTimeout(function(){
                    if (playSession !== s) return;
                    if (curMeasureIdx === mI && curBeatIdx === bI){
                      applyActiveSubdivision(mI, bI, sIdx);
                      highlightSubFretboard(curM, bI, sn);
                    }
                  }, subDelay);
                }
              });
            }
          })(s.mIdx, s.bIdx, s.loopCompleted, t, s.spb, appState.bpm, m && m.beats ? m.beats[s.bIdx] : null, m);
        }

        // 다음 박자/마디 이동
        s.bIdx++;
        if (!skipBeat) s.nextBeatTime += s.spb;
        if (s.bIdx >= s.bpb){
          s.bIdx = 0;
          s.mIdx++;
          s.measureStartTime = s.nextBeatTime;

          var endM = Math.min(getMeasureCount(curSong) - 1, appState.loopEnd - 1);
          var startM = Math.max(0, appState.loopStart - 1);

          if (s.mIdx > endM){
            s.loopCompleted++;
            if (appState.loopEnable){
              s.mIdx = startM;
              // TempoRamp: 매 1바퀴 완주마다 현재 BPM이 목표보다 낮으면 올림 폭만큼 상승해 다음 바퀴(준비 박 포함)에 적용
              var rampStep = TEMPO_RAMP_STEPS.indexOf(appState.tempoRampStep) >= 0 ? appState.tempoRampStep : 0;
              var targetBpm = getSongTargetBpm(curSong);
              if (rampStep > 0 && appState.bpm < targetBpm){
                var nextBpm = clampBpm(Math.min(targetBpm, appState.bpm + rampStep), targetBpm);
                appState.bpm = nextBpm;
                s.spb = 60 / nextBpm;
                if (nextBpm >= targetBpm) s.reachedTarget = true;
                syncConsoleUI();
              }
              // 클릭 모드가 off 가 아니면 카운트인 한 마디를 센 뒤 구간 시작부터 다시 친다. 끝 마디의 뒤쪽 빈칸과
              // 시작 마디의 앞쪽 빈칸만큼 박을 더 친다. 카운트인 첫 박에서 커서를 구간의 첫 소리 나는 칸으로 옮긴다.
              if (appState.clickMode !== 'off'){
                var restartAt = nextSoundingBeat(startM, 0, endM) || { m: startM, b: 0 };
                s.inCountIn = true;
                s.countInBeat = 0;
                s.countInPositions = countInBeatPositions(s.bpb, 1, trailingSkipBeats(endM), leadingSkipBeats(restartAt.m, restartAt.b));
                s.countInTarget = restartAt;
              }
            } else {
              s.endScheduled = true;
              var endDelay = Math.max(0, (s.nextBeatTime + getAudioHardwareLatencySec() - actx.currentTime) * 1000);
              setTimeout(function(){
                if (playSession === s) stopPractice();
              }, endDelay);
              return;
            }
          }
        }
      }
    }

    // 이미지 악보일 때 부드러운 Playhead 이동 (하드웨어 레이턴시 + 블루투스 오프셋 보정)
    if (curSong && curSong.type === 'image' && !s.inCountIn){
      var audioNow = now - getAudioHardwareLatencySec();
      var frac = ((audioNow - (s.nextBeatTime - s.spb)) / s.spb + ((s.bIdx + s.bpb - 1) % s.bpb)) / s.bpb;
      var ph = $('#systemsOverlay .img-playhead');
      if (ph && isFinite(frac)){
        ph.style.left = Math.min(98, Math.max(0, frac * 100)) + '%';
      }
    }
  }

  setInterval(schedulerTick, 25);

  // ---------- 콘솔 UI 바인딩
  function buildLeds(){
    var box = $('#leds');
    box.textContent = '';
    for (var i = 0; i < appState.beats; i++){
      var sp = document.createElement('span');
      sp.className = 'led';
      box.appendChild(sp);
    }
  }
  function setLeds(activeIdx){
    var ch = $('#leds').children;
    for (var i = 0; i < ch.length; i++){
      var on = i === activeIdx;
      ch[i].classList.toggle('on', on);
      ch[i].classList.toggle('accent', on && i === 0);
    }
  }

  function getTempoRampStatusInfo(){
    var step = TEMPO_RAMP_STEPS.indexOf(appState.tempoRampStep) >= 0 ? appState.tempoRampStep : 0;
    var target = getSongTargetBpm(curSong);
    if (step <= 0) return { text: '올림 꺼짐', state: 'off' };
    if (isPlaying){
      if (appState.bpm < target) return { text: '바퀴마다 +' + step + ' → 목표 ' + target + ' BPM', state: 'ramping' };
      if (playSession && playSession.reachedTarget) return { text: '목표 ' + target + ' BPM 도달', state: 'reached' };
      return { text: '목표가 시작 BPM 이하', state: 'warn' };
    }
    if (target <= appState.bpm) return { text: '목표가 시작 BPM 이하', state: 'warn' };
    return { text: '바퀴마다 +' + step + ' → 목표 ' + target + ' BPM', state: 'ramping' };
  }

  var TARGET_BPM_BUTTON_IDS = ['targetBpmDown5', 'targetBpmDown1', 'targetBpmResetBtn', 'targetBpmUp1', 'targetBpmUp5'];
  function syncTempoRampUI(){
    var step = TEMPO_RAMP_STEPS.indexOf(appState.tempoRampStep) >= 0 ? appState.tempoRampStep : 0;
    TEMPO_RAMP_STEPS.forEach(function(s){
      var btn = $('#tempoRampStep' + s);
      if (!btn) return;
      var active = (step === s);
      btn.setAttribute('data-active', String(active));
      btn.setAttribute('aria-pressed', String(active));
    });
    var defBpm = getSongDefaultBpm(curSong);
    var targetBpm = getSongTargetBpm(curSong);
    if ($('#targetBpmNum')) $('#targetBpmNum').textContent = String(targetBpm);
    if ($('#targetBpmResetBtn')){
      var isDiff = targetBpm !== defBpm;
      $('#targetBpmResetBtn').classList.toggle('active', isDiff);
      $('#targetBpmResetBtn').title = '곡 원래 BPM(' + defBpm + ')으로 복원합니다' + (isDiff ? ' (현재 목표: ' + targetBpm + ')' : '');
    }
    TARGET_BPM_BUTTON_IDS.forEach(function(id){
      var el = $('#' + id);
      if (el) el.disabled = isPlaying;
    });
    if ($('#tempoRampStatus')){
      var info = getTempoRampStatusInfo();
      $('#tempoRampStatus').textContent = info.text;
      $('#tempoRampStatus').classList.toggle('is-warn', info.state === 'warn');
      $('#tempoRampStatus').classList.toggle('is-reached', info.state === 'reached');
    }
  }

  function syncConsoleUI(){
    $('#bpmNum').textContent = appState.bpm;
    $('#bpmRange').value = appState.bpm;
    $('#tempoName').textContent = tempoName(appState.bpm);
    if ($('#bpmUnitLabel') && typeof GuitarRhythm !== 'undefined'){
      $('#bpmUnitLabel').textContent = GuitarRhythm.getGridInfo(appState.beats).bpmUnitLabel;
    }
    $('#beatsSelect').value = String(appState.beats);
    var isStructured = !!(curSong && curSong.type === 'structured');
    $('#beatsSelect').disabled = isStructured;
    $('#beatsSelect').title = isStructured
      ? '곡 악보에 고정된 박자 (악보 편집 화면에서 변경 가능)'
      : '메트로놈 박자 선택';
    $('#volRange').value = Math.round(appState.vol * 100);
    $('#guitarVolRange').value = Math.round(appState.guitarVol * 100);
    $('#clickModeSelect').value = appState.clickMode;
    $('#loopEnable').checked = appState.loopEnable;
    syncTempoRampUI();
    $('#guideSoundBtn').setAttribute('aria-pressed', String(appState.guideSound));
    $('#guideSoundBtn').setAttribute('data-active', String(appState.guideSound));
    $('#guideSoundBtn').textContent = appState.guideSound ? '가이드음' : '가이드음 끔';
    var engineSelect = $('#engineSelect');
    if (engineSelect){
      engineSelect.value = appState.synthEngine;
      var sampledInst = typeof sampledInstrumentForEngine === 'function' ? sampledInstrumentForEngine(appState.synthEngine) : null;
      var sampleStatus = sampledInst && typeof GuitarSampler !== 'undefined' ? GuitarSampler.getStatus(sampledInst) : '';
      if (sampleStatus){
        engineSelect.setAttribute('data-sample-status', sampleStatus);
      } else {
        engineSelect.removeAttribute('data-sample-status');
      }
      var sampledInfo = SAMPLED_ENGINES[appState.synthEngine];
      if (sampledInfo){
        if (sampleStatus === 'loading'){
          engineSelect.title = sampledInfo.label + ' 음원을 불러오는 중입니다';
        } else if (sampleStatus === 'error'){
          engineSelect.title = sampledInfo.label + '을 불러오지 못해 ' + sampledInfo.fallbackLabel + '으로 재생합니다';
        } else if (sampleStatus === 'ready'){
          engineSelect.title = sampledInfo.label + ' 음원을 사용 중입니다';
        } else {
          engineSelect.title = sampledInfo.label + ' 음원 (처음 재생 시 불러옵니다)';
        }
      } else if (appState.synthEngine === 'classic'){
        engineSelect.title = '피아노 합성 음원(가이드 톤)을 사용 중입니다';
      } else {
        engineSelect.title = '기타 합성 음원(Karplus-Strong 물리 모델)을 사용 중입니다';
      }
    }
    if ($('#toggleFxBtn')){
      var isFx = !!appState.acousticFx;
      $('#toggleFxBtn').setAttribute('data-active', String(isFx));
      $('#toggleFxBtn').textContent = isFx ? '콘서트홀' : '드라이';
      $('#toggleFxBtn').title = isFx
        ? '콘서트홀 풍성 음향 켜짐 (클릭 또는 F로 또렷한 드라이 톤 전환)'
        : '또렷한 드라이 톤 켜짐 (클릭 또는 F로 풍성한 콘서트홀 전환)';
    }
    updateAudioOffsetBadge();
    var defBpm = curSong ? (Number(curSong.bpm) || 64) : 64;
    if ($('#defaultBpmTxt')) $('#defaultBpmTxt').textContent = defBpm;
    if ($('#bpmResetBtn')){
      var isDiff = (appState.bpm !== defBpm);
      $('#bpmResetBtn').classList.toggle('active', isDiff);
      $('#bpmResetBtn').textContent = '기본 BPM (' + defBpm + ')';
      $('#bpmResetBtn').title = '이 악보의 기본 권장 BPM(' + defBpm + ')으로 초기화합니다' + (isDiff ? ' (현재: ' + appState.bpm + ')' : '');
    }
    if ($('#leds').children.length !== appState.beats) buildLeds();
  }

  function setBpm(v){
    appState.bpm = clampBpm(v, 64);
    if (playSession){
      playSession.spb = 60 / appState.bpm;
      var targetBpm = getSongTargetBpm(curSong);
      if (appState.bpm < targetBpm){
        playSession.wasBelowTarget = true;
        playSession.reachedTarget = false;
      } else if (playSession.wasBelowTarget){
        playSession.reachedTarget = true;
      }
    }
    syncConsoleUI();
    saveAppState();
  }

  $('#bpmRange').addEventListener('input', function(e){ setBpm(e.target.value); });
  $('#bpmDown').addEventListener('click', function(){ setBpm(appState.bpm - 2); });
  $('#bpmUp').addEventListener('click', function(){ setBpm(appState.bpm + 2); });
  if ($('#bpmResetBtn')){
    $('#bpmResetBtn').addEventListener('click', function(){
      if (!curSong) return;
      var defBpm = Number(curSong.bpm) || 64;
      setBpm(defBpm);
    });
  }

  var tapTempoTimes = [];
  var tapTempoResetTimer = null;
  function recordTapTempo(nowMs){
    var t = typeof nowMs === 'number' ? nowMs : Date.now();
    if (tapTempoTimes.length && (t - tapTempoTimes[tapTempoTimes.length - 1] > 2500 || t < tapTempoTimes[tapTempoTimes.length - 1])){
      tapTempoTimes = [];
    }
    tapTempoTimes.push(t);
    if (tapTempoTimes.length > 5) tapTempoTimes.shift();
    if (tapTempoTimes.length >= 2){
      var avgMs = (tapTempoTimes[tapTempoTimes.length - 1] - tapTempoTimes[0]) / (tapTempoTimes.length - 1);
      if (avgMs > 0) setBpm(Math.round(60000 / avgMs));
    }
    if ($('#tapTempoBtn')){
      $('#tapTempoBtn').setAttribute('data-active', 'true');
      if (tapTempoResetTimer) clearTimeout(tapTempoResetTimer);
      tapTempoResetTimer = setTimeout(function(){
        if ($('#tapTempoBtn')) $('#tapTempoBtn').setAttribute('data-active', 'false');
      }, 220);
    }
  }
  if ($('#tapTempoBtn')){
    $('#tapTempoBtn').addEventListener('click', function(){ recordTapTempo(Date.now()); });
  }

  $('#beatsSelect').addEventListener('change', function(e){
    if (curSong && curSong.type === 'structured') return;
    appState.beats = Number(e.target.value);
    if (curSong) curSong.beats = appState.beats;
    syncConsoleUI();
    saveAppState();
  });

  $('#volRange').addEventListener('input', function(e){
    appState.vol = Number(e.target.value) / 100;
    saveAppState();
  });

  $('#guitarVolRange').addEventListener('input', function(e){
    appState.guitarVol = Number(e.target.value) / 100;
    updateGuitarVolume();
    saveAppState();
  });

  $('#clickModeSelect').addEventListener('change', function(e){
    appState.clickMode = CLICK_MODES.indexOf(e.target.value) >= 0 ? e.target.value : 'all';
    saveAppState();
  });

  $('#loopStart').addEventListener('change', function(e){
    var maxM = getMeasureCount(curSong);
    appState.loopStart = Math.max(1, Math.min(maxM, Number(e.target.value) || 1));
    if (appState.loopEnd < appState.loopStart) appState.loopEnd = appState.loopStart;
    syncLoopInputs(maxM);
    updateLoopClasses();
    saveAppState();
  });

  $('#loopEnd').addEventListener('change', function(e){
    var maxM = getMeasureCount(curSong);
    appState.loopEnd = Math.max(appState.loopStart, Math.min(maxM, Number(e.target.value) || maxM));
    syncLoopInputs(maxM);
    updateLoopClasses();
    saveAppState();
  });

  $('#loopAllBtn').addEventListener('click', function(){
    var maxM = getMeasureCount(curSong);
    appState.loopStart = 1;
    appState.loopEnd = maxM;
    syncLoopInputs(maxM);
    updateLoopClasses();
    saveAppState();
  });

  $('#resetLoopBtn').addEventListener('click', function(){
    $('#loopAllBtn').click();
    $('#resumeBanner').hidden = true;
  });

  $('#loopEnable').addEventListener('change', function(e){
    appState.loopEnable = e.target.checked;
    saveAppState();
  });

  TEMPO_RAMP_STEPS.forEach(function(step){
    var btn = $('#tempoRampStep' + step);
    if (btn) btn.addEventListener('click', function(){ setTempoRampStep(step); });
  });
  [
    ['targetBpmDown5', -5],
    ['targetBpmDown1', -1],
    ['targetBpmUp1', 1],
    ['targetBpmUp5', 5]
  ].forEach(function(pair){
    var btn = $('#' + pair[0]);
    if (btn) btn.addEventListener('click', function(){
      if (isPlaying || !curSong) return;
      setSongTargetBpm(curSong, getSongTargetBpm(curSong) + pair[1]);
    });
  });
  if ($('#targetBpmResetBtn')){
    $('#targetBpmResetBtn').addEventListener('click', function(){
      if (isPlaying || !curSong) return;
      setSongTargetBpm(curSong, getSongDefaultBpm(curSong));
    });
  }

  $('#guideSoundBtn').addEventListener('click', function(){
    appState.guideSound = !appState.guideSound;
    if (!appState.guideSound && typeof stopGuitarNotes === 'function') stopGuitarNotes();
    else if (appState.guideSound && isPlaying && playSession) playSession.resumeNextHold = true;
    syncConsoleUI();
    saveAppState();
  });

  function playEnginePreview(){
    ensureAudioCtx();
    var now = actx.currentTime + 0.02;
    playGuitarNote(45, 1.4, now, 1.12, null, 5);
    playGuitarNote(64, 1.0, now + 0.014, 1.0, 'apoyando', 1);
  }

  if ($('#engineSelect')){
    $('#engineSelect').addEventListener('change', function(e){
      var nextEngine = typeof SYNTH_ENGINES !== 'undefined' && SYNTH_ENGINES.indexOf(e.target.value) >= 0 ? e.target.value : 'ks';
      appState.synthEngine = nextEngine;
      updateAudioFxRouting();
      syncConsoleUI();
      saveAppState();
      if (typeof e.target.blur === 'function') e.target.blur();
      var sampledInst = typeof sampledInstrumentForEngine === 'function' ? sampledInstrumentForEngine(nextEngine) : null;
      if (sampledInst && typeof GuitarSampler !== 'undefined'){
        var needsLoad = !GuitarSampler.isReady(sampledInst);
        if (!isPlaying && appState.guideSound){
          ensureAudioCtx();
          if (!needsLoad){
            playEnginePreview();
            return;
          }
          var sampledInfo = SAMPLED_ENGINES[nextEngine];
          $('#phaseTxt').textContent = sampledInfo.label + '을 불러오는 중입니다…';
          GuitarSampler.preload(sampledInst, actx).then(function(ok){
            syncConsoleUI();
            if (appState.synthEngine !== nextEngine) return;
            if (!isPlaying && appState.guideSound){
              $('#phaseTxt').textContent = ok
                ? sampledInfo.label + ' 준비 완료'
                : sampledInfo.label + '을 불러오지 못해 ' + sampledInfo.fallbackLabel + '으로 재생합니다.';
              playEnginePreview();
            }
          });
        }
        return;
      }
      // 음원 차이를 바로 비교할 수 있도록 정지 상태에서는 짧은 저음+멜로디 프리뷰 재생
      if (!isPlaying && appState.guideSound){
        playEnginePreview();
      }
    });
  }

  if (typeof GuitarSampler !== 'undefined' && typeof GuitarSampler.onStatusChange === 'function'){
    GuitarSampler.onStatusChange(function(){
      syncConsoleUI();
    });
  }

  if ($('#toggleFxBtn')){
    $('#toggleFxBtn').addEventListener('click', function(){
      appState.acousticFx = !appState.acousticFx;
      updateAudioFxRouting();
      syncConsoleUI();
      saveAppState();
      // 청음 피드백을 위해 살짝 단음 프리뷰 재생 (연습 정지 상태일 때 사용자가 음색 차이를 바로 체감)
      if (!isPlaying && appState.guideSound){
        ensureAudioCtx();
        playGuitarNote(64, 0.45, actx.currentTime + 0.02, 0.9, null);
      }
    });
  }

  $('#playBtn').addEventListener('click', function(){
    if (isPlaying) stopPractice();
    else startPractice();
  });

  if ($('#compactPlayBtn')){
    $('#compactPlayBtn').addEventListener('click', function(){
      if (isPlaying) stopPractice();
      else startPractice();
    });
  }

  if ($('#rewindToFirstBtn')){
    $('#rewindToFirstBtn').addEventListener('click', function(){
      resetToFirstMeasure();
    });
  }

  if ($('#toggleCompactBtn')){
    $('#toggleCompactBtn').addEventListener('click', function(){
      setCompactPractice(!appState.isCompactPractice);
    });
  }

  function stepMeasure(delta){
    if (isPlaying || !curSong) return;
    var total = getMeasureCount(curSong);
    if (total <= 0) return;
    var nextIdx = Math.max(0, Math.min(total - 1, curMeasureIdx + delta));
    curMeasureIdx = nextIdx;
    curBeatIdx = 0;
    ensureMeasureInLoop(nextIdx);
    saveAppState();
    updateActiveCursor(curMeasureIdx, 0, !!appState.guideSound);
  }

  // 메인 화면 키보드 단축키 (Space: 연습 시작/정지, ←/→: 마디 이동, [/]: BPM 조절, R: 구간 반복, G: 소리 토글, F: 특수효과 토글, T: 보기 순환, P: 집중연습뷰, Home: 처음으로, Esc: 팝업/집중뷰 닫기)
  window.addEventListener('keydown', function(e){
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    var openModal = [$('#helpModal'), $('#audioOffsetModal'), $('#sheetSyncModal'), $('#backupModal'), $('#toneModal'), $('#barEditModal')].find(function(m){ return m && !m.hidden; });
    if (openModal){
      if (e.key === 'Escape'){
        e.preventDefault();
        openModal.hidden = true;
      }
      return;
    }

    if (e.code === 'Space'){
      e.preventDefault();
      $('#playBtn').click();
    } else if (e.key === 'Home'){
      e.preventDefault();
      if ($('#rewindToFirstBtn')) $('#rewindToFirstBtn').click();
    } else if (e.key === 'ArrowLeft'){
      if (!isPlaying){
        e.preventDefault();
        stepMeasure(-1);
      }
    } else if (e.key === 'ArrowRight'){
      if (!isPlaying){
        e.preventDefault();
        stepMeasure(1);
      }
    } else if (e.key === '[' || e.key === '-'){
      e.preventDefault();
      setBpm(appState.bpm - 2);
    } else if (e.key === ']' || e.key === '=' || e.key === '+'){
      e.preventDefault();
      setBpm(appState.bpm + 2);
    } else if (e.key === 'r' || e.key === 'R' || e.key === 'ㄱ'){
      e.preventDefault();
      appState.loopEnable = !appState.loopEnable;
      if ($('#loopEnable')) $('#loopEnable').checked = appState.loopEnable;
      saveAppState();
    } else if (e.key === 'g' || e.key === 'G' || e.key === 'ㅎ'){
      e.preventDefault();
      $('#guideSoundBtn').click();
    } else if (e.key === 'f' || e.key === 'F' || e.key === 'ㄹ'){
      e.preventDefault();
      if ($('#toggleFxBtn')) $('#toggleFxBtn').click();
    } else if (e.key === 't' || e.key === 'T' || e.key === 'ㅅ'){
      e.preventDefault();
      if (curSong && curSong.type === 'structured'){
        var viewIndex = SCORE_VIEWS.indexOf(appState.scoreView);
        setScoreView(SCORE_VIEWS[(viewIndex + 1) % SCORE_VIEWS.length]);
      }
    } else if (e.key === 'p' || e.key === 'P' || e.key === 'ㅔ'){
      e.preventDefault();
      setCompactPractice(!appState.isCompactPractice);
    } else if (e.key === '?' || e.key === '/'){
      e.preventDefault();
      if ($('#helpModalOpenBtn')) $('#helpModalOpenBtn').click();
    } else if (e.key === 'Escape'){
      if (appState.isCompactPractice){
        e.preventDefault();
        setCompactPractice(false);
      }
    }
  });

  // ---------- 유튜브 레퍼런스 연동
  var ytPlayer = null;

  function extractYoutubeId(url){
    if (!url) return null;
    var m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{11})/);
    return m ? m[1] : (url.length === 11 ? url : null);
  }

  function renderYoutubePanel(){
    var qBox = $('#ytQuickLinks');
    qBox.textContent = '';
    var cleanTitle = curSong
      ? curSong.title.replace(/\[[^\]]*\]/g, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()
      : '클래식 기타 동요';
    if (!cleanTitle && curSong && curSong.title) {
      cleanTitle = curSong.title.trim();
    }
    var queries = [
      { label: cleanTitle + ' 클래식 기타', q: cleanTitle + ' 클래식 기타' },
      { label: cleanTitle + ' 기타 타브 운지법', q: cleanTitle + ' 기타 타브 강좌' },
      { label: cleanTitle + ' 느린 연주', q: cleanTitle + ' guitar tutorial slow' }
    ];
    queries.forEach(function(item){
      var a = document.createElement('a');
      a.className = 'btn sm';
      a.href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(item.q);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = '검색: ' + item.label;
      qBox.appendChild(a);
    });

    $('#ytUrlInput').value = (curSong && curSong.ytUrl) || '';
    var vid = extractYoutubeId(curSong && curSong.ytUrl);
    if (vid){
      loadYoutubeVideo(vid);
      $('#ytClearBtn').hidden = false;
    } else {
      $('#ytPlaceholder').hidden = false;
      $('#ytIframeHost').hidden = true;
      $('#ytClearBtn').hidden = true;
    }
  }

  function ensureYtApi(){
    if (window.YT && window.YT.Player) return Promise.resolve();
    return new Promise(function(resolve){
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function(){
        if (prev) prev();
        resolve();
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')){
        var tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
    });
  }

  function loadYoutubeVideo(videoId){
    $('#ytPlaceholder').hidden = true;
    var host = $('#ytIframeHost');
    host.hidden = false;
    ensureYtApi().then(function(){
      if (ytPlayer && ytPlayer.loadVideoById){
        ytPlayer.loadVideoById(videoId);
      } else {
        host.innerHTML = '<div id="ytPlayerInner"></div>';
        ytPlayer = new window.YT.Player('ytPlayerInner', {
          width: '100%',
          height: '100%',
          videoId: videoId,
          playerVars: { rel: 0, playsinline: 1 }
        });
      }
    });
  }

  $('#ytLoadBtn').addEventListener('click', function(){
    var url = $('#ytUrlInput').value.trim();
    var vid = extractYoutubeId(url);
    if (!vid){
      alert('올바른 유튜브 영상 주소(URL)를 입력해 주세요.');
      return;
    }
    if (curSong){
      curSong.ytUrl = url;
      saveAppState();
      renderYoutubePanel();
    }
  });

  $('#ytClearBtn').addEventListener('click', function(){
    if (!curSong) return;
    curSong.ytUrl = '';
    $('#ytUrlInput').value = '';
    saveAppState();
    renderYoutubePanel();
  });

  $$('.yt-rate').forEach(function(btn){
    btn.addEventListener('click', function(){
      var r = Number(btn.dataset.rate);
      $$('.yt-rate').forEach(function(b){ b.classList.toggle('active', b === btn); });
      if (ytPlayer && ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(r);
    });
  });

  // ---------- 교본 이미지 / PDF 업로드 처리 (B안 핵심)
  $('#uploadImgBtn').addEventListener('click', function(){
    $('#fileInput').click();
  });

  $('#fileInput').addEventListener('change', async function(e){
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    e.target.value = '';

    var baseName = file.name.replace(/\.[^.]+$/, '');
    var inputTitle = prompt('새로 올릴 악보의 이름을 입력해 주세요:\n(취소하거나 비워두면 파일명이 사용됩니다)', baseName);
    var title = (inputTitle && inputTitle.trim()) ? inputTitle.trim() : baseName;

    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)){
      await handlePdfUpload(file, title);
    } else {
      var dataUrl = await readFileAsDataUrl(file);
      await createImageSong(title, dataUrl, null);
    }
  });

  function readFileAsDataUrl(file){
    return new Promise(function(resolve){
      var fr = new FileReader();
      fr.onload = function(){ resolve(fr.result); };
      fr.readAsDataURL(file);
    });
  }

  async function loadPdfJs(){
    if (window.pdfjsLib) return window.pdfjsLib;
    return new Promise(function(resolve, reject){
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.onload = function(){
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      s.onerror = function(){ reject(new Error('PDF 라이브러리를 불러오지 못했습니다.')); };
      document.head.appendChild(s);
    });
  }

  async function handlePdfUpload(file, title){
    try {
      var pdfjs = await loadPdfJs();
      var buf = await file.arrayBuffer();
      var pdf = await pdfjs.getDocument({ data: buf }).promise;
      var pages = [];
      var maxPages = Math.min(pdf.numPages, 6);
      for (var p = 1; p <= maxPages; p++){
        var page = await pdf.getPage(p);
        var vp = page.getViewport({ scale: 1.6 });
        var cv = document.createElement('canvas');
        cv.width = vp.width;
        cv.height = vp.height;
        await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        pages.push(cv.toDataURL('image/jpeg', 0.86));
      }
      await createImageSong(title, pages[0], pages);
    } catch (err){
      alert('PDF 변환 중 오류가 발생했습니다. 악보 이미지 파일(JPG/PNG)로 다시 시도해 주세요.');
    }
  }

  async function createImageSong(title, firstDataUrl, pdfPages){
    var defaultSystems = pdfPages ? [
      { x: 0.08, y: 0.14, w: 0.84, h: 0.18, bars: makeBlankBars(4) },
      { x: 0.08, y: 0.42, w: 0.84, h: 0.18, bars: makeBlankBars(4) }
    ] : [
      { x: 0.12, y: 0.15, w: 0.55, h: 0.72, bars: makeBlankBars(4) }
    ];
    var pageSystems = pdfPages && pdfPages.length > 1
      ? pdfPages.map(function(_, idx){ return idx === 0 ? defaultSystems : cloneSystemsLayout(defaultSystems); })
      : null;
    var song = {
      id: 'song-' + Date.now(),
      title: title,
      badge: pdfPages ? 'PDF 교본 악보 (' + pdfPages.length + '쪽)' : '교본 사진 악보',
      type: 'image',
      builtin: false,
      bpm: 64,
      beats: 4,
      imageDataUrl: firstDataUrl,
      pdfPages: pdfPages || null,
      curPageIdx: 0,
      systems: defaultSystems,
      pageSystems: pageSystems,
      ytUrl: ''
    };
    if (!await persistImageSong(song)) return;
    imageSongs.push(song);
    clearStorageError();
    rebuildSongSelect(song.id);
  }

  $('#toggleEditGridBtn').addEventListener('click', function(){
    imgEditMode = !imgEditMode;
    $('#toggleEditGridBtn').classList.toggle('active', imgEditMode);
    $('#toggleEditGridBtn').textContent = '마디 편집';
    $('#imgContainer').classList.toggle('editing', imgEditMode);
    renderImageSystemsOverlay();
  });

  function buildSystemCopy(systems, refIdx, minGapFactor, inclusive){
    var orig = systems[refIdx];
    var stepY = orig.h + Math.max(0.02, orig.h * 0.15);
    if (systems.length > 1){
      if (refIdx < systems.length - 1){
        var gap = systems[refIdx + 1].y - orig.y;
        if (gap > orig.h * 0.5) stepY = gap;
      } else if (refIdx > 0){
        var gapPrev = orig.y - systems[refIdx - 1].y;
        var minGap = orig.h * (minGapFactor != null ? minGapFactor : 0.6);
        if (inclusive ? gapPrev >= minGap : gapPrev > minGap) stepY = gapPrev;
      }
    }
    var newY = Math.max(0.02, Math.min(0.98 - orig.h, +(orig.y + stepY).toFixed(4)));
    return {
      x: orig.x,
      y: newY,
      w: orig.w,
      h: orig.h,
      bars: cloneSystemBars(orig.bars)
    };
  }

  function duplicateSystem(sysIdx){
    if (!curSong || curSong.type !== 'image' || !curSong.systems[sysIdx]) return;
    curSong.systems.splice(sysIdx + 1, 0, buildSystemCopy(curSong.systems, sysIdx, 0.5, false));
    syncAfterImageGridChange();
  }

  $('#addSystemRowBtn').addEventListener('click', function(){
    if (!curSong || curSong.type !== 'image') return;
    var systems = curSong.systems;
    if (systems.length > 0){
      systems.push(buildSystemCopy(systems, systems.length - 1, 0.6, true));
    } else {
      systems.push({
        x: 0.08,
        y: 0.12,
        w: 0.84,
        h: 0.18,
        bars: makeBlankBars(4)
      });
    }
    syncAfterImageGridChange();
  });

  async function switchPdfPage(nextIdx){
    if (!curSong || curSong.type !== 'image' || !Array.isArray(curSong.pdfPages)) return;
    if (nextIdx < 0 || nextIdx >= curSong.pdfPages.length || nextIdx === curSong.curPageIdx) return;
    if (isPlaying) stopPractice();
    var targetSong = curSong;
    ensurePdfPageSystems(targetSong);
    var nextPageSystems = targetSong.pageSystems.map(function(sysList, idx){
      return idx === targetSong.curPageIdx ? targetSong.systems : sysList;
    });
    if (!Array.isArray(nextPageSystems[nextIdx])){
      nextPageSystems[nextIdx] = cloneSystemsLayout(targetSong.systems);
    }
    var nextSystems = JSON.parse(JSON.stringify(nextPageSystems[nextIdx]));
    nextPageSystems[nextIdx] = nextSystems;
    var candidate = Object.assign({}, targetSong, {
      curPageIdx: nextIdx,
      imageDataUrl: targetSong.pdfPages[nextIdx],
      systems: nextSystems,
      pageSystems: nextPageSystems
    });
    if (!await applyImageSongUpdate(targetSong, candidate)) return;
    if (curSong !== targetSong) return;
    selectedImgBar = null;
    curMeasureIdx = 0;
    curBeatIdx = 0;
    var total = getMeasureCount(targetSong);
    appState.loopStart = 1;
    appState.loopEnd = total;
    syncLoopInputs(total);
    renderImageScore();
    updateLoopClasses();
    updateActiveCursor(0, 0, false);
  }

  $('#pdfPrevBtn').addEventListener('click', async function(){
    if (!curSong || !curSong.pdfPages) return;
    await switchPdfPage((curSong.curPageIdx || 0) - 1);
  });

  $('#pdfNextBtn').addEventListener('click', async function(){
    if (!curSong || !curSong.pdfPages) return;
    await switchPdfPage((curSong.curPageIdx || 0) + 1);
  });

  // 마디 코드/메모 수정 모달
  function openBarEditModal(){
    if (!curSong || curSong.type !== 'image') return;
    if (!selectedImgBar){
      selectedImgBar = { sysIdx: 0, barIdx: 0, globalIdx: 0 };
    }
    var sys = curSong.systems[selectedImgBar.sysIdx];
    var bar = sys && sys.bars[selectedImgBar.barIdx];
    if (!bar) return;
    $('#barEditTitle').textContent = (selectedImgBar.globalIdx + 1) + '마디 코드 · 운지 메모 설정';
    $('#beChord').value = bar.chord || '';
    $('#beNote').value = bar.note || '';
    $('#beMemo').value = bar.memo || '';
    $('#barEditModal').hidden = false;
  }

  $('#editBarMetaBtn').addEventListener('click', openBarEditModal);
  $('#closeBarEditBtn').addEventListener('click', function(){ $('#barEditModal').hidden = true; });
  $('#saveBarEditBtn').addEventListener('click', async function(){
    if (!curSong || !selectedImgBar) return;
    var targetSong = curSong;
    var targetBar = Object.assign({}, selectedImgBar);
    var candidate = JSON.parse(JSON.stringify(targetSong));
    var bar = candidate.systems[targetBar.sysIdx].bars[targetBar.barIdx];
    bar.chord = $('#beChord').value.trim();
    bar.note = $('#beNote').value.trim();
    bar.memo = $('#beMemo').value.trim();
    if (!await applyImageSongUpdate(targetSong, candidate)) return;
    clearStorageError();
    if (curSong !== targetSong || !selectedImgBar || selectedImgBar.sysIdx !== targetBar.sysIdx || selectedImgBar.barIdx !== targetBar.barIdx || selectedImgBar.globalIdx !== targetBar.globalIdx) return;
    $('#barEditModal').hidden = true;
    renderImageSystemsOverlay();
    updateActiveCursor(targetBar.globalIdx, 0, true);
  });

  // ---------- 이미지에서 마디 경계 감지 (단일 줄)
  async function triggerDetectBarlines(sysIdx){
    if (!curSong || curSong.type !== 'image' || !curSong.systems || !curSong.systems.length) return;
    var targetSong = curSong;
    var targetSysIdx = typeof sysIdx === 'number' ? sysIdx : (selectedImgBar ? selectedImgBar.sysIdx : 0);
    if (targetSysIdx < 0 || targetSysIdx >= targetSong.systems.length) targetSysIdx = 0;
    var targetSys = targetSong.systems[targetSysIdx];
    var targetImage = targetSong.imageDataUrl;
    var targetSysSnapshot = JSON.stringify(targetSys);
    try {
      var boundaries = await scanImageBarlines(targetImage, targetSys);
      if (curSong !== targetSong || targetSong.imageDataUrl !== targetImage || targetSong.systems[targetSysIdx] !== targetSys || JSON.stringify(targetSys) !== targetSysSnapshot) return;
      if (boundaries.length >= 2 && boundaries[boundaries.length - 1] - boundaries[0] > 0.12){
        var newBarCount = boundaries.length - 1;
        var oldBars = targetSys.bars || [];
        var hasManualData = oldBars.some(function(bar){ return !!(bar && (bar.chord || bar.note || bar.memo)); });
        if (newBarCount !== oldBars.length && hasManualData){
          alert('기존 음표·코드가 있어 마디 영역을 자동 교체하지 않았습니다. 수동으로 영역을 조정해 주세요.');
          return;
        }
        var newBars = [];
        for (var i = 0; i < newBarCount; i++){
          var prior = newBarCount === oldBars.length ? oldBars[i] : null;
          var segmentWidth = boundaries[i + 1] - boundaries[i];
          newBars.push(Object.assign({}, prior || {}, {
            chord: prior && prior.chord || '',
            note: prior && prior.note || '',
            memo: prior && prior.memo || '',
            w: +Math.max(0.2, segmentWidth * 10).toFixed(3)
          }));
        }
        targetSys.x = +boundaries[0].toFixed(4);
        targetSys.w = +(boundaries[boundaries.length - 1] - boundaries[0]).toFixed(4);
        targetSys.bars = newBars;
        syncAfterImageGridChange();
        alert('마디 영역만 추정되었습니다. (음표 및 코드는 별도 인식되지 않습니다)');
        return;
      }
      alert('마디선을 감지하지 못했습니다. 줄 영역 위치를 조절한 뒤 다시 시도하세요.');
    } catch (error){
      alert('마디 영역을 분석하지 못했습니다. 이미지와 줄 영역 위치를 확인하세요.');
    }
  }

  $('#autoDetectBarsBtn').addEventListener('click', function(){
    var idx = selectedImgBar ? selectedImgBar.sysIdx : 0;
    triggerDetectBarlines(idx);
  });

  // ---------- 악보 전체 오선 줄 및 마디선 자동 감지
  $('#autoDetectAllBtn').addEventListener('click', async function(){
    if (!curSong || curSong.type !== 'image' || !curSong.imageDataUrl) return;
    var targetSong = curSong;
    var targetImage = targetSong.imageDataUrl;
    var oldSystems = targetSong.systems || [];
    var hasManualData = oldSystems.some(function(sys){
      return (sys.bars || []).some(function(b){ return !!(b && (b.chord || b.note || b.memo)); });
    });
    if (hasManualData && !confirm('기존에 입력된 코드나 메모가 있습니다. 전체 자동 감지 결과로 교체하시겠습니까?')){
      return;
    }
    try {
      var scanFn = (typeof GuitarImageAnalysis !== 'undefined' && GuitarImageAnalysis.scanScoreSystems) || window.scanScoreSystems;
      if (!scanFn){
        alert('이미지 분석 모듈을 불러올 수 없습니다.');
        return;
      }
      var detected = await scanFn(targetImage);
      if (curSong !== targetSong || targetSong.imageDataUrl !== targetImage) return;
      if (detected && detected.length > 0){
        targetSong.systems = detected;
        syncAfterImageGridChange();
        alert(detected.length + '개의 악보 줄을 자동으로 감지했습니다.');
      } else {
        alert('오선 줄을 감지하지 못했습니다. 수동으로 줄을 추가해 주세요.');
      }
    } catch (err){
      alert('악보 이미지를 분석하지 못했습니다. 이미지와 해상도를 확인하세요.');
    }
  });
  // ---------- 이미지/PDF 악보 삭제
  $('#deleteSongBtn').addEventListener('click', async function(){
    if (!curSong || curSong.type !== 'image') return;
    var targetId = curSong.id;
    var targetTitle = curSong.title;


    if (!confirm('"' + targetTitle + '" 악보를 이 기기(IndexedDB)에서 영구 삭제하시겠습니까?')) return;
    if (!await removePersistedImageSong(targetId)) return;
    clearStorageError();
    imageSongs = imageSongs.filter(function(s){ return s.id !== targetId; });
    rebuildSongSelect(sheetSongs.length ? sheetSongs[0].id : (BUILTIN_SONGS[0] ? BUILTIN_SONGS[0].id : (allSongs[0] ? allSongs[0].id : null)));
  });

  // ---------- 이미지/PDF 악보 이름 변경
  async function renameCurrentSong(){
    var targetSong = curSong;
    if (!targetSong || targetSong.type !== 'image') return;
    var oldTitle = targetSong.title || '';
    var newTitle = prompt('악보 이름을 변경해 주세요:', oldTitle);
    if (newTitle == null) return;
    newTitle = newTitle.trim();
    if (!newTitle){
      alert('곡 이름을 1글자 이상 입력해 주세요.');
      return;
    }
    if (newTitle === oldTitle) return;

    var renamedSong = Object.assign({}, targetSong, { title: newTitle });
    if (!await applyImageSongUpdate(targetSong, renamedSong)) return;
    clearStorageError();
    if (curSong !== targetSong) return;
    rebuildSongSelect(targetSong.id);
  }

  if ($('#renameSongBtn')) $('#renameSongBtn').addEventListener('click', renameCurrentSong);
  if ($('#renameScoreTitleBtn')) $('#renameScoreTitleBtn').addEventListener('click', renameCurrentSong);
  $('#scoreTitle').addEventListener('click', function(){
    if (curSong && curSong.type === 'image') renameCurrentSong();
  });

  // ---------- 음색 설정 모달 (울림통 공명 세기 · 공명현 세기)
  function syncToneUI(){
    var b = Math.round(appState.bodyAmount * 100), s = Math.round(appState.sympAmount * 100);
    var isKs = appState.synthEngine === 'ks';
    $('#bodyAmountRange').value = b;
    $('#bodyAmountVal').textContent = b + '%';
    $('#sympAmountRange').value = s;
    $('#sympAmountVal').textContent = s ? s + '%' : '꺼짐';
    if ($('#toneEngineNote')) $('#toneEngineNote').hidden = isKs;
    $('#toneFxNote').hidden = !isKs || !!appState.acousticFx;
  }
  $('#toneOpenBtn').addEventListener('click', function(){
    syncToneUI();
    $('#toneModal').hidden = false;
  });
  $('#closeToneBtn').addEventListener('click', function(){
    $('#toneModal').hidden = true;
  });
  // 드라이 모드에서는 슬라이더를 움직여도 들리지 않으므로 창 안에서 바로 콘서트홀로 전환
  $('#toneFxOnBtn').addEventListener('click', function(){
    appState.acousticFx = true;
    updateAudioFxRouting();
    syncConsoleUI();
    saveAppState();
    syncToneUI();
  });
  // 드래그 중에는 소리만 바로 반영하고, 손을 뗐을 때 저장
  $('#bodyAmountRange').addEventListener('input', function(e){
    appState.bodyAmount = Number(e.target.value) / 100;
    updateAudioFxRouting();
    syncToneUI();
  });
  $('#sympAmountRange').addEventListener('input', function(e){
    appState.sympAmount = Number(e.target.value) / 100;
    syncToneUI();
  });
  $('#bodyAmountRange').addEventListener('change', saveAppState);
  $('#sympAmountRange').addEventListener('change', saveAppState);
  // 미리 듣기: 개방현이 비어 있도록 짚은 음만 이어서 쳐서 울림통과 공명현 효과가 잘 들리게 한다.
  // (4번줄 2프렛 E3 → 3번줄 2프렛 A3 → 2번줄 3프렛 D4 → 2번줄 5프렛 E4)
  $('#tonePreviewBtn').addEventListener('click', function(){
    ensureAudioCtx();
    var now = actx.currentTime + 0.05;
    [[52, 4], [57, 3], [62, 2], [64, 2]].forEach(function(n, i){
      playGuitarNote(n[0], 1.3, now + i * 0.65, 1.0, null, n[1]);
    });
  });

  // ---------- 계이름 / 음이름 표기법 전환 (CDE <-> 도레미)
  function syncNotationModeUI(){
    var isSolfege = appState.notationMode === 'solfege';
    var btn = $('#toggleNotationBtn');
    if (btn){
      btn.textContent = isSolfege ? 'CDE 표기' : '도레미 표기';
      btn.setAttribute('aria-pressed', String(isSolfege));
      btn.classList.toggle('active', isSolfege);
      btn.title = isSolfege
        ? '음이름 표기법을 CDE로 전환합니다 (현재: 도레미)'
        : '계이름 표기법을 도레미로 전환합니다 (현재: CDE)';
    }
    if (typeof updateFretboardCellTitles === 'function') updateFretboardCellTitles();
  }

  function setNotationMode(mode){
    appState.notationMode = (mode === 'solfege') ? 'solfege' : 'cde';
    saveAppState();
    syncNotationModeUI();
    if (curSong && curSong.type === 'structured') renderStructuredMeasures();
    updateActiveCursor(curMeasureIdx, curBeatIdx, false);
  }

  if ($('#toggleNotationBtn')){
    $('#toggleNotationBtn').addEventListener('click', function(){
      setNotationMode(appState.notationMode === 'solfege' ? 'cde' : 'solfege');
    });
  }

  // ---------- 수동 오디오 출력 지연 설정
  var AUDIO_OFFSET_PRESETS = [['#btPresetWired', 0], ['#btPresetNormal', 180], ['#btPresetHeavy', 240]];
  function updateAudioOffsetBadge(){
    var v = appState.audioOffsetMs || 0;
    var text = (v > 0 ? '+' : '') + v + 'ms';
    if ($('#audioOffsetBadge')) $('#audioOffsetBadge').textContent = text;
  }
  function updateAudioOffsetUI(){
    var v = appState.audioOffsetMs || 0;
    if ($('#audioOffsetRange')) $('#audioOffsetRange').value = v;
    if ($('#audioOffsetVal')) $('#audioOffsetVal').textContent = (v > 0 ? '+' : '') + v + ' ms';
    AUDIO_OFFSET_PRESETS.forEach(function(preset){
      var btn = $(preset[0]);
      if (btn) btn.classList.toggle('primary', v === preset[1]);
    });
    updateAudioOffsetBadge();
  }
  $('#audioOffsetOpenBtn').addEventListener('click', function(){
    updateAudioOffsetUI();
    $('#audioOffsetModal').hidden = false;
  });
  $('#closeAudioOffsetBtn').addEventListener('click', function(){
    $('#audioOffsetModal').hidden = true;
  });
  if ($('#audioOffsetRange')){
    $('#audioOffsetRange').addEventListener('input', function(e){
      appState.audioOffsetMs = Number(e.target.value) || 0;
      saveAppState();
      updateAudioOffsetUI();
    });
  }
  AUDIO_OFFSET_PRESETS.forEach(function(preset){
    var btn = $(preset[0]);
    if (btn) btn.addEventListener('click', function(){
      appState.audioOffsetMs = preset[1];
      saveAppState();
      updateAudioOffsetUI();
    });
  });

  // ---------- 백업 및 복원
  $('#backupBtn').addEventListener('click', function(){ $('#backupModal').hidden = false; });
  $('#closeBackupBtn').addEventListener('click', function(){ $('#backupModal').hidden = true; });

  // ---------- 단축키 및 사용 안내 도움말 모달
  if ($('#helpModalOpenBtn')){
    $('#helpModalOpenBtn').addEventListener('click', function(){
      if ($('#helpModal')) $('#helpModal').hidden = false;
    });
  }
  if ($('#closeHelpBtn')){
    $('#closeHelpBtn').addEventListener('click', function(){
      if ($('#helpModal')) $('#helpModal').hidden = true;
    });
  }
  if ($('#helpModal')){
    $('#helpModal').addEventListener('click', function(e){
      if (e.target === this) this.hidden = true;
    });
  }

  async function buildBackupPayload(){
    var songs = await dbGetImageSongs();
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      appState: safeAppStateForPersistence(),
      customSongs: songs
    };
  }

  async function restoreBackupData(data){
    if (!data || typeof data !== 'object' || (data.customSongs != null && !Array.isArray(data.customSongs))){
      throw new Error('백업 파일 형식이 올바르지 않습니다.');
    }
    if (Array.isArray(data.customSongs)){
      for (var i = 0; i < data.customSongs.length; i++){
        if (data.customSongs[i] && data.customSongs[i].type === 'image') await dbSaveImageSong(data.customSongs[i]);
      }
    }
    if (data.appState) ls.set('gs.state', stripRemovedAudioSettings(data.appState));
    clearStorageError();
    location.reload();
  }

  if ($('#exportJsonBtn')){
    $('#exportJsonBtn').addEventListener('click', async function(){
      try {
        var payload = await buildBackupPayload();
        var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'guitar-studio-backup-' + new Date().toISOString().slice(0, 10) + '.json';
        a.click();
        URL.revokeObjectURL(a.href);
      } catch (error){
        reportStorageError(error);
      }
    });
  }

  if ($('#importJsonBtn')){
    $('#importJsonBtn').addEventListener('click', function(){ $('#importFileInput').click(); });
  }
  if ($('#importFileInput')){
    $('#importFileInput').addEventListener('change', function(e){
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = async function(){
        var data;
        try {
          data = JSON.parse(fr.result);
        } catch (err){
          alert('백업 파일 형식이 올바르지 않습니다.');
          return;
        }
        try {
          await restoreBackupData(data);
        } catch (err){
          if (err && err.message === '백업 파일 형식이 올바르지 않습니다.') alert(err.message);
          else reportStorageError(err);
        }
      };
      fr.readAsText(f);
    });
  }

  var initDriveUi = typeof initGoogleDriveSyncUI === 'function'
    ? initGoogleDriveSyncUI
    : (typeof GuitarDriveSync !== 'undefined' && typeof GuitarDriveSync.initGoogleDriveSyncUI === 'function' ? GuitarDriveSync.initGoogleDriveSyncUI : null);
  if (initDriveUi){
    initDriveUi({
      getBackupPayload: buildBackupPayload,
      restoreBackupPayload: restoreBackupData
    });
  }

  // ---------- 초기화 및 곡 목록 구성
  function currentDraftOnlySongs(){
    var sourceIds = new Set(BUILTIN_SONGS.concat(sheetSongs).concat(imageSongs).map(function(song){ return song.id; }));
    return allSongs.filter(function(song){ return song && song.type === 'structured' && !sourceIds.has(song.id); });
  }

  function appendBuiltinSongGroups(selectEl){
    var levels = [];
    BUILTIN_SONGS.forEach(function(source){
      if (source.level != null && levels.indexOf(source.level) < 0) levels.push(source.level);
    });
    levels.sort(function(a, b){ return a - b; });
    var groups = levels.map(function(level){
      return { label: 'Lv.' + level + (BUILTIN_LEVEL_NAMES[level] ? ' ' + BUILTIN_LEVEL_NAMES[level] : ''),
        sources: BUILTIN_SONGS.filter(function(source){ return source.level === level; }) };
    });
    var unleveled = BUILTIN_SONGS.filter(function(source){ return source.level == null; });
    if (unleveled.length) groups.push({ label: '내장 악보', sources: unleveled });
    groups.forEach(function(group){
      var optgroup = document.createElement('optgroup');
      optgroup.label = group.label;
      group.sources.forEach(function(source){
        var s = allSongs.find(function(song){ return song.id === source.id; }) || source;
        var opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.title;
        optgroup.appendChild(opt);
      });
      selectEl.appendChild(optgroup);
    });
  }

  function appendSongOptgroup(selectEl, label, items, resolveSong, prefix){
    if (!items.length) return;
    var group = document.createElement('optgroup');
    group.label = label;
    items.forEach(function(item){
      var s = resolveSong ? resolveSong(item) : item;
      var opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = (prefix || '') + s.title;
      group.appendChild(opt);
    });
    selectEl.appendChild(group);
  }

  function populateSongSelect(selectEl, labels){
    if (!selectEl) return;
    selectEl.textContent = '';
    appendBuiltinSongGroups(selectEl);
    var findLiveSong = function(source){ return allSongs.find(function(song){ return song.id === source.id; }) || source; };
    appendSongOptgroup(selectEl, labels.sheet, sheetSongs, findLiveSong, '☁️ ');
    appendSongOptgroup(selectEl, labels.image, imageSongs);
    appendSongOptgroup(selectEl, '임시 악보', currentDraftOnlySongs());
  }

  function syncCompactSongSelectOptions(){
    var cSel = $('#compactSongSelect');
    if (!cSel) return;
    populateSongSelect(cSel, { sheet: '구글 시트 연동', image: '내 이미지·PDF 악보' });
    if (curSong) cSel.value = curSong.id;
  }

  function applySelectedSong(target){
    curSong = target;
    appState.lastSongId = target.id;
    appState.bpm = Number(target.bpm) || 64;
    if ($('#songSelect')) $('#songSelect').value = target.id;
    if ($('#compactSongSelect')) $('#compactSongSelect').value = target.id;
    renderSong();
    restoreSongSession(target);
    saveAppState();
  }

  function rebuildSongSelect(selectId){
    if (curSong) rememberCurrentSession();
    stopPractice();
    allSongs = scoreDrafts.list(BUILTIN_SONGS.concat(sheetSongs).concat(imageSongs));
    populateSongSelect($('#songSelect'), { sheet: '내 구글 드라이브 스프레드시트 연동 악보', image: '이 기기에 저장된 이미지·PDF 악보' });
    syncCompactSongSelectOptions();
    var target = allSongs.find(function(s){ return s.id === selectId; }) || allSongs[0];
    applySelectedSong(target);
  }

  function changeSongById(songId){
    if (curSong) rememberCurrentSession();
    stopPractice();
    curMeasureIdx = 0;
    curBeatIdx = 0;
    var found = allSongs.find(function(s){ return s.id === songId; });
    if (found){
      applySelectedSong(found);
      if (appState.isCompactPractice && curSong.type === 'structured'){
        var card = $('#measuresGrid .measure-card[data-m="0"]');
        var nextCard = $('#measuresGrid .measure-card[data-m="1"]');
        if (card) scrollScoreLookAhead($('#structuredScoreWrap'), card, nextCard, 0);
      }
    }
  }

  $('#songSelect').addEventListener('change', function(e){
    changeSongById(e.target.value);
  });

  if ($('#compactSongSelect')){
    $('#compactSongSelect').addEventListener('change', function(e){
      changeSongById(e.target.value);
    });
  }

  // 앱 부팅: songs.json 로드 + IndexedDB 로드 + 구글 시트 자동 동기화
  initFretboard();
  initScoreUi();
  initSheetSync();
  GuitarScorePrompt.initScorePromptButton();
  scoreEditorHooks.init();
  buildFretboard();
  setCompactPractice(false);
  syncNotationModeUI();
  Promise.all([
    loadExternalSongsJson(),
    dbGetImageSongs().catch(function(error){ reportStorageError(error); return []; })
  ]).then(async function(results){
    imageSongs = results[1] || [];
    var savedSheetUrl = ls.get('gs.sheetUrl', '');
    if (savedSheetUrl){
      await syncGoogleSheetSongs(savedSheetUrl, true);
    }
    rebuildSongSelect(scoreEditorHooks.consumeTabInputHandoff(BUILTIN_SONGS.concat(sheetSongs)) || appState.lastSongId);
  }).catch(function(){
    reportStorageError();
    imageSongs = [];
    rebuildSongSelect(scoreEditorHooks.consumeTabInputHandoff(BUILTIN_SONGS.concat(sheetSongs)) || appState.lastSongId);
  });
