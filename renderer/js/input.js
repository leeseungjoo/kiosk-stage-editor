// =============================================================================
// input.js — 마우스(드래그/마퀴/핸들/회전/패닝) + 키보드 + 휠 줌
// 모든 좌표는 coords.js 의 screenToStage/stageToScreen/screenDeltaToStage 만 사용.
// undo 코얼레싱: mousedown 스냅샷 → mouseup 1스텝 / 연속 방향키 디바운스 병합.
// =============================================================================

import {
  state, active, elById, guideById, selectedEls, beginHistory, commitHistory,
  flushPendingHistory, withHistory, undo, redo, genId, idPrefixForType, nextZ, MIN_SIZE,
  expandSelectionToGroups, ungroupSelection, cleanupTrivialGroups,
  mergeOrCreateGroup, enterGroup, exitGroup
} from './state.js';
import { render, setCoordBadge, setMarquee, setSmartGuides } from './render.js';
import {
  screenToStage, stageToScreen, screenDeltaToStage,
  screenThresholdToStage, zoomToCursor, clampZoom, rotatedAABB
} from './coords.js';
import { toast, scheduleAutosave, exitPreview } from './io.js';
import { invalidateTextScaleBase, beginInlineEdit, commitTextContentNow, commitGroupNameNow, commitLayerNameNow, commitFocusedPropInput } from './panels.js';

let dom = null;
let refit = null;

// 드래그 상태 머신.
const drag = {
  mode: null, startX: 0, startY: 0, handle: null, ids: [], orig: null,
  panStart: null, marqueeAdd: false, baseSel: [], rotCenter: null, isGuide: false
};

const SNAP_SCREEN_PX = 8;

export function initInput(refs, refitFn) {
  dom = refs;
  refit = refitFn;
  bindStageMouse();
  bindWheelZoom();
  bindKeyboard();
}

// =============================================================================
// 마우스 — 무대 영역 mousedown 진입점
// =============================================================================
function bindStageMouse() {
  dom.stageWrap.addEventListener('mousedown', onMouseDown);
  dom.stageWrap.addEventListener('dblclick', onDblClick);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  dom.stageWrap.setAttribute('tabindex', '0');
}

