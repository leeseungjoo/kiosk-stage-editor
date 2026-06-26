// =============================================================================
// preload.js — 보안 브릿지(contextBridge)
// 렌더러에는 아래 화이트리스트 표면(window.api.*)만 노출한다.
// 모든 호출은 ipcRenderer.invoke 래핑이며 main.js의 핸들러로 전달된다.
// 핸들러는 { ok, data, error } 를 돌려주므로 여기서 풀어서 던진다(io.js가 catch).
// =============================================================================
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// invoke 래퍼: { ok:false } 면 throw 하여 호출측 try/catch 로 흐르게.
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (res && res.ok === false) {
    throw new Error(res.error || '알 수 없는 오류');
  }
  return res ? res.data : null;
}

contextBridge.exposeInMainWorld('api', {
  // ── 앱 버전(창 타이틀/툴바 라벨 'v<version>') ──
  getVersion: () => call('getVersion'),

  // ── 자동 업데이트(electron-updater) ──
  // 메인의 'update-status' 이벤트 구독. cb(payload) 로 상태 전달({status, version, percent, message}).
  // 반환값은 구독 해제 함수(필요 시 호출). 한 번만 구독하면 충분(앱 생애 동안 유지).
  onUpdateStatus: (cb) => {
    const listener = (_evt, payload) => { try { cb(payload); } catch (_) { /* 무시 */ } };
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  // 다운로드된 업데이트를 지금 설치(앱 종료 → 설치 → 재실행).
  quitAndInstall: () => call('quitAndInstall'),
  // 수동 업데이트 확인(선택).
  checkForUpdate: () => call('checkForUpdate'),

  // ── 프로젝트 폴더 ──
  // 폴더 선택은 OS 다이얼로그만(임의 절대경로 채택 채널은 제거 — 보안).
  pickProjectDir: () => call('pickProjectDir'),

  // ── 앱 환경설정(최근 폴더/뷰 상태) — 문서 데이터는 저장하지 않음 ──
  readSettings: () => call('readSettings'),
  writeSettings: (partial) => call('writeSettings', partial),
  bootstrapLastProject: () => call('bootstrapLastProject'),

  // ── 프로젝트 문서(JSON) ──
  readProject: () => call('readProject'),
  writeProject: (json) => call('writeProject', json),

  // ── 에셋 ──
  writeAsset: (name, arrayBuffer) => call('writeAsset', name, arrayBuffer),
  listAssets: () => call('listAssets'),
  readAssetBase64: (relPath) => call('readAssetBase64', relPath),

  // ── 자동저장(파일 기반) ──
  autosave: (json) => call('autosave', json),
  readAutosave: () => call('readAutosave'),

  // ── 추출 ──
  exportFolder: (htmlString, fontsToBundle) => call('exportFolder', htmlString, fontsToBundle),
  // 멀티 대지: 현재 대지를 <대지이름>.html 로 분리추출(이름 sanitize·중복 넘버링은 main).
  exportArtboardFolder: (name, htmlString, fontsToBundle) => call('exportArtboardFolder', name, htmlString, fontsToBundle),
  // 멀티 대지: 모든 대지를 각각 <대지이름>.html 로. assets/fonts 는 1번만 공유 복사.
  exportAllArtboards: (pages, fontsToBundle) => call('exportAllArtboards', pages, fontsToBundle),
  exportSingleFile: (htmlString, defaultFileName) => call('exportSingleFile', htmlString, defaultFileName),
  // 대지 PNG 내보내기: 현재 대지의 단일파일 HTML 을 실해상도(w×h) 오프스크린 캡처 → PNG 저장.
  exportArtboardPng: (htmlString, w, h, suggestedName) => call('exportArtboardPng', htmlString, w, h, suggestedName),
  readFontBase64: (fontFile) => call('readFontBase64', fontFile),

  // ── 폰트 업로드/목록(피드백 G) ──
  addFont: (name, arrayBuffer) => call('addFont', name, arrayBuffer),
  listFonts: () => call('listFonts'),

  // ── 폴더 바로가기 생성(피드백 F) ──
  createShortcut: () => call('createShortcut')
});
