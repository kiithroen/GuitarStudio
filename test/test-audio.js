'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const parser = require('../src/parser.js');

const guideSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'guide.js'), 'utf8');
const samplerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'sampler.js'), 'utf8');
const audioSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'audio.js'), 'utf8');
// 마스터 리미터와 음원 표는 app-state.js 의 공통 정의다. 화면에서처럼 audio.js 앞에 그 부분만 같이 싣는다.
const appStateSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-state.js'), 'utf8');
const limiterMatch = appStateSource.match(/\n  function createMasterLimiter\(ctx\)\{[\s\S]*?\n  \}\n/);
assert.ok(limiterMatch, 'app-state.js defines createMasterLimiter');
const engineMatch = appStateSource.match(/\n  var SYNTH_ENGINES = [\s\S]*?\n  function sampledFallbackEngine\(engine\)\{[^\n]*\}\n/);
assert.ok(engineMatch, 'app-state.js defines SYNTH_ENGINES through sampledFallbackEngine');
const limiterSource = limiterMatch[0] + engineMatch[0];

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
      createBuffer(channels, length){
        const data = Array.from({ length:channels }, () => new Float32Array(length));
        return { getChannelData(index){ return data[index]; } };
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
    setTimeout, clearTimeout,
    console
  };
  vm.createContext(context);
  vm.runInContext(guideSource + '\n' + limiterSource + '\n' + samplerSource + '\n' + audioSource +'\nthis.__audioHooks = { addSympatheticResonance, warmKsCache, buildKsVoice, buildClassicVoice, buildSampledVoice, GuitarSampler, getClassicPeriodicWave, renderKsString, getNaturalDecayProfile, ksDesign, ksArticulationKey, getKsBuffer: function(midi, art, str){ return getKsBuffer(midi, art, str); }, getBodyModes: function(){ return bodyModes; }, DRY_BODY_RATIO: DRY_BODY_RATIO, BODY_MODES: BODY_MODES, legacyToneDuration, dampSameStringVoices, trackGuideVoice, stopGuitarNotes, ensureAudioCtx, updateAudioFxRouting, updateGuitarVolume, scheduleMetronomeClick, getBuses: function(){ return { guitarBus, clickBus }; }, getFxNodes: function(){ return { dryGainNode, wetGainNode }; }, replaceGetKsBuffer: function(fn){ getKsBuffer = fn; } };', context);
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

