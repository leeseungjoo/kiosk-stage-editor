// =============================================================================
// state.js — 단일 진실원천(state) + 변경 API + undo/redo
// 규칙: DOM을 상태로 쓰지 않는다. 모든 입력은 여기를 거쳐 doc만 바꾼 뒤 render() 호출.
// 요소 x/y/w/h 는 항상 원본 무대 좌표(px). 뷰 상태(zoom/pan/선택)는 undo 제외.
//
// ── 데이터 모델 v2 (멀티 대지) ──────────────────────────────────────────────
// project.json(state.doc):
//   { "version":2, "activeArtboardId":"ab_x",
//     "artboards":[ { id, name, stageW, stageH, background, letterbox, elements, guides } ] }
// - assets/폰트는 대지끼리 공유(프로젝트 단위, fontRegistry/디스크).
// - elements/guides/해상도(stageW,H)/배경/레터박스는 대지별(artboard별).
// - 에디터는 항상 "활성 대지"(active())에서 동작한다. 모든 소비처는 active()를 거친다.
// - v1(최상위 elements/stageW)은 읽을 때 artboards[0]("대지 1")로 감싸 v2로 마이그레이션.
// =============================================================================

// 상수
export const HISTORY_LIMIT = 50;
export const DEFAULT_STAGE_W = 1080;
export const DEFAULT_STAGE_H = 1920;
export const FONT_FALLBACK = "'Pretendard','Noto Sans KR','Malgun Gothic','Apple SD Gothic Neo',sans-serif";

