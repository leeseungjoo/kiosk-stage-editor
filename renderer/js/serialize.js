// =============================================================================
// serialize.js — '요소 → HTML/CSS' 직렬화 (미리보기 · 추출이 공유하는 단 1개 함수군)
// 에디터 무대 콘텐츠, 미리보기, HTML 추출이 모두 elementHtml() 을 거쳐 WYSIWYG 일치.
// 에디터는 그 위에 선택테두리/핸들/배지 오버레이만 덧씌운다.
// srcMode: 'kioskasset' (작업중) | 'relative' (분리추출) | 'inline' (단일파일 base64)
// =============================================================================

import { FONT_FALLBACK } from './state.js';

// HTML 이스케이프(텍스트 내용 안전 출력 — 깨짐/주입 방지).
function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// =============================================================================
// 레이어명 → 추출 HTML 반영(가독성/식별용). id/class 가 아닌 data-name 속성 + 주석으로만
//   넣는다(한글·공백·중복으로 id/class 가 깨질 위험 회피). element.name 이 비면 생략한다.
//   분리형·단일파일·미리보기 모두 elementHtml() 공유 → 동일 결과(미리보기에선 무해).
// =============================================================================

// 요소 이름이 의미 있는 값인지(공백 제거 후 비어있지 않은지).
function hasName(el) {
  return el && el.name != null && String(el.name).trim() !== '';
}

// data-name 속성 문자열(앞 공백 포함). 이름 없으면 빈 문자열(속성 생략).
// 값은 esc() 로 HTML 이스케이프(따옴표/<>& 안전) → 속성 깨짐/주입 방지.
function dataNameAttr(el) {
  if (!hasName(el)) return '';
  return ` data-name="${esc(el.name)}"`;
}

// 요소 바로 앞 주석(`<!-- 이름 -->`). 이름 없으면 빈 문자열(주석 생략).
// 주석 안에서 위험한 시퀀스를 안전 치환: '--'(주석 조기종료 유발) → '—'(em dash),
//   잔여 '>' 도 제거해 '-->' 조합이 만들어지지 않게 한다. 개행은 공백으로 평탄화.
function nameComment(el) {
  if (!hasName(el)) return '';
  const safe = String(el.name)
    .replace(/\r?\n/g, ' ')   // 개행 평탄화(주석 1줄 유지)
    .replace(/-{2,}/g, '—')   // '--' 연속 → em dash(주석 조기 종료 차단)
    .replace(/>/g, '');       // 잔여 '>' 제거('-->' 우발 생성 방지)
  return `<!-- ${safe} -->`;
}

// 폰트 패밀리 + 폴백 스택을 항상 함께 지정.
export function fontStackFor(family) {
  const f = family && family !== 'system' ? `'${family}',` : '';
  return `${f}${FONT_FALLBACK}`;
}

// 회전/투명도/좌표를 공통 인라인 스타일로.
// transform-origin 은 center 고정(미리보기·추출 동일 → 위치 점프 방지).
function boxStyle(el) {
  // 최소 단위 1px(피드백 D): 추출/미리보기 좌표도 정수로 출력.
  const parts = [
    'position:absolute',
    `left:${Math.round(el.x)}px`,
    `top:${Math.round(el.y)}px`,
    `width:${Math.round(el.w)}px`,
    `height:${Math.round(el.h)}px`,
    `opacity:${el.opacity}`,
    `z-index:${el.z}`,
    'transform-origin:center center',
    `transform:rotate(${el.rotation}deg)`
  ];
  return parts.join(';');
}

// 도형 인라인 스타일(미리보기·추출 공유). boxStyle(좌표/회전/투명도/z) 위에
//   background(fill) · border(stroke, width>0 일 때만) · border-radius 를 덧붙인다.
//   border-radius: rect = borderRadius px / ellipse = 50%.
function shapeStyle(el) {
  const parts = [boxStyle(el), `background:${el.fill}`];
  const sw = Number(el.stroke && el.stroke.width) || 0;
  if (sw > 0) parts.push(`border:${Math.round(sw)}px solid ${el.stroke.color}`);
  const radius = el.shapeType === 'ellipse' ? '50%' : `${Math.max(0, Math.round(Number(el.borderRadius) || 0))}px`;
  parts.push(`border-radius:${radius}`);
  return parts.join(';');
}

// 이미지 src 문자열 결정(모드별 규칙 — 명세 "src 규칙").
function imageSrc(el, srcMode, inlineMap) {
  if (srcMode === 'inline') {
    // 맵 키: path 우선, 없으면(포터블 dataUrl) el.id. 그래도 없으면 dataUrl 직접.
    if (inlineMap) {
      const v = inlineMap[el.src.path] || inlineMap[el.id];
      if (v) return v;
    }
    return el.src.dataUrl || '';
  }
  if (srcMode === 'relative') {
    return el.src.path; // assets/<name>
  }
  return `kioskasset://${el.src.path}`; // kioskasset (작업중 표시)
}