test('warm cache skips classic engine and keeps the 64-note limit', function(){
  const { context } = makeContext(0);
  const calls = [];
  context.__audioHooks.replaceGetKsBuffer((midi, apo, str) => calls.push([midi, apo, str]));
  const beat = n => ({ midi: 40 + n, str: (n % 6) + 1 });
  context.appState.synthEngine = 'classic';
  context.__audioHooks.warmKsCache({ type: 'structured', measures: [{ chord: '', beats: [beat(0)] }] });
  assert.equal(calls.length, 0);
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

test('classic natural envelope uses the shared KS profile and never gates at nominal duration', function(){
  [false, true].forEach(isFx => {
    const { context, filters } = makeContext(0, isFx);
    const profile = context.__audioHooks.getNaturalDecayProfile(40, true, 6);
    const voice = context.__audioHooks.buildClassicVoice(40, 1, 0.125, 1, true, true, isFx,
      true, NaN, true, 6);
    const events = voice.out.gain.events;
    assert.equal(voice.stopAt, 1 + profile.duration, 'classic natural source uses the same profile lifetime');
    assert.equal(events.some(event => event[0] === 'target' && event[2] === 1.125), false,
      'classic natural mode has no note-off gate at the written length');
    assert.ok(events.some(event => event[0] === 'linear' && event[1] === 0 && event[2] === voice.stopAt),
      'classic natural envelope fades only at its natural lifetime');
    assert.ok(filters[0].frequency.events.at(-1)[2] > 1.125, 'classic filter contour remains independent of nominal length');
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
  const { context, oscillators } = makeContext(0, false);
  context.appState.synthEngine = 'classic';
  context.appState.sympAmount = 0;
  context.scheduleBeatGuide(parsed.measures[0].beats[0], {
    startTime:1, slotDuration:0.5, measures:parsed.measures, maxDurationSlots:4, capo:2
  });
  const first = context.trackedGuideVoices.find(voice => !voice.symp);
  const expectedFrequency = 440 * Math.pow(2, (62 - 69) / 12);
  assert.ok(Math.abs(oscillators[0].frequency.events[0][1] - expectedFrequency) < 1e-9,
    'classic natural guide receives the capo-adjusted pitch exactly once');
  context.scheduleBeatGuide(parsed.measures[0].beats[1], {
    startTime:1.5, slotDuration:0.5, measures:parsed.measures, maxDurationSlots:4, capo:2
  });
  assert.ok(Math.abs(first.end - 1.515) < 1e-9, 'parsed whole-beat rest stops the previously sounding natural note');
});

test('exact classic tone decay is preserved independently from the natural note-off release', function(){
  const { context, filters } = makeContext(0);
  const exact = context.__audioHooks.buildClassicVoice(64, 1, 0.2, 1, false, false, false, true);
  const regular = context.__audioHooks.buildClassicVoice(64, 1, 0.2, 1, false, false, false, false);
  assert.ok(Math.abs(exact.toneDuration - 0.2) < 1e-9);
  assert.ok(Math.abs(exact.stopAt - 1.23) < 1e-9);
  assert.ok(Math.abs(regular.stopAt - 1.23) < 1e-9);
  assert.ok(exact.out.gain.events.some(event => event[0] === 'target' && event[2] === 1.2 && event[3] === 0.035));
  assert.equal(filters[0].frequency.events.at(-1)[2], 1 + 0.2 * 0.85);
});

test('classic low bass cutoff floors apply only below midi 55 in hall and dry modes', function(){
  [40, 41, 43].forEach(midi => {
    [true, false].forEach(isFx => {
      const { context, filters } = makeContext(0, isFx);
      context.__audioHooks.buildClassicVoice(midi, 1, 0.5, 1, true, false, isFx, false);
      const events = filters[0].frequency.events;
      assert.ok(events[0][1] >= 1200, 'bass attack stays at or above 1200Hz for MIDI ' + midi);
      assert.ok(events[1][1] >= 600, 'bass decay stays at or above 600Hz for MIDI ' + midi);
    });
  });
  const { context, filters } = makeContext(0, false);
  context.__audioHooks.buildClassicVoice(55, 1, 0.5, 1, false, false, false, false);
  const expected = 440 * Math.pow(2, (55 - 69) / 12) * 3;
  assert.ok(Math.abs(filters[0].frequency.events[1][1] - expected) < 1e-9, 'MIDI 55 retains its original dry decay cutoff');
});

test('short exact classic notes keep legacy tone span while hard stop closes damp within 15ms', function(){
  const { context, filters } = makeContext(0, true);
  const voice = context.__audioHooks.buildClassicVoice(40, 1, 0.125, 1, true, false, true, true, 1.2);
  assert.equal(voice.toneDuration, 0.35, 'exact note uses the legacy minimum tone span');
  assert.ok(voice.stopAt <= 1.215, 'hard source boundary is at most 15ms after hardStopAt');
  assert.ok(filters[0].frequency.events[1][2] > 1.125, 'tone filter envelope continues beyond short written note-off');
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

test('a glide option makes the classic oscillators slide from the start pitch to their own pitch; without it the pluck bend stays', function(){
  [false, true].forEach(isFx => {
    const { context } = makeContext(0, isFx);
    context.appState.sympAmount = 0;
    const midi = 65;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const glide = { fromMidi:62, sec:0.07 };
    const ratio = Math.pow(2, (glide.fromMidi - midi) / 12);
    const voice = context.__audioHooks.buildClassicVoice(midi, 2, 1, 1, false, false, isFx, false, NaN, true, 1, glide);
    [1, 2, 3].forEach((multiple, index) => {
      const target = freq * multiple;
      const events = voice.srcs[index].frequency.events.map(event => event.slice(0, 3));
      assert.equal(events.length, 2, 'oscillator ' + (index + 1) + ' has a start and one ramp');
      assert.equal(events[0][0], 'set');
      assert.ok(Math.abs(events[0][1] - target * ratio) < 1e-9, 'oscillator ' + (index + 1) + ' starts at its own pitch times the ratio');
      assert.equal(events[0][2], 2);
      assert.deepEqual(events[1], ['exponential', target, 2 + glide.sec], 'oscillator ' + (index + 1) + ' ends at its own pitch after the glide time');
    });

    const plain = context.__audioHooks.buildClassicVoice(midi, 2, 1, 1, false, false, isFx, false, NaN, true, 1, null);
    const bend = plain.srcs[0].frequency.events;
    assert.equal(bend.length, 1, 'without a glide o1 has only one frequency event');
    assert.equal(bend[0][0], 'set');
    assert.ok(Math.abs(bend[0][1] - freq) < 1e-9, 'without a glide o1 starts and stays at exact piano pitch');
    assert.equal(plain.srcs[1].frequency.events.length, 1, 'o2 has no ramp without a glide');
    assert.equal(plain.srcs[2].frequency.events.length, 1, 'o3 has no ramp without a glide');

    context.appState.synthEngine = 'classic';
    context.playGuitarNote(midi, 1, 3, 1, 'slide', 1, { naturalDecay:true, glide:glide });
    const played = context.trackedGuideVoices.at(-1).srcs[0].frequency.events;
    assert.ok(Math.abs(played[0][1] - freq * ratio) < 1e-9 && played[1][2] === 3 + glide.sec, 'playGuitarNote hands the glide to the classic voice');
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
  context.playGuitarNote(52, 1, 10, 1, null, 5, { naturalDecay:true, hardStopAt });
  const classic = context.trackedGuideVoices.at(-1);
  const oscillatorCount = oscillators.length;
  context.playGuitarNote(55, 1, 11, 0.6, 'slide', 5, { naturalDecay:true, hardStopAt, glide:{ fromMidi:52, sec } });
  assert.equal(oscillators.length, oscillatorCount, 'a classic slide creates no new oscillators');
  const freq = 440 * Math.pow(2, (52 - 69) / 12);
  classic.srcs.forEach((oscillator, index) => {
    const events = oscillator.frequency.events.slice(-2);
    assert.ok(events[0][0] === 'set' && Math.abs(events[0][1] - freq * (index + 1)) < 1e-9 && events[0][2] === 11 &&
      events[1][0] === 'exponential' && Math.abs(events[1][1] - freq * (index + 1) * ratio(3)) < 1e-9 && events[1][2] === 11 + sec,
      'classic oscillator ' + (index + 1) + ' glides to the slide target');
  });

  const sampler = context.__audioHooks.GuitarSampler;
  sampler.setInstrumentBuffers('guitar', [{ midi:49, buffer:{ duration:3 } }]);
  context.appState.synthEngine = 'sampled-guitar';
  context.playGuitarNote(52, 1, 12, 1, null, 6, { naturalDecay:true, hardStopAt });
  const sampled = context.trackedGuideVoices.at(-1);
  const sampledSources = sources;
  context.playGuitarNote(55, 1, 13, 0.6, 'slide', 6, { naturalDecay:true, hardStopAt, glide:{ fromMidi:52, sec } });
  assert.equal(sources, sampledSources, 'a sampled slide creates no new source');
  const sampledRate = sampled.srcs[0].playbackRate.events.slice(-2);
  assert.ok(sampledRate[0][0] === 'set' && Math.abs(sampledRate[0][1] - ratio(3)) < 1e-9 && sampledRate[0][2] === 13 &&
    sampledRate[1][0] === 'exponential' && Math.abs(sampledRate[1][1] - ratio(6)) < 1e-9 && sampledRate[1][2] === 13 + sec,
    'the sampled source glides from its shifted rate to the slide target');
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
  context.playGuitarNote(52, 1, 10, 1, null, 5, { naturalDecay:true, hardStopAt });
  const classic = context.trackedGuideVoices.at(-1);
  const oscillatorCount = oscillators.length;
  context.playGuitarNote(50, 1, 11, 0.6, 'slur', 5, { naturalDecay:true, hardStopAt, legatoFrom:52 });
  assert.equal(oscillators.length, oscillatorCount, 'a classic pull-off creates no new oscillators');
  const freq = 440 * Math.pow(2, (52 - 69) / 12);
  classic.srcs.forEach((oscillator, index) => {
    const last = oscillator.frequency.events.at(-1);
    assert.ok(last[0] === 'set' && Math.abs(last[1] - freq * (index + 1) * ratio(-2)) < 1e-9 && last[2] === 11, 'classic oscillator ' + (index + 1) + ' jumps to the slur pitch');
  });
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

  const fakeCtxA = { createPeriodicWave(real, imag){ return { imag: Array.from(imag) }; } };
  const fakeCtxB = { createPeriodicWave(real, imag){ return { imag: Array.from(imag) }; } };
  const w72First = context.__audioHooks.getClassicPeriodicWave(fakeCtxA, 72);
  const w83After72 = context.__audioHooks.getClassicPeriodicWave(fakeCtxA, 83);
  const w83First = context.__audioHooks.getClassicPeriodicWave(fakeCtxB, 83);
  assert.notEqual(w72First.imag.length, w83After72.imag.length, 'same-octave notes (MIDI 72 vs 83) do not collide in PeriodicWave cache');
  assert.deepEqual(w83After72.imag, w83First.imag, 'PeriodicWave spectrum for MIDI 83 is deterministic regardless of playback order');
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

  const c54 = hooks.buildClassicVoice(54, 1, 0.5, 1, true, false, true, false, NaN, true, 4, null);
  const c55 = hooks.buildClassicVoice(55, 1, 0.5, 1, false, false, true, false, NaN, true, 3, null);
  const peak54 = c54.out.gain.events.find(e => e[0] === 'linear')[1];
  const peak55 = c55.out.gain.events.find(e => e[0] === 'linear')[1];
  assert.ok(dbDiff(peak54, peak55) < 0.35, 'classic peakGain has no abrupt cliff between MIDI 54 and 55');
  const freq55 = 440 * Math.pow(2, (55 - 69) / 12);
  assert.ok(Math.abs(c55.srcs[1].frequency.events[0][1] - freq55 * 2) < 1e-9, 'classic o2 uses exact 2x harmonic without beating detune');
  const fakeCtx = { createPeriodicWave(real, imag){ return { imag: Array.from(imag) }; } };
  const wave55 = hooks.getClassicPeriodicWave(fakeCtx, 55);
  assert.equal(wave55.imag[2], 0, 'PeriodicWave omits 2nd harmonic handled by o2');
  assert.equal(wave55.imag[3], 0, 'PeriodicWave omits 3rd harmonic handled by o3');
});

test('sampled-piano selects nearest sample with playbackRate, falls back when unloaded, and honors stop/glide/routing rules', function(){
  const { context, oscillators } = makeContext(0, true);
  const hooks = context.__audioHooks;
  const sampler = hooks.GuitarSampler;

  assert.equal(sampler.getStatus('piano'), 'idle', 'sampler starts idle with no eager load');
  assert.equal(sampler.getSampleForNote('piano', 60), null, 'unloaded sampler returns null');

  // 미로드(또는 에러) 상태에서 sampled-piano 재생 시 classic 오실레이터로 폴백하고 idle이면 preload를 시도
  let preloadCalls = 0;
  const origPreload = sampler.preload;
  sampler.preload = function(inst, ctx){ preloadCalls++; return Promise.resolve(false); };
  context.appState.synthEngine = 'sampled-piano';
  context.__audioHooks.ensureAudioCtx();
  const modes = hooks.getBodyModes();
  modes.forEach(function(m){
    assert.equal(m.gain.gain.value, 0, 'body modes stay disabled for sampled-piano');
  });
  const oscBeforeFallback = oscillators.length;
  context.playGuitarNote(64, 0.5, 1.0, 1.0, null, 1, { naturalDecay: true });
  assert.equal(preloadCalls, 1, 'playing sampled-piano while idle triggers preload');
  assert.equal(oscillators.length - oscBeforeFallback, 3, 'unloaded sampled-piano falls back to classic 3-oscillator voice');

  // error 상태에서도 classic으로 폴백하고 무한 재시도를 하지 않음
  sampler.setInstrumentStatus('piano', 'error');
  const oscBeforeErrorFallback = oscillators.length;
  context.playGuitarNote(64, 0.5, 2.0, 1.0, null, 1, { naturalDecay: true });
  assert.equal(preloadCalls, 1, 'error state does not trigger repeated preload on every note');
  assert.equal(oscillators.length - oscBeforeErrorFallback, 3, 'error sampled-piano falls back to classic voice');
  sampler.preload = origPreload;

  // 가짜 샘플 버퍼 주입 후 최근접 샘플 매칭·playbackRate·glide·hardStopAt·stopGuitarNotes 검증
  const buf60 = { duration: 2.5, id: 'C3' };
  const buf67 = { duration: 2.2, id: 'G3' };
  sampler.setInstrumentBuffers('piano', [
    { midi: 60, buffer: buf60 },
    { midi: 67, buffer: buf67 }
  ]);
  assert.equal(sampler.isReady('piano'), true, 'sampler reports ready when buffers are populated');
  const s62 = sampler.getSampleForNote('piano', 62);
  assert.equal(s62.sampleMidi, 60, 'MIDI 62 picks nearest sample C3 (60)');
  assert.ok(Math.abs(s62.playbackRate - Math.pow(2, 2 / 12)) < 1e-9, 'playbackRate shifts up by 2 semitones');
  const s64 = sampler.getSampleForNote('piano', 64);
  assert.equal(s64.sampleMidi, 67, 'MIDI 64 picks nearest sample G3 (67)');
  assert.ok(Math.abs(s64.playbackRate - Math.pow(2, -3 / 12)) < 1e-9, 'playbackRate shifts down by 3 semitones');

  const oscBeforeSample = oscillators.length;
  const glideVoice = hooks.buildSampledVoice('piano', 64, 1.0, 1.0, 1.0, false, false, true, false, 1.5, true, 1, { fromMidi: 62, sec: 0.05 });
  assert.ok(glideVoice && glideVoice.srcs.length === 1, 'buildSampledVoice creates one AudioBufferSourceNode');
  assert.equal(oscillators.length, oscBeforeSample, 'sampled-piano does not create fallback oscillators when ready');
  const rateEvents = glideVoice.srcs[0].playbackRate.events;
  assert.equal(rateEvents[0][0], 'set');
  assert.ok(Math.abs(rateEvents[0][1] - s64.playbackRate * Math.pow(2, -2 / 12)) < 1e-9, 'slide starts from shifted source pitch');
  assert.equal(rateEvents[1][0], 'exponential');
  assert.ok(Math.abs(rateEvents[1][1] - s64.playbackRate) < 1e-9, 'slide arrives at target sample playbackRate');
  assert.ok(glideVoice.stopAt <= 1.515 + 1e-9, 'hardStopAt bounds sampled voice stop time');

  // playGuitarNote + stopGuitarNotes(when) 조기 정리 및 공명현 비활성화
  context.playGuitarNote(62, 1.5, 3.0, 1.0, null, 2, { naturalDecay: true });
  const activeSampled = context.trackedGuideVoices.at(-1);
  assert.equal(oscillators.length, oscBeforeSample, 'sampled-piano skips sympathetic resonance oscillators');
  hooks.stopGuitarNotes(3.2);
  assert.ok(activeSampled.end <= 3.22, 'stopGuitarNotes cuts sampled voice early');

  // warmKsCache는 sampled-piano에서 KS 버퍼를 만들지 않고 preload를 호출
  let ksCalls = 0;
  let warmPreloadCalls = 0;
  hooks.replaceGetKsBuffer(function(){ ksCalls++; return { duration: 1 }; });
  sampler.preload = function(){ warmPreloadCalls++; return Promise.resolve(true); };
  hooks.warmKsCache({ type: 'structured', capo: 0, measures: [{ chord: '', beats: [{ kind: 'note', midi: 60 }] }] });
  assert.equal(ksCalls, 0, 'warmKsCache skips KS synthesis in sampled-piano');
  assert.equal(warmPreloadCalls, 1, 'warmKsCache triggers sampler preload in sampled-piano');
});

test('sampled-guitar covers the guitar range, falls back to KS while unloaded, and warms KS only until samples are ready', function(){
  const { context, oscillators } = makeContext(0, true);
  const hooks = context.__audioHooks;
  const sampler = hooks.GuitarSampler;
  const parser = require('../src/parser.js');
  const notation = require('../src/notation.js');

  // 샘플 목록: 개방현 최저음부터 1번 줄 MAX_FRET 프렛에 카포 최대까지 모든 음이 1반음 안쪽 샘플을 갖고, 파일 이름은 그 음의 플랫 표기다
  const samples = sampler.INSTRUMENTS.guitar.samples;
  const openMidis = parser.STRINGS.map(string => string.midi);
  const low = Math.min.apply(null, openMidis);
  const high = Math.max.apply(null, openMidis) + notation.MAX_FRET + parser.getSongCapo({ capo: Number.MAX_SAFE_INTEGER });
  for (let midi = low; midi <= high; midi++){
    const nearest = Math.min.apply(null, samples.map(entry => Math.abs(entry[0] - midi)));
    assert.ok(nearest <= 1, 'guitar sample within one semitone of MIDI ' + midi);
  }
  samples.forEach(entry => assert.equal(entry[1], parser.noteNameForMidi(entry[0], true), 'guitar sample file name matches MIDI ' + entry[0]));

  // 미로드: KS 보이스로 대신 내고 idle 이면 받기 시작한다. 울림통·공명현은 꺼져 있다
  let preloadCalls = 0;
  const origPreload = sampler.preload;
  sampler.preload = function(){ preloadCalls++; return Promise.resolve(false); };
  let ksCalls = 0;
  hooks.replaceGetKsBuffer(function(){ ksCalls++; return { duration: 1 }; });
  context.appState.synthEngine = 'sampled-guitar';
  hooks.ensureAudioCtx();
  hooks.getBodyModes().forEach(function(m){
    assert.equal(m.gain.gain.value, 0, 'body modes stay disabled for sampled-guitar');
  });
  const oscBefore = oscillators.length;
  context.playGuitarNote(64, 0.5, 1.0, 1.0, null, 1, { naturalDecay: true });
  assert.equal(preloadCalls, 1, 'playing sampled-guitar while idle triggers preload');
  assert.equal(ksCalls, 1, 'unloaded sampled-guitar falls back to the KS voice');
  assert.equal(oscillators.length, oscBefore, 'sampled-guitar fallback creates no classic or sympathetic oscillators');

  // 샘플이 준비되면 KS 를 만들지 않고 샘플 보이스를 쓴다
  sampler.setInstrumentBuffers('guitar', [{ midi: 64, buffer: { duration: 3 } }]);
  context.playGuitarNote(65, 0.5, 2.0, 1.0, null, 1, { naturalDecay: true });
  assert.equal(ksCalls, 1, 'ready sampled-guitar does not build a KS voice');
  assert.equal(context.trackedGuideVoices.at(-1).srcs.length, 1, 'ready sampled-guitar plays one buffer source');

  // warmKsCache: 샘플이 준비 전이면 받기를 시작하고 대신 낼 KS 를 미리 렌더링하며, 준비되면 KS 를 만들지 않는다
  const song = { type: 'structured', capo: 0, measures: [{ chord: '', beats: [{ kind: 'note', midi: 60 }] }] };
  sampler.setInstrumentStatus('guitar', 'idle');
  sampler.setInstrumentBuffers('guitar', []);
  ksCalls = 0;
  preloadCalls = 0;
  hooks.warmKsCache(song);
  assert.equal(preloadCalls, 1, 'warmKsCache starts loading guitar samples');
  assert.ok(ksCalls > 0, 'warmKsCache warms the KS fallback while guitar samples are not ready');
  sampler.setInstrumentBuffers('guitar', [{ midi: 64, buffer: { duration: 3 } }]);
  ksCalls = 0;
  hooks.warmKsCache(song);
  assert.equal(ksCalls, 0, 'warmKsCache skips KS once guitar samples are ready');
  sampler.preload = origPreload;
});

process.stdout.write('1..' + checks + '\n');
