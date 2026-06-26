// =============================================================================
// io.js — window.api 호출 래퍼 + 토스트 + 저장/불러오기/자동저장/추출/미리보기
// 파일 작업은 전부 window.api(화이트리스트)만 통한다. 실패는 한국어 토스트로 안내.
// 미리보기·추출은 serialize.buildDocumentHtml 1개를 공유(WYSIWYG 일치).
// =============================================================================

import { state, active, setDoc, elementsByZ, genId, nextZ, withHistory, normalizeDoc } from './state.js';
import { render } from './render.js';
import { elementsHtml, buildDocumentHtml, BUNDLED_FONT_FILES } from './serialize.js';
// 업로드 폰트 추출 정합(피드백 G). 순환 import 지만 런타임 호출만 하므로 안전.
import { uploadedExtraFaces, uploadedFontFiles } from './fonts.js';
// 저장 직전 포커스 중 속성 입력칸 강제 커밋(Ctrl+S 이탈 경로 타이핑 유실 방지).
// panels.js ↔ io.js 는 순환 import 지만 런타임 호출만 하므로 안전(artboards.js 와 동일 패턴).
import { commitFocusedPropInput } from './panels.js';

const api = window.api;

// data URL → ArrayBuffer (포터블 불러오기 시 base64 를 assets/ 로 재수화).
function dataUrlToArrayBuffer(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

// data URL 에서 파일 확장자 추정(재수화 파일명용).
function extFromDataUrl(dataUrl) {
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(dataUrl || '');
  if (!m) return 'png';
  const sub = m[1].toLowerCase();
  if (sub === 'jpeg') return 'jpg';
  if (sub === 'svg+xml') return 'svg';
  return sub;
}

// ── 토스트(한국어 안내) ──────────────────────────────────────────────────────
export function toast(msg, kind = 'info') {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.classList.add('show'); }, 10);
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); }, 2600);
}

// ── 프로젝트 폴더 열기 ────────────────────────────────────────────────────────
export async function openProjectFolder(refit) {
  try {
    const res = await api.pickProjectDir();
    if (!res) return;
    await adoptOpenedDir(res.dir, refit, true);
    toast('프로젝트 폴더를 열었습니다.', 'ok');
  } catch (err) {
    toast('폴더 열기 실패: ' + err.message, 'err');
  }
}

// 폴더 채택 후 문서 로드 + 자동저장 복구 안내(폴더 열기·시작 자동복구 공유).
// askRecover=true 면 자동저장본이 최신일 때 복구 여부를 묻는다.
async function adoptOpenedDir(dir, refit, askRecover) {
  state.ui.projectDir = dir;
  const label = document.getElementById('dir-label');
  if (label) label.textContent = dir;

  const auto = await api.readAutosave();
  const proj = await api.readProject();
  if (askRecover && auto && auto.newerThanProject && auto.json) {
    if (confirm('자동저장본이 더 최신입니다. 복구하시겠습니까?')) setDoc(auto.json);
    else setDoc(proj || emptyProject());
  } else {
    setDoc(proj || emptyProject());
  }
  if (refit) refit();
  render();
}

// ── 앱 시작 시 최근 폴더 자동 재오픈(환경설정 기반) ──────────────────────────
// main 이 settings.lastProjectDir 를 검증·채택해 돌려주면, 동일한 로드/복구 흐름 수행.
export async function bootstrapLastProject(refit) {
  try {
    const res = await api.bootstrapLastProject();
    if (!res || !res.dir) return false;
    await adoptOpenedDir(res.dir, refit, true);
    toast('최근 폴더를 다시 열었습니다: ' + res.dir, 'ok');
    return true;
  } catch (_) {
    return false; // 실패 시 빈 무대 유지(조용히)
  }
}

// 빈 프로젝트(v2). normalizeDoc 가 마이그레이션/정규화하므로 v1 형태를 넘겨도 v2로 감싸진다.
function emptyProject() {
  return { version: 1, stageW: 1080, stageH: 1920, background: '#ffffff', letterbox: '#000000', elements: [], guides: [] };
}

