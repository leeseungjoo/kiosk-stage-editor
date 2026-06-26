// =============================================================================
// artboards.js — 멀티 대지(아트보드) 탭 스트립 UI (툴바 아래, 무대 위)
// 각 탭 = 대지 이름(+WxH). 클릭=전환(활성 강조), 더블클릭=이름변경.
// 버튼: + 대지 추가 / 복제 / 삭제. 전환은 뷰 동작(undo 아님)이며 각 대지 내용은 보존.
// 대지별 해상도 → 전환 시 zoom-to-fit(refit) 활성 대지 기준 재계산.
// 호출처: app.js 가 init 에서 bindArtboardTabs(...) 배선, 폴더/문서 로드 후 refreshArtboardTabs().
// =============================================================================

import {
  state, active, addArtboard, duplicateArtboard, removeArtboard,
  setActiveArtboard, renameArtboard
} from './state.js';
import { render } from './render.js';
import { scheduleAutosave } from './io.js';
import { flushPendingNudge } from './input.js';
import { clearTextScaleBase, commitTextContentNow, commitGroupNameNow, commitLayerNameNow, commitFocusedPropInput } from './panels.js';

// 전환/추가/삭제 후 뷰·패널 동기화 콜백(app.js 가 주입). { refit, onChange }
let hooks = { refit: () => {}, onChange: () => {} };

export function bindArtboardTabs(h) {
  if (h) hooks = h;
  const addBtn = document.getElementById('ab-add');
  const dupBtn = document.getElementById('ab-dup');
  const delBtn = document.getElementById('ab-del');
  if (addBtn) addBtn.onclick = onAdd;
  if (dupBtn) dupBtn.onclick = onDuplicate;
  if (delBtn) delBtn.onclick = onDelete;
  refreshArtboardTabs();
}

// 대지 전환/구조변경 직전 가드(데이터 유실 방지):
//  1) 진행 중인 인라인 편집(무대 텍스트 contenteditable / 이름변경 INPUT)을 blur 로 커밋.
//     전환 시 render() 가 dom.content/overlay 를 재생성하며 contenteditable 노드를
//     커밋 없이 파괴할 수 있으므로, beginInlineEdit/renameLayer 의 onblur 커밋 경로를 먼저 태운다.
//  2) 보류 중인 방향키 nudge 디바운스를 즉시 확정(전환 후 가드에 걸려 undo 1스텝이 유실되는 것 방지).
function commitInFlightEdits() {
  // 속성 입력칸(숫자/색/폰트/자간/해상도 등)은 generalized 강제 커밋 먼저 — change 가
  //   blur 누락으로 안 떠도 정확한 commit* 경로를 dispatch 로 보장(대지전환 이탈 경로).
  commitFocusedPropInput();
  const a = document.activeElement;
  if (a && (a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) {
    a.blur(); // beginInlineEdit/renameLayer 의 onblur=done(true) → withHistory 커밋
  }
  // 글자 내용 입력칸(피드백 B): blur 가 먼저 커밋했으면 무동작, 아니면 강제 확정.
  commitTextContentNow();
  // 그룹 이름 입력칸(focus 캡처 기반): blur 순서와 무관하게 캡처 그룹으로 확정.
  commitGroupNameNow();
  // 레이어 이름 입력칸(focus 캡처 기반): 대지 전환 시 마지막 입력 확정.
  commitLayerNameNow();
  flushPendingNudge();
}

// 전환·구조변경 공통 후처리: 뷰 맞춤(활성 대지 기준) + 렌더 + 패널 동기화 + 탭 갱신.
function afterArtboardChange(refitView) {
  clearTextScaleBase();              // 텍스트 % 기준 세션 캐시 초기화(누적 누수 방지)
  if (refitView) hooks.refit();      // zoom-to-fit 활성 대지 기준 재계산
  render();
  hooks.onChange();                  // 패널/줌라벨 동기화
  refreshArtboardTabs();
  scheduleAutosave();                // 프로젝트 구조 변경도 자동저장
}

// + 대지 추가(확인 다이얼로그). 기본 해상도 = 현재 대지와 동일(state.addArtboard 규칙).
function onAdd() {
  commitInFlightEdits();
  if (!confirm('새 대지를 추가할까요?')) return;
  addArtboard();
  afterArtboardChange(true);
}

// 복제: 활성 대지 elements/guides 를 새 id 로 깊은복제 후 활성화.
function onDuplicate() {
  commitInFlightEdits();
  duplicateArtboard();
  afterArtboardChange(true);
}

// 삭제: 확인 다이얼로그(파괴적). 마지막 1장은 삭제 불가.
function onDelete() {
  commitInFlightEdits();
  const ab = active();
  if (state.doc.artboards.length <= 1) { alert('마지막 대지는 삭제할 수 없습니다.'); return; }
  if (!confirm(`대지 "${ab.name}"을(를) 삭제할까요? 이 동작은 되돌릴 수 없습니다.`)) return;
  removeArtboard(ab.id);
  afterArtboardChange(true);
}

// 탭 클릭 = 전환(뷰 동작, undo 아님). 각 대지 내용 보존.
// 전환 직전 진행 중 편집/보류 nudge 를 먼저 커밋(데이터 유실 방지).
function onTabClick(id) {
  commitInFlightEdits();
  if (setActiveArtboard(id)) afterArtboardChange(true);
}

// 탭 더블클릭 = 인라인 이름 변경.
function beginRename(span, id) {
  const ab = state.doc.artboards.find((a) => a.id === id);
  if (!ab) return;
  const inp = document.createElement('input');
  inp.value = ab.name;
  inp.className = 'ab-rename';
  span.replaceWith(inp);
  inp.focus();
  inp.select();
  const done = (commit) => {
    if (commit) renameArtboard(id, inp.value);
    render();
    refreshArtboardTabs();
    hooks.onChange();
    scheduleAutosave();
  };
  inp.onblur = () => done(true);
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') inp.blur();
    if (e.key === 'Escape') { e.preventDefault(); done(false); }
  };
}

// 탭 스트립 다시 그리기(상태 → DOM).
export function refreshArtboardTabs() {
  const strip = document.getElementById('ab-tabs');
  if (!strip) return;
  strip.innerHTML = state.doc.artboards.map(tabHtml).join('');
  wireTabs(strip);
  // 삭제 버튼은 대지가 1장이면 비활성.
  const delBtn = document.getElementById('ab-del');
  if (delBtn) delBtn.disabled = state.doc.artboards.length <= 1;
}

function tabHtml(ab) {
  const sel = ab.id === state.doc.activeArtboardId ? 'active' : '';
  return `<button class="ab-tab ${sel}" data-abid="${ab.id}" title="${escapeAttr(ab.name)} (${ab.stageW}×${ab.stageH})">
    <span class="ab-name" data-abname="${ab.id}">${escapeHtml(ab.name)}</span>
    <span class="ab-dim">${ab.stageW}×${ab.stageH}</span>
  </button>`;
}

function wireTabs(strip) {
  strip.querySelectorAll('.ab-tab').forEach((btn) => {
    btn.onclick = (e) => {
      if (e.target.closest('.ab-rename')) return;
      onTabClick(btn.dataset.abid);
    };
  });
  strip.querySelectorAll('[data-abname]').forEach((span) => {
    span.ondblclick = (e) => { e.stopPropagation(); beginRename(span, span.dataset.abname); };
  });
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
