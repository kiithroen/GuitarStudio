'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const parser = require('../src/parser.js');

const guideSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'guide.js'), 'utf8');
const audioSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'audio.js'), 'utf8');
// 마스터 리미터는 app-state.js 의 공통 함수다. 화면에서처럼 audio.js 앞에 그 함수만 같이 싣는다.
const appStateSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-state.js'), 'utf8');
const limiterMatch = appStateSource.match(/\n  function createMasterLimiter\(ctx\)\{[\s\S]*?\n  \}\n/);
assert.ok(limiterMatch, 'app-state.js defines createMasterLimiter');
const limiterSource = limiterMatch[0];

function makeContext(capo, acousticFx){
  const oscillators = [];
  const filters = [];
  const compressors = [];
  const gains = [];
  function param(initial){
    return { value:initial || 0, events:[], setValueAtTime(value, time){ this.value = value; this.last = ['set', value, time]; this.events.push(this.last); },
      linearRampToValueAtTime(value, time){ this.last = ['linear', value, time]; this.events.push(this.last); },
      exponentialRampToValueAtTime(value, time){ this.last = ['exponential', value, time]; this.events.push(this.last); },
      setTargetAtTime(value, time, constant){ this.last = ['target', value, time, constant]; this.events.push(this.last); },
      cancelScheduledValues(time){ this.cancelAt = time; } };
  }
  function source(){
    return { playbackRate:param(1), connect(){}, start(time){ this.startedAt = time; },
      stop(time){ this.stopAt = time; } };
  }
  const context = {
    appState: { acousticFx: acousticFx !== false, bodyAmount: 1, sympAmount: 1, synthEngine: 'ks' },
    GUITAR_MASTER_GAIN: 0.75,
    outGain: null,
    clickBus: null,
    guitarBus: {},
    dryGainNode: null,
    wetGainNode: null,
    reverbNode: null,
    bodyModes: [],
    STRINGS: [
      { str: 1, midi: 64 }, { str: 2, midi: 59 }, { str: 3, midi: 55 },
      { str: 4, midi: 50 }, { str: 5, midi: 45 }, { str: 6, midi: 40 }
    ],
    stringVoices: {},
    actx: {
      currentTime: 0,
      sampleRate: 48000,
      state: 'running',
      destination: {},
      createOscillator(){
        const oscillator = {
          frequency: param(0),
          connect(){}, start(){},
          stop(time){ this.stopAt = time; }
        };
        oscillators.push(oscillator);
        return oscillator;
      },
      createBufferSource: source,
      createBiquadFilter(){ const filter = { frequency:param(0), Q:param(0), type:'', connect(){} }; filters.push(filter); return filter; },
      createGain(){
        const node = { gain:param(0), connect(){} };
        gains.push(node);
        return node;
      },
      createDynamicsCompressor(){ const compressor = { threshold:param(0), knee:param(0), ratio:param(0), attack:param(0), release:param(0), connect(){} }; compressors.push(compressor); return compressor; },
      createConvolver(){ return { buffer:null, connect(){} }; },
      createBuffer(channels, length, rate){
        const data = Array.from({ length:channels }, () => new Float32Array(length));
        return { length, sampleRate:rate, duration:length / rate, getChannelData(index){ return data[index]; } };
      }
    },
    curCapo(){ return capo; },
    soundingMidi(midi, offset){ return Number(midi) + Number(offset || 0); },
    getSongCapo(song){ return song.capo || 0; },
    GuitarNotation: require('../src/notation.js'),
    getExplicitBass: parser.getExplicitBass,
    midiInfo(midi){ return { pos: { str: midi % 6 + 1 } }; },
    getMeasureCount(song){ return song.bars.length; },
    getFlatImageBar(index){ return context.imageBars[index]; },
    parseNoteToken(token){ return context.imageNote; },
    imageBars: [], imageNote: null,
    console
  };
  vm.createContext(context);
  vm.runInContext(guideSource + '\n' + limiterSource + '\n' + audioSource +'\nthis.__audioHooks = { addSympatheticResonance, warmKsCache, buildKsVoice, buildClassicVoice, renderPianoNote, PIANO, PIANO_LEVEL, getPianoBuffer: function(midi){ return getPianoBuffer(midi); }, replaceGetPianoBuffer: function(fn){ getPianoBuffer = fn; }, renderKsString, getNaturalDecayProfile, ksDesign, ksArticulationKey, getKsBuffer: function(midi, art, str){ return getKsBuffer(midi, art, str); }, getBodyModes: function(){ return bodyModes; }, DRY_BODY_RATIO: DRY_BODY_RATIO, BODY_MODES: BODY_MODES, legacyToneDuration, dampSameStringVoices, trackGuideVoice, stopGuitarNotes, ensureAudioCtx, updateAudioFxRouting, updateGuitarVolume, scheduleMetronomeClick, getBuses: function(){ return { guitarBus, clickBus }; }, getFxNodes: function(){ return { dryGainNode, wetGainNode }; }, replaceGetKsBuffer: function(fn){ getKsBuffer = fn; } };', context);
  return { context, oscillators, filters, compressors, gains };
}

let checks = 0;
function test(name, fn){
  fn();
  checks++;
  process.stdout.write('ok ' + checks + ' - ' + name + '\n');
}

function resonate(capo, midi){
  const { context, oscillators } = makeContext(capo);
  context.__audioHooks.addSympatheticResonance(midi, 1, 1, 2);
  return { oscillators, strings: context.STRINGS };
}

test('sympathetic open strings follow capo and leave standard tuning unchanged', function(){
  const open = resonate(0, 64);
  const capo4 = resonate(4, 68);
  const openFundamental = open.oscillators.find(o => Math.abs(o.frequency.value - 440 * Math.pow(2, (64 - 69) / 12)) < 0.01);
  const capoFundamental = capo4.oscillators.find(o => Math.abs(o.frequency.value - 440 * Math.pow(2, (68 - 69) / 12)) < 0.01);
  assert.ok(openFundamental);
  assert.ok(capoFundamental);
  const capoTau = 8 * Math.pow((440 * Math.pow(2, (68 - 69) / 12)) / 82.4, -0.33) / 6.91;
  const expectedStopAt = 1 + 0.15 + Math.min(6, capoTau * 7);
  assert.ok(Math.abs(capoFundamental.stopAt - expectedStopAt) < 1e-9);
  assert.deepEqual(open.strings.map(s => s.midi), [64, 59, 55, 50, 45, 40]);
  assert.deepEqual(capo4.strings.map(s => s.midi), [64, 59, 55, 50, 45, 40]);
});

test('a pitch matching only the uncapped open E string no longer excites it under capo', function(){
  const result = resonate(4, 64);
  assert.equal(result.oscillators.some(o => Math.abs(o.frequency.value - 440 * Math.pow(2, (64 - 69) / 12)) < 0.01), false);
});

test('warm cache applies song capo to subdivisions, chords, bass, image notes, strings, and articulation without right-hand metadata effects', function(){
  const { context } = makeContext(0);
  const calls = [];
  context.__audioHooks.replaceGetKsBuffer((midi, apo, str) => calls.push([midi, apo, str]));
  context.__audioHooks.warmKsCache({
    type: 'structured', capo: 2,
    measures: [{ chord: 'C', beats: [
      { midi: 60, str: 1, rh: 'p', bass: { midi: 40, str: 6, rh: 'a' }, isSubdivided: true,
        subNotes: [
          { midi: 62, str: 2, rh: 'i', articulation: 'apoyando' },
          { midi: 64, str: 3, chordNotes: [
            { midi: 40, str: 6, rh: 'p' }, { midi: 64, str: 4, rh: 'm' }, { midi: 67, str: 3, rh: 'a', articulation: 'apoyando' }
          ] }
        ] }
    ] }]
  });
  assert.deepEqual(calls, [
    [64, true, 2], [42, false, 6], [66, false, 4], [69, true, 3]
  ]);

  calls.length = 0;
  context.imageBars = [{ note: 'E4' }];
  context.imageNote = { midi: 64, pos: { str: 2 } };
  context.__audioHooks.warmKsCache({ type: 'image', capo: 3, bars: [{}] });
  assert.deepEqual(calls, [[67, false, 2]]);
});

