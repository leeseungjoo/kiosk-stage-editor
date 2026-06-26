// =============================================================================
// panels.js — 속성 패널(오른쪽) + 레이어 패널(왼쪽) + 인라인 텍스트 편집 + 해상도
// 패널 입력 → state 변경(undo 1스텝) → render. 무대와 양방향 동기화.
// 다중 선택 시 공통값만 표시, 섞이면 '혼합'(빈칸 placeholder).
// =============================================================================

import {
  state, active, elById, guideById, selectedEls, withHistory, beginHistory, commitHistory, roundPx, MIN_SIZE,
  groupById, groupMembers, expandSelectionToGroups, ungroupSelection,
  mergeOrCreateGroup, selectionGroupIds, removeFromGroup, cleanupTrivialGroups,
  enterGroup, exitGroup
} from './state.js';
import { render } from './render.js';
import { scheduleAutosave, toast, replaceImageSrc } from './io.js';
import { rotatedAABB } from './coords.js';

let hooks = { onChange: () => {}, refit: () => {} };

export function bindPanels(h) {
  hooks = h;
  // 각 바인딩 단계를 독립 격리(가설 #1): 한 단계가 throw 해도(요소 누락/그룹버튼 등)
  // 나머지 입력칸 바인딩이 끊기지 않도록 phase 단위로 try/catch. 속성 입력칸(타이핑 핵심)
  // 을 가장 먼저 배선해, 보조 패널(그룹/정렬/해상도) 문제로 타이핑이 죽지 않게 한다.
  safeBind('bindPropInputs', bindPropInputs);
  safeBind('bindLayerNameInput', bindLayerNameInput);
  safeBind('bindShapeProps', bindShapeProps);
  safeBind('bindImageProps', bindImageProps);
  safeBind('bindStageBg', bindStageBg);
  safeBind('bindResolution', bindResolution);
  safeBind('bindGuideUnlock', bindGuideUnlock);
  safeBind('bindAlign', bindAlign);
  safeBind('bindDistributeAndSize', bindDistributeAndSize);
  safeBind('bindGroupButtons', bindGroupButtons);
}

// 바인딩 단계 격리 실행. 실패해도 콘솔 경고만 남기고 다음 단계로 진행.
function safeBind(label, fn) {
  try { fn(); }
  catch (err) { console.warn('[panels] bind 단계 실패 — ' + label + ':', err); }
}

// =============================================================================
// 그룹 액션(피드백 D + B) — 단일 진실 함수. 단축키(Ctrl+G/Ctrl+Shift+G, input.js)·
// 레이어 패널 버튼·속성 패널 '그룹 속성' 섹션 버튼이 모두 이 함수들을 호출(중복 핸들러 금지).
// 모두 같은 대지(active()) 기준, undo 1스텝(withHistory). 호출 후 changed()로 패널/렌더 동기화.
// =============================================================================

// 그룹 묶기/합치기(컨텍스트 인지): 그룹 0개→생성, 1개→편입, 2개+→합치기.
function doGroupMerge() {
  const ids = expandSelectionToGroups(state.selection);
  const members = active().elements.filter((e) => ids.includes(e.id));
  if (members.length < 2) { toast('2개 이상 선택해야 그룹으로 묶을 수 있습니다.', 'info'); return; }
  let res = null;
  withHistory(() => { res = mergeOrCreateGroup(ids); if (res) state.selection = expandSelectionToGroups(ids); });
  changed();
  toast(res && res.action === 'merge' ? '기존 그룹에 합쳤습니다.' : '그룹으로 묶었습니다.', 'ok');
}

// 그룹 해제(버그 A): 빈 선택은 안내. ungroupSelection 견고화로 부분 선택도 그룹 전체 해제.
function doUngroup() {
  const ids = [...state.selection];
  if (!ids.length) { toast('그룹(또는 멤버)을 먼저 선택하세요.', 'info'); return; }
  let n = 0;
  withHistory(() => { n = ungroupSelection(ids); });
  if (n > 0) { changed(); toast('그룹을 해제했습니다.', 'ok'); }
  else toast('선택에 해제할 그룹이 없습니다.', 'info');
}

// 그룹에 추가(B-1): 선택에 그룹 1개 + 비그룹 요소가 함께 있으면 그 그룹에 편입.
function doAddToGroup() {
  const ids = expandSelectionToGroups(state.selection);
  const gids = selectionGroupIds(ids);
  if (gids.length === 0) { toast('편입 대상 그룹이 선택에 없습니다.', 'info'); return; }
  let res = null;
  withHistory(() => { res = mergeOrCreateGroup(ids); if (res) state.selection = expandSelectionToGroups(ids); });
  if (res) { changed(); toast('그룹에 추가했습니다.', 'ok'); }
  else toast('추가할 요소가 부족합니다.', 'info');
}

// 그룹에서 빼기(B-3): 선택된 그룹 멤버를 groupId=null 로. 단독 멤버로 줄면 그룹 자동 정리.
function doRemoveFromGroup() {
  const ids = [...state.selection];
  if (!ids.length) { toast('그룹에서 뺄 요소를 먼저 선택하세요.', 'info'); return; }
  let n = 0;
  withHistory(() => { n = removeFromGroup(ids); });
  if (n > 0) { changed(); toast('그룹에서 뺐습니다.', 'ok'); }
  else toast('그룹에 속한 요소가 없습니다.', 'info');
}

// 레이어 패널 + 속성 패널 그룹 섹션의 버튼을 동일 액션 함수에 배선(중복 핸들러 금지).
// 신규 요소도 null-safe(요소 누락 시 무시) — 직전 하드닝 패턴 유지.
function bindGroupButtons() {
  bindClick('btn-group', doGroupMerge);
  bindClick('btn-ungroup', doUngroup);
  bindClick('btn-add-to-group', doAddToGroup);
  bindClick('btn-remove-from-group', doRemoveFromGroup);
  // 속성 패널 '그룹 속성' 섹션 버튼(동일 액션 재사용 — 일원화).
  // gp-add 는 도달 불가능한 데드엔드라 HTML 에서 제거됨(레이어 패널 btn-add-to-group 으로 일원화).
  // bindClick 은 null-safe 라 잔존해도 무해하나, 혼동 방지를 위해 배선을 두지 않는다.
  bindClick('gp-group', doGroupMerge);
  bindClick('gp-ungroup', doUngroup);
  bindClick('gp-remove', doRemoveFromGroup);
  // 진입 자식 편집 시 '그룹에서 빼기'(요소 속성 옆) — 동일 액션.
  bindClick('gp-child-remove', doRemoveFromGroup);
  // 그룹 이름 편집칸(B-①). 빈 이름은 무시. undo 1스텝.
  // 회귀 클래스 방어(피드백 B 동형): bindTextContentField 와 동일하게 focus 시점에
  // '편집 대상 그룹 id' 를 고정 캡처한다. change(blur) 시점의 현재 선택에서 그룹을
  // 다시 도출하면, 타이핑 중 다른 요소/레이어/대지탭 클릭으로 선택 컨텍스트가 먼저
  // 바뀌어(soleSelectedGroupId()=null/다른 그룹) 마지막 이름이 유실/오적용될 수 있다.
  const nameInp = document.getElementById('grp-name');
  if (nameInp) {
    nameInp.addEventListener('focus', () => { _grpNameEditId = soleSelectedGroupId(); });
    nameInp.addEventListener('change', () => commitGroupName(nameInp));
  }
}

// id 가 있으면 onclick 배선(없으면 무시 — null-safe). 핸들러는 공유 액션 함수.
function bindClick(id, fn) {
  const el = document.getElementById(id);
  if (el) el.onclick = fn;
}

// focus 시 고정 캡처한 '편집 대상 그룹 id'(이후 선택 변경과 무관). 비어 있으면 미편집.
let _grpNameEditId = null;

// 선택된 그룹의 이름 변경(B-①). focus 시 캡처한 _grpNameEditId 로 대상을 확정해
// blur 시점의 선택 변경(다른 요소/대지탭)과 무관하게 마지막 입력이 올바른 그룹에 적용된다.
// undo 1스텝. 캡처가 없거나(미편집) 그룹이 사라졌으면 무시.
function commitGroupName(inp) {
  const gid = _grpNameEditId != null ? _grpNameEditId : soleSelectedGroupId();
  _grpNameEditId = null; // 캡처 소비(중복 커밋 방지)
  const g = gid != null ? groupById(gid) : null;
  if (!g) { refreshPanels(); return; }
  const next = String(inp.value || '').trim();
  if (!next) { inp.value = g.name; return; } // 빈 이름 무시(현재값 복원)
  if (next === g.name) return;               // 무변화 — undo 스텝 남기지 않음
  withHistory(() => { g.name = next; });
  changed();
}

// 진행 중인 그룹 이름 편집을 즉시 확정(이탈 경로용 — 대지전환/미리보기 진입).
// grp-name 이 포커스 중이면 그 값으로, 아니면 캡처값만 있을 때 현재 입력칸 값으로 커밋한다.
// 캡처가 없으면 무동작(편집 중 아님).
export function commitGroupNameNow() {
  if (_grpNameEditId == null) return;
  const inp = document.getElementById('grp-name');
  if (inp) commitGroupName(inp); else _grpNameEditId = null;
}

// =============================================================================
// 레이어(요소/가이드) 이름 편집 — 그룹 이름(grp-name)과 동일 패턴.
// 단일 요소/가이드 선택 시 속성 패널에 '레이어 이름' 입력칸(el-name)을 노출한다.
// 이미지 추가 시 파일명으로 자동 지정된 이름을 여기서 바꿀 수 있다(레이어 패널 더블클릭
// 인라인 편집 renameLayer 와 동일 효과 — 같은 t.name 모델을 수정). 추출 HTML/레이어 패널에 반영.
// 회귀 방어(그룹 이름과 동형): focus 시점에 '편집 대상 id' 를 고정 캡처해, change(blur)
// 시점에 선택이 바뀌어도 마지막 입력이 올바른 대상에 적용되게 한다. undo 1스텝.
// =============================================================================
let _elNameEditId = null;       // focus 시 캡처한 편집 대상 id(없으면 미편집)
let _elNameEditIsGuide = false; // 캡처 대상이 가이드인지(요소/가이드 id 해석 구분)

// 현재 선택이 '단일 요소' 또는 '단일 가이드'면 그 대상, 아니면 null.
// 그룹 전체 선택(멤버 2개+)·다중·없음은 null → 이름칸을 숨긴다(그룹은 grp-name 사용).
function nameTargetEl() {
  if (state.selectedGuideId) { const g = guideById(state.selectedGuideId); return g || null; }
  const sel = selectedEls();
  return sel.length === 1 ? sel[0] : null;
}

function bindLayerNameInput() {
  const inp = document.getElementById('el-name');
  if (!inp) return;
  inp.addEventListener('focus', () => {
    const t = nameTargetEl();
    _elNameEditId = t ? t.id : null;
    _elNameEditIsGuide = !!state.selectedGuideId;
  });
  inp.addEventListener('change', () => commitLayerName(inp));
}

// 캡처한 _elNameEditId 로 대상을 확정해 blur 시점 선택 변경과 무관하게 적용.
// 빈 이름은 무시(현재값 복원), 무변화면 undo 스텝을 남기지 않는다.
function commitLayerName(inp) {
  const id = _elNameEditId;
  const isGuide = _elNameEditIsGuide;
  _elNameEditId = null; _elNameEditIsGuide = false; // 캡처 소비(중복 커밋 방지)
  const t = id == null ? null : (isGuide ? guideById(id) : elById(id));
  if (!t) { refreshPanels(); return; }
  const next = String(inp.value || '').trim();
  if (!next) { inp.value = t.name; return; } // 빈 이름 무시(현재값 복원)
  if (next === t.name) return;               // 무변화 — undo 스텝 없음
  withHistory(() => { t.name = next; });
  changed();
}