// 단일 요소 → HTML 문자열. (미리보기·추출 공유)
// 레이어명: 요소 바로 앞 주석(`<!-- 이름 -->`) + 태그의 data-name 속성(둘 다 이름 있을 때만).
//   그룹은 평면 모델이라 여기서 다루지 않음 → 자식 요소만 자기 이름으로 출력(그룹 무시 정책 유지).
export function elementHtml(el, srcMode, inlineMap) {
  const cmt = nameComment(el); // 이름 없으면 ''
  if (el.type === 'image') {
    const src = imageSrc(el, srcMode, inlineMap);
    return `${cmt}<img class="el" data-id="${esc(el.id)}"${dataNameAttr(el)} src="${esc(src)}" `
      + `style="${boxStyle(el)};object-fit:fill" alt="${esc(el.name)}" draggable="false">`;
  }
  // shape: div. background=fill, border=stroke(width>0), border-radius= rect:borderRadius px / ellipse:50%.
  // 좌표/회전/투명도는 image/text 와 동일 boxStyle 경로 재사용(미리보기·추출 동일 WYSIWYG).
  if (el.type === 'shape') {
    return `${cmt}<div class="el el-shape" data-id="${esc(el.id)}"${dataNameAttr(el)} style="${shapeStyle(el)}"></div>`;
  }
  // text: 실제 텍스트 유지(이미지화 금지). width/line-height 명시.
  const style = [
    boxStyle(el),
    `font-family:${fontStackFor(el.fontFamily)}`,
    `font-size:${el.fontSize}px`,
    `font-weight:${el.fontWeight}`,
    `color:${el.color}`,
    `text-align:${el.align}`,
    `line-height:${el.lineHeight}`,
    // 자간(피드백 A): 구 텍스트(필드 없음)는 0 폴백 → letter-spacing:0px.
    `letter-spacing:${Number(el.letterSpacing) || 0}px`,
    'white-space:pre-wrap',
    'word-break:break-word',
    'overflow:hidden'
  ].join(';');
  return `${cmt}<div class="el el-text" data-id="${esc(el.id)}"${dataNameAttr(el)} style="${style}">${esc(el.text)}</div>`;
}

// 보이는 일반 요소들(z 정렬)을 HTML로. 숨김 요소·가이드는 제외.
export function elementsHtml(elsByZ, srcMode, inlineMap) {
  return elsByZ
    .filter((el) => el.visible)
    .map((el) => '  ' + elementHtml(el, srcMode, inlineMap))
    .join('\n');
}

// 폰트 파일 확장자 → CSS format() 토큰.
function fontFormatOf(file) {
  const e = (file.split('.').pop() || '').toLowerCase();
  if (e === 'woff2') return 'woff2';
  if (e === 'woff') return 'woff';
  if (e === 'ttf') return 'truetype';
  if (e === 'otf') return 'opentype';
  return 'woff2';
}

// data: URI 의 MIME(인라인 모드).
function fontMimeOf(file) {
  const e = (file.split('.').pop() || '').toLowerCase();
  if (e === 'ttf') return 'font/ttf';
  if (e === 'otf') return 'font/otf';
  if (e === 'woff') return 'font/woff';
  return 'font/woff2';
}

// @font-face CSS 생성. mode: 'relative'(assets/fonts/) | 'inline'(base64 map)
// extraFaces(피드백 G): 사용자 업로드 폰트 [{ fam, file, weight }] 를 추가로 임베드.
export function fontFaceCss(mode, fontBase64Map, extraFaces) {
  const faces = [
    { fam: 'Pretendard', file: 'Pretendard-Regular.woff2', weight: 400 },
    { fam: 'Pretendard', file: 'Pretendard-Bold.woff2', weight: 700 },
    { fam: 'Noto Sans KR', file: 'NotoSansKR-Regular.woff2', weight: 400 },
    { fam: 'Noto Sans KR', file: 'NotoSansKR-Bold.woff2', weight: 700 },
    { fam: 'Gowun Dodum', file: 'GowunDodum-Regular.woff2', weight: 400 }
  ].concat(Array.isArray(extraFaces) ? extraFaces : []);
  return faces.map((f) => {
    const fmt = fontFormatOf(f.file);
    const weight = f.weight == null ? 400 : f.weight;
    const url = mode === 'inline'
      ? `url(data:${fontMimeOf(f.file)};base64,${(fontBase64Map && fontBase64Map[f.file]) || ''}) format('${fmt}')`
      : `url('assets/fonts/${f.file}') format('${fmt}')`;
    return `@font-face{font-family:'${f.fam}';font-weight:${weight};`
      + `font-display:swap;src:${url};}`;
  }).join('\n');
}

// 추출/미리보기에 쓰는 폰트 파일 목록(분리추출 시 복사 대상).
export const BUNDLED_FONT_FILES = [
  'Pretendard-Regular.woff2', 'Pretendard-Bold.woff2',
  'NotoSansKR-Regular.woff2', 'NotoSansKR-Bold.woff2',
  'GowunDodum-Regular.woff2'
];

// 추출 문서 전체 HTML. 무대 고정 + zoom-to-fit 스크립트 포함(순수 정적, Electron 흔적 없음).
export function buildDocumentHtml(doc, bodyHtml, opts) {
  const fontCss = fontFaceCss(opts.fontMode, opts.fontBase64Map, opts.extraFaces);
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>키오스크 화면</title>
<style>
${fontCss}
/* 레터박스(무대 바깥 여백) 색 — 에디터/미리보기/추출 통일 */
html,body{margin:0;height:100%;background:${doc.letterbox};overflow:hidden;}
#fit-wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;}
/* 고정 무대 — 원본 해상도. JS가 scale 로 화면에 꽉 차게 비율 유지 */
#stage{position:relative;width:${doc.stageW}px;height:${doc.stageH}px;
  background:${doc.background};transform-origin:center center;}
#stage .el{box-sizing:border-box;}
</style>
</head>
<body>
<div id="fit-wrap">
  <div id="stage">
${bodyHtml}
  </div>
</div>
<script>
// 어떤 화면/키오스크에서도 비율 유지하며 꽉 차게(zoom-to-fit).
(function(){
  var stage=document.getElementById('stage');
  var W=${doc.stageW}, H=${doc.stageH};
  function fit(){
    var s=Math.min(window.innerWidth/W, window.innerHeight/H);
    stage.style.transform='scale('+s+')';
  }
  window.addEventListener('resize',fit);
  fit();
})();
</script>
</body>
</html>`;
}