// ── 이미지 에셋 추가(여러 장) ─────────────────────────────────────────────────
// File 객체 배열을 받아 assets/ 에 저장 후 state 요소로 추가. asGuide=true 면 가이드.
export async function addImageFiles(files, asGuide = false) {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const saved = await api.writeAsset(file.name, buf);
      const dim = await imageSize(`kioskasset://${saved.relPath}`);
      withHistory(() => { asGuide ? addGuideElement(saved, dim) : addImageElement(saved, dim); });
    } catch (err) {
      toast(`이미지 추가 실패(${file.name}): ${err.message}`, 'err');
    }
  }
  render();
}

// 이미지 자연 크기 측정.
function imageSize(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve({ w: 300, h: 300 });
    img.src = url;
  });
}

// ── 이미지 교체(A) — 선택한 이미지 요소의 src 만 새 파일로 교체 ────────────────
// 위치·크기·회전·투명도·이름·groupId·z·visible·locked 는 그대로 유지하고,
// src(경로/dataUrl)와 naturalW/H(비율% 기준용)만 새 이미지 값으로 갱신한다(undo 1스텝).
//   · 폴더 연결 모드: 기존 writeAsset(콘텐츠 동일 시 재사용) 경로로 assets/ 에 저장 후 file 참조.
//   · 폴더 미연결(메모리/포터블) 모드: File 을 dataUrl 로 읽어 refType:'dataUrl' 로 교체.
// el 은 일반 이미지 요소 또는 가이드 이미지(둘 다 type:'image', src 구조 동일).
export async function replaceImageSrc(el) {
  if (!el || el.type !== 'image') { toast('이미지 요소를 먼저 선택하세요.', 'err'); return; }
  const file = await pickImageFile();
  if (!file) return;
  try {
    let nextSrc; let dim;
    if (state.ui.projectDir) {
      // 폴더 연결: 기존 에셋 저장 경로(콘텐츠 인지 재사용) 그대로 사용.
      const buf = await file.arrayBuffer();
      const saved = await api.writeAsset(file.name, buf);
      dim = await imageSize(`kioskasset://${saved.relPath}`);
      nextSrc = { refType: 'file', path: saved.relPath, dataUrl: null };
    } else {
      // 폴더 미연결: dataUrl 로 인라인 교체(포터블/메모리 모드).
      const dataUrl = await fileToDataUrl(file);
      dim = await imageSize(dataUrl);
      nextSrc = { refType: 'dataUrl', path: '', dataUrl };
    }
    // src 와 naturalW/H 만 교체. 박스(w/h)·위치·회전·투명도·이름·groupId 등은 불변.
    withHistory(() => {
      el.src = nextSrc;
      el.naturalW = dim.w;
      el.naturalH = dim.h;
    });
    render();
    toast('이미지를 교체했습니다.', 'ok');
  } catch (err) {
    toast('이미지 교체 실패: ' + err.message, 'err');
  }
}

// 렌더러 <input type=file> 로 이미지 1개 선택(png/jpg/webp 등).
function pickImageFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}

// File → base64 data URL(폴더 미연결 모드의 인라인 교체용).
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('파일 읽기 실패'));
    reader.readAsDataURL(file);
  });
}

// 일반 이미지 요소 추가(무대 중앙 근처).
function addImageElement(saved, dim) {
  const { stageW, stageH } = active();
  const w = Math.min(dim.w, stageW);
  const h = w * (dim.h / dim.w || 1);
  const el = {
    id: genId('img'), type: 'image', name: saved.name,
    x: Math.round((stageW - w) / 2), y: Math.round((stageH - h) / 2),
    w: Math.round(w), h: Math.round(h), rotation: 0, opacity: 1,
    visible: true, locked: false, z: nextZ(),
    src: { refType: 'file', path: saved.relPath, dataUrl: null },
    naturalW: dim.w, naturalH: dim.h
  };
  active().elements.push(el);
  state.selection = [el.id];
  state.selectedGuideId = null;
}