// 진행 중인 레이어 이름 편집을 즉시 확정(이탈 경로용 — 대지전환/미리보기/무대 클릭).
// 캡처가 없으면 무동작(편집 중 아님).
export function commitLayerNameNow() {
  if (_elNameEditId == null) return;
  const inp = document.getElementById('el-name');
  if (inp) commitLayerName(inp); else { _elNameEditId = null; _elNameEditIsGuide = false; }
}

// 변경 후 공통 처리.
function changed() { scheduleAutosave(); render(); refreshPanels(); }

// =============================================================================
// 그룹 속성 컨텍스트(B) — 현재 선택이 '그룹 전체 선택' 상태인지 판정.
// 진입(enteredGroupId) 중이 아니고, 선택된 일반 요소들이 정확히 하나의 그룹에 속하며
// 그 그룹의 모든 멤버를 빠짐없이 덮을 때 'sole group' 으로 본다(그룹 단위 선택과 동치).
// 반환: 해당 groupId 또는 null.
// =============================================================================
function soleSelectedGroupId() {
  if (state.enteredGroupId != null) return null;   // 진입 중에는 그룹 전체 선택이 아님
  if (state.selectedGuideId) return null;
  const sel = selectedEls();
  if (!sel.length) return null;
  const gids = new Set(sel.map((e) => e.groupId));
  if (gids.size !== 1) return null;                // 여러 그룹/비그룹 섞임 → 아님
  const gid = [...gids][0];
  if (gid == null) return null;                    // 비그룹 선택 → 아님
  // 그룹 전체 멤버를 모두 덮는지(부분 선택 아님) 확인.
  const members = groupMembers(gid);
  const selIds = new Set(sel.map((e) => e.id));
  if (members.length !== sel.length) return null;
  return members.every((m) => selIds.has(m.id)) ? gid : null;
}

// 비그룹 다중 선택인지(그룹 멤버를 전혀 포함하지 않는 2개+ 선택) — '묶기' 버튼 활성 판정.
function isPlainMultiSelect() {
  if (state.enteredGroupId != null) return false;
  if (state.selectedGuideId) return false;
  const sel = selectedEls();
  if (sel.length < 2) return false;
  return sel.every((e) => e.groupId == null);
}

// =============================================================================
// 속성 패널 — X/Y/W/H/회전/투명도/텍스트
// =============================================================================
const PROP_FIELDS = ['x', 'y', 'w', 'h', 'rotation'];

function bindPropInputs() {
  for (const f of PROP_FIELDS) {
    const inp = document.getElementById('prop-' + f);
    if (inp) inp.addEventListener('change', () => commitNumber(f, inp));
  }
  // 비율 % 스케일(피드백 C).
  const scaleInp = document.getElementById('prop-scale');
  if (scaleInp) scaleInp.addEventListener('change', () => commitScalePercent(scaleInp));
  const op = document.getElementById('prop-opacity');
  if (op) {
    op.addEventListener('input', () => { liveOpacity(parseFloat(op.value) / 100); syncOpacityNum(); });
    op.addEventListener('change', () => { commitHistory(); opacityPending = false; changed(); });
  }
  // 투명도 0~100% 정수 숫자칸(슬라이더와 양방향). 모델은 0~1 → 입력 100→1.0 변환.
  const opNum = document.getElementById('prop-opacity-num');
  if (opNum) opNum.addEventListener('change', () => commitOpacityPercent(opNum));
  // 레이어 z 직접 지정(1=맨 뒤, 큰 값=맨 앞). 입력 시 해당 순위로 재배치, undo 1스텝.
  const zInp = document.getElementById('prop-z');
  if (zInp) zInp.addEventListener('change', () => commitZRank(zInp));
  // 텍스트 속성
  // 글자 내용(피드백 B): 어떤 이탈 경로(blur/다른요소 클릭/대지전환/미리보기)에서도
  // 마지막 입력이 확실히 모델에 커밋되도록 전용 바인딩 사용(아래 bindTextContentField).
  bindTextContentField('prop-text');
  bindTextField('prop-font', 'fontFamily', (v) => v);
  // 글자크기: 숫자 직접 입력. 무효/0 이하면 되돌림, 정수 반올림·최소 1px 클램프.
  // bindTextField 의 Number(v) 경로는 빈칸(Number('')===0)을 거르지 못해 font-size:0px
  // 가 모델/추출(serialize)까지 전파되는 실제 버그 → 전용 commit 으로 검증.
  const fs = document.getElementById('prop-fontsize');
  if (fs) fs.addEventListener('change', () => commitFontSize(fs));
  // 굵기: 숫자 직접 입력(100~900). 유효하지 않으면 되돌림, 100 단위로 반올림·클램프.
  const fw = document.getElementById('prop-fontweight');
  if (fw) fw.addEventListener('change', () => commitFontWeight(fw));
  bindTextField('prop-color', 'color', (v) => v);
  bindTextField('prop-align', 'align', (v) => v);
  // 줄높이: 숫자 직접 입력. 무효/0 이하면 되돌림, 최소 0.1 클램프(줄간격 붕괴 방지).
  const lh = document.getElementById('prop-lineheight');
  if (lh) lh.addEventListener('change', () => commitLineHeight(lh));
  // 자간(피드백 A): px 직접 입력. 음수/소수 허용, 빈칸/무효는 되돌림. undo 1스텝.
  const ls = document.getElementById('prop-letterspacing');
  if (ls) ls.addEventListener('change', () => commitLetterSpacing(ls));
  // 텍스트 색상 hex 입력칸(피드백 B) — 스와치(prop-color)와 동기화.
  bindHexInput('prop-color-hex', 'prop-color', (v) => {
    withHistory(() => { for (const t of targets()) if (t.type === 'text') t.color = v; });
    changed();
  });

  // Enter 즉시 커밋(이중 안전): 숫자/텍스트/색/폰트 등 모든 단일 줄 prop 입력칸에서
  //   Enter(keydown) → change dispatch + 무대 포커스 복귀. change(blur) 누락 경로
  //   (preventDefault·focus 미이동)에서도 타이핑이 확실히 모델에 커밋되게 한다.
  //   prop-text 는 textarea(여러 줄)일 수 있어 Enter 를 줄바꿈으로 보존(여기서 제외) —
  //   그 커밋은 무대 클릭/blur/commitTextContentNow 가 담당.
  bindEnterCommit();
}

// 단일 줄 prop 입력칸의 Enter 즉시 커밋 바인딩(이중 안전). prop-text 제외(여러 줄 보존).
function bindEnterCommit() {
  const ids = FORCE_COMMIT_IDS.concat(['grp-name', 'el-name']);
  for (const id of ids) {
    const inp = document.getElementById(id);
    if (!inp) continue;
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();           // 폼 제출/줄바꿈 차단
      commitFocusedPropInput();     // change dispatch + blur(정확한 commit* 경로)
      returnFocusToStage();         // 이후 단축키/방향키가 무대에 즉시 먹도록 포커스 복귀
    });
  }
}

// 무대(stage-wrap)로 포커스 복귀 — Enter 커밋 후 방향키/단축키가 입력칸에 묶이지 않게.
function returnFocusToStage() {
  const wrap = document.getElementById('stage-wrap');
  if (wrap && typeof wrap.focus === 'function') { try { wrap.focus(); } catch (_) {} }
}

// =============================================================================
// 도형 속성(사각형/원) — 채우기색/테두리 색·두께/모서리 둥글기.
// 텍스트 속성과 동형: change 바인딩 → withHistory 1스텝 → changed(). 대상은 도형만(type==='shape').
// 색은 bindHexInput(스와치↔hex 동기화), 두께/둥글기는 숫자 직접입력(되돌림 패턴).
// 전부 commitFocusedPropInput 강제커밋 대상(FORCE_COMMIT_IDS)에 포함 → 타이핑 유실 방지.
// =============================================================================
function shapeTargets() {
  return selectedEls().filter((t) => t.type === 'shape');
}

function bindShapeProps() {
  // 채우기색: 스와치 + hex 양방향.
  const fill = document.getElementById('prop-fill');
  if (fill) fill.addEventListener('change', () => {
    withHistory(() => { for (const t of shapeTargets()) t.fill = fill.value; });
    changed();
  });
  bindHexInput('prop-fill-hex', 'prop-fill', (v) => {
    withHistory(() => { for (const t of shapeTargets()) t.fill = v; });
    changed();
  });
  // 테두리 색: 스와치 + hex 양방향.
  const sc = document.getElementById('prop-stroke-color');
  if (sc) sc.addEventListener('change', () => {
    withHistory(() => { for (const t of shapeTargets()) t.stroke = { ...t.stroke, color: sc.value }; });
    changed();
  });
  bindHexInput('prop-stroke-color-hex', 'prop-stroke-color', (v) => {
    withHistory(() => { for (const t of shapeTargets()) t.stroke = { ...t.stroke, color: v }; });
    changed();
  });
  // 테두리 두께(px, 0 이상 정수). 무효는 되돌림(refreshPropPanel 로 현재값 복원).
  const sw = document.getElementById('prop-stroke-width');
  if (sw) sw.addEventListener('change', () => commitStrokeWidth(sw));
  // 모서리 둥글기(px, 0 이상 정수, rect 전용). 무효는 되돌림.
  const br = document.getElementById('prop-border-radius');
  if (br) br.addEventListener('change', () => commitBorderRadius(br));
}

// 테두리 두께 → stroke.width(정수 px, 최소 0). 도형 대상에만. 무효/음수는 되돌림.
function commitStrokeWidth(inp) {
  if (String(inp.value).trim() === '') { refreshPropPanel(); return; }
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { refreshPropPanel(); return; }
  const v = Math.max(0, roundPx(raw));
  withHistory(() => { for (const t of shapeTargets()) t.stroke = { ...t.stroke, width: v }; });
  changed();
}

// 모서리 둥글기 → borderRadius(정수 px, 최소 0). rect 전용(ellipse 는 행 숨김). 무효/음수는 되돌림.
function commitBorderRadius(inp) {
  if (String(inp.value).trim() === '') { refreshPropPanel(); return; }
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { refreshPropPanel(); return; }
  const v = Math.max(0, roundPx(raw));
  withHistory(() => { for (const t of shapeTargets()) t.borderRadius = v; });
  changed();
}

// =============================================================================
// 이미지 속성(A) — 단일 이미지 요소(또는 가이드) 선택 시 '이미지 교체' 버튼.
// 클릭 → io.replaceImageSrc 가 파일 선택 → assets/ 저장(또는 dataUrl) → src/naturalW·H 만
//   교체(위치·크기·회전·투명도·이름·groupId 유지). undo 1스텝은 io 쪽 withHistory 가 담당.
// 교체 후 패널/렌더 동기화는 io 쪽 render() + 여기서 onChange 훅으로 처리.
// =============================================================================
function bindImageProps() {
  const btn = document.getElementById('btn-replace-image');
  if (!btn) return;
  btn.onclick = async () => {
    const t = singleImageTarget();
    if (!t) { toast('이미지를 하나만 선택하세요.', 'info'); return; }
    await replaceImageSrc(t);    // 내부에서 withHistory + render (undo 1스텝)
    refreshPanels();             // 양방향 패널 갱신(비율% 기준 naturalW/H 변경 반영)
    hooks.onChange();            // 자동저장/추가 렌더 동기화(가용 시)
  };
}

// 현재 선택이 '단일 이미지 요소' 또는 '단일 가이드 이미지'면 그 요소, 아니면 null.
// 교체 버튼은 단일 이미지 대상에만 의미가 있다(다중/혼합은 모호 → 비활성).
function singleImageTarget() {
  if (state.selectedGuideId) {
    const g = guideById(state.selectedGuideId);
    return g && g.type === 'image' ? g : null;
  }
  const sel = selectedEls();
  if (sel.length === 1 && sel[0].type === 'image') return sel[0];
  return null;
}

// =============================================================================
// 색상 hex 입력(피드백 B) — #000000 형식. 유효하면 스와치 동기화 후 onApply,
// 잘못된 hex 는 무시/되돌림(스와치 현재값으로 복원).
// =============================================================================
const HEX_RE = /^#?[0-9a-fA-F]{6}$/;