// =============================================================================
// 더블클릭(A) — 그룹 진입 / 인라인 텍스트 편집의 컨텍스트 우선순위를 한 곳에서 결정.
//   ① 진입한 그룹 '안'의 텍스트를 더블클릭 → 인라인 텍스트 편집(평소처럼).
//   ② 어떤 그룹의 멤버(아직 진입 전 또는 다른 그룹 진입 중)를 더블클릭 → 그 그룹에 진입하고
//      더블클릭한 자식을 단일 선택(개별 편집 시작).
//   ③ 그룹에 속하지 않은 텍스트를 더블클릭 → 인라인 텍스트 편집(기존 동작 유지).
//   진입/해제는 뷰 컨텍스트(undo 제외) — 진입 후 자식 이동/편집은 평소처럼 대지별 undo.
// =============================================================================
// 더블클릭 그룹 진입 직전 진행 중 편집 확정(데이터 유실 방지).
// 활성 요소가 contenteditable/INPUT/TEXTAREA 면 blur(인라인텍스트/이름변경 onblur 커밋 경로),
// 그 후 캡처 기반 강제 커밋(글자내용/그룹이름)으로 blur 누락 경로까지 확정한다.
function commitInFlightDblClickEdits() {
  const a = document.activeElement;
  if (a && (a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) a.blur();
  commitTextContentNow();
  commitGroupNameNow();
  commitLayerNameNow();
}

function onDblClick(e) {
  if (state.ui.preview) return;
  const elNode = e.target.closest('.el');
  if (!elNode) return;
  const id = elNode.dataset.id;
  const el = elById(id);
  if (!el) return;
  const isText = el.type === 'text';
  const inEntered = state.enteredGroupId != null && el.groupId === state.enteredGroupId;

  // 진입 그룹 안의 텍스트 → 바로 인라인 편집.
  if (inEntered && isText) { beginInlineEdit(id); return; }

  // 그룹 멤버(진입 전/타 그룹 진입 중) → 그 그룹에 진입하고 클릭한 자식 단일 선택.
  if (el.groupId != null && el.groupId !== state.enteredGroupId) {
    // 진입 직전 진행 중 편집을 먼저 확정(데이터 유실 방지 — commitInFlightEdits/enterPreview 와 동일 위험).
    // enterGroup 직후 render() 가 dom.content/overlay 를 재생성하며 커밋되지 않은
    // contenteditable/패널 입력 노드를 파괴할 수 있다. blur 로 onblur 커밋 경로를 태운 뒤
    // 캡처 기반 강제 커밋(글자내용/그룹이름)으로 마지막 입력을 확정한다.
    commitInFlightDblClickEdits();
    if (enterGroup(el.groupId)) {
      state.selection = [id];
      state.selectedGuideId = null;
      render();
      if (dom.onAfterEdit) dom.onAfterEdit();
      return;
    }
  }

  // 비그룹 텍스트(또는 진입 그룹 밖 텍스트) → 인라인 편집(기존 동작).
  if (isText) beginInlineEdit(id);
}

function onMouseDown(e) {
  if (state.ui.preview) return;

  // ★ 회귀 수정(재발): '편집을 떠나는' 상호작용 진입부 — 무엇보다 '먼저' 포커스 중인
  //   속성/텍스트 입력칸을 강제 커밋한다. 이 호출이 selection 변경/preventDefault/render
  //   '이전'에 와야, ① preventDefault 로 blur(=change) 가 막혀 타이핑이 유실되거나
  //   ② selection 이 먼저 바뀌어 엉뚱한 대상에 적용되는 두 경로를 모두 차단한다.
  //   값 변화가 없으면 멱등(부작용 없음).
  commitFocusedPropInput();

  // 패닝: 스페이스+좌클릭 또는 가운데 버튼
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    drag.mode = 'pan';
    drag.startX = e.clientX; drag.startY = e.clientY;
    drag.panStart = { panX: state.view.panX, panY: state.view.panY };
    e.preventDefault();
    return;
  }
  if (e.button !== 0) return;

  const handleEl = e.target.closest('[data-handle]');
  if (handleEl) { startHandle(handleEl, e); return; }

  // 가이드(잠금 해제 시)
  const guideImg = e.target.closest('.guide-img');
  if (guideImg && state.ui.guidesUnlocked) {
    selectGuide(guideImg.dataset.gid);
    startMove(e, true);
    return;
  }

  const elNode = e.target.closest('.el');
  if (elNode) {
    const id = elNode.dataset.id;
    const el = elById(id);
    if (!el || el.locked) return;
    handleSelectClick(id, e);
    startMove(e, false);
    return;
  }

  // 빈 영역 클릭/마퀴 시작 → 그룹 진입 중이면 진입 해제(평소처럼 그룹 전체 선택 또는 해제).
  if (!e.shiftKey && !e.ctrlKey) exitGroup();
  // 빈 영역 → 마퀴 선택 시작
  if (!e.shiftKey && !e.ctrlKey) { state.selection = []; state.selectedGuideId = null; }
  drag.mode = 'marquee';
  drag.startX = e.clientX; drag.startY = e.clientY;
  drag.marqueeAdd = e.shiftKey || e.ctrlKey;
  drag.baseSel = [...state.selection];
  render();
}