// 가이드 요소 추가(무대 꽉 채움, 기본 45%).
function addGuideElement(saved, dim) {
  const { stageW, stageH } = active();
  const g = {
    id: genId('guide'), type: 'image', name: '가이드 ' + saved.name,
    x: 0, y: 0, w: stageW, h: stageH, rotation: 0, opacity: 0.45,
    visible: true, locked: true, z: 0,
    src: { refType: 'file', path: saved.relPath, dataUrl: null },
    naturalW: dim.w, naturalH: dim.h
  };
  active().guides.push(g);
}

// ── 텍스트 요소 추가 ──────────────────────────────────────────────────────────
export function addTextElement() {
  const { stageW, stageH } = active();
  withHistory(() => {
    const el = {
      id: genId('txt'), type: 'text', name: '텍스트',
      x: Math.round(stageW / 2 - 200), y: Math.round(stageH / 2 - 40),
      w: 400, h: 80, rotation: 0, opacity: 1, visible: true, locked: false, z: nextZ(),
      groupId: null,
      text: '텍스트를 입력하세요', fontFamily: 'Pretendard', fontSize: 48,
      fontWeight: 400, color: '#000000', align: 'left', lineHeight: 1.3, letterSpacing: 0
    };
    active().elements.push(el);
    state.selection = [el.id];
    state.selectedGuideId = null;
  });
  render();
}

// ── 도형 요소 추가(사각형/원) ─────────────────────────────────────────────────
// kind: 'rect' | 'ellipse'. 활성 대지 중앙에 기본 크기로 추가하고 새 인스턴스 선택.
// addTextElement 와 동일 패턴(withHistory→push→selection→render). 폴더 불필요(파일 I/O 없음).
const SHAPE_DEFAULT_SIZE = 300;
export function addShape(kind) {
  const shapeType = kind === 'ellipse' ? 'ellipse' : 'rect';
  const { stageW, stageH } = active();
  const size = SHAPE_DEFAULT_SIZE;
  withHistory(() => {
    const el = {
      id: genId('shp'), type: 'shape', name: shapeType === 'ellipse' ? '원' : '사각형',
      x: Math.round(stageW / 2 - size / 2), y: Math.round(stageH / 2 - size / 2),
      w: size, h: size, rotation: 0, opacity: 1, visible: true, locked: false, z: nextZ(),
      groupId: null,
      shapeType, fill: '#cccccc', stroke: { color: '#000000', width: 0 }, borderRadius: 0
    };
    active().elements.push(el);
    state.selection = [el.id];
    state.selectedGuideId = null;
  });
  render();
}

// ── 저장 / 불러오기 ───────────────────────────────────────────────────────────
export async function saveProject() {
  // 모든 저장 경로(Ctrl+S/메뉴/버튼) 진입부에서 포커스 중 속성 입력칸을 먼저 커밋한다.
  // Ctrl+S 는 e.preventDefault() 로 자연 blur(=change)를 막으므로, 이 호출이 없으면
  //   필드를 떠나지 않고 저장한 타이핑 값(prop-x 등)이 모델 반영 없이 영구 유실된다.
  //   commit* 는 무변화 시 멱등(undo 스텝 미발생)이라 부작용 없음.
  commitFocusedPropInput();
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    await api.writeProject(state.doc);
    state.ui.dirty = false;
    toast('project.json 저장 완료', 'ok');
  } catch (err) {
    toast('저장 실패: ' + err.message, 'err');
  }
}

export async function loadProject(refit) {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const json = await api.readProject();
    if (!json) { toast('project.json 이 없습니다.', 'err'); return; }
    setDoc(json);
    if (refit) refit();
    render();
    toast('불러오기 완료', 'ok');
  } catch (err) {
    toast('불러오기 실패: ' + err.message, 'err');
  }
}