// hexId: 텍스트 입력칸 id, swatchId: <input type=color> id.
function bindHexInput(hexId, swatchId, onApply) {
  const hex = document.getElementById(hexId);
  const swatch = document.getElementById(swatchId);
  if (!hex || !swatch) return;
  hex.addEventListener('change', () => {
    const raw = String(hex.value).trim();
    if (!HEX_RE.test(raw)) { hex.value = swatch.value; return; } // 무시/되돌림
    const norm = raw[0] === '#' ? raw.toLowerCase() : '#' + raw.toLowerCase();
    swatch.value = norm;
    hex.value = norm;
    onApply(norm);
  });
}

function targets() {
  if (state.selectedGuideId) { const g = guideById(state.selectedGuideId); return g ? [g] : []; }
  return selectedEls();
}

// 숫자 입력 확정(change=blur/Enter) → undo 1스텝.
// 최소 단위 1px(피드백 D): x/y/w/h 는 정수로 반올림(w/h 는 최소 MIN_SIZE).
// 회전도 정수화(드래그 doRotate 의 Math.round 와 결과 형식 일치).
function commitNumber(field, inp) {
  // 빈칸 확정 무시(혼합 placeholder 보존). Number('')===0 이 X/Y/회전을 0 으로 덮어쓰는 것 방지.
  if (String(inp.value).trim() === '') { refreshPropPanel(); return; }
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { refreshPropPanel(); return; }
  let v = raw;
  if (field === 'x' || field === 'y' || field === 'rotation') v = roundPx(raw);
  else if (field === 'w' || field === 'h') v = Math.max(MIN_SIZE, roundPx(raw));
  withHistory(() => { for (const t of targets()) t[field] = v; });
  // W/H 변경 시 % 표시 동기화(피드백 C — 양방향).
  if (field === 'w' || field === 'h') syncScalePercent();
  changed();
}

// =============================================================================
// 비율 % 스케일 (피드백 C) — 종횡비 유지. 단일 선택일 때만 의미가 명확.
// 이미지: 원본(naturalW/H)=100% 기준. 텍스트: 선택 시점 w/h 를 100% 기준으로 보관.
// W/H px 입력과 양방향 동기화(%→px 갱신, px→% 표시 갱신).
// =============================================================================
// 텍스트 요소의 100% 기준 박스(선택 시점). id → { w, h }. undo 제외(세션 보조값).
const _textScaleBase = new Map();

// 핸들 리사이즈 확정 시 호출(피드백 C): 해당 텍스트 id 의 100% 기준 박스를 무효화한다.
// 다음 syncScalePercent 가 '현재 박스 = 100%' 로 재설정 → 사용자 직관(현재=100%)과 일치.
// _textScaleBase 는 undo 제외 세션 보조값이라 아키텍처 위배 없음. 이미지는 naturalW 기준이라 무관.
export function invalidateTextScaleBase(id) {
  if (id) _textScaleBase.delete(id);
}

// 세션 보조 캐시 전체 초기화(대지 전환/구조변경 시 호출). 삭제된 대지의 텍스트 id
// 항목이 세션 동안 누적되는 누수를 막는다. 전환 시 선택은 비므로 % 표시도 없어 안전.
// id 는 전역 유일이라 교차 오염은 없으며, 초기화는 '현재=100%' 기준 재설정일 뿐이다.
export function clearTextScaleBase() {
  _textScaleBase.clear();
}

// 한 요소의 스케일 기준 박스(100%) 반환.
function scaleBaseOf(t) {
  if (t.type === 'image' && t.naturalW > 0 && t.naturalH > 0) {
    return { w: t.naturalW, h: t.naturalH };
  }
  // 텍스트(또는 natural 누락): 선택 시점 박스를 기준으로 기억.
  let base = _textScaleBase.get(t.id);
  if (!base) { base = { w: t.w, h: t.h }; _textScaleBase.set(t.id, base); }
  return base;
}

// 현재 단일 선택 요소의 % 값을 W/H 로부터 계산해 입력칸에 표시.
function syncScalePercent() {
  const inp = document.getElementById('prop-scale');
  if (!inp) return;
  const tg = targets();
  if (tg.length !== 1) { inp.value = ''; inp.placeholder = tg.length ? '단일 선택 시' : ''; return; }
  const t = tg[0];
  const base = scaleBaseOf(t);
  if (!base.w) { inp.value = ''; return; }
  inp.value = Math.round((t.w / base.w) * 1000) / 10; // 소수 1자리
  inp.placeholder = '';
}

// % 입력 확정 → W/H 를 기준 박스 × (pct/100) 로 정수 px 적용(종횡비 유지).
function commitScalePercent(inp) {
  const pct = Number(inp.value);
  if (!Number.isFinite(pct) || pct <= 0) { syncScalePercent(); return; }
  const tg = targets();
  if (tg.length !== 1) return; // 다중은 기준 모호 → 무시
  const t = tg[0];
  const base = scaleBaseOf(t);
  const w = Math.max(1, roundPx(base.w * pct / 100));
  const h = Math.max(1, roundPx(base.h * pct / 100));
  // transform-origin center 일관: 중심 유지하며 크기 변경.
  const cx = t.x + t.w / 2; const cy = t.y + t.h / 2;
  withHistory(() => {
    t.w = w; t.h = h;
    t.x = roundPx(cx - w / 2); t.y = roundPx(cy - h / 2);
  });
  changed();
}

// 투명도 슬라이더는 input 중 실시간(히스토리 1회로 코얼레싱).
let opacityPending = false;
function liveOpacity(v) {
  if (!opacityPending) { beginHistory(); opacityPending = true; }
  for (const t of targets()) t.opacity = Math.max(0, Math.min(1, v));
  render();
}

// 투명도 % 숫자칸 → 모델(0~1). 0~100 클램프·정수, 무효는 되돌림. undo 1스텝.
// 슬라이더(prop-opacity)와 양방향: 입력 후 슬라이더/표시 동기화.
function commitOpacityPercent(inp) {
  const pct = Number(inp.value);
  if (!Number.isFinite(pct)) { syncOpacityNum(); return; }
  const v = Math.max(0, Math.min(1, Math.round(pct) / 100));
  withHistory(() => { for (const t of targets()) t.opacity = v; });
  changed();
}

// 슬라이더 값(0~100) → 숫자칸 동기화(드래그 중 양방향).
function syncOpacityNum() {
  const slider = document.getElementById('prop-opacity');
  const num = document.getElementById('prop-opacity-num');
  if (slider && num) num.value = Math.round(Number(slider.value));
}

// 굵기 숫자칸 → fontWeight(100~900, 100 단위). 텍스트 대상에만. 무효는 되돌림. undo 1스텝.
function commitFontWeight(inp) {
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { refreshPropPanel(); return; }
  const v = Math.max(100, Math.min(900, Math.round(raw / 100) * 100));
  withHistory(() => { for (const t of targets()) if (t.type === 'text') t.fontWeight = v; });
  changed();
}

// 글자크기/줄높이 하한(피드백: HIGH). HTML min="1" 은 JS .value 읽기엔 강제되지 않으므로
// JS 에서 직접 클램프한다. fontSize 는 정수 px(최소 1), lineHeight 는 배수(최소 0.1).
const MIN_FONT_SIZE = 1;
const MIN_LINE_HEIGHT = 0.1;

// 글자크기 숫자칸 → fontSize(정수 px, 최소 1). 텍스트 대상에만.
// 빈칸/무효/0 이하는 commitFontWeight 와 동일한 '되돌림' 패턴으로 무시(font-size:0 차단).
function commitFontSize(inp) {
  const raw = Number(inp.value);
  if (!Number.isFinite(raw) || raw <= 0) { refreshPropPanel(); return; }
  const v = Math.max(MIN_FONT_SIZE, roundPx(raw));
  withHistory(() => { for (const t of targets()) if (t.type === 'text') t.fontSize = v; });
  changed();
}

// 줄높이 숫자칸 → lineHeight(배수, 최소 0.1). 텍스트 대상에만.
// 빈칸/무효/0 이하는 되돌림(line-height:0 으로 인한 줄간격 붕괴 차단). 배수라 정수화는 안 함.
function commitLineHeight(inp) {
  const raw = Number(inp.value);
  if (!Number.isFinite(raw) || raw <= 0) { refreshPropPanel(); return; }
  const v = Math.max(MIN_LINE_HEIGHT, raw);
  withHistory(() => { for (const t of targets()) if (t.type === 'text') t.lineHeight = v; });
  changed();
}

// 자간 숫자칸 → letterSpacing(px, 음수/소수 허용). 텍스트 대상에만.
// 빈칸/무효는 되돌림(refreshPropPanel 로 현재값 복원). 0/음수도 유효값이라 허용.
function commitLetterSpacing(inp) {
  if (String(inp.value).trim() === '') { refreshPropPanel(); return; }
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { refreshPropPanel(); return; }
  withHistory(() => { for (const t of targets()) if (t.type === 'text') t.letterSpacing = raw; });
  changed();
}

// =============================================================================
// 레이어 z 직접 지정 — 규칙: 1 = 맨 뒤(가장 작은 z), 큰 값 = 맨 앞.
// 현재 대지 요소를 z 오름차순 정렬한 1-based 순위에서 입력 순위로 이동 후
// z 를 0..n-1 로 재부여(▲▼/드래그 결과와 동일 모델). undo 1스텝. 단일 선택만.
// =============================================================================
function commitZRank(inp) {
  const tg = targets();
  // 가이드/다중 선택은 z 순위 개념이 모호 → 표시 복원 후 무시. 일반 요소 단일 선택만.
  if (tg.length !== 1 || state.selectedGuideId) { syncZRank(); return; }
  const el = tg[0];
  if (!active().elements.includes(el)) { syncZRank(); return; }
  const ordered = [...active().elements].sort((a, b) => a.z - b.z); // 맨 뒤 → 맨 앞
  const n = ordered.length;
  const raw = Number(inp.value);
  if (!Number.isFinite(raw)) { syncZRank(); return; }
  const targetRank = Math.max(1, Math.min(n, Math.round(raw))); // 1-based 클램프
  const from = ordered.indexOf(el);
  const to = targetRank - 1;
  if (from === to) { syncZRank(); return; }
  withHistory(() => {
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    ordered.forEach((e, i) => { e.z = i; }); // 0=맨 뒤 ... n-1=맨 앞
  });
  changed();
}

// 현재 단일 선택 요소의 z 순위(1-based, 1=맨 뒤)를 숫자칸에 표시.
function syncZRank() {
  const inp = document.getElementById('prop-z');
  if (!inp) return;
  const tg = targets();
  if (tg.length !== 1 || state.selectedGuideId || !active().elements.includes(tg[0])) {
    inp.value = ''; inp.placeholder = tg.length > 1 ? '혼합' : ''; inp.max = '';
    return;
  }
  const ordered = [...active().elements].sort((a, b) => a.z - b.z);
  inp.max = String(ordered.length);
  inp.value = ordered.indexOf(tg[0]) + 1; // 1-based
  inp.placeholder = '';
}

function bindTextField(id, field, conv) {
  const inp = document.getElementById(id);
  if (!inp) return;
  inp.addEventListener('change', () => {
    withHistory(() => {
      for (const t of targets()) if (t.type === 'text') t[field] = conv(inp.value);
    });
    changed();
  });
}

// =============================================================================
// 글자 내용 입력칸(피드백 B) — '확실한 커밋' 전용 바인딩.
// 문제: 내용을 바꾸다 다른 곳을 클릭(blur)하면 그 사이 선택이 바뀌어 마지막 입력이
//   엉뚱한 대상에 가거나 유실됐다. 해결:
//   ① focus 시점에 '편집 대상 텍스트 요소 id'를 고정 캡처(이후 선택 변경과 무관).
//   ② input 중 live 반영(히스토리 미오픈, 모델만 갱신 → render 즉시 반영).
//   ③ change/blur 에서 확정(beginHistory→commitHistory 로 undo 1스텝).
//   ④ 빈 문자열도 허용(텍스트 지우기) — 의도된 입력이므로 그대로 반영.
// commitTextContentNow() 는 외부(대지전환/미리보기 진입)에서 강제 커밋용으로 export.
// =============================================================================
let _textEditIds = null;      // focus 시 캡처한 편집 대상 id 배열
let _textEditBefore = null;   // 편집 시작 시 텍스트 값(맵: id → text) — 변화 비교용
let _textHistoryOpen = false; // beginHistory 가 열렸는지