test('warm cache follows explicit bass in parsed subNotes and keeps full chords', function(){
  const parsed = parser.parseScore('[-] -/0E2+1C4 - - -', 4);
  const song = { type: 'structured', capo: 2, beats: parsed.beats, measures: parsed.measures };
  const { context } = makeContext(0);
  const calls = [];
  context.__audioHooks.replaceGetKsBuffer((midi, apo, str) => calls.push([midi, apo, str]));
  context.__audioHooks.warmKsCache(song);
  assert.deepEqual(calls, [[42, false, 6], [62, false, 2]]);

  calls.length = 0;
  const chordSubNote = {
    midi: 67, str: 3, bass: { midi: 40, str: 6 },
    chordNotes: [
      { midi: 40, str: 6 },
      { midi: 64, str: 4 },
      { midi: 67, str: 3 }
    ]
  };
  context.__audioHooks.warmKsCache({ type: 'structured', capo: 1, measures: [{ chord: '-', beats: [
    { isSubdivided: true, subNotes: [chordSubNote] }
  ] }] });
  assert.deepEqual(calls, [[41, false, 6], [65, false, 4], [68, false, 3]]);
});

test('warm cache renders one piano buffer per pitch for classic and keeps the 64-note limits', function(){
  const { context } = makeContext(0);
  const calls = [], pianoCalls = [];
  context.__audioHooks.replaceGetKsBuffer((midi, apo, str) => calls.push([midi, apo, str]));
  context.__audioHooks.replaceGetPianoBuffer(midi => pianoCalls.push(midi));
  const beat = n => ({ midi: 40 + n, str: (n % 6) + 1 });
  context.appState.synthEngine = 'classic';
  context.__audioHooks.warmKsCache({ type: 'structured', capo: 2, measures: [{ chord: '', beats: [
    beat(0), { midi: 40, str: 5 }, { midi: 40, str: 6, articulation: 'harmonic' }, beat(3)
  ] }] });
  assert.equal(calls.length, 0, 'classic does not render KS buffers');
  assert.deepEqual(pianoCalls, [42, 45], 'one piano buffer per sounding pitch regardless of string or articulation');
  pianoCalls.length = 0;
  context.__audioHooks.warmKsCache({ type: 'structured', capo: 0, measures: [{ chord: '', beats: Array.from({ length: 70 }, (_, i) => beat(i)) }] });
  assert.equal(pianoCalls.length, 64, 'piano warm-up stops at the cache size');
  context.appState.synthEngine = 'ks';
  context.__audioHooks.warmKsCache({ type: 'structured', capo: 0, measures: [{ chord: '', beats: Array.from({ length: 70 }, (_, i) => beat(i)) }] });
  assert.equal(calls.length, 64);
});

test('exact KS note-off starts the natural release and source ends within the release bound', function(){
  const { context } = makeContext(0);
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  const voice = context.__audioHooks.buildKsVoice(60, 2, 0.125, 1, false, false, true, 2, true);
  assert.equal(voice.stopAt, 2.525);
  assert.ok(voice.stopAt <= 2.125 + 0.4);
  assert.ok(voice.out.gain.events.some(event => event[0] === 'target' && event[2] === 2.125 && event[3] === 0.06), 'hall release starts at written note-off with the established tau');
  const dryVoice = context.__audioHooks.buildKsVoice(60, 3, 0.125, 1, false, false, false, 2, true);
  assert.ok(dryVoice.out.gain.events.some(event => event[0] === 'target' && event[2] === 3.125 && event[3] === 0.035), 'dry release starts at written note-off with the established tau');
});

test('guide chord parts share a nominal tie-chain duration while KS and classic voices decay naturally', function(){
  const parsed = parser.parseScore('[Em] 0E2@6:p+!4B4@1:a - -', 3);
  assert.deepEqual(parsed.errors, []);
  const beat = parsed.measures[0].beats[0];
  const nominalEnd = 2 + beat.durationUnits / 12 * 0.4;

  ['ks', 'classic'].forEach(engine => {
    const { context, gains } = makeContext(0, false);
    context.appState.synthEngine = engine;
    context.appState.sympAmount = 0;
    context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
    context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:4 }));
    const events = context.scheduleBeatGuide(beat, {
      startTime:2, slotDuration:0.4, measures:parsed.measures, maxDurationSlots:4
    });
    assert.deepEqual(Array.from(events, event => event.note.midi), [40, 71], engine + ' keeps bass and melody events');
    assert.ok(events.every(event => Math.abs(event.duration - beat.durationUnits / 12 * 0.4) < 1e-9 && event.when === 2),
      engine + ' uses the common part duration and simultaneous attack');
    const actualVoices = context.trackedGuideVoices.filter(voice => !voice.symp);
    assert.equal(actualVoices.length,2,engine+' tracks both simultaneous chord voices');
    assert.ok(actualVoices.every(voice=>voice.end>nominalEnd),engine+' voices continue beyond the nominal tie-chain length until loop stop');
    const nominalNoteOffs = gains.flatMap(node=>node.gain.events)
      .filter(event=>event[0]==='target'&&event[1]===0&&Math.abs(event[2]-nominalEnd)<1e-9);
    assert.deepEqual(nominalNoteOffs,[],engine+' does not gate the actual sound at nominal duration');
  });
});

test('natural KS tails ignore nominal duration, prefer natural mode, and obey loop and string cutoffs', function(){
  const { context } = makeContext(0, false);
  context.appState.sympAmount = 0;
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  context.playGuitarNote(40, 0.125, 1, 1, null, 6, { naturalDecay:true, exactDuration:true });
  const first = context.trackedGuideVoices.at(-1);
  assert.equal(first.end, 5, 'natural mode uses the KS buffer end even when exactDuration is also true');
  assert.equal(first.damp.gain.events.some(event => event[0] === 'target' && event[1] === 0), false,
    'natural KS does not add a nominal note-off envelope');
  context.playGuitarNote(64, 0.125, 1.5, 1, null, 1, { naturalDecay:true });
  assert.equal(first.end, 5, 'a different string onset leaves the natural tail intact');
  context.playGuitarNote(40, 0.125, 2, 1, null, 6, { naturalDecay:true });
  assert.equal(first.end, 2.1, 'same-string reattack cuts the earlier natural voice using the established 100ms release');

  const loop = makeContext(0, false);
  loop.context.appState.sympAmount = 0;
  loop.context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  loop.context.playGuitarNote(40, 0.125, 2, 1, null, 6, { naturalDecay:true, hardStopAt:2.5 });
  const loopVoice = loop.context.trackedGuideVoices.at(-1);
  assert.equal(loopVoice.end, 2.515, 'natural source is bounded by loop hard stop plus cleanup margin');
  assert.deepEqual(loop.gains.at(-1).gain.events.slice(-2).map(event => event.slice(0, 3)),
    [['set', 1, 2.5], ['linear', 0, 2.51]], 'damp cleanup is scheduled at the natural hard-stop boundary');
  loop.context.__audioHooks.stopGuitarNotes(2.2);
  assert.ok(Math.abs(loopVoice.end - 2.215) < 1e-9, 'a user stop advances an earlier natural cutoff and never extends it');
});

test('classic natural voice plays its piano buffer to the end and never gates at nominal duration', function(){
  [false, true].forEach(isFx => {
    const { context } = makeContext(0, isFx);
    context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:4 }));
    const voice = context.__audioHooks.buildClassicVoice(40, 1, 0.125, 1, true, true, isFx,
      true, NaN, true, 6);
    assert.equal(voice.srcs.length, 1, 'the piano voice is one buffer source');
    assert.equal(voice.stopAt, 5, 'classic natural source lasts as long as its piano buffer');
    assert.equal(voice.bufferDuration, 4, 'the buffer length is exposed for legato continuation');
    assert.equal(voice.out.gain.events.some(event => event[0] === 'target'), false,
      'classic natural mode has no note-off gate at the written length');
  });
});