// ── 자동저장(파일 기반) ──────────────────────────────────────────────────────
let _autosaveTimer = null;
export function scheduleAutosave() {
  if (!state.ui.projectDir) return;
  clearTimeout(_autosaveTimer);
  _autosaveTimer = setTimeout(async () => {
    try { await api.autosave(state.doc); } catch (_) { /* 조용히 무시 */ }
  }, 1500);
}

// ── 미리보기 (추출과 동일 직렬화 공유) ───────────────────────────────────────
// 미리보기는 단일파일 추출과 동일하게 이미지·폰트를 base64 인라인으로 구성한다.
// (sandbox iframe srcdoc 은 opaque origin 이라 kioskasset:// 가 막힐 수 있어 인라인이 안전)
let _previewSaved = null;
export async function enterPreview() {
  // 진행 중인 인라인/패널 텍스트·속성 편집을 먼저 커밋(피드백 B + 재발 회귀 — 미리보기
  //   진입 시 유실 방지). 순환 import 회피를 위해 panels.commitFocusedPropInput 을
  //   직접 부르지 않고, change 를 먼저 dispatch(해당 commit* 핸들러 실행) 후 blur 한다.
  //   change 가 blur 로만 떴다면 dispatch 가 멱등(무변화면 undo 스텝 없음)이라 안전하다.
  const _ae = document.activeElement;
  if (_ae && (_ae.isContentEditable || _ae.tagName === 'INPUT' || _ae.tagName === 'TEXTAREA')) {
    try { _ae.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) { /* 무시 */ }
    _ae.blur();
  }
  _previewSaved = {
    view: { ...state.view },
    selection: [...state.selection],
    selectedGuideId: state.selectedGuideId,
    enteredGroupId: state.enteredGroupId   // 그룹 진입 컨텍스트도 스냅샷(복귀 시 복원)
  };
  state.ui.preview = true;
  state.selection = [];
  state.selectedGuideId = null;
  // 미리보기 중에는 그룹 진입 컨텍스트(진입 외곽선/마퀴 한정/클릭확장 우회)를 비운다.
  // 선택도 비우므로 진입 상태가 떠 있을 이유가 없다. 복귀 시 아래에서 null-safe 복원.
  state.enteredGroupId = null;
  render();
  try {
    const ab = active(); // 미리보기 = 활성 대지.
    const { inlineMap, fontMap } = await buildInlineMaps(ab);
    const body = elementsHtml(elementsByZ(), 'inline', inlineMap);
    const html = buildDocumentHtml(ab, body, {
      fontMode: 'inline', fontBase64Map: fontMap, extraFaces: uploadedExtraFaces()
    });
    const frame = document.getElementById('preview-frame');
    frame.srcdoc = html;
    document.getElementById('preview-overlay').style.display = 'block';
  } catch (err) {
    toast('미리보기 생성 실패: ' + err.message, 'err');
    exitPreview();
  }
}

// 이미지/폰트를 base64 로 모아 인라인 맵 구성(미리보기·단일추출 공유).
// 개별 이미지 실패가 전체 추출을 막지 않도록 try/catch 로 격리하고, 누락은 토스트 경고.
// ab: 대상 대지(활성 대지 또는 전체추출 시 각 대지). 미지정 시 활성 대지.
async function buildInlineMaps(ab) {
  const board = ab || active();
  const inlineMap = {};
  let missing = 0;
  for (const el of board.elements) {
    if (el.type !== 'image' || !el.visible) continue;
    // 포터블(dataUrl) 모드 요소는 이미 인라인 데이터 보유 → 파일 읽기 건너뜀.
    if (el.src.refType === 'dataUrl' && el.src.dataUrl) {
      inlineMap[el.src.path || el.id] = el.src.dataUrl;
      continue;
    }
    try {
      const { base64, mime } = await api.readAssetBase64(el.src.path);
      inlineMap[el.src.path] = `data:${mime};base64,${base64}`;
    } catch (_) {
      missing += 1;
    }
  }
  if (missing) toast(`이미지 ${missing}건을 인라인하지 못했습니다(누락).`, 'err');
  const fontMap = {};
  // 번들 폰트 + 업로드 폰트(피드백 G) 를 함께 base64 인라인.
  const fontFiles = [...BUNDLED_FONT_FILES, ...uploadedFontFiles()];
  for (const f of fontFiles) {
    try { const r = await api.readFontBase64(f); fontMap[f] = r.base64; } catch (_) { /* 누락 폰트는 폴백 */ }
  }
  return { inlineMap, fontMap };
}

