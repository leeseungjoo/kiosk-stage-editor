// =============================================================================
// coords.js — 좌표 변환 단일 원천 (변환은 오직 이 두 함수만 담당)
// 모든 마우스/드래그/핸들/스냅/방향키/배지/패널이 이 두 함수만 사용한다.
// 무대 컨테이너에는 transform: translate(panX,panY) scale(zoom) 한 번만 적용되고
// 자식 left/top 은 항상 원본 좌표(원본 해상도 기준)다.
// =============================================================================

import { state, active } from './state.js';

// 변환 기준 원점 엘리먼트(#stage-origin). transform 이 걸린 #stage 가 아니라
// pan/zoom 적용 전의 원점을 측정해야 화면<->원본 변환이 정확하다.
let _originEl = null;
export function setOriginEl(el) { _originEl = el; }

function originRect() {
  if (!_originEl) return { left: 0, top: 0 };
  return _originEl.getBoundingClientRect();
}

// 화면 좌표 → 원본 무대 좌표.  (clientX - rect.left - panX) / zoom
export function screenToStage(clientX, clientY) {
  const r = originRect();
  const { zoom, panX, panY } = state.view;
  return {
    x: (clientX - r.left - panX) / zoom,
    y: (clientY - r.top - panY) / zoom
  };
}

// 원본 무대 좌표 → 화면 좌표(위 역변환).
export function stageToScreen(x, y) {
  const r = originRect();
  const { zoom, panX, panY } = state.view;
  return {
    x: x * zoom + panX + r.left,
    y: y * zoom + panY + r.top
  };
}

// 화면 델타(픽셀) → 원본 좌표 델타. 드래그 이동량 환산용.
export function screenDeltaToStage(dx, dy) {
  const z = state.view.zoom || 1;
  return { dx: dx / z, dy: dy / z };
}

// 화면 임계값(px)을 원본 임계값으로 환산(스냅용): threshold/zoom.
export function screenThresholdToStage(px) {
  return px / (state.view.zoom || 1);
}

// zoom-to-cursor 보정: 커서를 고정한 채 zoom 변경.
// panX' = mouseX - (mouseX - panX) * newZoom / oldZoom (panY 동일)
export function zoomToCursor(newZoom, clientX, clientY) {
  const r = originRect();
  const old = state.view.zoom || 1;
  const mx = clientX - r.left;
  const my = clientY - r.top;
  state.view.panX = mx - (mx - state.view.panX) * newZoom / old;
  state.view.panY = my - (my - state.view.panY) * newZoom / old;
  state.view.zoom = newZoom;
}

// 무대를 뷰포트 안에 비율 유지로 맞춤(zoom-to-fit). pan은 중앙 정렬.
export function fitToViewport(viewportW, viewportH, pad = 40) {
  const { stageW, stageH } = active();
  const z = Math.min((viewportW - pad * 2) / stageW, (viewportH - pad * 2) / stageH);
  const zoom = clampZoom(z);
  state.view.zoom = zoom;
  state.view.panX = (viewportW - stageW * zoom) / 2;
  state.view.panY = (viewportH - stageH * zoom) / 2;
}

// 줌 범위 제한(10% ~ 400%).
export function clampZoom(z) {
  return Math.max(0.1, Math.min(4, z));
}

// =============================================================================
// 회전 후 축정렬 바운딩 박스(AABB) — 원본 좌표 기준.
// 요소의 4코너를 중심 기준 rotation(도)으로 회전시킨 뒤 min/max 로 박스 계산.
// 마퀴 교차 판정·무대 밖 경고·모으기 clamp 가 회전 시각과 일치하도록 공유한다.
// =============================================================================
export function rotatedAABB(el) {
  const rot = Number(el.rotation) || 0;
  if (!rot) return { x1: el.x, y1: el.y, x2: el.x + el.w, y2: el.y + el.h };
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const corners = [
    [el.x, el.y], [el.x + el.w, el.y],
    [el.x + el.w, el.y + el.h], [el.x, el.y + el.h]
  ];
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [px, py] of corners) {
    const dx = px - cx, dy = py - cy;
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    if (rx < x1) x1 = rx; if (rx > x2) x2 = rx;
    if (ry < y1) y1 = ry; if (ry > y2) y2 = ry;
  }
  return { x1, y1, x2, y2 };
}
