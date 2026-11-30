# 로드맵

## 샘플링 음원 단계적 도입

피아노 샘플 음원(`sampled-piano`, `src/sampler.js`의 자체 샘플러)은 `main`에 들어가 있다. 악보 입력 화면은 음원 선택 드롭박스 없이 연습 화면의 `appState.synthEngine`을 같이 쓴다. 같은 구조 위에서 나일론 기타 샘플을 비교 검증한다.

### 1단계 마무리: 피아노 샘플

1. **청취 비교**: 실제 브라우저에서 `sampled-piano`와 `ks`·`classic`의 음량과 품질을 비교하고, 피아노 합성음(`classic`)을 병행할지 교체할지 정한다.
2. **출처 기록**: `SplendidGrandPiano` 샘플(`smpldsnds.github.io/sfzinstruments-splendid-grand-piano`)의 라이선스를 확인해 [리듬·오디오](beginner-rhythm.md)에 출처와 함께 적는다.

### 2단계: 나일론 기타 샘플 비교

1. **상태·UI 확장 (`src/app-state.js`, `index.html`, `src/app.js`)**
   - `SYNTH_ENGINES`에 `sampled-guitar`를 추가하고 `#engineSelect`에 `기타 (샘플)` 옵션을 추가한다.

2. **기타 로더 추가 (`src/sampler.js`)**
   - `MusyngKite` 나일론 기타 Soundfont(`gleitz.github.io/midi-js-soundfonts`)를 지연 로딩한다.
   - 기타 음역과 카포 범위를 덮는 대표 노트 디코딩 및 피치 시프트와, 미로드 또는 실패 시 `ks` 합성음 폴백을 추가한다.

3. **오디오 정합 (`src/audio.js`)**
   - `sampled-guitar` 체감 음량 정합을 맞추고, 합성 울림통 공명(`BODY_MODES`)과 공명현(`addSympatheticResonance`) 비활성화(이중 공명 방지)를 확인한다.

4. **문서·검증·결정**
   - 관련 문서와 테스트를 갱신한 뒤 실제 연습곡(아르페지오·하모닉스·슬라이드 포함) 청취 비교를 거쳐 `ks` 유지·병행·교체 여부를 최종 결정한다.
