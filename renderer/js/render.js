// =============================================================================
// render.js — 순수 render(state). state만 읽어 DOM을 다시 그린다(DOM=상태 금지).
// 무대 콘텐츠는 serialize.elementHtml 로 그리고(미리보기·추출과 동일),
// 그 위에 에디터 전용 오버레이(선택 테두리/핸들/좌표 배지/스마트가이드)를 덧씌운다.
// =============================================================================

import { state, active, elementsByZ, selectedEls, groupMembers } from './state.js';
import { elementHtml } from './serialize.js';
import { rotatedAABB } from './coords.js';

// DOM 캐시(index.html 의 고정 노드).
let dom = null;
export function bindDom(refs) { dom = refs; }

// 스마트가이드(원본 좌표 정렬선 배열). input.js 가 채운다.
let smartGuides = [];
export function setSmartGuides(lines) { smartGuides = lines || []; }

// 좌표 배지(드래그 중) — {x,y,screenX,screenY} 또는 null.
let coordBadge = null;
export function setCoordBadge(b) { coordBadge = b; }

// 마퀴 사각형(화면 좌표) — {x,y,w,h} 또는 null.
let marquee = null;
export function setMarquee(m) { marquee = m; }

// ── 메인 렌더 ─────────────────────────────────────────────────────────────────
export function render() {
  if (!dom) return;
  const { view, ui } = state;
  const ab = active(); // 활성 대지 — 모든 무대 표시는 이 대지 기준.

  // 무대 변환: translate + scale 단 한 번.
  dom.stage.style.width = ab.stageW + 'px';
  dom.stage.style.height = ab.stageH + 'px';
  dom.stage.style.background = ab.background;
  dom.stage.style.transform = `translate(${view.panX}px,${view.panY}px) scale(${view.zoom})`;
  dom.stageWrap.style.background = ab.letterbox;

  renderElements();
  renderGuides(ab, ui);
  renderGrid(ab, ui);

  // 미리보기 모드면 에디터 오버레이 전부 숨김.
  if (ui.preview) {
    dom.overlay.innerHTML = '';
    dom.badge.style.display = 'none';
    dom.marquee.style.display = 'none';
    document.body.classList.add('preview-mode');
    return;
  }
  document.body.classList.remove('preview-mode');

  renderOverlay();
  renderBadge();
  renderMarquee();
}

// 일반 요소(z 정렬) — serialize 공유 함수로.
function renderElements() {
  const html = elementsByZ()
    .map((el) => {
      const base = elementHtml(el, 'kioskasset');
      // 숨김 요소는 에디터에서 흐리게 표시(추출에선 제외).
      if (!el.visible) return base.replace('class="el', 'class="el el-hidden');
      return base;
    })
    .join('\n');
  dom.content.innerHTML = html;
}

// 가이드 오버레이 — 항상 최상단. 잠금 시 pointer-events:none.
function renderGuides(ab, ui) {
  const pe = ui.guidesUnlocked ? 'auto' : 'none';
  const html = ab.guides
    .filter((g) => g.visible)
    .map((g) => {
      const style = [
        'position:absolute',
        `left:${g.x}px`, `top:${g.y}px`,
        `width:${g.w}px`, `height:${g.h}px`,
        `opacity:${g.opacity}`,
        'transform-origin:center center',
        `transform:rotate(${g.rotation}deg)`,
        `pointer-events:${pe}`,
        'object-fit:fill'
      ].join(';');
      return `<img class="guide-img" data-gid="${g.id}" src="kioskasset://${g.src.path}" style="${style}" draggable="false">`;
    })
    .join('\n');
  dom.guideLayer.innerHTML = html;
  dom.guideLayer.style.pointerEvents = 'none'; // 컨테이너는 통과, 자식만 토글
}

// 격자(원본 좌표 기준 100px 간격).
function renderGrid(ab, ui) {
  if (!ui.showGrid || ui.preview) { dom.grid.style.display = 'none'; return; }
  dom.grid.style.display = 'block';
  dom.grid.style.width = ab.stageW + 'px';
  dom.grid.style.height = ab.stageH + 'px';
  const step = 100;
  dom.grid.style.backgroundSize = `${step}px ${step}px`;
}

