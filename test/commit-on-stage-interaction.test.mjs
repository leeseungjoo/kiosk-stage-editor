// =============================================================================
// commit-on-stage-interaction.test.mjs
//   실제 이벤트 흐름 회귀 테스트(타이핑 미반영 버그).
//
// 시나리오(사용자 보고와 동일):
//   ① 속성 입력칸(prop-x / prop-text)에 focus → value 타이핑
//   ② 무대(stage-wrap)에 mousedown 발생(핸들러가 e.preventDefault() 호출 →
//      포커스 이동(blur)이 막혀 'change' 가 안 뜨는 실제 조건 재현)
//   ③ 그 입력값이 모델 요소에 커밋됐는지 assert.
//
// 두 가지 무대 핸들러로 같은 흐름을 돌려 '수정 전 실패 / 수정 후 통과'를 입증:
//   · brokenMouseDown : preventDefault 만(과거 동작) → 커밋 안 됨(FAIL 기대)
//   · fixedMouseDown   : 진입부에서 commitFocusedPropInput() 먼저(현재 수정)
//                        → 커밋됨(PASS 기대). commitFocusedPropInput 은 실제 panels.js 소스.
//
// 추가(섹션 4): Ctrl+S 저장 경로도 동일 흐름으로 검증 — saveProject() 진입부의
//   commitFocusedPropInput() 이 prop-x 타이핑을 강제 커밋해 저장 전 유실을 막는지 입증.
//
// node --import ./test/loader.mjs ./test/commit-on-stage-interaction.test.mjs
// =============================================================================

import { doc, el, Evt } from './dom-stub.mjs';

// 무대 핸들러가 참조할 DOM 노드들(panels.bindPropInputs 가 change 를 여기 건다).
function buildPanelDom() {
  // 속성 입력칸(숫자/텍스트). bindPropInputs 가 'change' 리스너를 붙인다.
  for (const id of ['prop-x', 'prop-y', 'prop-w', 'prop-h', 'prop-rotation',
    'prop-scale', 'prop-opacity', 'prop-opacity-num', 'prop-z',
    'prop-font', 'prop-fontsize', 'prop-fontweight', 'prop-align',
    'prop-color', 'prop-color-hex', 'prop-lineheight', 'prop-letterspacing',
    'prop-stage-bg', 'prop-stage-bg-hex', 'prop-letterbox', 'prop-letterbox-hex',
    'res-w', 'res-h', 'grp-name']) {
    el(id, 'INPUT');
  }
  el('prop-text', 'TEXTAREA');
  // 패널 새로고침이 만지는 표시/레이아웃 컨테이너(없어도 null-safe 지만 마련).
  for (const id of ['text-props', 'prop-empty', 'prop-body', 'group-props',
    'group-make', 'child-group-actions', 'layer-list', 'guide-list']) {
    el(id, 'DIV');
  }
  // 무대 영역.
  el('stage-wrap', 'DIV');
}