// 클릭 선택 로직(Shift/Ctrl 토글). 그룹 멤버 클릭 시 그룹 전체 선택(피드백 D).
// 그룹 진입 중(A): 진입 그룹 '안'의 자식 클릭은 개별 선택(확장 우회). 진입 그룹 '밖'의
//   요소를 클릭하면 진입을 해제하고 평소대로(그 요소가 속한 그룹 전체) 선택한다.
function handleSelectClick(id, e) {
  state.selectedGuideId = null;
  if (state.enteredGroupId != null) {
    const el = elById(id);
    const inEntered = el && el.groupId === state.enteredGroupId;
    if (!inEntered && !e.shiftKey && !e.ctrlKey) exitGroup(); // 바깥 요소 클릭 → 진입 종료
  }
  if (e.shiftKey || e.ctrlKey) {
    const i = state.selection.indexOf(id);
    if (i >= 0) state.selection.splice(i, 1);
    else state.selection.push(id);
  } else if (!state.selection.includes(id)) {
    state.selection = [id];
  }
  // 그룹 단위 선택: 어떤 멤버라도 선택되면 같은 그룹 멤버 전부 포함.
  state.selection = expandSelectionToGroups(state.selection);
  render();
}

function selectGuide(gid) {
  state.selectedGuideId = gid;
  state.selection = [];
  render();
}

// ── 이동 드래그 시작 ──────────────────────────────────────────────────────────
function startMove(e, isGuide) {
  beginHistory();
  drag.mode = 'move';
  drag.isGuide = isGuide;
  drag.startX = e.clientX; drag.startY = e.clientY;
  drag.ids = isGuide ? [state.selectedGuideId] : [...state.selection];
  drag.orig = drag.ids.map((id) => {
    const t = isGuide ? guideById(id) : elById(id);
    return { id, x: t.x, y: t.y };
  });
}

// ── 핸들(리사이즈/회전) 시작 ─────────────────────────────────────────────────
function startHandle(handleEl, e) {
  const id = handleEl.dataset.id;
  const isGuide = !!state.selectedGuideId && id === state.selectedGuideId;
  const t = isGuide ? guideById(id) : elById(id);
  if (!t) return;
  beginHistory();
  drag.isGuide = isGuide;
  drag.handle = handleEl.dataset.handle;
  drag.mode = drag.handle === 'rot' ? 'rotate' : 'resize';
  drag.startX = e.clientX; drag.startY = e.clientY;
  drag.orig = [{ id, x: t.x, y: t.y, w: t.w, h: t.h, rotation: t.rotation }];
  // 회전 중심(원본 좌표) → 화면 좌표
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  drag.rotCenter = stageToScreen(cx, cy);
  e.stopPropagation();
}

// =============================================================================
// mousemove
// =============================================================================
function onMouseMove(e) {
  if (!drag.mode) return;
  if (drag.mode === 'pan') return doPan(e);
  if (drag.mode === 'marquee') return doMarquee(e);
  if (drag.mode === 'move') return doMove(e);
  if (drag.mode === 'resize') return doResize(e);
  if (drag.mode === 'rotate') return doRotate(e);
}

function doPan(e) {
  state.view.panX = drag.panStart.panX + (e.clientX - drag.startX);
  state.view.panY = drag.panStart.panY + (e.clientY - drag.startY);
  render();
}

