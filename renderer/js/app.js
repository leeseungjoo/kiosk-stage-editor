// =============================================================================
// app.js — 엔트리 오케스트레이터. DOM 바인딩, 툴바/패널 배선, 초기 렌더.
// 모듈 의존 방향: app → (state, coords, render, serialize, io, input, panels)
// 어떤 모듈도 app 을 import 하지 않는다(단방향).
// =============================================================================

import { state, active, setDoc } from './state.js';
import { setOriginEl, fitToViewport, zoomToCursor, clampZoom } from './coords.js';
import { render, bindDom } from './render.js';
import { initInput, updateZoomLabel } from './input.js';
import {
  toast, openProjectFolder, addImageFiles, addTextElement, addShape, saveProject,
  loadProject, enterPreview, exitPreview, exportFolder, exportSingleFile,
  exportAllArtboards, exportArtboardPng, exportPortableJson, importPortableJson,
  bootstrapLastProject, createShortcut
} from './io.js';
import { bindPanels, refreshPanels } from './panels.js';
import { bindAssetPalette, refreshAssetPalette, addInstanceFromAsset } from './assets.js';
import { uploadFonts, loadSystemFonts, restoreUploadedFonts } from './fonts.js';
import { screenToStage } from './coords.js';
import { bindArtboardTabs, refreshArtboardTabs } from './artboards.js';
import { initAutoUpdateUI } from './update.js';

// ── DOM 참조 ──────────────────────────────────────────────────────────────────
const dom = {
  stageWrap: byId('stage-wrap'),
  origin: byId('stage-origin'),
  stage: byId('stage'),
  content: byId('stage-content'),
  guideLayer: byId('guide-layer'),
  grid: byId('stage-grid'),
  overlay: byId('stage-overlay'),
  badge: byId('coord-badge'),
  marquee: byId('marquee'),
  onSave: saveProject,
  onAfterEdit: () => refreshPanels()
};

function byId(id) { return document.getElementById(id); }

// 툴바 우측 'v<version>' 라벨 채우기. window.api.getVersion 채널(preload↔main)에서 읽는다.
// 라벨 노드가 없거나(구 HTML) IPC 가 없으면(미보안 컨텍스트) 조용히 무시한다.
function showAppVersion() {
  const el = byId('app-version');
  if (!el || !window.api || typeof window.api.getVersion !== 'function') return;
  window.api.getVersion()
    .then((v) => { if (v) el.textContent = 'v' + v; })
    .catch(() => { /* 버전 표기는 비필수 — 실패 무시 */ });
}

// init 단계 격리 실행기. 한 단계가 throw 해도 다음 단계(특히 입력칸 바인딩)는 계속 진행.
function safeInit(label, fn) {
  try { fn(); }
  catch (err) { console.warn('[app] init 단계 실패 — ' + label + ':', err); }
}

// ── 초기화 ────────────────────────────────────────────────────────────────────
function init() {
  setOriginEl(dom.origin);
  bindDom(dom);
  // 핵심 입력(속성/텍스트 타이핑) 바인딩을 보조 패널보다 먼저, 각 단계 격리로 배선한다.
  // 한 보조 subsystem(에셋/대지/툴바/드롭) 초기화가 throw 해도 타이핑 바인딩이 끊기지
  // 않도록 phase 단위 try/catch(가설 #1: init 도중 throw → 이후 입력칸 미바인딩 회귀 방어).
  safeInit('bindPanels', () => bindPanels({ onChange: afterAll, refit }));
  safeInit('initInput', () => initInput(dom, refit));
  safeInit('bindAssetPalette', () => bindAssetPalette({ onChange: () => refreshPanels() }));
  // 대지 탭 스트립: 전환/추가/삭제 시 뷰 맞춤(refit) + 패널/줌라벨 동기화(onChange).
  safeInit('bindArtboardTabs', () => bindArtboardTabs({ refit, onChange: () => { updateZoomLabel(); refreshPanels(); } }));
  safeInit('bindToolbar', bindToolbar);
  safeInit('bindDropZone', bindDropZone);
  setDoc(emptyDoc());
  refit();
  render();
  updateZoomLabel();
  refreshPanels();
  refreshArtboardTabs();
  // 툴바 버전 라벨(창 타이틀과 동일 소스 — main.app.getVersion). null-safe·실패 무시.
  safeInit('showAppVersion', showAppVersion);
  // 자동 업데이트 UI(상태 바/토스트) 구독. packaged 빌드에서만 main 이 실제 확인을 보낸다.
  safeInit('initAutoUpdateUI', initAutoUpdateUI);
  // 최근 연 폴더가 있으면 자동 재오픈(환경설정 기반). 없으면 빈 무대 유지.
  bootstrapLastProject(refit).then((opened) => {
    if (opened) { render(); updateZoomLabel(); refreshPanels(); refreshArtboardTabs(); afterFolderLoaded(); }
  });
}