test('parsed guide notes on other strings do not truncate a longer natural tail', function(){
  const parsed = parser.parseScore('[Em] 0E2@6:p+!4B4@1:a B3@2:m G3@3:i', 3);
  assert.deepEqual(parsed.errors, []);
  const { context } = makeContext(2, false);
  context.appState.sympAmount = 0;
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  context.scheduleBeatGuide(parsed.measures[0].beats[0], {
    startTime:0, slotDuration:0.5, measures:parsed.measures, maxDurationSlots:3, capo:2
  });
  const bass = context.trackedGuideVoices.find(voice => !voice.symp && voice.srcs[0].buffer.duration === 4);
  assert.ok(bass);
  const bassEnd = bass.end;
  context.playGuitarNote(59, 0.5, 0.5, 1, null, 2, { naturalDecay:true, hardStopAt:1.5 });
  assert.equal(bass.end, bassEnd, 'a later guide-like note on another string does not shorten the bass tail');
  assert.equal(context.trackedGuideVoices[0].srcs[0].buffer.duration, 4, 'KS buffer source is preserved through guide playback');
});

test('a parsed guide rest cuts a natural tail while capo is applied once to classic pitch', function(){
  const parsed = parser.parseScore('[C] C4 r D4 E4', 4);
  assert.deepEqual(parsed.errors, []);
  const { context } = makeContext(0, false);
  context.appState.synthEngine = 'classic';
  context.appState.sympAmount = 0;
  const pitches = [];
  context.__audioHooks.replaceGetPianoBuffer(midi => { pitches.push(midi); return { duration:4 }; });
  context.scheduleBeatGuide(parsed.measures[0].beats[0], {
    startTime:1, slotDuration:0.5, measures:parsed.measures, maxDurationSlots:4, capo:2
  });
  const first = context.trackedGuideVoices.find(voice => !voice.symp);
  assert.deepEqual(pitches, [62], 'classic natural guide receives the capo-adjusted pitch exactly once');
  context.scheduleBeatGuide(parsed.measures[0].beats[1], {
    startTime:1.5, slotDuration:0.5, measures:parsed.measures, maxDurationSlots:4, capo:2
  });
  assert.ok(Math.abs(first.end - 1.515) < 1e-9, 'parsed whole-beat rest stops the previously sounding natural note');
});

test('exact and gated classic notes release like KS: at the written end or three quarters of the tone span', function(){
  [[false, 0.035], [true, 0.06]].forEach(([isFx, tau]) => {
    const { context } = makeContext(0, isFx);
    context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:4 }));
    const exact = context.__audioHooks.buildClassicVoice(64, 1, 0.2, 1, false, false, isFx, true);
    assert.ok(exact.out.gain.events.some(event => event[0] === 'target' && event[2] === 1.2 && event[3] === tau), 'exact release starts at the written end');
    assert.ok(Math.abs(exact.stopAt - 1.6) < 1e-9, 'exact source stops 0.4s after the release starts');
    const gated = context.__audioHooks.buildClassicVoice(64, 1, 0.4, 1, false, false, isFx, false);
    assert.ok(gated.out.gain.events.some(event => event[0] === 'target' && Math.abs(event[2] - 1.3) < 1e-9 && event[3] === tau), 'gated release starts at three quarters of the tone span');
  });
});

test('short exact classic notes close their damp within 15ms of the hard stop', function(){
  const { context } = makeContext(0, true);
  context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:4 }));
  const voice = context.__audioHooks.buildClassicVoice(40, 1, 0.125, 1, true, false, true, true, 1.2);
  assert.ok(voice.stopAt <= 1.215, 'hard source boundary is at most 15ms after hardStopAt');
  context.appState.sympAmount = 0;
  context.appState.synthEngine = 'classic';
  context.playGuitarNote(40, 0.125, 1, 1, null, 6, { exactDuration:true, hardStopAt:1.2 });
  const damp = context.trackedGuideVoices.at(-1).damp.gain.events;
  assert.deepEqual(damp.slice(-2).map(event => event.slice(0, 3)), [['set', 1, 1.2], ['linear', 0, 1.21]]);
});

test('non-exact classic tone duration retains the legacy shared helper values', function(){
  const { context } = makeContext(0);
  assert.equal(context.__audioHooks.legacyToneDuration(0.2, true, false, true), 0.35);
  assert.equal(context.__audioHooks.legacyToneDuration(0.2, false, true, true), 0.35);
  assert.equal(context.__audioHooks.legacyToneDuration(0.2, false, false, false), 0.18);
});

test('concert hall wet gain initializes and toggles through the shared routing policy', function(){
  const enabled = makeContext(0, true);
  enabled.context.__audioHooks.ensureAudioCtx();
  const initial = enabled.context.__audioHooks.getFxNodes();
  assert.equal(enabled.compressors[0].threshold.value, -3, 'shared master compressor uses the confirmed -3dB headroom target');
  assert.equal(enabled.compressors[0].ratio.value, 20, 'compressor ratio stays unchanged');
  assert.equal(enabled.compressors[0].knee.value, 0, 'compressor knee stays unchanged');
  assert.equal(enabled.compressors[0].attack.value, 0.001, 'compressor attack stays unchanged');
  assert.equal(enabled.compressors[0].release.value, 0.10, 'compressor release stays unchanged');
  assert.equal(initial.wetGainNode.gain.value, 0.35, 'enabled AudioContext starts at the concert hall wet level');
  assert.equal(initial.dryGainNode.gain.value, 0.88, 'enabled AudioContext keeps the existing dry level');

  enabled.context.appState.acousticFx = false;
  enabled.context.__audioHooks.updateAudioFxRouting();
  assert.deepEqual(initial.wetGainNode.gain.last, ['linear', 0, 0.04], 'live OFF ramps wet gain to zero over the existing 40ms');
  assert.deepEqual(initial.dryGainNode.gain.last, ['linear', 0.88, 0.04], 'live OFF leaves the dry target unchanged');

  enabled.context.appState.acousticFx = true;
  enabled.context.__audioHooks.updateAudioFxRouting();
  assert.deepEqual(initial.wetGainNode.gain.last, ['linear', 0.35, 0.04], 'live ON ramps wet gain to the shared constant');
  assert.deepEqual(initial.dryGainNode.gain.last, ['linear', 0.88, 0.04], 'live ON leaves the dry target unchanged');

  enabled.context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  enabled.context.playGuitarNote(64, 0.5, 1, 1, null, 1, { exactDuration:true });
  const direct = enabled.context.trackedGuideVoices[0];
  assert.ok(Math.abs(direct.end - 1.9) < 1e-9, 'wet gain changes leave direct KS note-off and release bound unchanged');

  const disabled = makeContext(0, false);
  disabled.context.__audioHooks.ensureAudioCtx();
  const offNodes = disabled.context.__audioHooks.getFxNodes();
  assert.equal(offNodes.wetGainNode.gain.value, 0, 'disabled AudioContext starts with wet muted');
  assert.equal(offNodes.dryGainNode.gain.value, 0.88, 'disabled AudioContext keeps dry gain');
});

function recordingContext(patch){
  const made = makeContext(0, true);
  Object.assign(made.context.appState, patch);
  const createGain = made.context.actx.createGain;
  made.context.actx.createGain = function(){ const node = createGain.call(this); node.connect = function(target){ this.target = target; }; return node; };
  return made;
}