function doMarquee(e) {
  const x = Math.min(drag.startX, e.clientX);
  const y = Math.min(drag.startY, e.clientY);
  const w = Math.abs(e.clientX - drag.startX);
  const h = Math.abs(e.clientY - drag.startY);
  setMarquee({ x, y, w, h });
  // 교차 판정(원본 좌표). 가이드는 제외.
  const a = screenToStage(drag.startX, drag.startY);
  const b = screenToStage(e.clientX, e.clientY);
  const r = { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
  // 그룹 진입 중(A): 마퀴 대상을 그 그룹 내부 요소로 한정(자식 개별 선택 보장).
  const entered = state.enteredGroupId;
  const hit = active().elements
    .filter((el) => el.visible && !el.locked && (entered == null || el.groupId === entered) && intersects(el, r))
    .map((el) => el.id);
  const base = drag.marqueeAdd ? union(drag.baseSel, hit) : hit;
  // 그룹 단위 선택: 마퀴가 멤버 일부를 잡으면 그룹 전체 선택(피드백 D).
  state.selection = expandSelectionToGroups(base);
  render();
}

// 마퀴 교차 판정 — 회전 요소는 회전 후 AABB 로 비교(사용자가 보는 시각과 일치).
function intersects(el, r) {
  const b = rotatedAABB(el);
  return !(b.x1 > r.x2 || b.x2 < r.x1 || b.y1 > r.y2 || b.y2 < r.y1);
}
function union(a, b) { return [...new Set([...a, ...b])]; }

// ── 이동(드래그) — 스냅/스마트가이드 적용 ───────────────────────────────────
function doMove(e) {
  const { dx, dy } = screenDeltaToStage(e.clientX - drag.startX, e.clientY - drag.startY);
  const movers = [];
  for (const o of drag.orig) {
    const t = drag.isGuide ? guideById(o.id) : elById(o.id);
    if (t) { t.x = o.x + dx; t.y = o.y + dy; movers.push(t); }
  }
  // 스냅(Alt 누르면 해제). 단일/다중 모두 선택 묶음 바운딩박스 기준으로 적용.
  if (state.ui.snap && !e.altKey && movers.length) applySnap(movers);
  else setSmartGuides([]);
  showBadgeFor(movers);
  render();
}

// 좌표 배지 갱신(원본 좌표 + 화면 위치). 다중이면 묶음 바운딩박스 좌상단 기준.
function showBadgeFor(movers) {
  const list = Array.isArray(movers) ? movers.filter(Boolean) : (movers ? [movers] : []);
  if (!list.length) { setCoordBadge(null); return; }
  const bx = Math.min(...list.map((t) => t.x));
  const by = Math.min(...list.map((t) => t.y));
  const s = stageToScreen(bx, by);
  setCoordBadge({ x: bx, y: by, screenX: s.x, screenY: s.y - 28 });
}

// ── 리사이즈(회전 보정 -θ) ───────────────────────────────────────────────────
function doResize(e) {
  const o = drag.orig[0];
  const t = drag.isGuide ? guideById(o.id) : elById(o.id);
  if (!t) return;
  const rad = (-o.rotation * Math.PI) / 180; // 로컬 좌표계로 역회전
  const { dx, dy } = screenDeltaToStage(e.clientX - drag.startX, e.clientY - drag.startY);
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);

  let { w, h } = applyHandleDelta(drag.handle, o.w, o.h, lx, ly);
  if (e.shiftKey) { const ratio = o.w / o.h; if (w / h > ratio) w = h * ratio; else h = w / ratio; }
  // 최소 크기 하한은 패널 직접입력(commitNumber)과 동일한 MIN_SIZE 로 통일.
  w = Math.max(MIN_SIZE, w); h = Math.max(MIN_SIZE, h);
  // transform-origin center 고정: 중심 유지하며 w/h 변경.
  const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
  t.w = Math.round(w); t.h = Math.round(h);
  t.x = Math.round(cx - t.w / 2); t.y = Math.round(cy - t.h / 2);
  showBadgeFor(t);
  render();
}

// 핸들 방향별 로컬 델타 → w/h 변화(중심 고정이라 양변 동시 변화 ×2).
function applyHandleDelta(handle, w0, h0, lx, ly) {
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  return { w: w0 + sx * lx * 2, h: h0 + sy * ly * 2 };
}

// ── 회전 ──────────────────────────────────────────────────────────────────────
function doRotate(e) {
  const o = drag.orig[0];
  const t = drag.isGuide ? guideById(o.id) : elById(o.id);
  if (!t) return;
  const ang = Math.atan2(e.clientY - drag.rotCenter.y, e.clientX - drag.rotCenter.x);
  let deg = (ang * 180) / Math.PI + 90; // 위쪽 핸들 기준 보정
  if (e.shiftKey) deg = Math.round(deg / 15) * 15; // 15도 스냅
  t.rotation = Math.round(deg);
  render();
}