// 빈 프로젝트(v1 형태). setDoc→normalizeDoc 이 v2(대지 1장)로 마이그레이션한다.
function emptyDoc() {
  return { version: 1, stageW: 1080, stageH: 1920, background: '#ffffff', letterbox: '#000000', elements: [], guides: [] };
}

// 무대를 뷰포트에 맞춤(zoom-to-fit).
function refit() {
  const r = dom.stageWrap.getBoundingClientRect();
  fitToViewport(r.width, r.height);
  updateZoomLabel();
}

// 편집 후 패널/렌더 동기화.
function afterAll() { render(); refreshPanels(); }

// 폴더가 열리거나 문서가 로드된 뒤: 에셋 팔레트 갱신 + 업로드 폰트 복원(피드백 E/G).
function afterFolderLoaded() {
  refreshAssetPalette();
  refreshArtboardTabs(); // 로드된 문서의 대지 목록 반영(마이그레이션 포함)
  restoreUploadedFonts().then(() => refreshPanels());
}

// ── 툴바 배선 ─────────────────────────────────────────────────────────────────
function bindToolbar() {
  byId('btn-open').onclick = () => openProjectFolder(refit).then(afterFolderLoaded);
  byId('btn-add-image').onclick = () => pickFiles(false);
  byId('btn-add-text').onclick = () => { addTextElement(); refreshPanels(); };
  // 도형 추가(사각형/원) — 폴더 불필요(파일 I/O 없음). 추가 후 패널 새로고침(새 인스턴스 선택).
  const rectBtn = byId('btn-add-rect');
  if (rectBtn) rectBtn.onclick = () => { addShape('rect'); refreshPanels(); };
  const ellipseBtn = byId('btn-add-ellipse');
  if (ellipseBtn) ellipseBtn.onclick = () => { addShape('ellipse'); refreshPanels(); };
  byId('btn-add-guide').onclick = () => pickFiles(true);
  byId('btn-preview').onclick = () => enterPreview();
  byId('btn-export').onclick = () => exportFolder();
  byId('btn-export-single').onclick = () => exportSingleFile();
  // 전체 대지 추출(분리/단일). 모든 대지를 각각 <대지이름>.html 로, assets/·fonts 는 1번만 공유.
  const exAll = byId('btn-export-all');
  if (exAll) exAll.onclick = () => exportAllArtboards(false);
  const exAllSingle = byId('btn-export-all-single');
  if (exAllSingle) exAllSingle.onclick = () => exportAllArtboards(true);
  // 현재 대지 PNG 내보내기(실해상도, 에디터 줌 무관). null-safe(구 HTML 호환).
  const exPng = byId('btn-export-png');
  if (exPng) exPng.onclick = () => exportArtboardPng();
  byId('btn-export-portable').onclick = () => exportPortableJson();
  byId('btn-import-portable').onclick = () => importPortableJson(refit).then(afterFolderLoaded);
  byId('btn-save').onclick = () => saveProject();
  byId('btn-load').onclick = () => loadProject(refit).then(afterFolderLoaded);

  // 폰트 업로드 / 시스템 폰트(피드백 G).
  const addFontBtn = byId('btn-add-font');
  if (addFontBtn) addFontBtn.onclick = async () => { await uploadFonts(); refreshPanels(); };
  const sysFontBtn = byId('btn-load-sysfont');
  if (sysFontBtn) sysFontBtn.onclick = () => loadSystemFonts();

  // 폴더 바로가기 생성(피드백 F).
  const shortcutBtn = byId('btn-make-shortcut');
  if (shortcutBtn) shortcutBtn.onclick = () => createShortcut();

  byId('toggle-grid').onchange = (e) => { state.ui.showGrid = e.target.checked; render(); };
  byId('toggle-snap').onchange = (e) => { state.ui.snap = e.target.checked; };

  byId('zoom-in').onclick = () => stepZoom(1.2);
  byId('zoom-out').onclick = () => stepZoom(1 / 1.2);
  byId('zoom-fit').onclick = () => { refit(); render(); };
  byId('zoom-100').onclick = () => { state.view.zoom = 1; centerStage(); render(); updateZoomLabel(); };

  byId('preview-close').onclick = () => exitPreview();

  // 무대 더블클릭(그룹 진입 / 인라인 텍스트 편집)은 input.js 가 컨텍스트 우선순위와 함께
  // 일괄 처리한다(A) — 여기서 중복 바인딩하지 않는다(이중 발화 방지).

  window.addEventListener('resize', () => { render(); });
}