export function exitPreview() {
  state.ui.preview = false;
  if (_previewSaved) {
    state.view = _previewSaved.view;
    state.selection = _previewSaved.selection;
    state.selectedGuideId = _previewSaved.selectedGuideId;
    // 진입 그룹 복원(null-safe): 저장된 그룹이 현재(활성) 대지에 아직 존재할 때만.
    // 미리보기 중 그룹이 사라졌으면(해제/삭제) 복원하지 않아 stale 진입을 막는다.
    const eg = _previewSaved.enteredGroupId;
    state.enteredGroupId = (eg != null && active().groups.some((g) => g.id === eg)) ? eg : null;
    _previewSaved = null;
  }
  document.getElementById('preview-overlay').style.display = 'none';
  render();
}

// 한 대지의 z정렬 요소 배열(serialize.elementsHtml 입력용). 가이드/숨김 제외는 serialize 가 처리.
function artboardElsByZ(ab) {
  return [...ab.elements].sort((a, b) => a.z - b.z);
}

// ── HTML 추출(분리형) — 현재(활성) 대지를 추출 ───────────────────────────────
// 파일명은 대지 이름 sanitize(중복 시 main 이 넘버링). 폰트는 assets/fonts/ 로 공유 복사.
export async function exportFolder() {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const ab = active();
    const body = elementsHtml(artboardElsByZ(ab), 'relative'); // 가이드/숨김 제외는 serialize 가 처리
    // 업로드 폰트(피드백 G): @font-face 추가 + assets/fonts/ 복사 대상에 포함.
    const html = buildDocumentHtml(ab, body, {
      fontMode: 'relative', extraFaces: uploadedExtraFaces()
    });
    const res = await api.exportArtboardFolder(ab.name, html, [...BUNDLED_FONT_FILES, ...uploadedFontFiles()]);
    const fname = (res && (res.savedFileName || res.fileName)) || (ab.name + '.html');
    // 재추출은 덮어쓰기 기본(묻지 않음) — 어떤 파일을 썼는지 안내.
    toast('현재 대지 분리형 추출 완료(덮어쓰기): ' + fname + ' + assets/', 'ok');
  } catch (err) {
    toast('추출 실패: ' + err.message, 'err');
  }
}

// ── HTML 추출(단일파일 base64) — 현재(활성) 대지를 추출 ──────────────────────
export async function exportSingleFile() {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const ab = active();
    // 이미지·폰트 base64 인라인(state 는 file 모드 유지). 미리보기와 동일 로직 공유.
    const { inlineMap, fontMap } = await buildInlineMaps(ab);
    const body = elementsHtml(artboardElsByZ(ab), 'inline', inlineMap);
    const html = buildDocumentHtml(ab, body, {
      fontMode: 'inline', fontBase64Map: fontMap, extraFaces: uploadedExtraFaces()
    });
    const res = await api.exportSingleFile(html, sanitizeName(ab.name) + '.html');
    if (res && res.savedPath) toast('현재 대지 단일 HTML 저장: ' + res.savedPath, 'ok');
  } catch (err) {
    toast('단일파일 추출 실패: ' + err.message, 'err');
  }
}