// =============================================================================
// 스냅 + 스마트가이드 (원본 좌표 기준, 임계값/zoom)
// =============================================================================
// movers: 현재 이동 중인 요소 배열. 묶음 바운딩박스의 가장자리/중앙으로 스냅하고
// 산출된 delta 를 모든 mover 에 동일 적용(단일/다중 동일 경로 — 정렬 UX 일관).
function applySnap(movers) {
  if (!movers || !movers.length) return;
  const thr = screenThresholdToStage(SNAP_SCREEN_PX);
  const { stageW, stageH } = active();
  const targetsX = [0, stageW / 2, stageW];
  const targetsY = [0, stageH / 2, stageH];
  for (const el of active().elements) {
    if (drag.ids.includes(el.id)) continue;
    targetsX.push(el.x, el.x + el.w / 2, el.x + el.w);
    targetsY.push(el.y, el.y + el.h / 2, el.y + el.h);
  }
  // 묶음 바운딩박스(회전 전 박스 기준 — 스냅 가장자리 의미가 명확).
  const minX = Math.min(...movers.map((t) => t.x));
  const maxX = Math.max(...movers.map((t) => t.x + t.w));
  const minY = Math.min(...movers.map((t) => t.y));
  const maxY = Math.max(...movers.map((t) => t.y + t.h));
  const lines = [];
  const myX = [minX, (minX + maxX) / 2, maxX];
  const myY = [minY, (minY + maxY) / 2, maxY];
  snapAxis(myX, targetsX, thr, (delta, pos) => { for (const t of movers) t.x += delta; lines.push({ axis: 'v', pos }); });
  snapAxis(myY, targetsY, thr, (delta, pos) => { for (const t of movers) t.y += delta; lines.push({ axis: 'h', pos }); });
  setSmartGuides(lines);
}

// 한 축에서 가장 가까운 정렬을 찾아 보정.
function snapAxis(myEdges, targets, thr, onSnap) {
  let best = null;
  for (const m of myEdges) {
    for (const tg of targets) {
      const d = tg - m;
      if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, pos: tg };
    }
  }
  if (best) onSnap(best.d, best.pos);
}

// =============================================================================
// mouseup — 드래그 1회를 undo 1스텝으로 확정
// =============================================================================
function onMouseUp() {
  if (!drag.mode) return;
  const wasEdit = ['move', 'resize', 'rotate'].includes(drag.mode);
  const wasMove = drag.mode === 'move';
  const wasResize = drag.mode === 'resize';
  drag.mode = null; drag.handle = null;
  setMarquee(null); setCoordBadge(null); setSmartGuides([]);
  // 최소 단위 1px(피드백 D): 이동/스냅으로 생긴 소수 좌표를 확정 시 정수로 반올림.
  if (wasMove) roundDraggedTargets();
  // 핸들 리사이즈 확정 시 텍스트 % 기준을 현재 박스로 재설정(피드백 C — 현재=100%).
  if (wasResize && drag.orig) {
    for (const o of drag.orig) {
      const t = drag.isGuide ? guideById(o.id) : elById(o.id);
      if (t && t.type === 'text') invalidateTextScaleBase(t.id);
    }
  }
  if (wasEdit) { commitHistory(); scheduleAutosave(); }
  render();
  if (wasEdit && dom.onAfterEdit) dom.onAfterEdit();
}

// 드래그 이동 대상의 x/y 를 정수로 반올림(리사이즈/회전은 각 핸들러가 이미 round).
function roundDraggedTargets() {
  for (const o of drag.orig) {
    const t = drag.isGuide ? guideById(o.id) : elById(o.id);
    if (t) { t.x = Math.round(t.x); t.y = Math.round(t.y); }
  }
}

// =============================================================================
// 휠 줌 — { passive:false } 로 등록 후 preventDefault (Ctrl+휠 = zoom-to-cursor)
// =============================================================================
function bindWheelZoom() {
  dom.stageWrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return; // Ctrl 없으면 스크롤(패닝) 통과
    // 줌(이탈 상호작용)도 진입 즉시 포커스 입력칸 강제 커밋(타이핑 후 Ctrl+휠 줌 유실 방지).
    commitFocusedPropInput();
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const nz = clampZoom(state.view.zoom * factor);
    zoomToCursor(nz, e.clientX, e.clientY);
    updateZoomLabel();
    render();
  }, { passive: false });
}

