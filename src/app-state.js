'use strict';

// 연습 화면과 악보 입력 화면이 같이 쓰는 앱 설정 상태와 오디오 런타임 전역

  function stripRemovedAudioSettings(state){
    var clean = Object.assign({}, state || {});
    delete clean.micScoring;
    delete clean.micDeviceId;
    return clean;
  }
  var CLICK_MODES = ['all', 'countin', 'off']; // 메트로놈 클릭: 'all' 카운트인+재생 내내 / 'countin' 카운트인만(시작할 때와 구간 반복으로 돌아갈 때, 규칙은 app.js 의 countInBeatPositions) / 'off' 카운트인 없이 바로 시작
  var TEMPO_RAMP_STEPS = [0, 3, 5, 10]; // 템포 올림 폭: 0(끔), +3, +5, +10 BPM (매 1바퀴 완주마다 상승)
  var SYNTH_ENGINES = ['ks', 'classic', 'sampled-guitar', 'sampled-piano']; // 가이드 음원: 'ks' 기타 물리 모델 / 'classic' 피아노 합성음 / 'sampled-guitar' 나일론 기타 샘플 / 'sampled-piano' 피아노 샘플
  // 샘플 음원: instrument 는 GuitarSampler.INSTRUMENTS 의 키, fallbackEngine 은 샘플을 아직 못 쓸 때 대신 내는 합성 음원이다.
  var SAMPLED_ENGINES = {
    'sampled-guitar': { instrument: 'guitar', label: '기타 샘플', fallbackEngine: 'ks', fallbackLabel: '기타 합성음' },
    'sampled-piano': { instrument: 'piano', label: '피아노 샘플', fallbackEngine: 'classic', fallbackLabel: '피아노 합성음' }
  };
  function sampledInstrumentForEngine(engine){ return SAMPLED_ENGINES[engine] ? SAMPLED_ENGINES[engine].instrument : null; }
  function sampledFallbackEngine(engine){ return SAMPLED_ENGINES[engine] ? SAMPLED_ENGINES[engine].fallbackEngine : null; }
  // 가이드 음원은 악기(guitar·piano)와 소리 방식(synth 합성·sample 샘플)의 조합이다. 연습 화면 콘솔의 두 버튼이 이 표로 음원을 고른다.
  var ENGINE_CHOICES = {
    ks: { instrument: 'guitar', source: 'synth' },
    classic: { instrument: 'piano', source: 'synth' },
    'sampled-guitar': { instrument: 'guitar', source: 'sample' },
    'sampled-piano': { instrument: 'piano', source: 'sample' }
  };
  function engineForChoice(instrument, source){
    var found = Object.keys(ENGINE_CHOICES).filter(function(engine){
      return ENGINE_CHOICES[engine].instrument === instrument && ENGINE_CHOICES[engine].source === source;
    })[0];
    return found || 'ks';
  }
  // 콘서트홀(리버브·울림통 공명·공명현)은 고르는 설정이 아니라 음원이 정한다: 합성 음원에는 걸고, 샘플 음원에는 걸지 않는다(녹음에 공간과 몸통 소리가 이미 들어 있다).
  function concertHallForEngine(engine){ return !sampledInstrumentForEngine(engine); }
  var BPM_MIN = 30, BPM_MAX = 240, DEFAULT_BPM = 64;
  function clampBpm(v, fallback){
    return Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(Number(v) || fallback || DEFAULT_BPM)));
  }
  var appState = stripRemovedAudioSettings(ls.get('gs.state', {
    lastSongId: 'builtin-lv1-butterfly',
    bpm: 64,
    beats: 4,
    vol: 0.55,
    guitarVol: 1,
    guideSound: true,
    loopEnable: true,
    loopStart: 1,
    loopEnd: 8,
    tempoRampStep: 0,
    tempoTargets: {},
    audioOffsetMs: 0
  }));
  if (appState.tempoRampStep == null && appState.speedTrainer === true) appState.tempoRampStep = 3;
  delete appState.speedTrainer;
  appState.tempoRampStep = TEMPO_RAMP_STEPS.indexOf(Number(appState.tempoRampStep)) >= 0 ? Number(appState.tempoRampStep) : 0;
  (function normalizeTempoTargets(){
    var raw = appState.tempoTargets;
    var clean = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)){
      Object.keys(raw).forEach(function(id){
        var v = Number(raw[id]);
        if (id && isFinite(v) && v > 0) clean[id] = clampBpm(v, DEFAULT_BPM);
      });
    }
    appState.tempoTargets = clean;
  })();
  // 클릭음 vol 은 0~2(100%를 넘기면 기본보다 크게), 기타 연주음 guitarVol 은 0~1. 숫자가 아니거나 범위 밖이면 기본값
  function normalizeVolume(v, def, max){ return typeof v === 'number' && isFinite(v) && v >= 0 && v <= max ? v : def; }
  appState.vol = normalizeVolume(appState.vol, 0.55, 2);
  appState.guitarVol = normalizeVolume(appState.guitarVol, 1, 1);
  if (typeof appState.audioOffsetMs !== 'number') appState.audioOffsetMs = 0;
  if (SYNTH_ENGINES.indexOf(appState.synthEngine) < 0) appState.synthEngine = 'ks'; // 가이드 음원 기본값은 기타(KS)
  // 콘서트홀 켬 여부(오디오 코드가 읽는 실행 중 값). 저장된 옛 값은 쓰지 않고 음원에서 정한다. 음원을 바꾸면 app.js 의 setSynthEngine 이 다시 정한다.
  appState.acousticFx = concertHallForEngine(appState.synthEngine);
  if (typeof appState.bodyAmount !== 'number') appState.bodyAmount = 1.0; // 울림통 공명 세기 (0~2, 1이 기본)
  if (typeof appState.sympAmount !== 'number') appState.sympAmount = 1.0; // 공명현 세기 (0~2, 0이면 꺼짐)
  if (['tab', 'both', 'staff', 'card'].indexOf(appState.scoreView) < 0) appState.scoreView = 'tab'; // 악보 보기 모드: 'tab' 6현 타브(기본) / 'both' 타브+오선 / 'staff' 오선 / 'card' 박자 카드
  if (CLICK_MODES.indexOf(appState.clickMode) < 0) appState.clickMode = 'all';
  if (appState.notationMode !== 'solfege') appState.notationMode = 'cde';

  // 오디오 및 메트로놈 런타임 (어쿠스틱 바디 공명 + 콘서트홀 리버브 버스 포함)
  var actx = null, outGain = null;
  var guitarBus = null, reverbNode = null, pluckNoiseBuf = null, clickBus = null;
  var dryGainNode = null, wetGainNode = null, bodyModes = [];
  var stringVoices = {}; // 줄 번호(1~6)별 현재 울리고 있는 보이스 목록 (같은 줄 재탄현 시 이전 음 정지용)
  // 기타 마스터 음량: 화음과 명시 아포얀도의 동시 탄현을 고려한 공통 출력 레벨
  var GUITAR_MASTER_GAIN = 0.75;

  // 마스터 리미터: 여러 현과 클릭의 순간 합산 피크를 누른다. 연습 화면(audio.js)과 alphaTab 보기 창(alphatab-view.js)이 같이 쓴다.
  // DynamicsCompressorNode 는 룩어헤드 지연이 있어서 한 화면의 소리는 모두 이 노드 하나를 거쳐 타이밍을 맞춘다.
  function createMasterLimiter(ctx){
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -3.0;
    comp.knee.value = 0;
    comp.ratio.value = 20.0;
    comp.attack.value = 0.001;
    comp.release.value = 0.10;
    return comp;
  }
