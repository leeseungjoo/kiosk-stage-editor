// =============================================================================
// shape-serialize.test.mjs
//   도형(사각/원) 직렬화 간이 테스트. 실제 serialize.elementHtml 과 state.normalizeDoc
//   소스를 그대로 import 해 추출 HTML 이 명세대로 나오는지 검증한다(복붙 아님).
//   serialize.js 는 state.js 의 FONT_FALLBACK 만 쓰고, state.js 는 DOM 의존이 없어
//   브라우저 스텁 없이 그대로 import 가능하다.
//
//   검증 항목:
//     · rect → border-radius:<n>px, ellipse → border-radius:50%
//     · fill → background:<hex>, stroke(width>0) → border:<n>px solid <color>
//     · stroke.width 0 → border 속성 없음
//     · transform:rotate(..)deg / opacity 반영
//     · data-name="..." + 앞 주석 <!-- 이름 -->
//     · class="el el-shape"
//     · normalizeDoc 가 도형 필드를 정규화하고, 도형 없는 구 프로젝트엔 무영향
//
//   node ./test/shape-serialize.test.mjs
// =============================================================================

import { elementHtml } from '../renderer/js/serialize.js';
import { normalizeDoc } from '../renderer/js/state.js';

const results = [];
function check(name, cond) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} — ${name}`);
}

// ── 1) rect 직렬화 ──────────────────────────────────────────────────────────
const rect = {
  id: 'shp1', type: 'shape', name: '둥근 사각형',
  x: 100, y: 200, w: 300, h: 150, rotation: 30, opacity: 0.8,
  z: 5, visible: true, locked: false, groupId: null,
  shapeType: 'rect', fill: '#ff8800', stroke: { color: '#112233', width: 4 }, borderRadius: 12
};
const rectHtml = elementHtml(rect, 'relative');
check('rect: class="el el-shape" 출력', rectHtml.includes('class="el el-shape"'));
check('rect: data-name 출력', rectHtml.includes('data-name="둥근 사각형"'));
check('rect: 앞 주석 <!-- 이름 --> 출력', rectHtml.includes('<!-- 둥근 사각형 -->'));
check('rect: background:#ff8800', rectHtml.includes('background:#ff8800'));
check('rect: border-radius:12px (rect=px)', rectHtml.includes('border-radius:12px'));
check('rect: stroke(width>0) → border:4px solid #112233', rectHtml.includes('border:4px solid #112233'));
check('rect: transform:rotate(30deg)', rectHtml.includes('transform:rotate(30deg)'));
check('rect: opacity:0.8', rectHtml.includes('opacity:0.8'));
check('rect: left/top/width/height 좌표 출력', /left:100px/.test(rectHtml) && /top:200px/.test(rectHtml) && /width:300px/.test(rectHtml) && /height:150px/.test(rectHtml));

// ── 2) ellipse 직렬화 ───────────────────────────────────────────────────────
const ellipse = {
  id: 'shp2', type: 'shape', name: '원',
  x: 0, y: 0, w: 200, h: 200, rotation: 0, opacity: 1,
  z: 0, visible: true, locked: false, groupId: null,
  shapeType: 'ellipse', fill: '#00aa55', stroke: { color: '#000000', width: 0 }, borderRadius: 999
};
const ellHtml = elementHtml(ellipse, 'relative');
check('ellipse: border-radius:50% (ellipse 고정)', ellHtml.includes('border-radius:50%'));
check('ellipse: borderRadius 값 무시(999px 미출력)', !ellHtml.includes('border-radius:999px'));
check('ellipse: background:#00aa55', ellHtml.includes('background:#00aa55'));
check('ellipse: stroke.width 0 → border 속성 없음', !/;border:/.test(ellHtml));

// ── 3) normalizeDoc 도형 정규화 ──────────────────────────────────────────────
const doc = normalizeDoc({
  version: 2,
  activeArtboardId: 'ab1',
  artboards: [{
    id: 'ab1', name: '대지 1', stageW: 1080, stageH: 1920,
    elements: [
      // 부분 필드만 준 도형 — 누락 필드가 기본값으로 채워져야 한다.
      { id: 's1', type: 'shape', x: 10, y: 20, w: 50, h: 60 },
      // 잘못된 fill / 음수 stroke.width / 잘못된 shapeType.
      { id: 's2', type: 'shape', shapeType: 'weird', fill: 'not-a-hex', stroke: { width: -5 }, borderRadius: -3 }
    ]
  }]
});
const els = doc.artboards[0].elements;
const s1 = els.find((e) => e.id === 's1');
const s2 = els.find((e) => e.id === 's2');
check('normalize: 도형 타입 보존(type==="shape")', s1.type === 'shape' && s2.type === 'shape');
check('normalize: 기본 shapeType=rect', s1.shapeType === 'rect');
check('normalize: 기본 fill=#cccccc', s1.fill === '#cccccc');
check('normalize: 기본 stroke {color:#000000,width:0}', s1.stroke.color === '#000000' && s1.stroke.width === 0);
check('normalize: 기본 borderRadius=0', s1.borderRadius === 0);
check('normalize: 기본 이름=사각형', s1.name === '사각형');
check('normalize: 잘못된 shapeType → rect 폴백', s2.shapeType === 'rect');
check('normalize: 잘못된 fill → #cccccc 폴백', s2.fill === '#cccccc');
check('normalize: 음수 stroke.width → 0 클램프', s2.stroke.width === 0);
check('normalize: 음수 borderRadius → 0 클램프', s2.borderRadius === 0);

// ── 4) 구 프로젝트 무영향(도형 없음) ─────────────────────────────────────────
const legacy = normalizeDoc({
  version: 1, stageW: 1080, stageH: 1920,
  elements: [
    { id: 'i1', type: 'image', x: 0, y: 0, w: 100, h: 100, src: { path: 'a.png' } },
    { id: 't1', type: 'text', x: 0, y: 0, w: 100, h: 100, text: '안녕' }
  ]
});
const lEls = legacy.artboards[0].elements;
check('legacy: 도형 없는 구 문서 — image 보존', lEls.find((e) => e.id === 'i1').type === 'image');
check('legacy: 도형 없는 구 문서 — text 보존', lEls.find((e) => e.id === 't1').type === 'text');
check('legacy: 도형 없는 구 문서 — shape 필드 미생성', lEls.every((e) => e.shapeType === undefined));

// ── 5) 이름 없는 도형(주석/속성 생략) ────────────────────────────────────────
const noName = elementHtml({
  id: 's3', type: 'shape', name: '', x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, z: 0,
  shapeType: 'rect', fill: '#cccccc', stroke: { color: '#000000', width: 0 }, borderRadius: 0
}, 'relative');
check('이름 없음: data-name 속성 생략', !noName.includes('data-name'));
check('이름 없음: 앞 주석 생략', !noName.trimStart().startsWith('<!--'));

// ── 요약 ──
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed.`);
if (failed.length) {
  console.error('FAILURES:', failed.map((f) => f.name).join(' | '));
  process.exit(1);
}
console.log('ALL GREEN — 도형 직렬화/정규화가 명세대로 동작함.');