export function updateZoomLabel() {
  const lbl = document.getElementById('zoom-label');
  if (lbl) lbl.textContent = Math.round(state.view.zoom * 100) + '%';
}

// =============================================================================
// 키보드 — 전부 입력 포커스 가드 + preventDefault
// =============================================================================
let spaceDown = false;
let arrowTimer = null;

function isEditingTarget() {
  const a = document.activeElement;
  if (!a) return false;
  return a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable;
}

function bindKeyboard() {
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });
  window.addEventListener('keydown', onKeyDown);
}

function onKeyDown(e) {
  // 미리보기: ESC만 허용
  if (state.ui.preview) {
    if (e.key === 'Escape') { e.preventDefault(); exitPreview(); }
    return;
  }
  if (e.code === 'Space' && !isEditingTarget()) { spaceDown = true; e.preventDefault(); return; }

  const ctrl = e.ctrlKey || e.metaKey;

  // 저장(Ctrl+S)은 입력칸 포커스 중에도 허용 — 가드 위 예외 배치
  if (ctrl && (e.key === 's' || e.key === 'S')) { e.preventDefault(); if (dom.onSave) dom.onSave(); return; }

  // 입력 포커스 가드 — 편집용 단축키(줌/Undo·Redo 등)는 무시해 입력칸 기본 동작을 보존.
  // (텍스트 인라인 편집/속성 입력칸 포커스 중 ESC 는 그 편집만 취소 — 그 핸들러가 처리. 컨텍스트 우선순위 유지)
  if (isEditingTarget()) return;

  // ESC(A): 그룹 진입 중이면 진입 해제(평소처럼 그룹 전체 선택 상태로 복귀). 진입 중이 아니면
  //   선택 해제. 입력칸/인라인 편집 중이 아닐 때만 도달(위 가드).
  if (e.key === 'Escape') {
    e.preventDefault();
    if (exitGroup()) {
      // 진입 종료 후엔 평소대로 그룹 단위 선택으로 복귀(자식 1개 선택 → 그 그룹 전체).
      state.selection = expandSelectionToGroups(state.selection);
      render(); if (dom.onAfterEdit) dom.onAfterEdit(); return;
    }
    if (state.selection.length || state.selectedGuideId) {
      state.selection = []; state.selectedGuideId = null;
      render(); if (dom.onAfterEdit) dom.onAfterEdit();
    }
    return;
  }

  // 줌 단축키(기본동작 차단)
  if (ctrl && e.key === '0') { e.preventDefault(); if (refit) refit(); updateZoomLabel(); return; }
  if (ctrl && (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd')) { e.preventDefault(); zoomStep(1.2); return; }
  if (ctrl && (e.key === '-' || e.code === 'NumpadSubtract')) { e.preventDefault(); zoomStep(1 / 1.2); return; }

  // undo/redo
  if (ctrl && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault();
    if (e.shiftKey) { if (redo()) afterEdit(); } else { if (undo()) afterEdit(); }
    return;
  }

  if (ctrl && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); duplicateSelection(); return; }
  if (ctrl && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); copySelection(); return; }
  if (ctrl && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); pasteClipboard(); return; }

  // 그룹 만들기/해제(피드백 D). Ctrl+Shift+G 우선 판정(해제), 그 외 Ctrl+G = 만들기.
  if (ctrl && (e.key === 'g' || e.key === 'G')) {
    e.preventDefault();
    if (e.shiftKey) ungroupSelected(); else groupSelection();
    return;
  }

  // 가이드 표시 토글(Ctrl 없는 단독 G). 그룹 단축키와 충돌 안 함(위에서 ctrl 분기).
  if (e.key === 'g' || e.key === 'G') { e.preventDefault(); toggleGuides(); return; }

  // 선택(일반 요소 또는 가이드)이 있을 때만 가로채는 키
  const hasSel = state.selection.length > 0;
  const hasGuideSel = !!state.selectedGuideId;
  if (!hasSel && !hasGuideSel) return;
  // 가이드는 잠금 해제 상태에서만 키 이동 허용(드래그와 동일 규칙).
  const guideNudgeOk = hasGuideSel && state.ui.guidesUnlocked;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (!hasSel) return; // 가이드 삭제는 레이어 패널에서(키 삭제는 일반 요소만)
    e.preventDefault(); deleteSelection(); return;
  }
  if (e.key.startsWith('Arrow')) {
    if (!hasSel && !guideNudgeOk) return;
    e.preventDefault(); nudge(e); return;
  }
}