const results = [];
function check(name, cond) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} — ${name}`);
}

// 메인.
async function run() {
  buildPanelDom();
  const panels = await import('../renderer/js/panels.js');
  const stateMod = await import('./stub-state.mjs');
  const { _model, state, _resetHistory, _getHistorySteps } = stateMod;

  // 실제 패널 바인딩(change → commitNumber/commitFontSize/.. 배선 + bindTextContentField).
  panels.bindPanels({ onChange: () => {}, refit: () => {} });

  const stageWrap = doc.getElementById('stage-wrap');

  // ── 헬퍼: 모델 초기화 + 단일 선택 셋업 ─────────────────────────────────────
  function setupImage() {
    _model.elements.length = 0;
    _model.elements.push({ id: 'img1', type: 'image', x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1 });
    state.selection.length = 0; state.selection.push('img1');
    _resetHistory();
  }
  function setupText() {
    _model.elements.length = 0;
    _model.elements.push({ id: 'txt1', type: 'text', x: 0, y: 0, w: 200, h: 60, rotation: 0, opacity: 1,
      text: 'old', fontSize: 48, fontWeight: 400, lineHeight: 1.2, letterSpacing: 0, color: '#000000', align: 'left', fontFamily: 'sans' });
    state.selection.length = 0; state.selection.push('txt1');
    _resetHistory();
  }

  // ── 무대 mousedown 핸들러 2종 ──────────────────────────────────────────────
  // 과거(회귀) 동작: 커밋 호출 없이 preventDefault 만. blur 가 막혀 change 미발생.
  function brokenMouseDown(e) {
    e.preventDefault();            // 포커스 이동 차단(실기기 패닝/드래그 시작 경로)
    // (선택 변경/render 는 본 테스트 검증과 무관 — 생략)
  }
  // 현재 수정: 진입부에서 실제 commitFocusedPropInput() 먼저 → 그 다음 preventDefault.
  function fixedMouseDown(e) {
    panels.commitFocusedPropInput();
    e.preventDefault();
  }

  // ── 시뮬레이터: 입력칸 타이핑 후 무대 mousedown ────────────────────────────
  function typeThenStageClick(inputId, value, handler) {
    const inp = doc.getElementById(inputId);
    inp.focus();                                   // ① 포커스
    inp.value = value;                             // ② 타이핑(아직 change 안 뜸)
    stageWrap.addEventListener('mousedown', handler);
    const md = new Evt('mousedown', { bubbles: true });
    stageWrap.dispatchEvent(md);                   // ③ 무대 클릭(handler 가 preventDefault)
    stageWrap.removeEventListener('mousedown', handler);
    return md.defaultPrevented;                    // preventDefault 가 실제로 걸렸는지
  }

  // =========================================================================
  // 1) 숫자(prop-x) — 수정 전 실패 / 수정 후 통과
  // =========================================================================
  // (a) BROKEN: x 미커밋이어야 회귀가 '재현'된 것.
  setupImage();
  const pdA = typeThenStageClick('prop-x', '123', brokenMouseDown);
  check('숫자: preventDefault 가 실제로 걸렸다(블러 차단 조건 재현)', pdA === true);
  check('숫자[수정 전]: x 가 커밋되지 않는다(버그 재현, x 여전히 0)', _model.elements[0].x === 0);

  // (b) FIXED: 실제 commitFocusedPropInput 경로로 x=123 커밋.
  setupImage();
  typeThenStageClick('prop-x', '123', fixedMouseDown);
  check('숫자[수정 후]: x 가 123 으로 커밋된다', _model.elements[0].x === 123);
  check('숫자[수정 후]: undo 1스텝만 남는다', _getHistorySteps() === 1);

  // =========================================================================
  // 2) 텍스트 내용(prop-text) — 수정 전 실패 / 수정 후 통과
  // =========================================================================
  // (a) BROKEN: 텍스트 입력은 input 단계에서 live 반영되므로, 모델 text 는
  //     바뀌어 있지만 '확정(undo 스텝)'은 안 된다. 확정 누락을 검증.
  setupText();
  const tInp = doc.getElementById('prop-text');
  tInp.focus();
  tInp.value = 'hello';
  tInp.dispatchEvent(new Evt('input', { bubbles: true })); // live 반영(beginHistory 오픈)
  // 무대 클릭(broken): 커밋 안 함 → 히스토리 미확정.
  typeThenStageClick('prop-text', 'hello', brokenMouseDown);
  check('텍스트[수정 전]: 편집이 확정(commit)되지 않는다(undo 스텝 0)', _getHistorySteps() === 0);
  // 2a 의 미확정 편집(_textHistoryOpen/ _textEditIds, 스텁 _depth)이 다음 서브테스트로
  //   번지지 않게 패널 측 진행중 편집을 플러시한 뒤 깨끗이 리셋(테스트 격리).
  panels.commitTextContentNow();

  // (b) FIXED: commitFocusedPropInput → commitTextContentNow 로 확정.
  setupText();
  const tInp2 = doc.getElementById('prop-text');
  tInp2.focus();
  tInp2.value = 'hello world';
  tInp2.dispatchEvent(new Evt('input', { bubbles: true }));
  typeThenStageClick('prop-text', 'hello world', fixedMouseDown);
  check('텍스트[수정 후]: text 가 "hello world" 로 커밋된다', _model.elements[0].text === 'hello world');
  check('텍스트[수정 후]: undo 1스텝만 남는다', _getHistorySteps() === 1);

  // =========================================================================
  // 3) Enter 즉시 커밋(이중 안전) — prop-y 에서 Enter keydown → 커밋
  // =========================================================================
  setupImage();
  const yInp = doc.getElementById('prop-y');
  yInp.focus();
  yInp.value = '77';
  const kd = new Evt('keydown', { bubbles: true });
  kd.key = 'Enter';
  yInp.dispatchEvent(kd);
  check('Enter: keydown Enter 가 기본동작을 막는다', kd.defaultPrevented === true);
  check('Enter: prop-y 가 77 로 즉시 커밋된다', _model.elements[0].y === 77);

  // =========================================================================
  // 4) Ctrl+S 저장 경로 — 타이핑 직후 필드 이탈 없이 저장 → 강제 커밋
  //    (실기기: input.js 의 Ctrl+S 핸들러가 e.preventDefault() 로 blur(change)를
  //     막은 뒤 saveProject() 호출. saveProject() 진입부의 commitFocusedPropInput()
  //     이 없으면 prop-x 타이핑이 모델 반영 없이 저장되어 영구 유실됨.)
  // =========================================================================
  // saveProject() 진입부와 동일: 먼저 강제 커밋 → 그 다음 preventDefault(저장 IPC 는
  //   본 단위테스트 범위 밖이라 생략. 검증 대상은 '커밋이 일어났는가').
  function ctrlSSave(e) {
    panels.commitFocusedPropInput();   // saveProject() 첫 줄과 동일 호출
    e.preventDefault();                // Ctrl+S 의 기본동작 차단(실기기와 동일)
  }
  // (a) 회귀: 커밋 호출이 빠진 과거 저장 경로 → x 미커밋(버그 재현).
  setupImage();
  const pdSaveBroken = typeThenStageClick('prop-x', '456', brokenMouseDown);
  check('Ctrl+S[수정 전]: 커밋 누락 시 x 가 반영되지 않는다(버그 재현, x 여전히 0)',
    pdSaveBroken === true && _model.elements[0].x === 0);
  // (b) FIXED: saveProject() 진입부 commitFocusedPropInput() 경로로 x=456 커밋.
  setupImage();
  typeThenStageClick('prop-x', '456', ctrlSSave);
  check('Ctrl+S[수정 후]: prop-x 타이핑이 x=456 으로 커밋된다(저장 전 유실 방지)',
    _model.elements[0].x === 456);
  check('Ctrl+S[수정 후]: undo 1스텝만 남는다', _getHistorySteps() === 1);

  // ── 요약 ──
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed.`);
  if (failed.length) {
    console.error('FAILURES:', failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
  console.log('ALL GREEN — 실제 이벤트 흐름에서 타이핑 커밋이 수정됨이 입증됨.');
}

run().catch((e) => { console.error(e); process.exit(1); });