// =============================================================================
// 에디터 오버레이(선택 테두리 + 핸들 + 회전핸들 + 스마트가이드)
// 오버레이는 무대 변환과 동일 transform 을 받는 레이어에 원본 좌표로 그린다.
// =============================================================================
function renderOverlay() {
  const sel = selectedEls();
  let html = '';
  // 그룹 진입(A): 진입한 그룹의 외곽선(점선)을 먼저 그려 자식 하이라이트와 구분.
  html += enteredGroupOutline();
  for (const el of sel) html += selectionBox(el);

  // 가이드 선택(잠금 해제 시)
  if (state.selectedGuideId) {
    const g = active().guides.find((x) => x.id === state.selectedGuideId);
    if (g) html += selectionBox(g, true);
  }
  // 스마트가이드(원본 좌표 라인)
  for (const line of smartGuides) html += guideLine(line);

  dom.overlay.innerHTML = html;
}

// 선택 박스 + 4모서리 핸들 + 회전핸들(원본 좌표). 회전은 박스 자체에 적용.
function selectionBox(el, isGuide = false) {
  const cls = isGuide ? 'sel-box sel-guide' : 'sel-box';
  const box = `position:absolute;left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px;`
    + `transform-origin:center center;transform:rotate(${el.rotation}deg);`;
  const handles = ['nw', 'ne', 'se', 'sw']
    .map((d) => `<div class="handle h-${d}" data-handle="${d}" data-id="${el.id}"></div>`)
    .join('');
  const rot = `<div class="handle h-rot" data-handle="rot" data-id="${el.id}"></div>`;
  return `<div class="${cls}" data-selbox="${el.id}" style="${box}">${handles}${rot}</div>`;
}

// 진입한 그룹의 외곽선(A) — 멤버들의 회전 반영 AABB 합집합을 점선 박스로 표시.
// 선택된 자식 하이라이트(실선 sel-box)와 시각적으로 구분된다(점선 + 다른 색). 진입 중이 아니면 빈 문자열.
function enteredGroupOutline() {
  const gid = state.enteredGroupId;
  if (gid == null) return '';
  const members = groupMembers(gid);
  if (!members.length) return '';
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const m of members) {
    const b = rotatedAABB(m);
    if (b.x1 < minX) minX = b.x1;
    if (b.y1 < minY) minY = b.y1;
    if (b.x2 > maxX) maxX = b.x2;
    if (b.y2 > maxY) maxY = b.y2;
  }
  const pad = 4; // 멤버 박스 바깥으로 약간 띄워 진입 영역임을 강조
  const x = minX - pad, y = minY - pad;
  const w = (maxX - minX) + pad * 2, h = (maxY - minY) + pad * 2;
  const style = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
  return `<div class="group-enter-box" style="${style}"></div>`;
}

// 스마트가이드 보라색 선(원본 좌표). v: x 고정 / h: y 고정.
function guideLine(line) {
  const ab = active();
  if (line.axis === 'v') {
    return `<div class="smart-guide v" style="left:${line.pos}px;top:0;height:${ab.stageH}px"></div>`;
  }
  return `<div class="smart-guide h" style="top:${line.pos}px;left:0;width:${ab.stageW}px"></div>`;
}

// 좌표 배지(드래그 중 X/Y 실시간 표시 — 원본 좌표). 화면 좌표로 띄움.
function renderBadge() {
  if (!coordBadge) { dom.badge.style.display = 'none'; return; }
  dom.badge.style.display = 'block';
  dom.badge.textContent = `X: ${Math.round(coordBadge.x)}  Y: ${Math.round(coordBadge.y)}`;
  dom.badge.style.left = coordBadge.screenX + 'px';
  dom.badge.style.top = coordBadge.screenY + 'px';
}

// 마퀴(고무줄) 사각형 — 화면 좌표.
function renderMarquee() {
  if (!marquee) { dom.marquee.style.display = 'none'; return; }
  dom.marquee.style.display = 'block';
  dom.marquee.style.left = marquee.x + 'px';
  dom.marquee.style.top = marquee.y + 'px';
  dom.marquee.style.width = marquee.w + 'px';
  dom.marquee.style.height = marquee.h + 'px';
}
