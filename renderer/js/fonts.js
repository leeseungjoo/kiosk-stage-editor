// =============================================================================
// fonts.js — 폰트 업로드 + 시스템 폰트(피드백 G)
// 업로드: 파일 선택 → main(addFont)로 assets/fonts/ 복사 → FontFace API 로 즉시 등록
//          → 드롭다운 추가. 재로드 시 listFonts 재스캔으로 복원.
// 시스템: window.queryLocalFonts()(Local Font Access API). 미지원이면 안내 토스트.
// 추출 정합: 업로드 폰트는 serialize.fontFaceCss 의 extraFaces 로 임베드(분리=상대,
//           단일=base64). fontRegistry 에 패밀리/파일을 보관해 추출 시 활용.
// =============================================================================

import { fontRegistry } from './state.js';
import { toast } from './io.js';

const api = window.api;

// 이미 document.fonts 에 등록된 (패밀리|경로)(중복 add 방지).
const _registered = new Set();

// 파일명 → 폰트 패밀리명 추정(확장자/일반 접미사 제거).
function familyFromFile(file) {
  const stem = String(file).replace(/\.(woff2|woff|ttf|otf)$/i, '');
  return stem.replace(/[_-](Regular|Bold|Medium|Light|Thin|Black|Italic)$/i, '');
}

// 파일명 접미사 → font-weight 추정(피드백 G). familyFromFile 이 같은 패밀리로 합칠 때
// Regular/Bold 가 동일 family+weight 로 충돌하지 않도록 weight 를 분리한다.
// 예: 'NanumGothic-Bold.woff2' → 700. 단서 없으면 400(normal).
const WEIGHT_BY_SUFFIX = { thin: 100, light: 300, regular: 400, medium: 500, bold: 700, black: 900 };
function weightFromFile(file) {
  const stem = String(file).replace(/\.(woff2|woff|ttf|otf)$/i, '');
  const m = stem.match(/[_-](Thin|Light|Regular|Medium|Bold|Black)(?:Italic)?$/i);
  if (m) return WEIGHT_BY_SUFFIX[m[1].toLowerCase()] || 400;
  return 400;
}

// FontFace API 로 한 폰트를 즉시 등록(kioskasset:// 로 로드). weight 지정으로 에디터
// 미리보기에서도 같은 패밀리의 Regular/Bold 가 굵기별로 올바르게 매칭되게 한다.
async function registerFontFace(family, relPath, weight = 400) {
  const key = family + '|' + weight + '|' + relPath;
  if (_registered.has(key)) return;
  const url = `kioskasset://${relPath}`;
  const face = new FontFace(family, `url("${url}")`, { weight: String(weight) });
  await face.load();
  document.fonts.add(face);
  _registered.add(key);
}

// 드롭다운(#prop-font)에 패밀리 옵션 추가(중복 방지). label 로 그룹 구분 표기.
// group: 'uploaded' | 'system' — 폴더/세션 경계에서 해당 그룹만 정리할 수 있게 태깅.
function addFontOption(family, label, group) {
  const sel = document.getElementById('prop-font');
  if (!sel) return;
  const exists = Array.from(sel.options).some((o) => o.value === family);
  if (exists) return;
  const opt = document.createElement('option');
  opt.value = family;
  opt.textContent = label || family;
  if (group) opt.dataset.group = group;
  sel.appendChild(opt);
}

// 특정 그룹('uploaded'/'system')으로 추가된 드롭다운 옵션을 모두 제거(폴더 전환 시 누수 방지).
// state.fontRegistry 를 단일 진실원천으로 유지하기 위해 DOM 옵션을 재구성 전에 비운다.
function clearFontOptions(group) {
  const sel = document.getElementById('prop-font');
  if (!sel) return;
  sel.querySelectorAll(`option[data-group="${group}"]`).forEach((o) => o.remove());
}