test('guitar volume scales only the guitar bus, every guitar voice goes through it, and the click bus is untouched', function(){
  const full = recordingContext({ guitarVol: 1 });
  full.context.__audioHooks.ensureAudioCtx();
  const half = recordingContext({ guitarVol: 0.5 });
  half.context.__audioHooks.ensureAudioCtx();
  const baseGain = full.context.__audioHooks.getBuses().guitarBus.gain.value;
  assert.equal(baseGain, 1, 'full guitar volume leaves the guitar bus at its base gain');
  assert.equal(half.context.__audioHooks.getBuses().guitarBus.gain.value, baseGain * 0.5, 'a context created with guitarVol 0.5 starts at half');
  assert.equal(half.context.__audioHooks.getBuses().clickBus.gain.value, 1, 'the click bus ignores guitarVol');

  const { context } = full;
  const buses = context.__audioHooks.getBuses();
  context.appState.guitarVol = 0.5;
  context.__audioHooks.updateGuitarVolume();
  assert.equal(buses.guitarBus.gain.last[0], 'linear', 'live change ramps the guitar bus');
  assert.equal(buses.guitarBus.gain.last[1], baseGain * 0.5, 'the ramp ends at half of the base gain');
  assert.equal(buses.guitarBus.gain.last[2], 0.04, 'the ramp uses the same 40ms as the concert hall switch');
  assert.equal(buses.clickBus.gain.events.length, 0, 'the click bus gain is never scheduled by guitar volume');
  context.appState.guitarVol = 0;
  context.__audioHooks.updateGuitarVolume();
  assert.equal(buses.guitarBus.gain.last[1], 0, 'zero silences the guitar bus');

  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  context.playGuitarNote(64, 0.5, 1, 1, null, 1, { exactDuration:true });
  assert.equal(context.trackedGuideVoices[0].damp.target, buses.guitarBus, 'a plucked voice ends in the guitar bus');
  context.__audioHooks.addSympatheticResonance(64, 1, 1, 2);
  const symp = Object.values(context.stringVoices).flat().filter(v => v.symp);
  assert.ok(symp.length > 0 && symp.every(v => v.damp.target === buses.guitarBus), 'sympathetic voices end in the guitar bus');
});

test('click gain is volume times the click amplitude and reaches twice the level at vol 2', function(){
  function clickPeak(vol, accent, sub){
    const made = recordingContext({ vol });
    made.context.__audioHooks.scheduleMetronomeClick(1, accent, sub);
    const clickGain = made.gains[made.gains.length - 1];
    assert.equal(clickGain.target, made.context.__audioHooks.getBuses().clickBus, 'the click ends in the click bus');
    return clickGain.gain.events.find(e => e[0] === 'linear')[1];
  }
  for (const [accent, sub] of [[true, false], [false, false], [false, true]]){
    const base = clickPeak(1, accent, sub);
    assert.ok(base > 0, 'click peak is positive');
    assert.ok(Math.abs(clickPeak(2, accent, sub) - base * 2) < 1e-12, 'vol 2 doubles the click gain');
    assert.ok(Math.abs(clickPeak(0.5, accent, sub) - base * 0.5) < 1e-12, 'levels at or below 100% scale as before');
  }
});

test('stopGuitarNotes cuts direct and sympathetic voices at the requested time only', function(){
  const { context } = makeContext(0);
  const stopped = [];
  const gainFor = () => ({ gain:{ cancelScheduledValues(){}, setValueAtTime(){}, linearRampToValueAtTime(value, time){ stopped.push(['ramp', value, time]); } } });
  const sourceFor = () => ({ stop(time){ stopped.push(['stop', time]); } });
  context.stringVoices = {
    1:[{ start:2, end:5, damp:gainFor(), srcs:[sourceFor()] }],
    2:[{ start:4, end:6, symp:true, damp:gainFor(), srcs:[sourceFor()] }],
    3:[{ start:8, end:9, damp:gainFor(), srcs:[sourceFor()] }]
  };
  context.trackedGuideVoices = Object.values(context.stringVoices).flat();
  context.__audioHooks.stopGuitarNotes(4);
  assert.deepEqual(stopped.filter(x => x[0] === 'stop').map(x => x[1]), [4.015, 4, 8]);
  assert.deepEqual(stopped.filter(x => x[0] === 'ramp').map(x => x[2]), [4.01]);
  assert.equal(context.stringVoices[1].length, 1, 'future stop remains tracked until the audio clock passes its cutoff');
  assert.equal(context.stringVoices[2].length, 1, 'future-start voice remains tracked until its scheduled start');
  assert.equal(context.stringVoices[3].length, 1, 'future reservation remains tracked until its cutoff');
});

test('stopGuitarNotes still cuts a direct voice after same-string reattack removed it from the string list', function(){
  const { context } = makeContext(0);
  const stopped = [];
  const voice = { start:2, end:8,
    damp:{ gain:{ setValueAtTime(){}, setTargetAtTime(){} } },
    srcs:[{ stop(time){ stopped.push(time); } }] };
  context.stringVoices = { 1:[voice] };
  context.trackedGuideVoices = [voice];
  context.__audioHooks.dampSameStringVoices(1, 2.1);
  assert.equal(context.stringVoices[1].length, 0, 'normal reattack bookkeeping removes the previous voice from its string list');
  context.__audioHooks.stopGuitarNotes(2.15);
  assert.equal(stopped.length, 2, 'reattack release is replaced by stop cutoff');
  assert.ok(Math.abs(stopped[1] - 2.165) < 1e-9, 'previous direct voice is cut within 15ms of stop');
});

test('stopGuitarNotes cuts sympathetic voices after resonance refresh removes them from the string list', function(){
  const { context } = makeContext(0);
  context.__audioHooks.addSympatheticResonance(64, 1, 1, 2);
  const oldVoices = Object.values(context.stringVoices).flat().filter(voice => voice.symp);
  assert.ok(oldVoices.length > 0, 'first note creates sympathetic voices');
  context.__audioHooks.addSympatheticResonance(64, 1.2, 1, 2);
  assert.ok(oldVoices.some(voice => !Object.values(context.stringVoices).flat().includes(voice)), 'resonance refresh removes old voices from their string lists');
  context.__audioHooks.stopGuitarNotes(1.5);
  assert.ok(oldVoices.every(voice => voice.srcs[0].stopAt <= 1.515), 'refreshed sympathetic releases are cut within 15ms of stop');
});

test('scheduling a later subdivision does not prune a voice before the real audio clock reaches its end', function(){
  const { context } = makeContext(0);
  context.actx.currentTime = 1;
  const stopped = [];
  const active = { start:0.9, end:1.25, damp:{ gain:{ cancelScheduledValues(){}, setValueAtTime(){}, linearRampToValueAtTime(){} } },
    srcs:[{ stop(time){ stopped.push(time); } }] };
  context.trackedGuideVoices = [active];
  context.stringVoices = { 1:[active] };
  const later = { start:1.3, end:1.6, damp:{ gain:{} }, srcs:[] };
  context.__audioHooks.trackGuideVoice(later, 1.3);
  assert.ok(context.trackedGuideVoices.includes(active), 'still sounding voice survives a future event registration');
  context.__audioHooks.stopGuitarNotes(1.1);
  assert.ok(Math.abs(stopped[0] - 1.115) < 1e-9, 'intermediate stop still cuts the earlier voice within 15ms');
});

test('a future rest cutoff stays tracked so an earlier user stop can move it forward', function(){
  const { context } = makeContext(0);
  context.actx.currentTime = 1;
  const stopped = [];
  const voice = { start:1, end:2, damp:{ gain:{ cancelScheduledValues(){}, setValueAtTime(){}, linearRampToValueAtTime(){} } },
    srcs:[{ stop(time){ stopped.push(time); } }] };
  context.trackedGuideVoices = [voice];
  context.stringVoices = { 1:[voice] };
  context.__audioHooks.stopGuitarNotes(1.5);
  assert.equal(voice.end, 1.515, 'future rest establishes its cutoff without dropping the live registry entry');
  assert.ok(context.trackedGuideVoices.includes(voice));
  context.__audioHooks.stopGuitarNotes(1.2);
  assert.ok(Math.abs(voice.end - 1.215) < 1e-9, 'earlier stop moves the cutoff earlier');
  assert.ok(Math.abs(stopped[1] - 1.215) < 1e-9);
});

test('repeated stop requests never extend an already scheduled voice end', function(){
  const { context } = makeContext(0);
  context.actx.currentTime = 1;
  const stopped = [];
  const voice = { start:1, end:2, damp:{ gain:{ cancelScheduledValues(){}, setValueAtTime(){}, linearRampToValueAtTime(){} } },
    srcs:[{ stop(time){ stopped.push(time); } }] };
  context.trackedGuideVoices = [voice];
  context.stringVoices = { 1:[voice] };
  context.__audioHooks.stopGuitarNotes(1.5);
  context.__audioHooks.stopGuitarNotes(1.505);
  assert.equal(voice.end, 1.515, 'later request preserves the earlier cutoff');
  assert.deepEqual(stopped, [1.515], 'later request does not reschedule an extended stop');
});

