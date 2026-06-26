// =============================================================================
// stub-state.mjs — state.js 스텁(동작하는 모델 + 히스토리). panels.js 가 import 하는
//   모든 이름을 제공한다. 우리 테스트 경로(숫자/텍스트 커밋)에서 실제로 쓰이는
//   state/active/elById/selectedEls/withHistory/beginHistory/commitHistory/roundPx/
//   MIN_SIZE 는 진짜로 동작하고, 나머지(그룹 관련)는 안전한 no-op/빈값으로 둔다.
// =============================================================================

export const MIN_SIZE = 8;
export function roundPx(v) { return Math.round(v); }

// 단일 대지 모델. test 가 _model 을 import 해 결과를 검증한다.
export const _model = {
  elements: [],     // { id, type, x, y, w, h, rotation, opacity, text, fontSize, ... }
  groups: [],
  guides: [],
  stageW: 1080,
  stageH: 1920,
  background: '#ffffff',
  letterbox: '#000000',
  selection: []
};

export const state = {
  selection: _model.selection,
  selectedGuideId: null,
  enteredGroupId: null,
  ui: { preview: false, snap: true, guidesUnlocked: false }
};

export function active() { return _model; }
export function elById(id) { return _model.elements.find((e) => e.id === id) || null; }
export function guideById(id) { return _model.guides.find((g) => g.id === id) || null; }
export function selectedEls() {
  return state.selection.map((id) => elById(id)).filter(Boolean);
}

// ── 히스토리: before 스냅샷 → commit 시 변화 있으면 step++ ───────────────────
let _depth = 0;
let _before = null;
let _historySteps = 0;
export function _getHistorySteps() { return _historySteps; }
export function _resetHistory() { _historySteps = 0; _depth = 0; _before = null; }

function snapshot() { return JSON.stringify(_model.elements); }

export function beginHistory() {
  if (_depth === 0) _before = snapshot();
  _depth++;
}
export function commitHistory() {
  if (_depth > 0) _depth--;
  if (_depth === 0 && _before != null) {
    if (snapshot() !== _before) _historySteps++;  // 실제 변화만 1스텝
    _before = null;
  }
}
export function withHistory(fn) { beginHistory(); try { fn(); } finally { commitHistory(); } }

// ── 그룹 관련(우리 경로에선 미사용) — 안전 기본값 ────────────────────────────
export function groupById() { return null; }
export function groupMembers() { return []; }
export function expandSelectionToGroups(ids) { return ids; }
export function ungroupSelection() { return 0; }
export function mergeOrCreateGroup() { return null; }
export function selectionGroupIds() { return []; }
export function removeFromGroup() { return 0; }
export function cleanupTrivialGroups() {}
// 그룹 진입/해제(레이어 자식 클릭 경로) — 테스트에선 미사용, 안전 no-op.
export function enterGroup() { return false; }
export function exitGroup() { return false; }