function zoomStep(factor) {
  const r = dom.stageWrap.getBoundingClientRect();
  zoomToCursor(clampZoom(state.view.zoom * factor), r.left + r.width / 2, r.top + r.height / 2);
  updateZoomLabel(); render();
}

// 방향키 미세이동(1px / Shift 10px) — 스냅 우회, 연속 입력 디바운스 병합.
function nudge(e) {
  beginHistory();
  const step = e.shiftKey ? 10 : 1;
  const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
  const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
  // 가이드 선택(잠금 해제) 시 가이드를 이동 — 드래그 이동과 일관.
  if (!state.selection.length && state.selectedGuideId) {
    const g = guideById(state.selectedGuideId);
    if (g) { g.x += dx; g.y += dy; }
  } else {
    for (const el of selectedEls()) { el.x += dx; el.y += dy; }
  }
  render();
  if (dom.onAfterEdit) dom.onAfterEdit();
  clearTimeout(arrowTimer);
  arrowTimer = setTimeout(() => { commitHistory(); scheduleAutosave(); }, 350);
}

// 보류 중인 nudge 디바운스를 즉시 확정(대지 전환 직전 호출용 — undo 1스텝 유실 방지).
// 전환 후 activeArtboardId 가 바뀌면 commitHistory 가 가드에 걸려 미커밋되므로,
// 전환 '이전'에 타이머를 비우고 flushPendingHistory 로 직전 대지 스택에 강제 push 한다.
export function flushPendingNudge() {
  if (arrowTimer) { clearTimeout(arrowTimer); arrowTimer = null; }
  if (flushPendingHistory()) scheduleAutosave();
}

function deleteSelection() {
  withHistory(() => {
    const set = new Set(state.selection);
    const ab = active();
    ab.elements = ab.elements.filter((el) => !set.has(el.id));
    // 그룹 변경 경로(편입/이탈/합치기/재배치)와 동일하게 <=1 멤버 그룹까지 정리.
    // 멤버 전부 삭제된 0개 그룹은 물론, 향후 부분 삭제로 단독 멤버가 남는 경우도 정리.
    cleanupTrivialGroups();
    state.selection = [];
  });
  afterEdit();
}

function duplicateSelection() {
  const sel = selectedEls();
  if (!sel.length) return;
  withHistory(() => {
    const newIds = cloneElementsPreservingGroups(sel, 10);
    state.selection = newIds;
  });
  afterEdit();
}

// 선택 요소들을 새 id 로 복제하되 그룹 소속을 유지(피드백 D):
//  같은 원본 groupId 멤버들은 새 groupId 로 함께 묶이고, 새 그룹 항목('이름 복사')을 추가.
//  off: x/y 오프셋. 반환: 새 요소 id 배열(선택용). 호출처가 withHistory 로 감싼다.
function cloneElementsPreservingGroups(els, off) {
  const ab = active();
  const groupMap = new Map(); // 원본 groupId → 새 groupId
  const newIds = [];
  for (const el of els) {
    const copy = JSON.parse(JSON.stringify(el));
    copy.id = genId(idPrefixForType(el.type));
    copy.x += off; copy.y += off; copy.z = nextZ();
    if (el.groupId != null) {
      if (!groupMap.has(el.groupId)) {
        const ngid = genId('grp');
        const srcG = ab.groups.find((g) => g.id === el.groupId);
        ab.groups.push({ id: ngid, name: (srcG ? srcG.name : '그룹') + ' 복사', collapsed: false });
        groupMap.set(el.groupId, ngid);
      }
      copy.groupId = groupMap.get(el.groupId);
    } else copy.groupId = null;
    ab.elements.push(copy);
    newIds.push(copy.id);
  }
  return newIds;
}