// ── 대지 PNG 내보내기(핵심) — 현재(활성) 대지를 실해상도 PNG 로 ──────────────
// 추출과 동일 규칙(가이드/숨김 제외)으로 단일파일 HTML(이미지·폰트 base64 인라인)을 만들고
// main 의 오프스크린 캡처(stageW×stageH)로 PNG 저장한다. 에디터 줌과 무관.
// buildDocumentHtml 의 zoom-to-fit 은 뷰포트==스테이지면 scale 1 → 1:1 캡처.
export async function exportArtboardPng() {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  if (!api || typeof api.exportArtboardPng !== 'function') { toast('이 환경에선 PNG 내보내기를 지원하지 않습니다.', 'err'); return; }
  try {
    const ab = active();
    // 단일파일 추출과 동일하게 이미지·폰트를 base64 인라인(외부 참조 없는 자기완결 문서).
    const { inlineMap, fontMap } = await buildInlineMaps(ab);
    const body = elementsHtml(artboardElsByZ(ab), 'inline', inlineMap);
    const html = buildDocumentHtml(ab, body, {
      fontMode: 'inline', fontBase64Map: fontMap, extraFaces: uploadedExtraFaces()
    });
    const res = await api.exportArtboardPng(html, ab.stageW, ab.stageH, sanitizeName(ab.name) + '.png');
    if (res && res.savedPath) toast('대지 PNG 저장: ' + res.savedPath, 'ok');
  } catch (err) {
    toast('PNG 내보내기 실패: ' + err.message, 'err');
  }
}

// 대지 이름을 파일명 안전 문자열로(렌더러 측 표시/제안용. main 도 sanitize·넘버링 재수행).
function sanitizeName(name) {
  const cleaned = String(name || 'artboard').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '_').trim();
  return cleaned || 'artboard';
}

// ── 전체 추출 — 모든 대지를 각각 <대지이름>.html 로. assets/·fonts 는 1번만 공유 복사. ──
// 분리형(단일파일=false)이 기본. 각 대지는 buildDocumentHtml 을 대지별로 재사용.
export async function exportAllArtboards(single = false) {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const pages = [];
    for (const ab of state.doc.artboards) {
      if (single) {
        const { inlineMap, fontMap } = await buildInlineMaps(ab);
        const body = elementsHtml(artboardElsByZ(ab), 'inline', inlineMap);
        pages.push({ name: ab.name, html: buildDocumentHtml(ab, body, {
          fontMode: 'inline', fontBase64Map: fontMap, extraFaces: uploadedExtraFaces()
        }) });
      } else {
        const body = elementsHtml(artboardElsByZ(ab), 'relative');
        pages.push({ name: ab.name, html: buildDocumentHtml(ab, body, {
          fontMode: 'relative', extraFaces: uploadedExtraFaces()
        }) });
      }
    }
    // 분리형만 assets/fonts 복사가 필요(단일파일은 base64 인라인이라 복사 불필요).
    const fonts = single ? [] : [...BUNDLED_FONT_FILES, ...uploadedFontFiles()];
    const res = await api.exportAllArtboards(pages, fonts);
    const n = (res && res.count) || pages.length;
    // 재추출은 덮어쓰기 기본 — 같은 이름 산출물은 _N 누적 없이 덮어쓴다.
    toast(`전체 추출 완료(덮어쓰기): ${n}개 대지 → 프로젝트 폴더`, 'ok');
  } catch (err) {
    toast('전체 추출 실패: ' + err.message, 'err');
  }
}

// =============================================================================
// 포터블 JSON (이미지 base64 인라인, refType:"dataUrl") — 폴더 없이 단발성 휴대용.
// 내보내기: 모든 이미지(요소/가이드) src 를 base64 data URL 로 치환한 doc 사본을 *.json 저장.
// 불러오기: dataUrl 요소를 assets/ 로 재수화(writeAsset)하고 refType:"file" 로 복귀.
// =============================================================================

// 한 이미지 요소를 dataUrl 형태로 치환한 복사본 반환(원본 불변 — 부수효과 없음).
async function toPortableImage(el) {
  const copy = JSON.parse(JSON.stringify(el));
  if (el.type !== 'image') return copy;
  if (el.src && el.src.refType === 'dataUrl' && el.src.dataUrl) {
    return copy; // 이미 포터블
  }
  if (!el.src || !el.src.path) { copy.src = { refType: 'dataUrl', path: '', dataUrl: null }; return copy; }
  const { base64, mime } = await api.readAssetBase64(el.src.path);
  copy.src = { refType: 'dataUrl', path: '', dataUrl: `data:${mime};base64,${base64}` };
  return copy;
}