test('harmonic pitches (above the normal range) give finite KS profiles and buffers on every string', function(){
  const HARMONICS = require('../src/notation.js').NATURAL_HARMONICS;
  const { context } = makeContext(0);
  const hooks = context.__audioHooks;
  let rendered = 0;
  context.STRINGS.forEach(function(string){
    Object.keys(HARMONICS).forEach(function(handFret){
      const midi = string.midi + HARMONICS[handFret];
      const profile = hooks.getNaturalDecayProfile(midi, false, string.str);
      ['frequency', 'fret', 't60Fund', 't60High', 'duration'].forEach(function(key){
        assert.ok(Number.isFinite(profile[key]) && profile[key] >= 0, key + ' is finite for midi ' + midi + ' on string ' + string.str);
      });
      const buffer = hooks.renderKsString(context.actx, midi, false, string.str);
      const data = buffer.getChannelData(0);
      assert.ok(data.length > 0);
      let finite = true;
      for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) { finite = false; break; }
      assert.ok(finite, 'rendered samples are finite for midi ' + midi + ' on string ' + string.str);
      rendered++;
    });
  });
  assert.equal(rendered, context.STRINGS.length * Object.keys(HARMONICS).length);
});

test('a glide option makes the KS source pitch slide from the start pitch to its own pitch; without it the pluck bend stays', function(){
  const { context } = makeContext(0, false);
  context.appState.sympAmount = 0;
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:4 }));
  const midi = 65;
  const glide = { fromMidi:62, sec:0.07 };
  const ratio = Math.pow(2, (glide.fromMidi - midi) / 12);
  const voice = context.__audioHooks.buildKsVoice(midi, 2, 1, 1, false, false, false, 1, false, NaN, true, glide);
  assert.deepEqual(voice.srcs[0].playbackRate.events.map(event => event.slice(0, 3)),
    [['set', ratio, 2], ['exponential', 1, 2 + glide.sec]], 'the rate starts at the start-pitch ratio and ends at 1 after the glide time');
  assert.ok(ratio < 1, 'a slide up starts below the written pitch');
  const down = context.__audioHooks.buildKsVoice(midi, 2, 1, 1, false, false, false, 1, false, NaN, true, { fromMidi:69, sec:0.05 });
  assert.ok(down.srcs[0].playbackRate.events[0][1] > 1, 'a slide down starts above the written pitch');

  const bendStart = voiceEvents => voiceEvents[0][1];
  const plain = context.__audioHooks.buildKsVoice(midi, 2, 1, 1, false, false, false, 1, false, NaN, true, null);
  const plainEvents = plain.srcs[0].playbackRate.events;
  assert.ok(bendStart(plainEvents) > 1 && bendStart(plainEvents) < 1.02, 'without a glide the pluck bend starts just above the pitch');
  assert.deepEqual([plainEvents[1][0], plainEvents[1][1]], ['exponential', 1], 'and settles to 1');
  assert.ok(plainEvents[1][2] - 2 < glide.sec, 'the pluck bend settles faster than a glide');
  const undefinedGlide = context.__audioHooks.buildKsVoice(midi, 2, 1, 1, false, false, false, 1, false, NaN, true);
  assert.deepEqual(undefinedGlide.srcs[0].playbackRate.events, plainEvents, 'an undefined glide behaves like no glide');

  context.playGuitarNote(midi, 1, 3, 1, 'slide', 1, { naturalDecay:true, glide:glide });
  const played = context.trackedGuideVoices.at(-1).srcs[0].playbackRate.events;
  assert.deepEqual(played.map(event => event.slice(0, 3)), [['set', ratio, 3], ['exponential', 1, 3 + glide.sec]], 'playGuitarNote hands the glide to the KS voice');
  context.playGuitarNote(midi, 1, 4, 1, null, 1, { naturalDecay:true });
  assert.deepEqual(context.trackedGuideVoices.at(-1).srcs[0].playbackRate.events.map(event => event.slice(0, 2)),
    plainEvents.map(event => event.slice(0, 2)), 'no glide option, usual bend');
  ['bad', null, { fromMidi:NaN, sec:0.05 }, { fromMidi:60, sec:0 }].forEach(bad => {
    context.playGuitarNote(midi, 1, 5, 1, null, 1, { naturalDecay:true, glide:bad });
    assert.deepEqual(context.trackedGuideVoices.at(-1).srcs[0].playbackRate.events.map(event => event.slice(0, 2)),
      plainEvents.map(event => event.slice(0, 2)), 'an unusable glide is ignored');
  });
});

test('a glide option makes the classic piano buffer slide from the start pitch to its own pitch; without it the pitch stays exact', function(){
  [false, true].forEach(isFx => {
    const { context } = makeContext(0, isFx);
    context.appState.sympAmount = 0;
    context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:4 }));
    const midi = 65;
    const glide = { fromMidi:62, sec:0.07 };
    const ratio = Math.pow(2, (glide.fromMidi - midi) / 12);
    const voice = context.__audioHooks.buildClassicVoice(midi, 2, 1, 1, false, false, isFx, false, NaN, true, 1, glide);
    const events = voice.srcs[0].playbackRate.events.map(event => event.slice(0, 3));
    assert.equal(events.length, 2, 'the playback rate has a start and one ramp');
    assert.ok(events[0][0] === 'set' && Math.abs(events[0][1] - ratio) < 1e-9 && events[0][2] === 2, 'it starts at the start pitch ratio');
    assert.deepEqual(events[1], ['exponential', 1, 2 + glide.sec], 'it reaches its own pitch after the glide time');

    const plain = context.__audioHooks.buildClassicVoice(midi, 2, 1, 1, false, false, isFx, false, NaN, true, 1, null);
    assert.deepEqual(plain.srcs[0].playbackRate.events.map(event => event.slice(0, 3)), [['set', 1, 2]], 'without a glide the piano plays at exact pitch with no bend');

    context.appState.synthEngine = 'classic';
    context.playGuitarNote(midi, 1, 3, 1, 'slide', 1, { naturalDecay:true, glide:glide });
    const played = context.trackedGuideVoices.at(-1).srcs[0].playbackRate.events;
    assert.ok(Math.abs(played[0][1] - ratio) < 1e-9 && played[1][2] === 3 + glide.sec, 'playGuitarNote hands the glide to the classic voice');
  });
});