// =============================================================================
// 그룹 만들기/해제/편입(피드백 D + B) — undo 1스텝. 선택은 그룹 단위로 유지.
// =============================================================================
// Ctrl+G(컨텍스트 인지, B-1): 선택을 그룹 단위로 확장한 뒤
//   · 기존 그룹이 0개면 → 새 그룹 생성('그룹 N')
//   · 기존 그룹이 1개면 → 그 그룹에 나머지 비그룹 요소 합치기(편입)
//   · 기존 그룹이 2개+면 → 모두 합쳐 한 그룹으로
//  선택은 사용자가 본 묶음(확장된 ids) 그대로 유지.
function groupSelection() {
  const ids = expandSelectionToGroups(state.selection);
  const distinct = active().elements.filter((e) => ids.includes(e.id));
  if (distinct.length < 2) { toast('2개 이상 선택해야 그룹으로 묶을 수 있습니다.', 'info'); return; }
  let res = null;
  withHistory(() => {
    res = mergeOrCreateGroup(ids);
    if (res) state.selection = expandSelectionToGroups(ids);
  });
  afterEdit();
  if (res && res.action === 'merge') toast('기존 그룹에 합쳤습니다.', 'ok');
  else toast('그룹으로 묶었습니다.', 'ok');
}

// Ctrl+Shift+G: 선택 요소(또는 그 멤버)가 속한 모든 그룹 해제.
// 버그 A 견고화: 선택이 비었으면 사용자에게 안내(무반응 = '안 된다'로 보였던 원인).
//   해제 후 무대 선택은 기존 멤버 그대로 유지(ungroupSelection 은 selection 을 안 건드림).
function ungroupSelected() {
  const ids = [...state.selection];
  if (!ids.length) { toast('그룹(또는 멤버)을 먼저 선택하세요.', 'info'); return; }
  const n = ungroupSelectionWithHistory(ids);
  if (n > 0) toast('그룹을 해제했습니다.', 'ok');
  else toast('선택에 해제할 그룹이 없습니다.', 'info');
}

function ungroupSelectionWithHistory(ids) {
  let n = 0;
  withHistory(() => { n = ungroupSelection(ids); });
  if (n > 0) afterEdit();
  return n;
}

// 인앱 클립보드(세션 한정).
function copySelection() {
  const sel = selectedEls();
  if (!sel.length) return;
  state.clipboard = sel.map((el) => JSON.parse(JSON.stringify(el)));
  state.pasteOffsetN = 0;
  toast(`${sel.length}개 복사됨`, 'info');
}

function pasteClipboard() {
  if (!state.clipboard || !state.clipboard.length) return;
  state.pasteOffsetN += 1;
  const off = 10 * state.pasteOffsetN;
  withHistory(() => {
    // 클립보드 요소를 그룹 소속 유지하며 붙여넣기(피드백 D — 멤버 전부 새 groupId 로 묶음).
    state.selection = cloneElementsPreservingGroups(state.clipboard, off);
  });
  afterEdit();
}

// 가이드 표시 토글. visible 은 doc(project.json) 필드이므로 undo 1스텝으로 커밋해야
// 히스토리 베이스라인이 오염되지 않는다(토글 자체도 undo/redo 가능 + 자동저장).
function toggleGuides() {
  if (!active().guides.length) return;
  withHistory(() => { for (const g of active().guides) g.visible = !g.visible; });
  afterEdit();
}

// 편집 후 공통 후처리.
function afterEdit() {
  scheduleAutosave();
  render();
  if (dom.onAfterEdit) dom.onAfterEdit();
}

export { afterEdit };