function stepZoom(factor) {
  const r = dom.stageWrap.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  zoomToCursor(clampZoom(state.view.zoom * factor), cx, cy);
  updateZoomLabel(); render();
}

function centerStage() {
  const r = dom.stageWrap.getBoundingClientRect();
  const ab = active();
  state.view.panX = (r.width - ab.stageW * state.view.zoom) / 2;
  state.view.panY = (r.height - ab.stageH * state.view.zoom) / 2;
}

// ── 파일 선택 다이얼로그(렌더러 <input type=file>) ───────────────────────────
function pickFiles(asGuide) {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = async () => {
    await addImageFiles([...input.files], asGuide);
    refreshPanels();
    refreshAssetPalette(); // 새 파일이 assets/ 에 생겼으니 팔레트 갱신(피드백 E)
  };
  input.click();
}

// ── 드래그앤드롭(무대에 이미지 드롭) ────────────────────────────────────────
function bindDropZone() {
  const wrap = dom.stageWrap;
  ['dragenter', 'dragover'].forEach((ev) => wrap.addEventListener(ev, (e) => {
    e.preventDefault(); wrap.classList.add('drop-hover');
  }));
  ['dragleave', 'drop'].forEach((ev) => wrap.addEventListener(ev, (e) => {
    e.preventDefault(); wrap.classList.remove('drop-hover');
  }));
  wrap.addEventListener('drop', async (e) => {
    if (state.ui.preview) return;
    // 1) 에셋 팔레트 썸네일 드래그(피드백 E) — 재복사 없이 그대로 참조해 드롭 좌표에 추가.
    const palette = e.dataTransfer.getData('application/x-kiosk-asset');
    if (palette) {
      try {
        const { relPath, name } = JSON.parse(palette);
        const pt = screenToStage(e.clientX, e.clientY); // 드롭 위치(원본 좌표)
        await addInstanceFromAsset(relPath, name, pt);
        refreshPanels();
      } catch (_) { /* 무시 */ }
      return;
    }
    // 2) 외부 이미지 파일 드롭 — 기존대로 assets/ 로 복사(이름 충돌 시 넘버링).
    const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
    await addImageFiles(files, false);
    refreshPanels();
    refreshAssetPalette(); // 새 파일 반영(피드백 E)
  });
}

window.addEventListener('DOMContentLoaded', init);