test('a slide keeps the ringing voice on its string and glides its pitch instead of plucking again; otherwise a fresh voice glides', function(){
  const { context, oscillators } = makeContext(0, false);
  context.appState.sympAmount = 0;
  const bufferDuration = 4;
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:bufferDuration }));
  let sources = 0;
  const createSource = context.actx.createBufferSource;
  context.actx.createBufferSource = function(){ sources++; return createSource.call(this); };
  const ratio = semis => Math.pow(2, semis / 12);
  const advance = (from, to, sec) => Math.abs(to - from) < 1e-9 ? sec * from : sec * (to - from) / Math.log(to / from);
  const hardStopAt = 20;
  const sec = 0.08;

  context.playGuitarNote(52, 1, 1, 1, null, 4, { naturalDecay:true, hardStopAt });
  const first = context.trackedGuideVoices.at(-1);
  const rate = first.srcs[0].playbackRate;
  const before = { sources, tracked:context.trackedGuideVoices.length, dampEvents:first.damp.gain.events.length };
  context.playGuitarNote(55, 1, 2, 0.6, 'slide', 4, { naturalDecay:true, hardStopAt, glide:{ fromMidi:52, sec } });
  assert.equal(sources, before.sources, 'a slide from the ringing note creates no new source');
  assert.equal(context.trackedGuideVoices.length, before.tracked, 'a slide adds no new guide voice');
  assert.equal(first.damp.gain.events.length, before.dampEvents, 'the ringing note is not damped by its own slide');
  assert.equal(rate.cancelAt, 2, 'automation from the slide time on is replaced');
  assert.deepEqual(rate.events.slice(-2), [['set', 1, 2], ['exponential', ratio(3), 2 + sec]], 'the ringing source glides from its pitch to the slide target');
  assert.equal(first.pitchMidi, 55, 'the voice now sounds the slide target');
  const upPos = (2 - 1) + advance(1, ratio(3), sec);
  assert.ok(Math.abs(first.end - (2 + sec + (bufferDuration - upPos) / ratio(3))) < 1e-9 && first.srcs[0].stopAt === first.end,
    'a slide up ends the KS buffer earlier, by the buffer left at the faster rate');

  context.playGuitarNote(53, 1, 3, 0.6, 'slide', 4, { naturalDecay:true, hardStopAt, glide:{ fromMidi:55, sec } });
  assert.equal(sources, before.sources, 'a chained slide keeps the same source');
  assert.deepEqual(rate.events.slice(-2), [['set', ratio(3), 3], ['exponential', ratio(1), 3 + sec]], 'a chained slide starts from the pitch the last slide reached');
  const downPos = upPos + (3 - (2 + sec)) * ratio(3) + advance(ratio(3), ratio(1), sec);
  assert.ok(Math.abs(first.end - (3 + sec + (bufferDuration - downPos) / ratio(1))) < 1e-9, 'the buffer end follows every rate change');

  context.playGuitarNote(50, 1, 3.5, 0.6, 'slide', 4, { naturalDecay:true, hardStopAt:3.8, glide:{ fromMidi:53, sec } });
  assert.ok(Math.abs(first.end - 3.815) < 1e-9 && first.srcs[0].stopAt === first.end, 'a slide down still stops at the loop boundary');
  assert.deepEqual(first.damp.gain.events.slice(-2), [['set', 1, 3.8], ['linear', 0, 3.8 + 0.01]], 'and fades out there instead of cutting');

  context.playGuitarNote(62, 1, 3.6, 0.6, 'slide', 4, { naturalDecay:true, hardStopAt, glide:{ fromMidi:60, sec } });
  assert.equal(sources, before.sources + 1, 'a slide whose start pitch is not ringing on that string plucks a fresh voice');
  const fresh = context.trackedGuideVoices.at(-1);
  assert.deepEqual(fresh.srcs[0].playbackRate.events.slice(0, 2), [['set', ratio(-2), 3.6], ['exponential', 1, 3.6 + sec]], 'the fresh voice glides from the start pitch');
  assert.equal(first.damp.gain.events.at(-1)[0], 'target', 'and damps the note that was ringing on that string');

  context.playGuitarNote(55, 1, 5, 1, null, 3);
  context.playGuitarNote(57, 1, 5.5, 0.6, 'slide', 3, { naturalDecay:true, hardStopAt, glide:{ fromMidi:55, sec } });
  assert.equal(sources, before.sources + 3, 'a gated (not natural) voice is not continued');
  context.playGuitarNote(59, 1, 6, 1, null, 2, { naturalDecay:true, hardStopAt });
  context.playGuitarNote(61, 1, 6.5, 0.6, 'slide', 2, { glide:{ fromMidi:59, sec } });
  assert.equal(sources, before.sources + 5, 'a gated slide (input-screen preview) plucks its own voice');
  context.playGuitarNote(64, 1, 7, 0.6, 'slide', 1, { naturalDecay:true, hardStopAt, glide:{ fromMidi:59, sec } });
  assert.equal(sources, before.sources + 6, 'a ringing note on another string is not continued');

  context.appState.synthEngine = 'classic';
  context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:bufferDuration }));
  context.playGuitarNote(52, 1, 10, 1, null, 5, { naturalDecay:true, hardStopAt });
  const classic = context.trackedGuideVoices.at(-1);
  const classicSources = sources;
  context.playGuitarNote(55, 1, 11, 0.6, 'slide', 5, { naturalDecay:true, hardStopAt, glide:{ fromMidi:52, sec } });
  assert.equal(sources, classicSources, 'a classic slide creates no new source');
  const classicRate = classic.srcs[0].playbackRate.events.slice(-2);
  assert.ok(classicRate[0][0] === 'set' && classicRate[0][1] === 1 && classicRate[0][2] === 11 &&
    classicRate[1][0] === 'exponential' && Math.abs(classicRate[1][1] - ratio(3)) < 1e-9 && classicRate[1][2] === 11 + sec,
    'the piano buffer glides to the slide target');
  assert.ok(Math.abs(classic.end - (11 + sec + (bufferDuration - 1 - advance(1, ratio(3), sec)) / ratio(3))) < 1e-9, 'the piano buffer end follows the faster rate');
});

test('a slur keeps the ringing voice and changes its pitch at once; without a ringing start note it is plucked softly', function(){
  const { context, oscillators } = makeContext(0, false);
  context.appState.sympAmount = 0;
  const bufferDuration = 4;
  context.__audioHooks.replaceGetKsBuffer(() => ({ duration:bufferDuration }));
  let sources = 0;
  const createSource = context.actx.createBufferSource;
  context.actx.createBufferSource = function(){ sources++; return createSource.call(this); };
  const ratio = semis => Math.pow(2, semis / 12);
  const hardStopAt = 20;

  context.playGuitarNote(52, 1, 1, 1, null, 4, { naturalDecay:true, hardStopAt });
  const first = context.trackedGuideVoices.at(-1);
  const rate = first.srcs[0].playbackRate;
  const baseSources = sources;
  let seen = rate.events.length;
  context.playGuitarNote(54, 1, 2, 0.6, 'slur', 4, { naturalDecay:true, hardStopAt, legatoFrom:52 });
  assert.equal(sources, baseSources, 'a hammer-on from the ringing note creates no new source');
  assert.equal(rate.cancelAt, 2, 'automation from the slur time on is replaced');
  assert.deepEqual(rate.events.slice(seen), [['set', ratio(2), 2]], 'the pitch jumps at once, with no glide');
  assert.equal(first.pitchMidi, 54);
  assert.ok(Math.abs(first.end - (2 + (bufferDuration - 1) / ratio(2))) < 1e-9, 'the KS buffer end follows the faster rate');

  seen = rate.events.length;
  context.playGuitarNote(52, 1, 3, 0.6, 'slur', 4, { naturalDecay:true, hardStopAt, legatoFrom:54 });
  assert.deepEqual(rate.events.slice(seen), [['set', 1, 3]], 'a pull-off goes back down on the same voice');
  seen = rate.events.length;
  context.playGuitarNote(55, 1, 3.5, 0.6, 'slide', 4, { naturalDecay:true, hardStopAt, glide:{ fromMidi:52, sec:0.08 } });
  assert.deepEqual(rate.events.slice(seen), [['set', 1, 3.5], ['exponential', ratio(3), 3.58]], 'a slide after a slur continues the same voice');
  assert.equal(sources, baseSources, 'the whole legato line stays on one source');

  context.playGuitarNote(57, 1, 4, 0.6, 'slur', 3, { naturalDecay:true, hardStopAt, legatoFrom:55 });
  assert.equal(sources, baseSources + 1, 'a slur with nothing ringing on its string is plucked');
  const plucked = context.trackedGuideVoices.at(-1).srcs[0].playbackRate.events;
  assert.ok(plucked[0][0] === 'set' && plucked[0][1] > 1 && plucked[0][1] < 1.01 && plucked[0][2] === 4, 'it starts with the small pluck bend, not from the earlier pitch');
  context.playGuitarNote(59, 1, 5, 1, null, 2, { naturalDecay:true, hardStopAt });
  context.playGuitarNote(61, 1, 5.5, 0.6, 'slur', 2, { legatoFrom:59 });
  assert.equal(sources, baseSources + 3, 'a gated slur (input-screen preview) plucks its own voice');
  context.playGuitarNote(62, 1, 6, 0.6, 'slur', 2, { naturalDecay:true, hardStopAt, legatoFrom:60 });
  assert.equal(sources, baseSources + 4, 'a slur whose start pitch is not ringing is plucked');

  context.appState.synthEngine = 'classic';
  context.__audioHooks.replaceGetPianoBuffer(() => ({ duration:bufferDuration }));
  context.playGuitarNote(52, 1, 10, 1, null, 5, { naturalDecay:true, hardStopAt });
  const classic = context.trackedGuideVoices.at(-1);
  const classicSources = sources;
  context.playGuitarNote(50, 1, 11, 0.6, 'slur', 5, { naturalDecay:true, hardStopAt, legatoFrom:52 });
  assert.equal(sources, classicSources, 'a classic pull-off creates no new source');
  assert.deepEqual(classic.srcs[0].playbackRate.events.at(-1), ['set', ratio(-2), 11], 'the piano buffer jumps to the slur pitch');
});