function textTargetsByIds(ids) {
  if (!ids) return [];
  return ids.map((id) => elById(id)).filter((t) => t && t.type === 'text');
}

function bindTextContentField(id) {
  const inp = document.getElementById(id);
  if (!inp) return;

  const captureTargets = () => {
    const ids = targets().filter((t) => t.type === 'text').map((t) => t.id);
    _textEditIds = ids;
    _textEditBefore = new Map(ids.map((tid) => [tid, elById(tid).text]));
    _textHistoryOpen = false;
  };

  // 편집 시작 — 대상 고정. (focus 시 아직 _textEditIds 가 없으면 현재 선택에서 캡처)
  inp.addEventListener('focus', captureTargets);

  // 입력 중 live 반영(undo 미커밋). 모델만 갱신해 무대가 즉시 따라오게.
  inp.addEventListener('input', () => {
    if (!_textEditIds) captureTargets();
    if (!_textHistoryOpen) { beginHistory(); _textHistoryOpen = true; }
    const val = inp.value;
    for (const t of textTargetsByIds(_textEditIds)) t.text = val;
    render(); // 패널 새로고침은 생략(입력 포커스/캐럿 보존)
  });

  // 확정 — change(보통 blur 시 발생) 와 blur 양쪽에서 안전하게 커밋.
  inp.addEventListener('change', () => commitTextContentNow());
  inp.addEventListener('blur', () => commitTextContentNow());
}

// =============================================================================
// 회귀 핵심 수정(재발) — '편집을 떠나는' 상호작용(무대 클릭/요소 클릭/마퀴/패닝/줌/
//   대지전환/미리보기) 진입부에서 '현재 포커스 중인 속성/텍스트 입력칸'을 강제 커밋.
//
// 근본 원인: 속성/텍스트 입력칸은 'change'(보통 blur 시 발생) 에서 commit* 한다.
//   사용자가 입력 후 무대(stageWrap)나 요소를 클릭해 결과를 보려는 순간, 무대
//   mousedown/pointerdown 핸들러의 e.preventDefault()(패닝/핸들/드래그 시작 경로)가
//   포커스 이동(blur)을 막아 'change' 가 발생하지 않고 → 타이핑이 모델에 커밋되지
//   않는다. 또한 onMouseDown 이 state.selection 을 먼저 바꾸면 blur 가 떠도
//   targets() 가 '새 선택'을 가리켜 엉뚱한 대상에 적용/유실된다.
//
// 해결: 무대 상호작용 '진입 즉시'(선택 변경/ render 이전) 이 함수를 호출해
//   focus 중인 입력칸을 명시적으로 커밋한다. 방법은 입력 종류별로 이미 검증된
//   commit* 경로를 그대로 태우는 것:
//     · prop-text  → commitTextContentNow()  (focus 캡처 id 기반)
//     · grp-name   → commitGroupNameNow()    (focus 캡처 gid 기반)
//     · 그 외 모든 prop-* (숫자/색/폰트/자간/해상도 등) → 'change' 이벤트를
//       프로그램적으로 dispatch. 각 입력칸은 이미 change 바인딩으로 올바른
//       commit*(commitNumber/commitFontSize/commitScalePercent/...) 에 연결돼
//       있으므로, dispatch 한 번이 정확한 커밋 경로를 보장한다(중복 구현 금지).
//   dispatch 후 blur() 로 포커스를 비워 '명시적 commit → 진행' 순서를 확정한다
//   (preventDefault 로 자연 blur 가 막히는 케이스 우회).
//
// commit* 들은 모두 '무변화면 undo 스텝 남기지 않음'(commitHistory before===after)
//   이라 포커스만 두고 값 변경이 없었던 경우엔 부작용이 없다(멱등).
// =============================================================================
// 강제 커밋 대상이 되는 입력칸 id 집합(타이핑 후 떠날 때 반드시 확정).
const FORCE_COMMIT_IDS = [
  'prop-x', 'prop-y', 'prop-w', 'prop-h', 'prop-rotation',
  'prop-scale', 'prop-opacity-num', 'prop-z',
  'prop-font', 'prop-fontsize', 'prop-fontweight', 'prop-align',
  'prop-color', 'prop-color-hex', 'prop-lineheight', 'prop-letterspacing',
  // 도형 속성(채우기/테두리/모서리) — 타이핑 후 이탈 시 강제 커밋(유실 방지).
  'prop-fill', 'prop-fill-hex', 'prop-stroke-color', 'prop-stroke-color-hex',
  'prop-stroke-width', 'prop-border-radius',
  'prop-stage-bg', 'prop-stage-bg-hex', 'prop-letterbox', 'prop-letterbox-hex',
  'res-w', 'res-h'
];

// 현재 포커스 중인 속성/텍스트 입력칸이 있으면 '먼저' 커밋한다(무대 클릭/요소 클릭/
// 마퀴/패닝/줌/대지전환/미리보기 등 모든 이탈 상호작용의 진입부에서 호출).
// 반환값 없음. 어떤 입력에도 포커스가 없으면 무동작(저비용).
export function commitFocusedPropInput() {
  const a = document.activeElement;
  if (!a) return;
  const tag = a.tagName;
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !a.isContentEditable) return;
  const id = a.id;

  // 글자 내용/그룹 이름은 focus 캡처 기반 전용 커밋 경로를 그대로 사용.
  if (id === 'prop-text' || a.isContentEditable) { commitTextContentNow(); safeBlur(a); return; }
  if (id === 'grp-name') { commitGroupNameNow(); safeBlur(a); return; }
  if (id === 'el-name') { commitLayerNameNow(); safeBlur(a); return; }

  // 그 외 알려진 prop-* 입력칸: change 이벤트 dispatch → 해당 commit* 핸들러 실행.
  if (FORCE_COMMIT_IDS.includes(id)) {
    dispatchChange(a);
    safeBlur(a);
    return;
  }
  // 알 수 없는 입력칸(레이어 이름 인라인 편집 등)은 blur 만(각자 onblur/onchange 처리).
  safeBlur(a);
}

// change 이벤트를 합성 발생(버블링). 입력칸의 기존 change 리스너가 정확한 commit* 실행.
function dispatchChange(inp) {
  try { inp.dispatchEvent(new Event('change', { bubbles: true })); }
  catch (err) { console.warn('[panels] forced change dispatch 실패:', err); }
}

// preventDefault 로 자연 blur 가 막히는 경로 대비, 명시적으로 포커스 비움.
function safeBlur(el) { try { el.blur(); } catch (_) {} }

// 진행 중인 글자 내용 편집을 즉시 확정(undo 1스텝). 변화 없으면 무동작.
// 대지 전환/미리보기 진입 등 이탈 경로에서 호출해 마지막 입력 유실을 방지한다.
export function commitTextContentNow() {
  if (!_textEditIds) return;
  _textEditIds = null; _textEditBefore = null;
  const open = _textHistoryOpen;
  _textHistoryOpen = false;
  // input 단계에서 beginHistory 가 열렸다면 확정. commitHistory 는 before===after(무변화)면
  // 자동으로 미커밋 처리하므로, 빈 문자열 지우기를 포함한 '실제 변화'만 undo 1스텝으로 남는다.
  if (open) commitHistory();
  changed();
}

// 무대 배경색 / 레터박스 색.
function bindStageBg() {
  const bg = document.getElementById('prop-stage-bg');
  if (bg) bg.addEventListener('change', () => { withHistory(() => { active().background = bg.value; }); changed(); });
  const lb = document.getElementById('prop-letterbox');
  if (lb) lb.addEventListener('change', () => { withHistory(() => { active().letterbox = lb.value; }); changed(); });
  // hex 입력칸(피드백 B).
  bindHexInput('prop-stage-bg-hex', 'prop-stage-bg', (v) => { withHistory(() => { active().background = v; }); changed(); });
  bindHexInput('prop-letterbox-hex', 'prop-letterbox', (v) => { withHistory(() => { active().letterbox = v; }); changed(); });
}

// =============================================================================
// 6방향 정렬(피드백 C) — 좌/가로중앙/우 + 상/세로중앙/하. 인라인 SVG 버튼.
//  · 단위(unit): 그룹은 한 단위로 취급, 그 외 요소는 각자 한 단위.
//  · 단일 단위 선택 = 무대(활성 대지) 경계 기준
//       left:bbox.x→0 / right:bbox.x→stageW-w / cx:(stageW-w)/2
//       top:bbox.y→0 / bottom:bbox.y→stageH-h / cy:(stageH-h)/2
//  · 다중 단위 선택 = 선택 묶음 바운딩박스 기준(left=모두 bbox.left 등).
//  좌표 1px 정수, 그룹 멤버는 같은 delta 로 통째 이동. undo 1스텝.
// =============================================================================
function bindAlign() {
  const map = {
    'align-left': 'left', 'align-cx': 'cx', 'align-right': 'right',
    'align-top': 'top', 'align-cy': 'cy', 'align-bottom': 'bottom'
  };
  for (const [id, edge] of Object.entries(map)) {
    const btn = document.getElementById(id);
    if (btn) btn.onclick = () => alignSelection(edge);
  }
}

// 선택을 '단위'로 묶는다. 그룹은 멤버 전체를 한 단위로, 비그룹은 1요소=1단위.
// 각 단위에 대해 박스(min/max) 와 멤버 목록을 계산.
function selectionUnits(sel) {
  const byGroup = new Map();   // groupId → 요소 배열
  const singles = [];
  for (const el of sel) {
    if (el.groupId != null) {
      if (!byGroup.has(el.groupId)) byGroup.set(el.groupId, []);
      byGroup.get(el.groupId).push(el);
    } else singles.push(el);
  }
  const units = [];
  for (const els of byGroup.values()) units.push(unitOf(els));
  for (const el of singles) units.push(unitOf([el]));
  return units;
}

// 단위 박스는 회전 반영 AABB(rotatedAABB) 기준(피드백 C). 마퀴 교차/무대밖 경고/모으기와
// 동일한 시각 외곽을 쓰므로, 회전 요소를 무대 가장자리/선택 bbox 에 정렬해도 정렬선이 어긋나지 않는다.
// 이동은 강체 평행이동(translation)이라 회전과 무관 — moveUnit 이 el.x/el.y 에 delta 를 더하면
// AABB 도 같은 delta 만큼 움직이므로 좌상단 목표 정렬이 정확히 성립한다.
function unitOf(els) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of els) {
    const b = rotatedAABB(e);
    if (b.x1 < minX) minX = b.x1;
    if (b.y1 < minY) minY = b.y1;
    if (b.x2 > maxX) maxX = b.x2;
    if (b.y2 > maxY) maxY = b.y2;
  }
  return { els, minX, minY, w: maxX - minX, h: maxY - minY };
}

// 한 단위를 dx,dy 만큼 통째 이동(그룹 멤버 동일 적용). 회전과 무관한 강체 평행이동.
function moveUnit(u, dx, dy) {
  for (const el of u.els) { el.x = Math.round(el.x + dx); el.y = Math.round(el.y + dy); }
}