// =============================================================================
// 업로드
// =============================================================================
// "폰트 추가" — 파일 선택 → 복사 → 등록 → 드롭다운 추가.
export async function uploadFonts() {
  if (!window.api) return;
  const files = await pickFontFiles();
  if (!files || !files.length) return;
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const saved = await api.addFont(file.name, buf); // { file, relPath }
      const family = familyFromFile(saved.file);
      const weight = weightFromFile(saved.file);
      await registerFontFace(family, saved.relPath, weight);
      if (!fontRegistry.uploaded.some((u) => u.relPath === saved.relPath)) {
        fontRegistry.uploaded.push({ family, file: saved.file, relPath: saved.relPath, weight });
      }
      addFontOption(family, family + ' (업로드)', 'uploaded');
      toast(`폰트 추가됨: ${family}`, 'ok');
    } catch (err) {
      toast(`폰트 추가 실패(${file.name}): ${err.message}`, 'err');
    }
  }
}

// 앱/폴더 로드 시 assets/fonts/ 의 업로드 폰트를 재스캔해 복원.
export async function restoreUploadedFonts() {
  // 폴더 전환 시 이전 프로젝트의 업로드 옵션이 드롭다운에 남는 누수를 방지(피드백 G/E).
  // 새 폴더 기준으로만 재구성한다(시스템 옵션은 별도 그룹이라 그대로 둠).
  clearFontOptions('uploaded');
  try {
    const list = await api.listFonts(); // [{ file, relPath }]
    fontRegistry.uploaded = [];
    for (const f of list || []) {
      const family = familyFromFile(f.file);
      const weight = weightFromFile(f.file);
      try { await registerFontFace(family, f.relPath, weight); } catch (_) { /* 누락은 폴백 */ }
      fontRegistry.uploaded.push({ family, file: f.file, relPath: f.relPath, weight });
      addFontOption(family, family + ' (업로드)', 'uploaded');
    }
  } catch (_) { /* 폴더 미선택 등 — 조용히 무시 */ }
}

// =============================================================================
// 시스템 폰트(Local Font Access API)
// =============================================================================
export async function loadSystemFonts() {
  if (typeof window.queryLocalFonts !== 'function') {
    toast('이 환경은 시스템 폰트 불러오기를 지원하지 않습니다. 폰트 업로드를 사용하세요.', 'err');
    return;
  }
  try {
    const fonts = await window.queryLocalFonts();
    const families = [...new Set(fonts.map((f) => f.family))].sort();
    fontRegistry.system = families;
    // 시스템 옵션은 'system' 그룹으로 태깅해 세션/폴더 경계에서 정리 가능하게 한다.
    clearFontOptions('system');
    for (const fam of families) addFontOption(fam, fam + ' (시스템)', 'system');
    toast(`시스템 폰트 ${families.length}종 불러옴. 키오스크 PC엔 없을 수 있으니 배포 전 업로드/번들 권장.`, 'info');
    const warn = document.getElementById('font-sys-warn');
    if (warn) warn.style.display = 'block';
  } catch (_) {
    toast('시스템 폰트 접근이 거부되었습니다. 폰트 업로드를 사용하세요.', 'err');
  }
}

// =============================================================================
// 추출용 extraFaces — 업로드 폰트만(번들은 fontFaceCss 기본 목록에 이미 포함).
// 시스템 폰트는 파일이 없어 임베드 불가(폴백 스택 의존) → 추출 시 경고만.
// =============================================================================
export function uploadedExtraFaces() {
  // 저장된 weight 사용(피드백 G): 같은 패밀리의 Regular/Bold 가 굵기별로 분리 추출되어
  // fontWeight:700 텍스트가 굵게 렌더된다. 누락 시 400(normal)로 폴백.
  return fontRegistry.uploaded.map((u) => ({ fam: u.family, file: u.file, weight: u.weight == null ? 400 : u.weight }));
}

// 업로드 폰트 파일 목록(분리추출 시 assets/fonts/ 로 복사 대상 + 단일추출 base64 키).
export function uploadedFontFiles() {
  return fontRegistry.uploaded.map((u) => u.file);
}

// 렌더러 <input type=file> 로 폰트 파일 선택.
function pickFontFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf';
    input.multiple = true;
    input.onchange = () => resolve(input.files ? [...input.files] : []);
    input.click();
  });
}