// 포터블 내보내기 — v2 전체 프로젝트(모든 대지)의 이미지를 base64 인라인으로 치환.
export async function exportPortableJson() {
  try {
    const artboards = [];
    for (const ab of state.doc.artboards) {
      const elements = [];
      for (const el of ab.elements) elements.push(await toPortableImage(el));
      const guides = [];
      for (const g of ab.guides) guides.push(await toPortableImage(g));
      artboards.push({ ...JSON.parse(JSON.stringify(ab)), elements, guides });
    }
    const portable = { version: 2, activeArtboardId: state.doc.activeArtboardId, artboards };
    const res = await api.exportSingleFile(JSON.stringify(portable, null, 2), 'project-portable.json');
    // exportSingleFile 은 .html 필터지만 사용자가 .json 으로 저장 가능. 안내만 갱신.
    if (res && res.savedPath) toast('포터블 JSON 저장: ' + res.savedPath, 'ok');
  } catch (err) {
    toast('포터블 내보내기 실패: ' + err.message, 'err');
  }
}

// dataUrl 요소를 assets/ 로 재수화 후 file 모드로 되돌린 복사본 반환.
async function rehydrateImage(el) {
  const copy = JSON.parse(JSON.stringify(el));
  if (el.type !== 'image') return copy;
  if (el.src && el.src.refType === 'dataUrl' && el.src.dataUrl) {
    const buf = dataUrlToArrayBuffer(el.src.dataUrl);
    const ext = extFromDataUrl(el.src.dataUrl);
    const baseName = (el.name && String(el.name).replace(/[^\w.-]+/g, '_')) || 'image';
    const saved = await api.writeAsset(`${baseName}.${ext}`, buf);
    copy.src = { refType: 'file', path: saved.relPath, dataUrl: null };
  }
  return copy;
}

export async function importPortableJson(refit) {
  if (!state.ui.projectDir) { toast('재수화하려면 먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const file = await pickJsonFile();
    if (!file) return;
    const raw = JSON.parse(await file.text());
    const doc = normalizeDoc(raw); // v1 이든 v2 든 v2 로 정규화.
    // 모든 대지의 dataUrl 이미지를 assets/ 로 재수화하고 file 모드로 복귀(대지끼리 assets 공유).
    const artboards = [];
    for (const ab of doc.artboards) {
      const elements = [];
      for (const el of ab.elements) elements.push(await rehydrateImage(el));
      const guides = [];
      for (const g of ab.guides) guides.push(await rehydrateImage(g));
      artboards.push({ ...ab, elements, guides });
    }
    setDoc({ ...doc, artboards });
    if (refit) refit();
    render();
    scheduleAutosave();
    toast('포터블 JSON 불러오기 완료(assets/ 재수화).', 'ok');
  } catch (err) {
    toast('포터블 불러오기 실패: ' + err.message, 'err');
  }
}

// ── 폴더 바로가기 생성(피드백 F) ─────────────────────────────────────────────
// 현재 프로젝트 폴더에 '키오스크에디터 열기.bat'(+가능하면 .lnk)을 만든다.
export async function createShortcut() {
  if (!state.ui.projectDir) { toast('먼저 프로젝트 폴더를 여세요.', 'err'); return; }
  try {
    const res = await api.createShortcut();
    const extra = res && res.lnkPath ? ' (+ .lnk)' : '';
    toast('바로가기 생성됨: 키오스크에디터 열기.bat' + extra, 'ok');
  } catch (err) {
    toast('바로가기 생성 실패: ' + err.message, 'err');
  }
}

// 렌더러 <input type=file> 로 JSON 파일 1개 선택.
function pickJsonFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}