function alignSelection(edge) {
  const sel = selectedEls();
  if (!sel.length) return;
  const units = selectionUnits(sel);
  const { stageW, stageH } = active();
  const horiz = edge === 'left' || edge === 'cx' || edge === 'right';

  // 정렬 기준 좌상단 목표(targetLeft/Top) 계산기. 단일=무대, 다중=묶음 bbox.
  let refMin, refSize;
  if (units.length === 1) {
    refMin = 0;
    refSize = horiz ? stageW : stageH;
  } else {
    const lows = units.map((u) => (horiz ? u.minX : u.minY));
    const highs = units.map((u) => (horiz ? u.minX + u.w : u.minY + u.h));
    refMin = Math.min(...lows);
    refSize = Math.max(...highs) - refMin;
  }

  withHistory(() => {
    for (const u of units) {
      const size = horiz ? u.w : u.h;
      let target;
      if (edge === 'left' || edge === 'top') target = refMin;
      else if (edge === 'right' || edge === 'bottom') target = refMin + refSize - size;
      else target = refMin + (refSize - size) / 2; // cx / cy
      const cur = horiz ? u.minX : u.minY;
      const delta = Math.round(target) - cur;
      if (horiz) moveUnit(u, delta, 0); else moveUnit(u, 0, delta);
    }
  });
  changed();
}

// =============================================================================
// 분배 정렬 + 같은 크기 맞춤(B) — 6방향 정렬 옆 인라인 SVG 버튼.
//  · 분배: 3개+ 단위(unit) 선택 시. 좌우(상하) 끝 단위 고정, 사이 간격 균등(1px 정수).
//    그룹은 한 단위(rotatedAABB 기준)로 취급 — alignSelection 과 동일한 selectionUnits.
//  · 크기 맞춤: 2개+ 요소 선택 시. 가로폭/세로높이를 '선택 중 가장 큰 값'으로 통일.
//    그룹 멤버도 각각 개별 리사이즈(평면 모델이라 자연 처리), 중심 고정(center origin 일관).
//  좌표/크기 1px 정수, 각 동작은 undo 1스텝, 양방향 패널 갱신(changed).
// =============================================================================
function bindDistributeAndSize() {
  bindClick('dist-h', () => distributeSelection(true));
  bindClick('dist-v', () => distributeSelection(false));
  bindClick('size-w', () => matchSizeSelection(true));
  bindClick('size-h', () => matchSizeSelection(false));
}

// 분배: 단위(그룹=1단위)를 축 방향 끝-끝 사이에 균등 간격으로 재배치.
// horiz=true 면 가로, false 면 세로. 끝 두 단위는 고정, 가운데 단위들의 사이 간격을 균등화.
function distributeSelection(horiz) {
  const sel = selectedEls();
  if (!sel.length) return;
  const units = selectionUnits(sel);
  if (units.length < 3) { toast('분배는 3개 이상 선택해야 합니다.', 'info'); return; }
  // 각 단위의 시작 좌표(min)·크기(size) 기준으로 정렬.
  const arr = units.map((u) => ({ u, min: horiz ? u.minX : u.minY, size: horiz ? u.w : u.h }));
  arr.sort((a, b) => a.min - b.min);
  const first = arr[0];
  const last = arr[arr.length - 1];
  // 끝-끝 사이 가용 폭에서 단위 크기 총합을 뺀 빈 공간을 (n-1) 간격으로 균등 분배.
  const span = (last.min + last.size) - first.min;
  const totalSize = arr.reduce((s, a) => s + a.size, 0);
  const gap = (span - totalSize) / (arr.length - 1);
  withHistory(() => {
    let cursor = first.min;
    for (let i = 0; i < arr.length; i += 1) {
      const a = arr[i];
      let target;
      if (i === 0) target = first.min;                       // 첫 단위 고정
      else if (i === arr.length - 1) target = last.min;      // 끝 단위 고정
      else target = cursor;                                  // 가운데: 누적 커서
      const delta = Math.round(target) - a.min;
      if (horiz) moveUnit(a.u, delta, 0); else moveUnit(a.u, 0, delta);
      cursor = target + a.size + gap;                        // 다음 단위 시작 위치
    }
  });
  changed();
}

// 크기 맞춤: 선택 요소들의 가로폭(또는 세로높이)을 '가장 큰 값'으로 통일.
// 텍스트/도형/이미지 공통. 그룹 멤버도 각각 개별 적용(중심 고정). 1px 정수, undo 1스텝.
function matchSizeSelection(horiz) {
  const sel = selectedEls();
  if (sel.length < 2) { toast('크기 맞춤은 2개 이상 선택해야 합니다.', 'info'); return; }
  // 기준 = 선택 중 가장 큰 값(README 명시).
  const ref = Math.max(...sel.map((e) => (horiz ? e.w : e.h)));
  const target = Math.max(MIN_SIZE, roundPx(ref));
  withHistory(() => {
    for (const e of sel) {
      // transform-origin center 일관: 중심 유지하며 한 축 크기만 변경.
      if (horiz) {
        const cx = e.x + e.w / 2;
        e.w = target;
        e.x = roundPx(cx - target / 2);
      } else {
        const cy = e.y + e.h / 2;
        e.h = target;
        e.y = roundPx(cy - target / 2);
      }
      // 텍스트 비율% 기준(선택 시점 박스)을 무효화 → 다음 syncScalePercent 가 현재=100% 로 재설정.
      if (e.type === 'text') invalidateTextScaleBase(e.id);
    }
  });
  changed();
}

// =============================================================================
// 해상도 변경 — 좌표 보존 + 확인 + 무대 밖 경고. undo 1스텝.
// =============================================================================
function bindResolution() {
  const apply = document.getElementById('btn-apply-res');
  if (!apply) return;
  apply.onclick = () => applyResolution();

  const gather = document.getElementById('btn-gather');
  if (gather) gather.onclick = () => gatherIntoStage();
}

// 활성 대지 해상도 적용 — 숫자칸 직접입력 흐름.
// 정수 반올림(roundPx)+min 1 클램프 → 확인 → 좌표 보존 적용 → zoom-to-fit 재계산 → undo 1스텝.
// 적용 후 무대 밖으로 벗어난 요소가 있으면 경고(복구는 [무대 안으로 모으기]).
function applyResolution() {
  const rawW = Number(document.getElementById('res-w').value);
  const rawH = Number(document.getElementById('res-h').value);
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) { refreshPanels(); return; }
  const w = Math.max(1, roundPx(rawW));
  const h = Math.max(1, roundPx(rawH));
  if (!confirm(`해상도를 ${w} × ${h} 로 변경할까요? (현재 대지만, 좌표 보존)`)) { refreshPanels(); return; }
  // 해상도는 대지별 — 활성 대지에만 적용(대지마다 세로/가로 혼합 가능).
  withHistory(() => {
    const ab = active();
    ab.stageW = w; ab.stageH = h;
    for (const g of ab.guides) { g.x = 0; g.y = 0; g.w = w; g.h = h; } // 가이드 꽉채움 재계산
  });
  hooks.refit(); changed();
  // 무대 밖 경고(회전 요소는 회전 후 AABB 기준 — 시각과 일치).
  const out = active().elements.filter((el) => {
    const b = rotatedAABB(el);
    return b.x2 < 0 || b.y2 < 0 || b.x1 > w || b.y1 > h;
  }).length;
  if (out > 0) alert(`해상도 변경 후 ${out}개 요소가 무대 밖에 있습니다. 필요하면 [무대 안으로 모으기]를 누르세요.`);
}

// 무대 밖 요소를 안으로 모으기(복구 액션). 회전 요소는 회전 후 AABB 기준 clamp.
function gatherIntoStage() {
  const { stageW, stageH } = active();
  withHistory(() => {
    for (const el of active().elements) {
      const b = rotatedAABB(el);
      const bw = b.x2 - b.x1, bh = b.y2 - b.y1;
      // AABB 좌상단(b.x1,b.y1)을 무대 안으로 옮긴 만큼 요소 좌표(el.x/el.y)에 반영.
      const targetX1 = Math.max(0, Math.min(b.x1, stageW - bw));
      const targetY1 = Math.max(0, Math.min(b.y1, stageH - bh));
      el.x += targetX1 - b.x1;
      el.y += targetY1 - b.y1;
    }
  });
  changed();
}

// 가이드 잠금 해제 토글.
function bindGuideUnlock() {
  const t = document.getElementById('toggle-guide-unlock');
  if (t) t.addEventListener('change', (e) => { state.ui.guidesUnlocked = e.target.checked; render(); });
}

// =============================================================================
// 선택 미리보기(신설) — 속성 패널 최상단. 선택 요소의 썸네일 + 이름 + 타입 라벨.
//   · 다중 선택(2개+): 'N개 선택'(스택 아이콘).
//   · 그룹 전체 선택: 그룹 이름 + 스택 아이콘 + 멤버 수.
//   · 단일 요소(이미지/텍스트/도형) 또는 가이드: 타입별 썸네일 + 이름 + 타입 라벨.
//   · 선택 없음: 숨김.
// 모든 노드 접근 null-safe(setDisplaySafe/getElementById 가드). state 변경마다 갱신.
// =============================================================================
function refreshSelectionPreview() {
  const box = document.getElementById('sel-preview');
  if (!box) return; // null-safe(구 HTML 호환)
  const info = selectionPreviewInfo();
  if (!info) { box.style.display = 'none'; return; }
  box.style.display = 'flex';
  const thumb = document.getElementById('sel-preview-thumb');
  if (thumb) thumb.innerHTML = info.thumbHtml;
  const nameEl = document.getElementById('sel-preview-name');
  if (nameEl) nameEl.textContent = info.name;
  const typeEl = document.getElementById('sel-preview-type');
  if (typeEl) typeEl.textContent = info.typeLabel;
}

// 현재 선택 컨텍스트 → { thumbHtml, name, typeLabel } 또는 null(선택 없음).
function selectionPreviewInfo() {
  // 가이드 단일 선택.
  if (state.selectedGuideId) {
    const g = guideById(state.selectedGuideId);
    if (!g) return null;
    return { thumbHtml: imageThumbHtml(g), name: g.name || '가이드', typeLabel: '가이드' };
  }
  const sel = selectedEls();
  if (!sel.length) return null;

  // 그룹 전체 선택 → 스택 아이콘 + 그룹명 + 멤버 수.
  const gid = soleSelectedGroupId();
  if (gid != null) {
    const g = groupById(gid);
    const n = groupMembers(gid).length;
    return { thumbHtml: stackIconHtml(), name: g ? g.name : '그룹', typeLabel: `그룹 · 멤버 ${n}개` };
  }

  // 다중 선택 → 'N개 선택'(스택 아이콘).
  if (sel.length > 1) {
    return { thumbHtml: stackIconHtml(), name: `${sel.length}개 선택`, typeLabel: '다중 선택' };
  }

  // 단일 요소(이미지/텍스트/도형).
  const el = sel[0];
  return { thumbHtml: elementThumbHtml(el), name: el.name || typeLabelOf(el), typeLabel: typeLabelOf(el) };
}

// 요소 타입 → 한국어 타입 라벨.
function typeLabelOf(el) {
  if (el.type === 'text') return '텍스트';
  if (el.type === 'shape') return el.shapeType === 'ellipse' ? '도형 · 원' : '도형 · 사각형';
  return '이미지';
}

// 단일 요소 썸네일 HTML(타입별).
function elementThumbHtml(el) {
  if (el.type === 'image') return imageThumbHtml(el);
  if (el.type === 'text') return textThumbHtml(el);
  if (el.type === 'shape') return shapeThumbHtml(el);
  return stackIconHtml();
}

// 이미지(가이드 포함) 썸네일 — kioskasset:// 또는 포터블 dataUrl 을 축소 표시.
function imageThumbHtml(el) {
  const src = el.src && el.src.refType === 'dataUrl' && el.src.dataUrl
    ? el.src.dataUrl
    : `kioskasset://${(el.src && el.src.path) || ''}`;
  return `<img class="sp-img" src="${escAttr(src)}" alt="" draggable="false">`;
}

// 텍스트 썸네일 — 글자 일부 미리보기(최대 24자).
function textThumbHtml(el) {
  const raw = String(el.text || '').replace(/\s+/g, ' ').trim();
  const snippet = raw.length > 24 ? raw.slice(0, 24) + '…' : (raw || '(빈 텍스트)');
  return `<div class="sp-text" style="color:${escAttr(toHex(el.color))}">${escapeHtml(snippet)}</div>`;
}

