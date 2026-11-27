# 로드맵

## 샘플링 음원 단계적 도입

음질 개선 이득이 명확하고 기타 전용 주법과 충돌이 없는 피아노 샘플을 먼저 도입해 `main`에 머지한 뒤, 같은 구조 위에서 나일론 기타 샘플을 비교 검증한다.

### 구현 전 결정 사항

1. **샘플러 구현 방식**: 경량 자체 샘플러(`src/sampler.js`, 무빌드 classic script에서 `AudioBufferSourceNode`를 직접 제어해 슬라이드 `glide`·정밀 `stopGuitarNotes`·같은 줄 끊기와 호환되는 방식, 권장)와 외부 `smplr` 라이브러리 vendor 도입 중 하나를 정한다.
2. **악보 입력 화면 UI 범위**: `score-input.html`은 연습 화면의 `appState.synthEngine` 설정만 공유할지, 입력 화면에도 음원 선택 드롭박스를 둘지 정한다.

### 1단계: 피아노 샘플 비교 및 `main` 머지

1. **상태 확장 (`src/app-state.js`)**
   - `SYNTH_ENGINES`(`ks`, `classic`, `sampled-piano`)를 정의한다.
   - 기존 저장값(`ks`, `classic`)과 호환되도록 정규화 로직을 확장하고 음원 종류 판별 헬퍼를 추가한다.

2. **경량 샘플러 신설 (`src/sampler.js`)**
   - `SplendidGrandPiano`(`smpldsnds.github.io/sfzinstruments-splendid-grand-piano`)를 지연 로딩한다.
   - 기타 음역과 카포 범위를 덮는 대표 노트만 선택 디코딩해 최근접 샘플 피치 시프트로 재생한다.
   - `CacheStorage` 캐싱, 로딩 상태 알림, 미로드 또는 실패 시 `classic` 합성음 폴백을 제공한다.
   - 2단계에서 나일론 기타 로더를 바로 추가할 수 있도록 악기 중립 인터페이스로 설계한다.

3. **오디오 엔진 통합 (`src/audio.js`)**
   - `buildSampledVoice`를 추가해 `naturalDecay`·`exactDuration`·`hardStopAt`·`glide`·`dampSameStringVoices`·`stopGuitarNotes` 계약을 `buildKsVoice`와 동일하게 유지한다.
   - 합성 울림통 공명(`BODY_MODES`)과 공명현(`addSympatheticResonance`)은 `ks` 전용으로 유지하고, 콘서트홀 리버브·`guitarBus`·마스터 리미터(`createMasterLimiter`)는 전 음원이 공통 통과한다.
   - `ks`·`classic`과 체감 음량 정합을 맞추고, `warmKsCache`에서 `sampled-piano` 선택 시 프리로드를 트리거한다.

4. **UI 연동 (`index.html`, `src/app.js`, `score-input.html`)**
   - 콘솔 `#engineBtn`을 3종 드롭박스(`#engineSelect`: `기타 (합성)`, `피아노 (합성)`, `피아노 (샘플)`)로 교체한다.
   - 좁은 모바일 폭(`320px` 포함)에서 가로 넘침을 방지하고, 선택 후 포커스 해제, 정지 상태 프리뷰 재생(로딩 중이면 완료 직후 재생), 로딩·실패 상태 표시를 구현한다.
   - `#toneModal`에 비-KS 음원 안내를 표시하고, `score-input.html`에도 `src/sampler.js`를 로드하며 모든 스크립트 `?v=` 쿼리 버전을 갱신한다.

5. **문서·검증·머지**
   - [리듬·오디오](beginner-rhythm.md)·[화면·조작](ui.md)·[모듈·저장·검증](development.md) 문서를 최신 스펙으로 갱신한다.
   - `test/test-audio.js`(가짜 버퍼 주입으로 피치 시프트·슬라이드·컷오프·폴백·라우팅 검증), `test/test-app-smoke.js`(드롭박스 변경·저장·정규화·`#toneModal` 안내), `test/test-browser-smoke.js`(모바일·데스크톱 콘솔 넘침과 드롭박스 전환), `test/test-browser-audio.js`, `test/test-browser-input.js` 및 `node --check`를 통과시킨다.
   - 실제 브라우저 청취 비교로 음량과 품질을 확인한 뒤 `main`에 머지하고, 피아노 합성음(`classic`) 병행 또는 교체 여부를 결정한다.

### 2단계: 나일론 기타 샘플 비교 (1단계 머지 후)

1. **상태·UI 확장 (`src/app-state.js`, `index.html`, `src/app.js`)**
   - `SYNTH_ENGINES`에 `sampled-guitar`를 추가하고 `#engineSelect`에 `기타 (샘플)` 옵션을 추가한다.

2. **기타 로더 추가 (`src/sampler.js`)**
   - `MusyngKite` 나일론 기타 Soundfont(`gleitz.github.io/midi-js-soundfonts`)를 지연 로딩한다.
   - 기타 음역과 카포 범위를 덮는 대표 노트 디코딩 및 피치 시프트와, 미로드 또는 실패 시 `ks` 합성음 폴백을 추가한다.

3. **오디오 정합 (`src/audio.js`)**
   - `sampled-guitar` 체감 음량 정합을 맞추고, 합성 울림통 공명(`BODY_MODES`)과 공명현(`addSympatheticResonance`) 비활성화(이중 공명 방지)를 확인한다.

4. **문서·검증·결정**
   - 관련 문서와 테스트를 갱신한 뒤 실제 연습곡(아르페지오·하모닉스·슬라이드 포함) 청취 비교를 거쳐 `ks` 유지·병행·교체 여부를 최종 결정한다.
