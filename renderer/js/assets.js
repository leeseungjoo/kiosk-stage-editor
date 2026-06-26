// =============================================================================
// assets.js — 에셋 팔레트(피드백 E)
// 폴더의 assets/ 이미지들을 썸네일로 표시. 썸네일 클릭/드래그 시 그 파일을
// '재복사 없이' 그대로 참조(refType:'file')해 무대에 새 인스턴스로 추가한다.
// (새 외부 이미지를 무대에 드롭하는 경로는 기존 io.addImageFiles 가 그대로 담당.)
// =============================================================================

import { state, active, genId, nextZ, withHistory } from './state.js';
import { render } from './render.js';
import { toast, scheduleAutosave } from './io.js';

const api = window.api;
let hooks = { onChange: () => {} };

export function bindAssetPalette(h) {
  if (h) hooks = h;
  const head = document.getElementById('asset-section-head');
  if (head) head.onclick = toggleCollapsed;
}

// 폴더 열기/로드 후 assets/ 목록을 받아 썸네일 갱신.
export async function refreshAssetPalette() {
  const grid = document.getElementById('asset-grid');
  if (!grid) return;
  if (!state.ui.projectDir) {
    grid.innerHTML = '<li class="asset-empty">폴더를 먼저 여세요.</li>';
    return;
  }
  let list = [];
  try {
    list = await api.listAssets(); // [{ name, relPath }]
  } catch (_) { list = []; }
  if (!list.length) {
    grid.innerHTML = '<li class="asset-empty">assets/ 이미지 없음</li>';
    return;
  }
  grid.innerHTML = list.map(thumbHtml).join('');
  wireThumbs(grid);
}

// 썸네일 1개 HTML(kioskasset:// 표시).
function thumbHtml(a) {
  const src = `kioskasset://${a.relPath}`;
  return `<li class="asset-thumb" title="${escapeAttr(a.name)}"
    data-rel="${escapeAttr(a.relPath)}" data-name="${escapeAttr(a.name)}" draggable="true">
    <img src="${escapeAttr(src)}" alt="${escapeAttr(a.name)}" draggable="false">
    <span class="asset-name">${escapeHtml(a.name)}</span>
  </li>`;
}

// 썸네일 클릭=추가, 드래그=무대 드롭 좌표에 추가.
function wireThumbs(grid) {
  grid.querySelectorAll('.asset-thumb').forEach((li) => {
    li.onclick = () => addInstanceFromAsset(li.dataset.rel, li.dataset.name, null);
    li.addEventListener('dragstart', (e) => {
      // 무대 드롭 핸들러(app.js)가 읽을 수 있게 상대경로/이름 전달.
      e.dataTransfer.setData('application/x-kiosk-asset', JSON.stringify({
        relPath: li.dataset.rel, name: li.dataset.name
      }));
      e.dataTransfer.effectAllowed = 'copy';
    });
  });
}

// 기존 assets/ 파일을 재복사 없이 참조해 무대에 새 인스턴스 추가.
// dropPoint: { x, y } 원본 좌표(드롭 위치) 또는 null(클릭=중앙 근처).
export async function addInstanceFromAsset(relPath, name, dropPoint) {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const dim = await imageSize(`kioskasset://${relPath}`);
    const { stageW, stageH } = active();
    const w = Math.min(dim.w, stageW);
    const h = Math.round(w * (dim.h / dim.w || 1));
    const ww = Math.round(w);
    let x; let y;
    if (dropPoint) {
      x = Math.round(dropPoint.x - ww / 2);
      y = Math.round(dropPoint.y - h / 2);
    } else {
      x = Math.round((stageW - ww) / 2);
      y = Math.round((stageH - h) / 2);
    }
    withHistory(() => {
      const el = {
        id: genId('img'), type: 'image', name: name || '이미지',
        x, y, w: ww, h, rotation: 0, opacity: 1,
        visible: true, locked: false, z: nextZ(),
        src: { refType: 'file', path: relPath, dataUrl: null },
        naturalW: dim.w, naturalH: dim.h
      };
      active().elements.push(el);
      state.selection = [el.id];
      state.selectedGuideId = null;
    });
    scheduleAutosave();
    render();
    hooks.onChange();
  } catch (err) {
    toast('에셋 추가 실패: ' + err.message, 'err');
  }
}

// 이미지 자연 크기 측정(io 와 동일 로직 — 작은 헬퍼라 중복 허용).
function imageSize(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve({ w: 300, h: 300 });
    img.src = url;
  });
}

// 섹션 접기/펴기.
function toggleCollapsed() {
  const wrap = document.getElementById('asset-palette');
  if (wrap) wrap.classList.toggle('collapsed');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