// 도형 썸네일 — 채우기색 스와치(원/사각). 테두리도 작게 반영.
function shapeThumbHtml(el) {
  const round = el.shapeType === 'ellipse' ? '50%' : '4px';
  const sw = Number(el.stroke && el.stroke.width) || 0;
  const border = sw > 0 ? `border:2px solid ${escAttr((el.stroke && el.stroke.color) || '#000000')};` : '';
  return `<div class="sp-shape" style="background:${escAttr(el.fill)};border-radius:${round};${border}"></div>`;
}

// 그룹/다중 선택 스택 아이콘(인라인 SVG — 외부 라이브러리 금지).
function stackIconHtml() {
  return '<svg class="sp-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">'
    + '<rect x="3" y="8" width="13" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '<path d="M8 8V6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" fill="none" stroke="currentColor" stroke-width="2"/>'
    + '</svg>';
}

// 속성 입력값과 무관한 HTML 속성/텍스트 이스케이프(미리보기 전용).
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// =============================================================================
// 패널 새로고침 — state → 입력칸 값 채우기(다중 '혼합' 처리)
// =============================================================================
export function refreshPanels() {
  refreshSelectionPreview();
  refreshPropPanel();
  refreshLayerNameSection();
  refreshGroupSection();
  refreshLayerPanel();
  const ab = active();
  const bgHex = toHex(ab.background);
  const lbHex = toHex(ab.letterbox);
  // null-안전 setter 로 통일(요소 누락 시 throw 로 인해 commit 핸들러 전체가 중단되어
  // '타이핑이 모델에 반영돼도 화면/패널 갱신이 멎는' 회귀를 막는다 — 가설 #1/#5 방어).
  setValueSafe('prop-stage-bg', bgHex);
  setValueSafe('prop-letterbox', lbHex);
  setHexValue('prop-stage-bg-hex', bgHex);
  setHexValue('prop-letterbox-hex', lbHex);
  setValueSafe('res-w', ab.stageW);
  setValueSafe('res-h', ab.stageH);
}

// 요소가 존재할 때만 .value 설정(누락 시 무시 — refresh 가 throw 로 멎지 않게).
function setValueSafe(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val;
}

function refreshPropPanel() {
  const tg = targets();
  const isText = tg.length > 0 && tg.every((t) => t.type === 'text');
  setDisplaySafe('text-props', isText ? 'block' : 'none');
  refreshShapeSection(tg);
  refreshImageSection();
  const has = tg.length > 0;
  setDisplaySafe('prop-empty', has ? 'none' : 'block');
  setDisplaySafe('prop-body', has ? 'block' : 'none');
  if (!has) return;

  for (const f of PROP_FIELDS) setMixed('prop-' + f, tg.map((t) => t[f]));
  const opVals = tg.map((t) => Math.round(t.opacity * 100));
  const opMixed = !allSame(opVals);
  setValueSafe('prop-opacity', opMixed ? 50 : opVals[0]);
  // 투명도 % 숫자칸: 공통값이면 정수 표시, 섞이면 '혼합' placeholder(빈칸).
  setMixed('prop-opacity-num', opVals);
  // 비율 % 표시 동기화(피드백 C — px 변화 시 % 갱신).
  syncScalePercent();
  // 레이어 z 순위 표시(단일 선택 시 1-based, 1=맨 뒤).
  syncZRank();

  if (isText) {
    // 글자 내용 입력칸이 활성(편집 중)이면 값/캐럿 보존 — 덮어쓰지 않음(피드백 B).
    const textInp = document.getElementById('prop-text');
    if (document.activeElement !== textInp) setMixed('prop-text', tg.map((t) => t.text), true);
    setMixed('prop-fontsize', tg.map((t) => t.fontSize));
    setMixed('prop-lineheight', tg.map((t) => t.lineHeight));
    // 자간(피드백 A): 공통값이면 표시, 섞이면 '혼합'. 구 텍스트는 0 폴백.
    setMixed('prop-letterspacing', tg.map((t) => Number(t.letterSpacing) || 0));
    setSelect('prop-font', tg.map((t) => t.fontFamily));
    setMixed('prop-fontweight', tg.map((t) => t.fontWeight));
    setSelect('prop-align', tg.map((t) => t.align));
    const c = tg.map((t) => t.color);
    const colorHex = allSame(c) ? toHex(c[0]) : '#000000';
    setValueSafe('prop-color', colorHex);
    setHexValue('prop-color-hex', colorHex);
  }
}

// =============================================================================
// 도형 속성 섹션 — 도형만 선택됐을 때 표시. 채우기/테두리 색·두께/모서리(rect 전용).
// 다중 도형이면 공통값만 표시, 섞이면 '혼합'(setMixed)/기본색. ellipse 가 하나라도 있으면
// 모서리 행 숨김(rect 전용 의미). 색 스와치/hex 모두 양방향 갱신(null-safe).
// =============================================================================
function refreshShapeSection(tg) {
  const isShape = tg.length > 0 && tg.every((t) => t.type === 'shape');
  setDisplaySafe('shape-props', isShape ? 'block' : 'none');
  if (!isShape) return;
  // 채우기색.
  const fills = tg.map((t) => t.fill);
  const fillHex = allSame(fills) ? toHex(fills[0]) : '#cccccc';
  setValueSafe('prop-fill', fillHex);
  setHexValue('prop-fill-hex', fillHex);
  // 테두리 색.
  const strokeColors = tg.map((t) => (t.stroke && t.stroke.color) || '#000000');
  const scHex = allSame(strokeColors) ? toHex(strokeColors[0]) : '#000000';
  setValueSafe('prop-stroke-color', scHex);
  setHexValue('prop-stroke-color-hex', scHex);
  // 테두리 두께 / 모서리(공통값이면 표시, 섞이면 '혼합').
  setMixed('prop-stroke-width', tg.map((t) => Number(t.stroke && t.stroke.width) || 0));
  setMixed('prop-border-radius', tg.map((t) => Number(t.borderRadius) || 0));
  // 모서리 행: rect 전용 — ellipse 가 하나라도 섞이면 숨김.
  const hasEllipse = tg.some((t) => t.shapeType === 'ellipse');
  setDisplaySafe('shape-radius-row', hasEllipse ? 'none' : 'flex');
}

// 이미지 섹션(A) — '이미지 교체' 버튼. 단일 이미지(요소/가이드) 선택 시에만 표시.
// 다중/혼합/타입 불일치면 숨김(singleImageTarget 가 null). null-safe(setDisplaySafe).
function refreshImageSection() {
  setDisplaySafe('image-props', singleImageTarget() ? 'block' : 'none');
}

// 레이어 이름 섹션 — 단일 요소/가이드 선택 시에만 노출. 입력 중(포커스)이면 값 덮어쓰지 않음.
function refreshLayerNameSection() {
  const t = nameTargetEl();
  setDisplaySafe('layer-name-props', t ? 'block' : 'none');
  if (!t) return;
  const inp = document.getElementById('el-name');
  if (inp && document.activeElement !== inp) inp.value = t.name || '';
}

// =============================================================================
// 그룹 속성 섹션(B) — 컨텍스트에 따라 표시/숨김. 모든 노드 null-safe(setDisplaySafe).
//   · 그룹 전체 선택(soleSelectedGroupId): '그룹 속성' 섹션(이름 + 해제/추가/빼기).
//   · 비그룹 다중 선택(isPlainMultiSelect): 같은 자리에서 '묶기' 버튼만 활성.
//   · 진입 + 자식 선택: 요소 일반 속성 + '그룹에서 빼기' 버튼(child-remove) 노출.
//   · 그 외: 모두 숨김.
// =============================================================================
function refreshGroupSection() {
  const gid = soleSelectedGroupId();
  const plainMulti = isPlainMultiSelect();
  const childEditing = state.enteredGroupId != null && selectedEls().length > 0;

  // 그룹 전체 선택 → 이름/액션 섹션.
  setDisplaySafe('group-props', gid != null ? 'block' : 'none');
  if (gid != null) {
    const g = groupById(gid);
    const nameInp = document.getElementById('grp-name');
    // 입력 중(포커스)이면 덮어쓰지 않음(이름 타이핑 보존).
    if (g && nameInp && document.activeElement !== nameInp) nameInp.value = g.name;
    const cnt = document.getElementById('grp-member-count');
    if (cnt) cnt.textContent = String(groupMembers(gid).length);
  }

  // 비그룹 다중 선택 → '묶기' 버튼 줄.
  setDisplaySafe('group-make', plainMulti ? 'block' : 'none');

  // 진입 자식 편집 → 요소 속성 옆 '그룹에서 빼기'.
  setDisplaySafe('child-group-actions', childEditing ? 'block' : 'none');
}

// hex 텍스트 입력칸 값 설정(요소가 없으면 무시).
function setHexValue(id, val) {
  const inp = document.getElementById(id);
  if (inp) inp.value = val;
}

// 요소가 존재할 때만 style.display 설정(누락 시 무시).
function setDisplaySafe(id, val) {
  const el = document.getElementById(id);
  if (el) el.style.display = val;
}