test('articulation profile separation and KS buffer cache keys distinguish apoyando, slur, harmonic, and normal notes', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks;

  const harm = hooks.getNaturalDecayProfile(64, 'harmonic', 1);
  const slur = hooks.getNaturalDecayProfile(64, 'slur', 1);
  const apo = hooks.getNaturalDecayProfile(64, 'apoyando', 1);
  const plain = hooks.getNaturalDecayProfile(64, false, 1);

  // harmonic t60High is longer than normal/slur/apoyando
  assert.ok(harm.t60High > plain.t60High, 'harmonic high-decay is longer than plain');
  assert.ok(harm.t60High > slur.t60High, 'harmonic high-decay is longer than slur');
  assert.ok(slur.t60High < plain.t60High, 'slur high-decay is shorter than plain');

  // warmKsCache warms slur and harmonic with appropriate keys
  const calls = [];
  hooks.replaceGetKsBuffer((midi, art, str) => calls.push([midi, art, str]));
  hooks.warmKsCache({
    type: 'structured', capo: 0,
    measures: [{ beats: [
      { midi: 64, str: 1, articulation: 'harmonic' },
      { midi: 62, str: 2, articulation: 'slur' },
      { midi: 60, str: 3, articulation: 'apoyando' },
      { midi: 55, str: 4 }
    ] }]
  });
  assert.deepEqual(calls, [
    [64, 'harmonic', 1],
    [62, 'slur', 2],
    [60, true, 3],
    [55, false, 4]
  ], 'warmKsCache tags harmonic, slur, apoyando, and plain separately');

  // getKsBuffer cache separation
  const c2 = makeContext(0).context;
  const bHarm = c2.__audioHooks.getKsBuffer(64, 'harmonic', 1);
  const bSlur = c2.__audioHooks.getKsBuffer(64, 'slur', 1);
  const bApo = c2.__audioHooks.getKsBuffer(64, true, 1);
  const bPlain = c2.__audioHooks.getKsBuffer(64, false, 1);
  assert.notEqual(bHarm, bSlur);
  assert.notEqual(bHarm, bApo);
  assert.notEqual(bHarm, bPlain);
  assert.notEqual(bSlur, bApo);
  assert.notEqual(bSlur, bPlain);
  assert.notEqual(bApo, bPlain);

  // harmonic KS buffer is attenuated relative to plain plucked note and higher nodes are gentler
  function sustainRmsBuf(buf){
    const d = buf.getChannelData(0);
    const i0 = Math.floor(48000 * 0.02), i1 = Math.floor(48000 * 0.25);
    let sq = 0;
    for (let i = i0; i < i1; i++) sq += d[i] * d[i];
    return Math.sqrt(sq / (i1 - i0));
  }
  assert.equal(c2.STRINGS[0].str, 1, 'test STRINGS matches app 1st-to-6th string indexing');
  assert.equal(c2.STRINGS[0].midi, 64, '1st string open MIDI is 64 (E4)');
  const rmsPlain76 = sustainRmsBuf(c2.__audioHooks.getKsBuffer(76, false, 1));
  const rmsHarm76 = sustainRmsBuf(c2.__audioHooks.getKsBuffer(76, 'harmonic', 1));
  const rmsHarm83 = sustainRmsBuf(c2.__audioHooks.getKsBuffer(83, 'harmonic', 1));
  assert.ok(rmsHarm76 < rmsPlain76 * 0.78, 'harmonic KS buffer RMS is softer than normal plucked note at the same pitch');
  assert.ok(rmsHarm83 < rmsHarm76, 'higher-pitched harmonic (MIDI 83) is softer than lower-pitched harmonic (MIDI 76)');

  // same-string reattack damps harmonics more gently than normal notes
  c2.appState.sympAmount = 0;
  c2.playGuitarNote(76, 1.0, 1.0, 1.0, 'harmonic', 1, { naturalDecay:true });
  const harmVoice = c2.trackedGuideVoices.at(-1);
  assert.equal(harmVoice.harmonic, true, 'voice record marks harmonic notes');
  c2.playGuitarNote(64, 1.0, 1.5, 1.0, null, 1, { naturalDecay:true });
  const plainVoice = c2.trackedGuideVoices.at(-1);
  assert.equal(plainVoice.harmonic, false, 'voice record marks normal notes as non-harmonic');
  const harmDamp = harmVoice.damp.gain.events.find(e => e[0] === 'target' && e[2] === 1.5);
  c2.playGuitarNote(64, 1.0, 2.0, 1.0, null, 1, { naturalDecay:true });
  const plainDamp = plainVoice.damp.gain.events.find(e => e[0] === 'target' && e[2] === 2.0);
  assert.ok(harmDamp && plainDamp && harmDamp[3] > plainDamp[3] * 2, 'same-string reattack damps harmonic voice with a gentler tau than normal notes');
});

test('string stiffness dispersion filter preserves finite samples and fundamental pitch period', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks;

  const sr = 48000;
  const f = 220;
  const des = hooks.ksDesign(sr, f, 6, 0.6, -0.28);
  assert.equal(des.D, -0.28);
  assert.ok(Number.isFinite(des.C) && Number.isFinite(des.N) && des.N >= 2);

  [ { midi: 45, str: 5 }, { midi: 59, str: 2 }, { midi: 64, str: 1 } ].forEach(function(item){
    const buf = hooks.renderKsString(context.actx, item.midi, false, item.str);
    const data = buf.getChannelData(0);
    assert.ok(data.length > sr * 1.0);
    let finite = true;
    for (let i = 0; i < data.length; i++){
      if (!Number.isFinite(data[i])){ finite = false; break; }
    }
    assert.ok(finite, 'dispersed samples are finite for midi ' + item.midi + ' on string ' + item.str);

    const freq = 440 * Math.pow(2, (item.midi - 69) / 12);
    const expectedPeriod = sr / freq;
    let maxCorr = -1, bestLag = 0;
    const minLag = Math.floor(expectedPeriod * 0.95);
    const maxLag = Math.ceil(expectedPeriod * 1.05);
    const offset = Math.floor(sr * 0.03);
    const windowLen = Math.floor(expectedPeriod * 4);
    for (let lag = minLag; lag <= maxLag; lag++){
      let corr = 0;
      for (let j = 0; j < windowLen; j++){
        corr += data[offset + j] * data[offset + j + lag];
      }
      if (corr > maxCorr){
        maxCorr = corr;
        bestLag = lag;
      }
    }
    assert.ok(Math.abs(bestLag - expectedPeriod) <= 1.5, 'detected period ' + bestLag + ' matches expected ' + expectedPeriod);
  });
});

test('body modes gain initializes and updates with DRY_BODY_RATIO in dry mode and full ratio in concert hall mode', function(){
  const ctxOn = makeContext(0, true).context;
  ctxOn.__audioHooks.ensureAudioCtx();
  const modesOn = ctxOn.__audioHooks.getBodyModes();
  assert.ok(modesOn.length >= 7, 'body modes configured with enhanced 7 modes');
  modesOn.forEach(function(m){
    assert.ok(Math.abs(m.gain.gain.value - 1.0 * m.level * ctxOn.appState.bodyAmount) < 1e-6);
  });

  ctxOn.appState.acousticFx = false;
  ctxOn.__audioHooks.updateAudioFxRouting();
  const dryRatio = ctxOn.__audioHooks.DRY_BODY_RATIO;
  assert.ok(dryRatio > 0 && dryRatio < 1);
  modesOn.forEach(function(m){
    assert.ok(Math.abs(m.gain.gain.last[1] - dryRatio * m.level * ctxOn.appState.bodyAmount) < 1e-6);
  });

  const ctxOff = makeContext(0, false).context;
  ctxOff.__audioHooks.ensureAudioCtx();
  const modesOff = ctxOff.__audioHooks.getBodyModes();
  modesOff.forEach(function(m){
    assert.ok(Math.abs(m.gain.gain.value - dryRatio * m.level * ctxOff.appState.bodyAmount) < 1e-6);
  });
});