// ── id 생성 ─────────────────────────────────────────────────────────────────
let _seq = 0;
export function genId(prefix = 'el') {
  _seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${_seq}`;
}

// 요소 타입별 id 접두사(복제/붙여넣기 시 깔끔한 새 id). 도형='shp'.
export function idPrefixForType(type) {
  if (type === 'text') return 'txt';
  if (type === 'shape') return 'shp';
  return 'img';
}

// 빈 대지(아트보드) 1장. elements/guides/groups/해상도/배경/레터박스는 대지별.
// groups: 그룹(부모-자식 조직 개념)의 배열. 요소는 평면(elements[])에 저장하고
//   el.groupId(없으면 null)로 소속만 표현 → 추출/직렬화는 그룹을 무시하고 단순 유지.
function emptyArtboard(name, w, h) {
  return {
    id: genId('ab'),
    name: name || '대지 1',
    stageW: w || DEFAULT_STAGE_W,
    stageH: h || DEFAULT_STAGE_H,
    background: '#ffffff',
    letterbox: '#000000',
    elements: [],
    guides: [],
    groups: []
  };
}

// 대지 이름 유일성 강제(추출 파일명↔대지 매핑을 결정적으로 — 데이터 손실 방지).
// 같은 이름(대소문자 무시·trim)이 이미 있으면 "이름 2", "이름 3" ... 으로 자동 넘버링.
// 추출 파일명은 대지 이름 sanitize 기반이라, 이름이 유일하면 산출물도 1:1 로 결정된다.
// excludeId: 이름변경 시 자기 자신은 충돌 비교에서 제외.
function uniqueArtboardName(name, excludeId) {
  const base = String(name || '대지').trim() || '대지';
  const taken = new Set(
    state.doc.artboards
      .filter((a) => a.id !== excludeId)
      .map((a) => String(a.name || '').trim().toLowerCase())
  );
  if (!taken.has(base.toLowerCase())) return base;
  let i = 2;
  while (taken.has(`${base} ${i}`.toLowerCase())) i += 1;
  return `${base} ${i}`;
}

// 빈 프로젝트 문서(v2). 항상 최소 1장의 대지를 가진다.
function emptyDoc() {
  const ab = emptyArtboard('대지 1');
  return { version: 2, activeArtboardId: ab.id, artboards: [ab] };
}

// 전체 앱 상태. doc(프로젝트 문서 v2) + view(뷰, undo 제외) + ui(편의 플래그, undo 제외).
export const state = {
  doc: emptyDoc(),
  // 뷰 상태(undo 제외)
  view: { zoom: 1, panX: 0, panY: 0 },
  // 선택/UI (undo 제외)
  selection: [], // 선택된 일반 요소 id 배열(활성 대지 기준)
  selectedGuideId: null,
  // 그룹 '진입'(Figma/일러스트 방식). 더블클릭으로 그룹 안에 들어가면 그 그룹 id 를 담는다.
  // 진입 중에는 그 그룹 멤버를 개별 클릭/마퀴로 선택·편집할 수 있고(클릭 선택이 그룹으로
  // 확장되지 않음 — expandSelectionToGroups 가 이 id 를 우회), ESC/바깥 클릭으로 해제한다.
  // 뷰/편집 컨텍스트라 undo 제외(자식 이동/편집 자체는 평소처럼 대지별 undo).
  enteredGroupId: null,
  ui: {
    showGrid: false,
    snap: true,
    guidesUnlocked: false, // 가이드 잠금 해제 토글
    preview: false,
    projectDir: null,
    dirty: false
  },
  // 인앱 클립보드(세션 한정)
  clipboard: null,
  pasteOffsetN: 0,
  // 히스토리 — 대지별 스택(맵: artboardId → 스택). 대지 전환은 히스토리에 안 들어감.
  _undo: new Map(), // id → [snapshotStr,...]
  _redo: new Map()
};

// =============================================================================
// 활성 대지 접근자 — 에디터의 모든 per-artboard 소비처가 거치는 단일 진입점.
// active().elements / active().guides / active().stageW ... 형태로 사용.
// =============================================================================
export function active() {
  const d = state.doc;
  let ab = d.artboards.find((a) => a.id === d.activeArtboardId);
  if (!ab) { ab = d.artboards[0]; d.activeArtboardId = ab ? ab.id : null; }
  return ab || emptyArtboard();
}
export { active as currentArtboard };

// ── 최소 단위 1px (피드백 D) — 좌표/크기를 정수로 반올림 ──────────────────────
// 모든 x/y/w/h 커밋 경로(드래그/리사이즈/스냅/% 스케일/패널 입력)에서 공유한다.
// 요소 W/H 의 최소 크기(px). 드래그 리사이즈(input.js)와 패널 직접입력(panels.js)
// 모두 이 상수를 하한으로 사용 → 입력 경로별 비대칭 제거(최소 단위 1px 일관).
export const MIN_SIZE = 1;
export function roundPx(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

// 등록된(업로드/시스템) 폰트 패밀리 목록(undo 제외, 세션 + 재로드 시 재스캔).
// 폰트는 대지끼리 공유(프로젝트 단위) — fontRegistry 도 프로젝트 단위.
export const fontRegistry = {
  uploaded: [], // [{ family, file, relPath }]
  system: []    // [family, ...]
};

// ── 문서 교체(불러오기/복구) ────────────────────────────────────────────────
export function setDoc(newDoc) {
  state.doc = normalizeDoc(newDoc);
  state.selection = [];
  state.selectedGuideId = null;
  state.enteredGroupId = null;
  state._undo = new Map();
  state._redo = new Map();
}

// =============================================================================
// 외부 JSON을 안전 정규화(누락 필드 기본값 채움 — 입력 검증) + v1→v2 마이그레이션.
// version<2 이거나 최상위에 elements/stageW 가 있는 v1 형태면 artboards[0]로 감싼다.
// =============================================================================
export function normalizeDoc(raw) {
  if (!raw || typeof raw !== 'object') return emptyDoc();
  const isV1 = raw.version < 2 || (!Array.isArray(raw.artboards) && ('elements' in raw || 'stageW' in raw));
  if (isV1 || !Array.isArray(raw.artboards)) return migrateV1(raw);
  return normalizeV2(raw);
}

// 이미 v2 인 문서 정규화. artboards 비면 빈 대지 1장 보장.
function normalizeV2(raw) {
  let artboards = raw.artboards.map(normalizeArtboard);
  if (!artboards.length) artboards = [emptyArtboard('대지 1')];
  dedupeArtboardNames(artboards); // 로드/마이그레이션 산출물의 이름 충돌 해소(추출 결정성)
  let activeId = raw.activeArtboardId;
  if (!artboards.some((a) => a.id === activeId)) activeId = artboards[0].id;
  return { version: 2, activeArtboardId: activeId, artboards };
}

// 로드된 대지 배열의 이름 중복(대소문자 무시·trim 동일)을 제자리에서 넘버링으로 해소.
// 외부 JSON(구 project.json/포터블)이 같은 이름의 대지를 담고 있어도, 로드 직후
// 모든 대지 이름이 유일해져 추출 파일명↔대지 매핑이 결정적이 된다(덮어쓰기 손실 방지).
function dedupeArtboardNames(artboards) {
  const seen = new Set();
  for (const ab of artboards) {
    const base = String(ab.name || '대지').trim() || '대지';
    let candidate = base;
    let i = 2;
    while (seen.has(candidate.toLowerCase())) { candidate = `${base} ${i}`; i += 1; }
    ab.name = candidate;
    seen.add(candidate.toLowerCase());
  }
}

// v1(또는 최상위 elements/stageW) 문서를 단일 대지("대지 1")로 감싸 v2로 변환.
function migrateV1(raw) {
  const ab = normalizeArtboard({
    name: '대지 1',
    stageW: raw.stageW, stageH: raw.stageH,
    background: raw.background, letterbox: raw.letterbox,
    elements: raw.elements, guides: raw.guides
  });
  return { version: 2, activeArtboardId: ab.id, artboards: [ab] };
}

// 대지 1장 정규화(per-artboard 필드 + elements/guides/groups).
function normalizeArtboard(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const elements = Array.isArray(r.elements) ? r.elements.map(normalizeEl) : [];
  const groups = Array.isArray(r.groups) ? r.groups.map(normalizeGroup) : [];
  // 무결성: 존재하지 않는 그룹을 가리키는 groupId 는 정리(고아 멤버 → null).
  pruneOrphanGroups(elements, groups);
  return {
    id: r.id || genId('ab'),
    name: r.name || '대지 1',
    stageW: num(r.stageW, DEFAULT_STAGE_W),
    stageH: num(r.stageH, DEFAULT_STAGE_H),
    background: typeof r.background === 'string' ? r.background : '#ffffff',
    letterbox: typeof r.letterbox === 'string' ? r.letterbox : '#000000',
    elements,
    guides: Array.isArray(r.guides) ? r.guides.map(normalizeGuide) : [],
    groups
  };
}

// 그룹 1개 정규화(편집 편의용 조직 개념 — 추출엔 미반영).
function normalizeGroup(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    id: r.id || genId('grp'),
    name: r.name || '그룹',
    collapsed: !!r.collapsed
  };
}

// 로드 정규화: ① 없는 그룹을 가리키는 groupId 는 null 로, ② 멤버가 0개인 그룹은 제거.
// (외부 JSON 안전 정규화 — 추출/직렬화 결정성과 레이어 패널 일관 유지)
function pruneOrphanGroups(elements, groups) {
  const ids = new Set(groups.map((g) => g.id));
  for (const el of elements) {
    if (el.groupId != null && !ids.has(el.groupId)) el.groupId = null;
  }
  const used = new Set(elements.map((el) => el.groupId).filter((x) => x != null));
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (!used.has(groups[i].id)) groups.splice(i, 1);
  }
}

function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

// 타입별 기본 레이어 이름(이름 누락 시 폴백). 도형은 모양에 따라 사각형/원.
function defaultName(type, raw) {
  if (type === 'text') return '텍스트';
  if (type === 'shape') return raw && raw.shapeType === 'ellipse' ? '원' : '사각형';
  return '이미지';
}

function commonFields(raw, type) {
  return {
    id: raw.id || genId(),
    type,
    name: raw.name || defaultName(type, raw),
    // 최소 단위 1px(피드백 D): 좌표/크기는 항상 정수로 정규화.
    x: Math.round(num(raw.x, 0)), y: Math.round(num(raw.y, 0)),
    w: Math.max(1, Math.round(num(raw.w, 100))), h: Math.max(1, Math.round(num(raw.h, 100))),
    rotation: num(raw.rotation, 0),
    opacity: raw.opacity == null ? 1 : num(raw.opacity, 1),
    visible: raw.visible !== false,
    locked: !!raw.locked,
    z: num(raw.z, 0),
    // 그룹 소속(부모-자식 조직 개념). 없으면 null(평면 저장 — 추출은 무시).
    groupId: raw.groupId != null ? String(raw.groupId) : null
  };
}

// 요소 1개 정규화. type 은 text/shape/image 셋 중 하나(그 외 입력은 image 로 폴백 →
// 구 프로젝트엔 shape 키가 없으니 기존대로 image/text 만 나와 무영향).
function normalizeEl(raw) {
  const type = raw.type === 'text' ? 'text' : raw.type === 'shape' ? 'shape' : 'image';
  const base = commonFields(raw, type);
  if (type === 'shape') return Object.assign(base, normalizeShapeFields(raw, base));
  if (type === 'image') {
    const src = raw.src || {};
    return Object.assign(base, {
      src: {
        refType: src.refType === 'dataUrl' ? 'dataUrl' : 'file',
        path: src.path || '',
        dataUrl: src.dataUrl || null
      },
      naturalW: num(raw.naturalW, base.w),
      naturalH: num(raw.naturalH, base.h)
    });
  }
  return Object.assign(base, {
    text: raw.text != null ? String(raw.text) : '텍스트',
    fontFamily: raw.fontFamily || 'Pretendard',
    fontSize: num(raw.fontSize, 48),
    fontWeight: num(raw.fontWeight, 400),
    color: raw.color || '#000000',
    align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'left',
    lineHeight: num(raw.lineHeight, 1.3),
    // 자간(letter-spacing) px. 기본 0, 음수/소수 허용. 구 텍스트(필드 없음)는 0 폴백.
    letterSpacing: num(raw.letterSpacing, 0)
  });
}

// 도형 전용 필드 정규화(사각/원). 기본값: fill #cccccc, stroke width 0, borderRadius 0.
// 색은 hex 검증 후 폴백(외부 JSON 안전 정규화). borderRadius 는 rect 전용이지만
// ellipse 도 필드는 0 으로 보존(직렬화에서 50% 로 출력 → 값 자체는 무해).
function normalizeShapeFields(raw, base) {
  const stroke = raw.stroke && typeof raw.stroke === 'object' ? raw.stroke : {};
  return {
    shapeType: raw.shapeType === 'ellipse' ? 'ellipse' : 'rect',
    fill: hexOr(raw.fill, '#cccccc'),
    stroke: {
      color: hexOr(stroke.color, '#000000'),
      width: Math.max(0, Math.round(num(stroke.width, 0)))
    },
    borderRadius: Math.max(0, Math.round(num(raw.borderRadius, 0)))
  };
}

// 유효한 #rrggbb hex 면 소문자로, 아니면 기본값.
function hexOr(v, def) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : def;
}

function normalizeGuide(raw) {
  const base = commonFields(raw, 'image');
  const src = raw.src || {};
  return Object.assign(base, {
    type: 'image',
    src: { refType: src.refType === 'dataUrl' ? 'dataUrl' : 'file', path: src.path || '', dataUrl: src.dataUrl || null },
    opacity: raw.opacity == null ? 0.45 : num(raw.opacity, 0.45),
    naturalW: num(raw.naturalW, base.w),
    naturalH: num(raw.naturalH, base.h)
  });
}

// =============================================================================
// 대지(아트보드) 관리 — 추가/복제/삭제/전환/이름변경.
// 전환은 뷰 동작(undo 아님). 추가/삭제/복제/이름변경은 프로젝트 구조 변경 → 자동저장 dirty.
// =============================================================================

// 현재 대지와 동일 해상도(없으면 1080×1920)로 빈 대지 추가 후 활성화. 반환: 새 대지.
export function addArtboard() {
  const cur = active();
  // 이름 유일성 강제(추출 파일명 결정성). 기본 "대지 N" 이 이미 쓰였으면 넘버링 회피.
  const name = uniqueArtboardName('대지 ' + (state.doc.artboards.length + 1));
  const ab = emptyArtboard(name, cur.stageW, cur.stageH);
  state.doc.artboards.push(ab);
  state.doc.activeArtboardId = ab.id;
  state.selection = [];
  state.selectedGuideId = null;
  state.enteredGroupId = null;
  state.ui.dirty = true;
  return ab;
}

// 활성 대지의 elements/guides 를 새 id로 깊은 복제해 추가 후 활성화. 반환: 새 대지.
export function duplicateArtboard() {
  const src = active();
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = genId('ab');
  // 복제 이름도 유일하게(추출 파일명 결정성). "이름 복사", 충돌 시 "이름 복사 2" ...
  copy.name = uniqueArtboardName(src.name + ' 복사');
  // 그룹 id 재생성 + 매핑(대지 간 id 충돌 방지). 멤버 groupId 도 새 id 로 이행.
  const groupMap = new Map();
  copy.groups = (copy.groups || []).map((g) => {
    const nid = genId('grp');
    groupMap.set(g.id, nid);
    return { ...g, id: nid };
  });
  // 요소/가이드 id 재생성(대지 간 id 충돌 방지 + 깨끗한 복제). groupId 는 매핑 적용.
  copy.elements = copy.elements.map((e) => ({
    ...e,
    id: genId(idPrefixForType(e.type)),
    groupId: e.groupId != null && groupMap.has(e.groupId) ? groupMap.get(e.groupId) : null
  }));
  copy.guides = copy.guides.map((g) => ({ ...g, id: genId('guide') }));
  state.doc.artboards.push(copy);
  state.doc.activeArtboardId = copy.id;
  state.selection = [];
  state.selectedGuideId = null;
  state.enteredGroupId = null;
  state.ui.dirty = true;
  return copy;
}

// 대지 삭제. 마지막 1장은 삭제 불가(false 반환). 삭제 대지의 히스토리도 폐기.
export function removeArtboard(id) {
  if (state.doc.artboards.length <= 1) return false;
  const idx = state.doc.artboards.findIndex((a) => a.id === id);
  if (idx < 0) return false;
  state.doc.artboards.splice(idx, 1);
  state._undo.delete(id);
  state._redo.delete(id);
  if (state.doc.activeArtboardId === id) {
    const next = state.doc.artboards[Math.min(idx, state.doc.artboards.length - 1)];
    state.doc.activeArtboardId = next.id;
  }
  state.selection = [];
  state.selectedGuideId = null;
  state.enteredGroupId = null;
  state.ui.dirty = true;
  return true;
}

// 대지 전환(뷰 동작 — undo 아님). 각 대지의 내용은 보존. 선택만 초기화.
export function setActiveArtboard(id) {
  if (!state.doc.artboards.some((a) => a.id === id)) return false;
  if (state.doc.activeArtboardId === id) return false;
  state.doc.activeArtboardId = id;
  state.selection = [];
  state.selectedGuideId = null;
  state.enteredGroupId = null;
  return true;
}

// 대지 이름 변경(프로젝트 구조 변경 → dirty). 빈 이름은 무시.
// 이름 유일성 강제: 다른 대지와 같은 이름이면 자동 넘버링("이름 2" ...) 후 적용.
// 추출 파일명(대지 이름 sanitize)이 대지마다 1:1 로 결정되도록 보장(데이터 손실 방지).
// 반환: 실제 적용된 이름(호출처가 입력칸을 정정 표시할 수 있게).
export function renameArtboard(id, name) {
  const ab = state.doc.artboards.find((a) => a.id === id);
  if (!ab) return null;
  const next = String(name || '').trim();
  if (!next) return null;
  const unique = uniqueArtboardName(next, id);
  ab.name = unique;
  state.ui.dirty = true;
  return unique;
}

// =============================================================================
// undo/redo — 활성 대지 스냅샷 기반(뷰/선택 제외). 대지별 히스토리 스택.
// 픽셀은 file 참조라 중복저장 없음. 대지 전환은 히스토리에 안 들어감.
// 사용법: beginHistory()로 mousedown 직전 스냅샷, commitHistory()로 1스텝 확정.
// =============================================================================
let _pending = null;        // beginHistory 시점의 활성 대지 스냅샷 문자열
let _pendingAbId = null;    // 그 스냅샷이 속한 대지 id

function snapshot() {
  return JSON.stringify(active());
}

function undoStack(id) {
  if (!state._undo.has(id)) state._undo.set(id, []);
  return state._undo.get(id);
}
function redoStack(id) {
  if (!state._redo.has(id)) state._redo.set(id, []);
  return state._redo.get(id);
}

// 변경 시작 전 호출(드래그 mousedown, 키 입력 시작 등). 중복 호출 방지.
export function beginHistory() {
  if (_pending == null) { _pending = snapshot(); _pendingAbId = state.doc.activeArtboardId; }
}

// 변경 확정. 직전 스냅샷과 다르면 1스텝 push(해당 대지 스택에).
export function commitHistory() {
  if (_pending == null) return;
  const before = _pending;
  const abId = _pendingAbId;
  _pending = null; _pendingAbId = null;
  // 스냅샷 시점과 현재 활성 대지가 같을 때만 비교(대지 전환은 히스토리 무관).
  if (abId !== state.doc.activeArtboardId) return;
  const after = snapshot();
  if (before === after) return; // 픽셀 중복저장 금지(변화 없으면 미커밋)
  const u = undoStack(abId);
  u.push(before);
  if (u.length > HISTORY_LIMIT) u.shift();
  state._redo.set(abId, []);
  state.ui.dirty = true;
}

// 보류 중 히스토리를 즉시 강제 커밋(대지 전환 직전 호출용).
// commitHistory 와 달리, 스냅샷이 속한 대지(abId)가 현재 활성과 달라도
// '그 대지' 기준으로 비교·push 한다(대지별 스택이라 안전). 디바운스 nudge 처럼
// 미확정 상태에서 대지를 바꿔도 직전 1스텝을 해당 대지 스택에 보존한다.
// 반환: 실제 push 했으면 true. _pending 이 없으면 false(무동작).
export function flushPendingHistory() {
  if (_pending == null) return false;
  const before = _pending;
  const abId = _pendingAbId;
  _pending = null; _pendingAbId = null;
  const ab = state.doc.artboards.find((a) => a.id === abId);
  if (!ab) return false; // 그 사이 대지가 삭제됨 → 폐기
  const after = JSON.stringify(ab);
  if (before === after) return false; // 변화 없으면 미커밋
  const u = undoStack(abId);
  u.push(before);
  if (u.length > HISTORY_LIMIT) u.shift();
  state._redo.set(abId, []);
  state.ui.dirty = true;
  return true;
}

// 단발성 변경(추가/삭제/속성 1회): before→실행→after 를 한 번에 커밋.
export function withHistory(mutator) {
  beginHistory();
  mutator();
  commitHistory();
}

export function canUndo() { return undoStack(state.doc.activeArtboardId).length > 0; }
export function canRedo() { return redoStack(state.doc.activeArtboardId).length > 0; }

// 활성 대지 객체를 새 내용으로 교체(undo/redo 시 대지 단위 복원).
function replaceActiveArtboard(json) {
  const ab = JSON.parse(json);
  const idx = state.doc.artboards.findIndex((a) => a.id === state.doc.activeArtboardId);
  if (idx >= 0) state.doc.artboards[idx] = ab;
}

export function undo() {
  const id = state.doc.activeArtboardId;
  const u = undoStack(id);
  if (!u.length) return false;
  redoStack(id).push(snapshot());
  replaceActiveArtboard(u.pop());
  pruneSelection();
  return true;
}

export function redo() {
  const id = state.doc.activeArtboardId;
  const r = redoStack(id);
  if (!r.length) return false;
  undoStack(id).push(snapshot());
  replaceActiveArtboard(r.pop());
  pruneSelection();
  return true;
}

// undo/redo 후 사라진 id를 선택에서 제거(활성 대지 기준).
function pruneSelection() {
  const ab = active();
  const ids = new Set(ab.elements.map((e) => e.id));
  state.selection = state.selection.filter((id) => ids.has(id));
  if (state.selectedGuideId && !ab.guides.some((g) => g.id === state.selectedGuideId)) {
    state.selectedGuideId = null;
  }
  // 진입한 그룹이 undo/redo 로 사라졌으면 진입 해제(유령 진입 방지).
  if (state.enteredGroupId != null && !ab.groups.some((g) => g.id === state.enteredGroupId)) {
    state.enteredGroupId = null;
  }
}

// ── 조회 헬퍼(활성 대지 기준) ───────────────────────────────────────────────
export function elById(id) { return active().elements.find((e) => e.id === id) || null; }
export function guideById(id) { return active().guides.find((g) => g.id === id) || null; }
export function selectedEls() { return state.selection.map(elById).filter(Boolean); }

// z 순서대로 정렬된 일반 요소(활성 대지 — 렌더/추출 공유).
export function elementsByZ() {
  return [...active().elements].sort((a, b) => a.z - b.z);
}

// 다음 z 값(맨 위, 활성 대지).
export function nextZ() {
  return active().elements.reduce((m, e) => Math.max(m, e.z), -1) + 1;
}

// =============================================================================
// 그룹(부모-자식 조직 개념) — 활성 대지 기준 헬퍼.
// 요소는 평면 elements[] 에 저장, 소속은 el.groupId 로만 표현(추출은 무시).
// 그룹 멤버 하나를 선택하면 그룹 전체가 선택되고, 이동/삭제/복제/표시·잠금이
// 그룹 전체에 적용된다(input/panels 가 expandSelectionToGroups/groupMembers 사용).
// =============================================================================

// 활성 대지의 그룹 객체(없으면 null).
export function groupById(id) {
  if (id == null) return null;
  return active().groups.find((g) => g.id === id) || null;
}

// 특정 그룹에 속한 요소들(활성 대지). 멤버가 없으면 빈 배열.
export function groupMembers(groupId) {
  if (groupId == null) return [];
  return active().elements.filter((e) => e.groupId === groupId);
}

// id 배열을 그룹 단위로 확장: 어느 멤버라도 선택되면 같은 그룹 멤버 전부 포함.
// (회귀 없음: groupId 가 없는 요소는 그대로 통과)
// 진입(enteredGroupId) 상태에서는 '진입한 그룹'으로의 확장만 우회한다(자식 개별 선택 보장).
//   → 진입 그룹 멤버를 클릭/마퀴해도 그룹 전체로 번지지 않음(Figma/일러스트식 진입 편집).
//   다른 그룹은 평소대로 그룹 단위로 확장(회귀 없음).
export function expandSelectionToGroups(ids) {
  const set = new Set(ids);
  const entered = state.enteredGroupId;
  const gids = new Set();
  for (const el of active().elements) {
    if (set.has(el.id) && el.groupId != null && el.groupId !== entered) gids.add(el.groupId);
  }
  if (!gids.size) return [...set];
  for (const el of active().elements) {
    if (el.groupId != null && gids.has(el.groupId)) set.add(el.id);
  }
  return [...set];
}

// ── 그룹 진입/해제(A) ───────────────────────────────────────────────────────
// 진입: 그 그룹 안에서 자식을 개별 클릭/마퀴로 선택·편집(드래그/리사이즈/회전/속성/텍스트).
// 해제: ESC, 그룹 바깥 빈 영역/다른 요소 클릭(input.js 가 호출). 둘 다 뷰 컨텍스트(undo 제외).

// 그룹 진입. 존재하는 그룹만. 반환: 진입 성공 여부.
export function enterGroup(groupId) {
  if (groupId == null) return false;
  if (!active().groups.some((g) => g.id === groupId)) return false;
  state.enteredGroupId = groupId;
  return true;
}

// 그룹 진입 해제. 반환: 실제로 해제했는지(진입 중이었으면 true).
export function exitGroup() {
  if (state.enteredGroupId == null) return false;
  state.enteredGroupId = null;
  return true;
}

// 진입 중인 그룹 id(없으면 null).
export function enteredGroup() { return state.enteredGroupId; }

// 선택된 2개+ 요소를 하나의 새 그룹으로 묶는다(이름 '그룹 N'). 반환: 새 groupId 또는 null.
// 호출처(input.js)가 withHistory 로 감싸 undo 1스텝으로 커밋. 이미 다른 그룹 멤버여도
// 새 그룹으로 재배정(평면 모델이라 멤버 0개가 된 옛 그룹은 정리).
export function createGroupFromSelection(ids) {
  const ab = active();
  const members = ab.elements.filter((e) => ids.includes(e.id));
  if (members.length < 2) return null;
  const gid = genId('grp');
  const n = ab.groups.length + 1;
  ab.groups.push({ id: gid, name: '그룹 ' + n, collapsed: false });
  for (const el of members) el.groupId = gid;
  cleanupEmptyGroups();
  state.ui.dirty = true;
  return gid;
}

// 주어진 요소 id 들이 속한 '서로 다른 그룹 id' 집합(활성 대지). 추출/판정 공용 헬퍼.
// (id 가 요소 id 든 — groupMembers 로 확장 전이든 — 일관되게 groupId 만 모은다.)
export function selectionGroupIds(ids) {
  const set = new Set(ids);
  const gids = new Set();
  for (const el of active().elements) {
    if (set.has(el.id) && el.groupId != null) gids.add(el.groupId);
  }
  return [...gids];
}

// 주어진 요소 id 들이 속한 모든 그룹을 해제(멤버 groupId 제거 + 그룹 항목 삭제).
// 견고화(버그 A): 들어온 ids 가 그룹 일부만 담고 있어도, 그 멤버가 속한 그룹 '전체'를
//   해제한다(부분 선택으로도 그룹 단위 해제 보장 — expandSelectionToGroups 와 동치).
// 반환: 해제된 그룹 수. 호출처가 withHistory 로 감싼다.
export function ungroupSelection(ids) {
  const ab = active();
  const gids = new Set(selectionGroupIds(ids));
  if (!gids.size) return 0;
  for (const el of ab.elements) {
    if (el.groupId != null && gids.has(el.groupId)) el.groupId = null;
  }
  ab.groups = ab.groups.filter((g) => !gids.has(g.id));
  // 진입한 그룹이 해제 대상이면 진입도 종료(유령 진입 방지).
  if (state.enteredGroupId != null && gids.has(state.enteredGroupId)) state.enteredGroupId = null;
  state.ui.dirty = true;
  return gids.size;
}

// ── 기존 그룹에 넣기/빼기/합치기(B) ─────────────────────────────────────────
// 같은 대지 요소끼리만 동작(active() 기준이라 자연히 보장).

// 선택(ids)에 그룹이 정확히 1개면 그 그룹에 나머지 비그룹/타그룹 요소를 편입,
// 그룹이 2개+ 면 모두 합쳐 1개로, 그룹이 0개면 새 그룹 생성(컨텍스트 인지 Ctrl+G).
// 반환: { action:'create'|'merge', groupId } 또는 null(요소 2개 미만 등 무의미).
export function mergeOrCreateGroup(ids) {
  const ab = active();
  const members = ab.elements.filter((e) => ids.includes(e.id));
  if (members.length < 2) return null;
  const gids = selectionGroupIds(ids);
  if (gids.length === 0) {
    const gid = createGroupFromSelection(ids);
    return gid ? { action: 'create', groupId: gid } : null;
  }
  // 기존 그룹 1개 이상 → 첫 그룹(레이어 상 가장 위=최대 z 멤버를 가진 그룹)으로 흡수.
  const target = pickPrimaryGroupId(gids);
  for (const el of members) el.groupId = target;
  cleanupTrivialGroups();
  state.ui.dirty = true;
  return { action: 'merge', groupId: target };
}

// 합치기 대상 그룹 선택: 멤버 최대 z 가 가장 큰(레이어 상 가장 앞) 그룹을 기준으로.
function pickPrimaryGroupId(gids) {
  const set = new Set(gids);
  let best = gids[0];
  let bestZ = -Infinity;
  for (const el of active().elements) {
    if (el.groupId != null && set.has(el.groupId) && el.z > bestZ) {
      bestZ = el.z; best = el.groupId;
    }
  }
  return best;
}

// 주어진 요소 id 들을 지정 그룹에 편입(groupId 설정). 존재하는 그룹만 대상.
// 반환: 편입된 요소 수. 호출처가 withHistory 로 감싼다.
export function addToGroup(ids, groupId) {
  const ab = active();
  if (!ab.groups.some((g) => g.id === groupId)) return 0;
  let n = 0;
  for (const el of ab.elements) {
    if (ids.includes(el.id) && el.groupId !== groupId) { el.groupId = groupId; n += 1; }
  }
  if (n > 0) { cleanupTrivialGroups(); state.ui.dirty = true; }
  return n;
}

// 주어진 요소 id 들을 소속 그룹에서 이탈(groupId=null). 반환: 이탈한 요소 수.
// 이탈로 멤버가 1개 이하가 된 그룹은 자동 정리(cleanupTrivialGroups). withHistory 로 감싼다.
export function removeFromGroup(ids) {
  const ab = active();
  let n = 0;
  for (const el of ab.elements) {
    if (ids.includes(el.id) && el.groupId != null) { el.groupId = null; n += 1; }
  }
  if (n > 0) { cleanupTrivialGroups(); state.ui.dirty = true; }
  return n;
}

// 멤버가 0개가 된 그룹 항목 제거(그룹 멤버 삭제/재배정 후 호출).
export function cleanupEmptyGroups() {
  const ab = active();
  const used = new Set(ab.elements.map((e) => e.groupId).filter((x) => x != null));
  ab.groups = ab.groups.filter((g) => used.has(g.id));
  if (state.enteredGroupId != null && !used.has(state.enteredGroupId)) state.enteredGroupId = null;
}

// 멤버가 1개 이하로 줄어든 '의미 없는' 그룹 정리(B.4): 단독 멤버는 groupId 해제 후
// 그룹 항목 삭제, 멤버 0개 그룹도 삭제. 편입/이탈/합치기 후 호출.
export function cleanupTrivialGroups() {
  const ab = active();
  const count = new Map();
  for (const el of ab.elements) {
    if (el.groupId != null) count.set(el.groupId, (count.get(el.groupId) || 0) + 1);
  }
  const trivial = new Set();
  for (const g of ab.groups) {
    if ((count.get(g.id) || 0) <= 1) trivial.add(g.id);
  }
  if (!trivial.size) return;
  for (const el of ab.elements) {
    if (el.groupId != null && trivial.has(el.groupId)) el.groupId = null;
  }
  ab.groups = ab.groups.filter((g) => !trivial.has(g.id));
  if (state.enteredGroupId != null && trivial.has(state.enteredGroupId)) state.enteredGroupId = null;
}