function setMixed(id, vals, isText = false) {
  const inp = document.getElementById(id);
  if (!inp) return;
  if (allSame(vals)) { inp.value = isText ? vals[0] : round(vals[0]); inp.placeholder = ''; }
  else { inp.value = ''; inp.placeholder = '혼합'; }
}
function setSelect(id, vals) {
  const inp = document.getElementById(id);
  if (inp) inp.value = allSame(vals) ? vals[0] : '';
}
function allSame(a) { return a.length > 0 && a.every((v) => v === a[0]); }
function round(v) { return typeof v === 'number' ? Math.round(v * 100) / 100 : v; }
function toHex(c) { return /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#000000'; }

// =============================================================================
// 레이어 패널 — 일반 요소(z 내림차순) + 가이드 섹션. 선택/표시/순서/이름변경.
// =============================================================================
function refreshLayerPanel() {
  const list = document.getElementById('layer-list');
  list.innerHTML = buildLayerTreeHtml() || '<li class="layer-empty">요소 없음</li>';

  const glist = document.getElementById('guide-list');
  glist.innerHTML = active().guides.map(guideRow).join('') || '<li class="layer-empty">가이드 없음</li>';
  wireLayerEvents();
}

// =============================================================================
// 레이어 트리(피드백 D) — 그룹을 부모 노드(▸▾)로, 멤버를 자식(들여쓰기)으로 표시.
// 정렬: z 내림차순(위=앞). 그룹은 멤버 최대 z 위치에 배치, 멤버는 그룹 안에서 z 내림차순.
// 비그룹 요소는 자기 z 위치에 단독 표시. 가이드는 기존대로 별도 섹션.
// =============================================================================
function buildLayerTreeHtml() {
  const els = active().elements;
  if (!els.length) return '';
  const groups = active().groups;
  const groupMaxZ = new Map(); // groupId → 멤버 최대 z
  for (const el of els) {
    if (el.groupId != null) {
      const cur = groupMaxZ.get(el.groupId);
      if (cur == null || el.z > cur) groupMaxZ.set(el.groupId, el.z);
    }
  }
  // 표시 항목: { kind:'el'|'group', z, ... } 를 z 내림차순 정렬.
  const items = [];
  for (const el of els) {
    if (el.groupId == null) items.push({ kind: 'el', z: el.z, el });
  }
  for (const g of groups) {
    const z = groupMaxZ.has(g.id) ? groupMaxZ.get(g.id) : -1;
    items.push({ kind: 'group', z, group: g });
  }
  items.sort((a, b) => b.z - a.z);

  return items.map((it) => {
    if (it.kind === 'el') return layerRow(it.el, false);
    return groupBlockHtml(it.group);
  }).join('');
}

// 그룹 헤더(부모) + (펼침 시) 자식 멤버들(z 내림차순, 들여쓰기).
function groupBlockHtml(g) {
  const members = groupMembers(g.id).sort((a, b) => b.z - a.z);
  // 그룹 선택 여부: 멤버 중 하나라도 선택되어 있으면 그룹 선택으로 표시(그룹 단위 선택).
  const anySel = members.some((m) => state.selection.includes(m.id));
  const sel = anySel ? 'sel' : '';
  const caret = g.collapsed ? '▸' : '▾';
  const eye = members.every((m) => m.visible) ? '◉' : (members.some((m) => m.visible) ? '◐' : '○');
  const lock = members.every((m) => m.locked) ? '●' : '○';
  const header = `<li class="layer-row group-head ${sel}" data-grp="${g.id}" draggable="true">
    <span class="grp-caret" data-grpcaret="${g.id}" title="접기/펴기">${caret}</span>
    <button class="eye" data-grpeye="${g.id}" title="그룹 표시 토글">${eye}</button>
    <button class="lock" data-grplock="${g.id}" title="그룹 잠금 토글">${lock}</button>
    <span class="ic">▣</span>
    <span class="nm" data-grpname="${g.id}" title="더블클릭하여 이름 변경">${escapeHtml(g.name)}</span>
    <span class="zbtns"><button data-grpup="${g.id}" title="그룹 앞으로">▲</button><button data-grpdown="${g.id}" title="그룹 뒤로">▼</button></span>
  </li>`;
  if (g.collapsed) return header;
  const children = members.map((m) => layerRow(m, true)).join('');
  return header + children;
}

function layerRow(el, isChild = false) {
  const sel = state.selection.includes(el.id) ? 'sel' : '';
  // 무대 밖 판정 — 회전 요소는 회전 후 AABB 기준(시각과 일치).
  const b = rotatedAABB(el);
  const ab = active();
  const out = (b.x2 < 0 || b.y2 < 0 || b.x1 > ab.stageW || b.y1 > ab.stageH);
  const warn = out ? '<span class="warn" title="무대 밖">!</span>' : '';
  const eye = el.visible ? '◉' : '○';
  const lock = el.locked ? '●' : '○'; // 잠금/해제 (속이 찬 점 = 잠김)
  const icon = layerIcon(el);
  const childCls = isChild ? ' layer-child' : '';
  return `<li class="layer-row${childCls} ${sel}" data-id="${el.id}" draggable="true">
    <span class="drag-grip" title="드래그로 순서 변경">⋮⋮</span>
    <button class="eye" data-eye="${el.id}">${eye}</button>
    <button class="lock" data-lock="${el.id}" title="잠금 토글">${lock}</button>
    <span class="ic">${icon}</span>
    <span class="nm" data-name="${el.id}" title="더블클릭하여 이름 변경">${escapeHtml(el.name)}</span>
    ${warn}
    <span class="zbtns"><button data-up="${el.id}">▲</button><button data-down="${el.id}">▼</button></span>
  </li>`;
}

// 레이어 아이콘(타입별). 텍스트=T, 도형=모양(■/●), 이미지=▤.
function layerIcon(el) {
  if (el.type === 'text') return 'T';
  if (el.type === 'shape') return el.shapeType === 'ellipse' ? '●' : '■';
  return '▤';
}

function guideRow(g) {
  const sel = state.selectedGuideId === g.id ? 'sel' : '';
  const eye = g.visible ? '◉' : '○';
  return `<li class="layer-row guide-row ${sel}" data-gid="${g.id}" draggable="true">
    <span class="drag-grip" title="드래그로 순서 변경">⋮⋮</span>
    <button class="eye" data-geye="${g.id}">${eye}</button>
    <span class="ic">▦</span>
    <span class="nm" data-gname="${g.id}" title="더블클릭하여 이름 변경">${escapeHtml(g.name)}</span>
    <span class="zbtns"><button data-gup="${g.id}">▲</button><button data-gdown="${g.id}">▼</button></span>
  </li>`;
}

// =============================================================================
// 레이어 행(일반 요소) 클릭 — 그룹 자식이면 '진입 + 그 자식 하나만' 선택(Figma식),
//   비그룹 최상위 요소면 진입 해제 후 그 요소 단일 선택. Shift/Ctrl 다중선택은
//   그룹 단위(expandSelectionToGroups)로 누적(진입 없이 평소 동작 유지).
// 이로써 펼친 그룹의 자식 행 클릭이 캔버스/속성 모두 그 자식 기준이 되어 개별
//   드래그/리사이즈/회전/속성편집/이름변경이 캔버스 더블클릭 진입과 동일하게 동작한다.
// =============================================================================
function onLayerElementClick(id, e) {
  const el = elById(id);
  if (!el) return;
  state.selectedGuideId = null;

  // Shift/Ctrl: 그룹 단위 토글 누적(진입 컨텍스트는 건드리지 않음 — 평소 동작 유지).
  if (e.shiftKey || e.ctrlKey) {
    const i = state.selection.indexOf(id);
    if (i >= 0) state.selection.splice(i, 1); else state.selection.push(id);
    state.selection = expandSelectionToGroups(state.selection);
    changed();
    return;
  }

  // 단일 클릭(모디파이어 없음).
  if (el.groupId != null) {
    // 그룹 자식 → 그 그룹에 진입하고 자식 하나만 선택(캔버스/속성 모두 그 자식 기준).
    enterGroup(el.groupId);
    state.selection = [id];
  } else {
    // 비그룹 최상위 요소 → 진입 해제 후 그 요소 단일 선택.
    exitGroup();
    state.selection = [id];
  }
  changed();
}

function wireLayerEvents() {
  document.querySelectorAll('.layer-row[data-id]').forEach((row) => {
    row.onclick = (e) => {
      if (e.target.closest('button') || e.target.classList.contains('rename-input')) return;
      onLayerElementClick(row.dataset.id, e);
    };
  });
  document.querySelectorAll('[data-eye]').forEach((b) => b.onclick = (ev) => {
    ev.stopPropagation();
    const el = elById(b.dataset.eye);
    withHistory(() => { el.visible = !el.visible; }); changed();
  });
  document.querySelectorAll('[data-lock]').forEach((b) => b.onclick = (ev) => {
    ev.stopPropagation();
    const el = elById(b.dataset.lock);
    if (!el) return;
    withHistory(() => { el.locked = !el.locked; });
    // 잠긴 요소는 선택 유지가 무의미 → 선택 해제.
    if (el.locked) state.selection = state.selection.filter((id) => id !== el.id);
    changed();
  });
  document.querySelectorAll('[data-up]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveZ(b.dataset.up, +1); });
  document.querySelectorAll('[data-down]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveZ(b.dataset.down, -1); });
  document.querySelectorAll('[data-name]').forEach((s) => s.ondblclick = () => renameLayer(s, false));

  // ── 그룹 헤더(부모 노드) 이벤트 ──────────────────────────────────────────────
  // 접기/펴기: collapsed 토글(뷰 상태 — undo 제외, 자동저장만). 그룹 헤더 클릭=그룹 전체 선택.
  document.querySelectorAll('[data-grpcaret]').forEach((c) => c.onclick = (ev) => {
    ev.stopPropagation();
    const g = groupById(c.dataset.grpcaret);
    if (g) { g.collapsed = !g.collapsed; scheduleAutosave(); render(); refreshPanels(); }
  });
  document.querySelectorAll('.group-head[data-grp]').forEach((row) => {
    row.onclick = (e) => {
      if (e.target.closest('button') || e.target.closest('[data-grpcaret]') || e.target.classList.contains('rename-input')) return;
      const gid = row.dataset.grp;
      const memberIds = groupMembers(gid).map((m) => m.id);
      if (e.shiftKey || e.ctrlKey) {
        // 토글: 이미 전부 선택돼 있으면 제거, 아니면 추가.
        const allSel = memberIds.every((id) => state.selection.includes(id));
        if (allSel) state.selection = state.selection.filter((id) => !memberIds.includes(id));
        else state.selection = [...new Set([...state.selection, ...memberIds])];
      } else {
        // 그룹 헤더 단일 클릭 = 그룹 전체 선택. 자식 진입 컨텍스트가 남아 있으면 해제해야
        //   속성 패널이 '그룹 속성'(soleSelectedGroupId)로 전환된다(진입 중이면 그룹 전체 아님).
        exitGroup();
        state.selection = [...memberIds]; state.selectedGuideId = null;
      }
      changed();
    };
  });
  // 그룹 표시 토글(멤버 전체 visible 일괄). 모두 보이면 숨김, 아니면 모두 표시. undo 1스텝.
  document.querySelectorAll('[data-grpeye]').forEach((b) => b.onclick = (ev) => {
    ev.stopPropagation();
    const members = groupMembers(b.dataset.grpeye);
    if (!members.length) return;
    const allVisible = members.every((m) => m.visible);
    withHistory(() => { for (const m of members) m.visible = !allVisible; });
    changed();
  });
  // 그룹 잠금 토글(멤버 전체 locked 일괄). 잠그면 선택 해제. undo 1스텝.
  document.querySelectorAll('[data-grplock]').forEach((b) => b.onclick = (ev) => {
    ev.stopPropagation();
    const members = groupMembers(b.dataset.grplock);
    if (!members.length) return;
    const allLocked = members.every((m) => m.locked);
    withHistory(() => { for (const m of members) m.locked = !allLocked; });
    if (!allLocked) { const ids = new Set(members.map((m) => m.id)); state.selection = state.selection.filter((id) => !ids.has(id)); }
    changed();
  });
  // 그룹 순서이동(통째): 멤버 전체를 한 칸 앞/뒤로(인접 비그룹 또는 다른 그룹과 z 블록 스왑).
  document.querySelectorAll('[data-grpup]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveGroupZ(b.dataset.grpup, +1); });
  document.querySelectorAll('[data-grpdown]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveGroupZ(b.dataset.grpdown, -1); });
  document.querySelectorAll('[data-grpname]').forEach((s) => s.ondblclick = () => renameGroup(s));

  document.querySelectorAll('.layer-row[data-gid]').forEach((row) => {
    row.onclick = (e) => {
      if (e.target.closest('button') || e.target.classList.contains('rename-input')) return;
      state.selectedGuideId = row.dataset.gid; state.selection = []; changed();
    };
  });
  document.querySelectorAll('[data-geye]').forEach((b) => b.onclick = (ev) => {
    ev.stopPropagation();
    const g = guideById(b.dataset.geye);
    withHistory(() => { g.visible = !g.visible; }); changed();
  });
  document.querySelectorAll('[data-gup]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveGuide(b.dataset.gup, -1); });
  document.querySelectorAll('[data-gdown]').forEach((b) => b.onclick = (ev) => { ev.stopPropagation(); moveGuide(b.dataset.gdown, +1); });
  document.querySelectorAll('[data-gname]').forEach((s) => s.ondblclick = () => renameLayer(s, true));

  wireLayerDnd();
}

// =============================================================================
// 레이어 드래그 재정렬 + 그룹 편입/이탈(피드백 A + B-2) — HTML5 draggable.
// · 요소→요소(드롭): z 재배치 + 드롭 대상의 그룹 컨텍스트를 그대로 채택
//     - 대상이 그룹 자식이면 그 그룹에 편입(groupId=대상.groupId)
//     - 대상이 최상위(비그룹) 요소면 그룹에서 이탈(groupId=null)
// · 요소→그룹 헤더(드롭): 그 그룹에 편입(groupId=그룹), z 는 그룹 맨 위로.
// · 가이드는 가이드끼리만 순서 변경(기존 동작 유지).
// 편입/이탈로 멤버 1개 이하가 된 옛 그룹은 cleanupTrivialGroups 로 자동 정리. undo 1스텝.
// ▲▼ 버튼은 그대로 유지(이 함수는 추가 경로일 뿐).
// =============================================================================
let _dndSrc = null; // { kind:'el'|'guide', id }

function wireLayerDnd() {
  document.querySelectorAll('.layer-row[data-id]').forEach((row) => {
    bindRowDnd(row, 'el', row.dataset.id);
  });
  document.querySelectorAll('.layer-row[data-gid]').forEach((row) => {
    bindRowDnd(row, 'guide', row.dataset.gid);
  });
  // 그룹 헤더는 요소 드롭 대상(편입)으로만 동작(가이드 드롭은 거부).
  document.querySelectorAll('.group-head[data-grp]').forEach((row) => {
    bindGroupHeaderDrop(row, row.dataset.grp);
  });
}

function bindRowDnd(row, kind, id) {
  row.addEventListener('dragstart', (e) => {
    _dndSrc = { kind, id };
    row.classList.add('dragging');
    try { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
  });
  row.addEventListener('dragend', clearDndVisuals);
  row.addEventListener('dragover', (e) => {
    if (!_dndSrc || _dndSrc.kind !== kind) return; // 요소↔가이드 교차 드롭 금지
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
  row.addEventListener('drop', (e) => {
    e.preventDefault();
    row.classList.remove('drop-target');
    if (!_dndSrc || _dndSrc.kind !== kind || _dndSrc.id === id) return;
    if (kind === 'el') reorderElement(_dndSrc.id, id);
    else reorderGuide(_dndSrc.id, id);
  });
}

// 그룹 헤더 드롭존 — 요소를 그룹에 편입(B-2). 가이드 드롭은 무시.
function bindGroupHeaderDrop(row, gid) {
  row.addEventListener('dragover', (e) => {
    if (!_dndSrc || _dndSrc.kind !== 'el') return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
  row.addEventListener('drop', (e) => {
    e.preventDefault();
    row.classList.remove('drop-target');
    if (!_dndSrc || _dndSrc.kind !== 'el') return;
    joinElementToGroupTop(_dndSrc.id, gid);
  });
}

function clearDndVisuals() {
  document.querySelectorAll('.layer-row.drop-target, .layer-row.dragging')
    .forEach((r) => r.classList.remove('drop-target', 'dragging'));
  _dndSrc = null;
}

// 요소→요소 드롭: z 재배치 + 대상의 그룹 컨텍스트 채택(편입/이탈을 자연히 처리).
// 레이어 목록은 z 내림차순(위=앞). 화면 순서대로 z 를 0..n-1 역순 재부여한다.
function reorderElement(srcId, targetId) {
  const src = elById(srcId), tgt = elById(targetId);
  if (!src || !tgt) return;
  const targetGroup = tgt.groupId != null ? tgt.groupId : null; // 대상의 그룹(없으면 최상위)
  const ordered = [...active().elements].sort((a, b) => b.z - a.z); // 화면 표시 순서
  const from = ordered.findIndex((e) => e.id === srcId);
  const to = ordered.findIndex((e) => e.id === targetId);
  if (from < 0 || to < 0) return;
  withHistory(() => {
    src.groupId = targetGroup; // 편입(대상 그룹) 또는 이탈(null)
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    ordered.forEach((e, i) => { e.z = ordered.length - 1 - i; }); // 위(0)=최대 z
    cleanupTrivialGroups(); // 떠난 옛 그룹이 멤버 1개 이하면 정리
  });
  changed();
}

// 요소→그룹 헤더 드롭: 그 그룹에 편입하고 z 를 그룹 멤버 위(현재 max z+1 상당)로 올린다.
function joinElementToGroupTop(srcId, gid) {
  const src = elById(srcId);
  if (!src || !active().groups.some((g) => g.id === gid)) return;
  if (src.groupId === gid) return; // 이미 그 그룹
  // 그룹 멤버의 최대 z 바로 위로 끼우기 위해, 전체를 z 내림차순 정렬 후 그룹 최상단 멤버 앞에 배치.
  const ordered = [...active().elements].sort((a, b) => b.z - a.z);
  const from = ordered.findIndex((e) => e.id === srcId);
  if (from < 0) return;
  // 그룹의 최상단(가장 큰 z) 멤버 위치를 찾아 그 앞에 끼움. 멤버가 없으면 맨 위.
  let insertAt = ordered.findIndex((e) => e.groupId === gid);
  if (insertAt < 0) insertAt = 0;
  withHistory(() => {
    src.groupId = gid;
    const [moved] = ordered.splice(from, 1);
    const at = insertAt > from ? insertAt - 1 : insertAt;
    ordered.splice(at, 0, moved);
    ordered.forEach((e, i) => { e.z = ordered.length - 1 - i; });
    cleanupTrivialGroups();
  });
  changed();
}

// 가이드는 배열 순서가 곧 스택 순서(뒤가 위). 레이어 목록 표시 순서대로 재배치.
function reorderGuide(srcId, targetId) {
  const arr = active().guides;
  const from = arr.findIndex((g) => g.id === srcId);
  const to = arr.findIndex((g) => g.id === targetId);
  if (from < 0 || to < 0) return;
  withHistory(() => {
    const [moved] = arr.splice(from, 1);
    arr.splice(to, 0, moved);
  });
  changed();
}

// 가이드 순서 한 칸 이동(guides 배열 내 위치 스왑 → 렌더 스택 순서 반영).
function moveGuide(id, dir) {
  const arr = active().guides;
  const idx = arr.findIndex((g) => g.id === id);
  if (idx < 0) return;
  const j = idx + dir;
  if (j < 0 || j >= arr.length) return;
  withHistory(() => { const t = arr[idx]; arr[idx] = arr[j]; arr[j] = t; });
  changed();
}

// z-order 한 칸 이동(인접 요소와 z 스왑).
function moveZ(id, dir) {
  const el = elById(id);
  if (!el) return;
  const sorted = [...active().elements].sort((a, b) => a.z - b.z);
  const idx = sorted.indexOf(el);
  const swap = sorted[idx + dir];
  if (!swap) return;
  withHistory(() => { const t = el.z; el.z = swap.z; swap.z = t; });
  changed();
}

// =============================================================================
// 그룹 z 통째 이동(피드백 D) — 표시 항목(단독 요소 + 그룹)을 z 내림차순으로 본 뒤
// 대상 그룹 블록을 인접 블록과 통째로 스왑. 이후 전체 요소 z 를 블록 순서대로 0..n-1 재부여.
// dir:+1 = 앞으로(위), -1 = 뒤로(아래). undo 1스텝.
// =============================================================================
function orderedLayerItems() {
  const els = active().elements;
  const groups = active().groups;
  const groupMaxZ = new Map();
  for (const el of els) {
    if (el.groupId != null) {
      const cur = groupMaxZ.get(el.groupId);
      if (cur == null || el.z > cur) groupMaxZ.set(el.groupId, el.z);
    }
  }
  const items = [];
  for (const el of els) if (el.groupId == null) items.push({ z: el.z, els: [el] });
  for (const g of groups) {
    const members = groupMembers(g.id);
    if (!members.length) continue;
    items.push({ z: groupMaxZ.get(g.id), els: members });
  }
  items.sort((a, b) => b.z - a.z); // 위(앞) = 인덱스 0
  return items;
}

function moveGroupZ(gid, dir) {
  const items = orderedLayerItems();
  const idx = items.findIndex((it) => it.els.length && it.els[0].groupId === gid);
  if (idx < 0) return;
  // dir:+1 앞으로 = 위(인덱스 감소), -1 뒤로 = 아래(인덱스 증가).
  const j = dir > 0 ? idx - 1 : idx + 1;
  if (j < 0 || j >= items.length) return;
  withHistory(() => {
    const tmp = items[idx]; items[idx] = items[j]; items[j] = tmp;
    // 블록 순서대로 z 재부여: 위(인덱스 0) 블록일수록 큰 z. 블록 내부 상대순서 보존.
    let cur = items.reduce((s, it) => s + it.els.length, 0) - 1; // 가장 큰 z 부터
    for (const it of items) {
      const ordered = [...it.els].sort((a, b) => a.z - b.z); // 내부: 작은 z → 큰 z
      for (let k = ordered.length - 1; k >= 0; k -= 1) { ordered[k].z = cur; cur -= 1; }
    }
  });
  changed();
}

// 그룹 이름 인라인 변경(undo 1스텝). renameLayer 와 동일 패턴.
// ESC 취소 → done(false). 이때 onblur 가 뒤이어 done(true)로 재커밋(중복)하지 않도록
//   _finished 가드로 1회만 실행하고 핸들러를 즉시 떼어낸다(beginInlineEdit 와 동형).
// 빈 입력(공백 포함 trim 후 빈 문자열)은 기존 이름 유지(되돌림). 무변화면 undo 미커밋.
function renameGroup(span) {
  const gid = span.dataset.grpname;
  const g = groupById(gid);
  if (!g) return;
  const inp = document.createElement('input');
  inp.value = g.name; inp.className = 'rename-input';
  span.replaceWith(inp); inp.focus(); inp.select();
  let finished = false;
  const done = (commit) => {
    if (finished) return; // 중복(blur+keydown) 가드
    finished = true;
    inp.onblur = null; inp.onkeydown = null;
    if (commit) {
      const next = String(inp.value || '').trim();
      if (next && next !== g.name) withHistory(() => { g.name = next; });
    }
    changed();
  };
  inp.onblur = () => done(true);
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') done(false); };
}

// 인라인 이름 변경(요소/가이드). ESC 취소·빈 이름 되돌림·undo 1스텝.
// renameGroup 과 동일한 _finished 가드로 ESC 후 onblur 재커밋(중복)을 방지한다.
function renameLayer(span, isGuide) {
  const id = isGuide ? span.dataset.gname : span.dataset.name;
  const t = isGuide ? guideById(id) : elById(id);
  if (!t) return;
  const inp = document.createElement('input');
  inp.value = t.name; inp.className = 'rename-input';
  span.replaceWith(inp); inp.focus(); inp.select();
  let finished = false;
  const done = (commit) => {
    if (finished) return; // 중복(blur+keydown) 가드
    finished = true;
    inp.onblur = null; inp.onkeydown = null;
    if (commit) {
      const next = String(inp.value || '').trim();
      if (next && next !== t.name) withHistory(() => { t.name = next; });
    }
    changed();
  };
  inp.onblur = () => done(true);
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') done(false); };
}

// =============================================================================
// 인라인 텍스트 편집 — 무대 위 텍스트 더블클릭. Enter 확정 / ESC 취소.
// =============================================================================
export function beginInlineEdit(id) {
  const el = elById(id);
  if (!el || el.type !== 'text') return;
  const node = document.querySelector(`.el-text[data-id="${id}"]`);
  if (!node) return;
  const before = el.text;
  node.setAttribute('contenteditable', 'true');
  node.classList.add('editing');
  node.focus();
  placeCaretEnd(node);

  // 어떤 이탈 경로(blur/다른요소 클릭/대지전환/미리보기/Enter)에서도 한 번만 확정(피드백 B).
  // 입력 중 el.text 를 live 로 갱신해 모델이 절대 뒤처지지 않게 하되, '첫 live mutation 직전'에
  // beginHistory() 를 1회 열어(패널 경로 bindTextContentField 와 동일) 종료 시 commitHistory() 로
  // undo 1스텝이 정확히 남게 한다. commitHistory 는 before===after(무변화)면 자동 미커밋하므로
  // ESC 취소(되돌린 값)나 변경 없는 종료에서는 스텝이 남지 않는다(빈 문자열 지우기는 실제 변화라 커밋).
  let done = false;
  let opened = false; // beginHistory 가 열렸는지(첫 입력 시 1회)
  const finish = (commit) => {
    if (done) return; // 중복 호출(blur+keydown) 가드
    done = true;
    node.onblur = null; node.oninput = null; node.onkeydown = null;
    node.removeAttribute('contenteditable');
    node.classList.remove('editing');
    const cur = elById(id); // 그 사이 대지 전환/삭제 가능성 방어
    if (!cur) { if (opened) commitHistory(); changed(); return; }
    const next = node.innerText;
    if (commit) cur.text = next;        // 빈 문자열 허용(의도된 지우기)
    else cur.text = before;             // ESC 취소 — 시작값 복원
    // beginHistory 가 열렸다면 확정. 스냅샷(시작값)과 현재가 같으면 자동 미커밋.
    if (opened) commitHistory();
    changed();
  };
  node.oninput = () => {
    const cur = elById(id);
    if (!cur) return;
    if (!opened) { beginHistory(); opened = true; } // 첫 live mutation 직전 1회
    cur.text = node.innerText;
  };
  node.onblur = () => finish(true);
  node.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); node.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
}

function placeCaretEnd(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges(); sel.addRange(range);
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