test('classic piano engine disables sympathetic resonance and sets body modes gain to 0', function(){
  const { context, oscillators } = makeContext(0, true);
  context.appState.synthEngine = 'classic';
  context.__audioHooks.ensureAudioCtx();
  const modes = context.__audioHooks.getBodyModes();
  assert.ok(modes.length >= 7);
  modes.forEach(function(m){
    assert.equal(m.gain.gain.value, 0, 'initial body mode gain is 0 in classic engine');
  });

  context.appState.acousticFx = true;
  context.__audioHooks.updateAudioFxRouting();
  modes.forEach(function(m){
    assert.equal(m.gain.gain.last[1], 0, 'body mode gain remains 0 after updateAudioFxRouting in classic engine');
  });

  const oscCountBefore = oscillators.length;
  context.__audioHooks.addSympatheticResonance(64, 1, 1, 1);
  assert.equal(oscillators.length, oscCountBefore, 'no sympathetic resonance oscillators are created in classic engine');
});

test('KS and classic register curves have no abrupt level cliffs across MIDI 54->55 and 64->65', function(){
  const { context } = makeContext(0, false);
  const hooks = context.__audioHooks;
  const sr = 48000;
  function sustainRms(midi, str){
    const buf = hooks.renderKsString(context.actx, midi, false, str).getChannelData(0);
    const i0 = Math.floor(sr * 0.02), i1 = Math.floor(sr * 0.25);
    let sq = 0;
    for (let i = i0; i < i1; i++) sq += buf[i] * buf[i];
    return Math.sqrt(sq / (i1 - i0));
  }
  const dbDiff = (a, b) => Math.abs(20 * Math.log10(a / b));
  assert.ok(dbDiff(sustainRms(54, 4), sustainRms(55, 3)) < 0.35, 'no level cliff between F#3 (MIDI 54) and G3 (MIDI 55)');
  assert.ok(dbDiff(sustainRms(64, 1), sustainRms(65, 1)) < 0.35, 'no level cliff between E4 (MIDI 64) and F4 (MIDI 65)');

  function pianoRms(midi){
    const buf = hooks.renderPianoNote(context.actx, midi).getChannelData(0);
    const i0 = Math.floor(sr * 0.02), i1 = Math.floor(sr * 0.25);
    let sq = 0;
    for (let i = i0; i < i1; i++) sq += buf[i] * buf[i];
    return Math.sqrt(sq / (i1 - i0));
  }
  assert.ok(dbDiff(pianoRms(54), pianoRms(55)) < 0.5, 'no piano level cliff between MIDI 54 and 55');
  assert.ok(dbDiff(pianoRms(64), pianoRms(65)) < 0.5, 'no piano level cliff between MIDI 64 and 65');
});

// 피아노 버퍼 검사용: 창 하나의 크기 스펙트럼(해닝 창, 2의 거듭제곱 길이 FFT)
function spectrum(data, sr, start, size){
  const re = new Float64Array(size), im = new Float64Array(size), i0 = Math.floor(start * sr);
  for (let i = 0; i < size; i++) re[i] = (data[i0 + i] || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
  for (let i = 1, j = 0; i < size; i++){
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j){ [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= size; len <<= 1){
    const ang = -2 * Math.PI / len;
    for (let s = 0; s < size; s += len){
      for (let k = 0; k < len / 2; k++){
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k), a = s + k, b = a + len / 2;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
  const power = new Float64Array(size / 2);
  for (let k = 0; k < size / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
  return { power, hz: k => k * sr / size };
}

test('piano partials sit at the stretched frequencies of the inharmonicity rule, not at integer multiples', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks, P = hooks.PIANO, sr = 48000, midi = 48;
  const data = hooks.renderPianoNote(context.actx, midi).getChannelData(0);
  const f0 = 440 * Math.pow(2, (midi - 69) / 12);
  const B = P.inharmonic.base * Math.pow(2, Math.max(0, midi - P.inharmonic.knee) / P.inharmonic.octave);
  const spec = spectrum(data, sr, 0.05, 65536);
  [10, 12, 14].forEach(k => {
    const stretched = k * f0 * Math.sqrt(1 + B * k * k), harmonic = k * f0;
    let best = -1, bestHz = 0;
    for (let i = Math.floor((harmonic - 0.4 * f0) * 65536 / sr); i <= Math.ceil((harmonic + 0.4 * f0) * 65536 / sr); i++){
      if (spec.power[i] > best){ best = spec.power[i]; bestHz = spec.hz(i); }
    }
    assert.ok(Math.abs(bestHz - stretched) < 1.5, 'partial ' + k + ' peaks at its stretched frequency (' + bestHz.toFixed(1) + ' Hz vs ' + stretched.toFixed(1) + ')');
    assert.ok(Math.abs(stretched - harmonic) > 3, 'partial ' + k + ' is measurably away from the integer multiple');
  });
});

test('piano brightness does not collapse in the bass: every register keeps energy above 1 kHz', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks, sr = 48000;
  const centroids = [40, 52, 64].map(midi => {
    const spec = spectrum(hooks.renderPianoNote(context.actx, midi).getChannelData(0), sr, 0.01, 8192);
    let total = 0, high = 0, weighted = 0;
    for (let k = 1; k < spec.power.length; k++){
      total += spec.power[k]; weighted += spec.hz(k) * spec.power[k];
      if (spec.hz(k) >= 1000) high += spec.power[k];
    }
    assert.ok(10 * Math.log10(high / total) > -25, 'MIDI ' + midi + ' keeps energy above 1 kHz (' + (10 * Math.log10(high / total)).toFixed(1) + ' dB)');
    return weighted / total;
  });
  assert.ok(Math.max(...centroids) / Math.min(...centroids) < 1.8, 'brightness stays in one range from E2 to E4 (centroids ' + centroids.map(Math.round).join(', ') + ' Hz)');
});

test('mid piano notes fall quickly and then keep a long quiet tail', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks, sr = 48000;
  const data = hooks.renderPianoNote(context.actx, 64).getChannelData(0);
  const level = (t0, t1) => { let sq = 0; for (let i = Math.floor(t0 * sr); i < Math.floor(t1 * sr); i++) sq += data[i] * data[i]; return 10 * Math.log10(sq / ((t1 - t0) * sr)); };
  const firstDrop = level(0.05, 0.3) - level(1.05, 1.3);
  const laterDrop = level(2.05, 2.3) - level(3.05, 3.3);
  assert.ok(firstDrop > 2 * laterDrop, 'the first second falls ' + firstDrop.toFixed(1) + ' dB, a later second only ' + laterDrop.toFixed(1) + ' dB');
});

test('piano buffers are deterministic, finite, and normalized to the register level rule', function(){
  const { context } = makeContext(0);
  const hooks = context.__audioHooks, L = hooks.PIANO_LEVEL, sr = 48000;
  [40, 60, 79].forEach(midi => {
    const a = hooks.renderPianoNote(context.actx, midi).getChannelData(0);
    const b = hooks.renderPianoNote(context.actx, midi).getChannelData(0);
    assert.equal(a.length, Math.floor(sr * hooks.PIANO.duration), 'MIDI ' + midi + ' buffer has the configured length');
    let same = true, finite = true, peak = 0, sq = 0;
    for (let i = 0; i < a.length; i++){
      if (a[i] !== b[i]) same = false;
      if (!Number.isFinite(a[i])) finite = false;
      peak = Math.max(peak, Math.abs(a[i]));
    }
    for (let i = 0; i < Math.floor(sr * 0.25); i++) sq += a[i] * a[i];
    assert.ok(same, 'MIDI ' + midi + ' renders the same buffer every time');
    assert.ok(finite && peak <= 1, 'MIDI ' + midi + ' samples are finite and within full scale');
    const expected = L.rms * Math.pow(10, L.liftDb * Math.max(0, Math.min(1, (midi - L.from) / L.span)) / 20);
    const rms = Math.sqrt(sq / Math.floor(sr * 0.25));
    assert.ok(Math.abs(20 * Math.log10(rms / expected)) < 1, 'MIDI ' + midi + ' early level follows the register rule');
  });
});

process.stdout.write('1..' + checks + '\n');
