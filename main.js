// =============================================================================
// main.js — Electron 메인 프로세스 (셸)
// 책임: BrowserWindow 생성(보안 기본값), kioskasset:// 프로토콜, IPC 핸들러(fs).
// 렌더러는 fs를 절대 직접 만지지 않는다. 모든 파일 작업은 여기서 path 검증 후 수행.
// =============================================================================
'use strict';

const { app, BrowserWindow, dialog, ipcMain, protocol, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

// ── 전역 상태(메인 프로세스가 보관) ─────────────────────────────────────────
let mainWindow = null;
let projectDir = null; // 현재 프로젝트 폴더 절대경로 (단일 진실원천)

// 창 타이틀 = 제품명 + 앱 버전(package.json version). app.getVersion() 은 packaged 빌드에서
// electron-builder productName 과 무관히 package.json 의 version 을 반환한다.
// index.html 의 <title> 이 로드 후 이 값을 덮어쓰지 않도록 page-title-updated 에서 재고정한다.
const APP_TITLE = `키오스크 스테이지 에디터 v${app.getVersion()}`;

const ASSETS_DIRNAME = 'assets';
const FONTS_DIRNAME = 'assets/fonts';
const PROJECT_FILE = 'project.json';
const AUTOSAVE_FILE = '.autosave.json';
const SHORTCUT_BAT = '키오스크에디터 열기.bat';

// 사용자 업로드 가능한 폰트 확장자(보안: 폰트 바이너리만).
const FONT_EXT_RE = /\.(woff2|woff|ttf|otf)$/i;

// 폰트 파일 위치 해석(공유): 앱 번들(assets/fonts) 우선, 없으면 프로젝트 폴더(assets/fonts).
// readFontBase64(단일파일 추출)와 exportFolder(분리추출 복사)가 동일 규칙을 쓰도록 한 곳에 모은다.
// 번들 폰트는 매번 복사/인라인되는데 업로드 폰트는 '이미 거기 있다'에 의존하던 비대칭을 제거.
// 반환: 존재하는 절대경로 또는 null(어느 쪽에도 없음).
function resolveFontSource(safeName) {
  const bundled = path.join(__dirname, 'assets', 'fonts', safeName);
  if (fs.existsSync(bundled)) return bundled;
  // 프로젝트 폴더 폰트(경로 검증 포함). 프로젝트 미열림이면 resolveInProject 가 예외 → null.
  try {
    const proj = resolveInProject(`${FONTS_DIRNAME}/${safeName}`);
    if (fs.existsSync(proj)) return proj;
  } catch (_) { /* 프로젝트 미열림 등 — 번들에도 없으면 null */ }
  return null;
}

// 렌더러가 보낼 수 있는 페이로드 최대 크기(무한 디스크 쓰기 방지). 64MB.
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;

// ── 앱 환경설정(userData/settings.json) — 최근 폴더/뷰 상태만 저장 ───────────
function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readSettings() {
  try {
    const p = settingsPath();
    if (!fs.existsSync(p)) return {};
    const obj = JSON.parse(fs.readFileSync(p, 'utf-8'));
    return obj && typeof obj === 'object' ? obj : {};
  } catch (_) {
    return {};
  }
}

async function writeSettings(partial) {
  const cur = readSettings();
  const next = Object.assign({}, cur, partial && typeof partial === 'object' ? partial : {});
  await fsp.writeFile(settingsPath(), JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

// 시작 인자(argv)의 마지막 인자가 '존재하는 디렉터리'면 초기 프로젝트 폴더 후보로 반환.
// 바로가기(.bat/.lnk)가 폴더 경로를 넘겨 더블클릭 시 해당 폴더로 바로 열리게 한다.
// 경로 검증: 실제 존재 + 디렉터리인 경우에만 채택(임의 파일/플래그 무시).
function argvProjectDirCandidate() {
  try {
    const args = process.argv.slice(app.isPackaged ? 1 : 2); // dev: electron . <dir>
    for (let i = args.length - 1; i >= 0; i -= 1) {
      const a = args[i];
      if (!a || a.startsWith('-') || a === '.') continue;
      const abs = path.resolve(a);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return abs;
    }
  } catch (_) { /* 무시 — 빈 무대로 시작 */ }
  return null;
}

// 프로젝트 폴더로 채택(검증 후 projectDir 설정). 내부 전용(렌더러 임의경로 노출 금지).
async function adoptProjectDir(absDir) {
  const abs = path.resolve(String(absDir));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error('폴더가 존재하지 않습니다: ' + abs);
  }
  projectDir = abs;
  await ensureAssetsDir();
  await writeSettings({ lastProjectDir: abs });
  return { dir: projectDir, assets: await listAssetFiles() };
}

// =============================================================================
// 경로 보안 유틸 — 모든 fs 작업 전에 프로젝트 폴더 하위인지 검증(경로 탈출 차단)
// =============================================================================

// 프로젝트 폴더 기준 안전 경로 해석. 폴더 밖이면 예외.
function resolveInProject(relPath) {
  if (!projectDir) throw new Error('프로젝트 폴더가 열려 있지 않습니다.');
  const base = path.resolve(projectDir);
  const target = path.resolve(base, relPath);
  const rel = path.relative(base, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('허용되지 않은 경로 접근입니다: ' + relPath);
  }
  return target;
}

// 파일명 sanitize — 디렉터리 구분자/상위참조 제거.
function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file'));
  const cleaned = base.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '_');
  return cleaned || 'file';
}

// assets 폴더 보장 후 절대경로 반환.
async function ensureAssetsDir() {
  const dir = resolveInProject(ASSETS_DIRNAME);
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

// 들어온 바이트와 동일 내용의 에셋 파일명을 콘텐츠 인지로 해석.
// 반환:
//   { reuse: '<name>' }        — 같은 이름 파일이 이미 있고 내용 동일 → 그 이름 재사용(쓰기 X).
//   { write: '<name|name_N>' } — 새로 써야 함(없거나, 같은 이름이지만 내용이 다름 → 넘버링).
// 같은 이미지를 여러 번 넣어도 _N 이 늘지 않고(재사용), 다른 이미지는 _N 으로 보호한다.
async function resolveAssetName(name, buffer) {
  const assetsDir = await ensureAssetsDir();
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  let candidate = name;
  let i = 1;
  while (fs.existsSync(path.join(assetsDir, candidate))) {
    // 같은 이름이 이미 존재 → 내용 비교. 동일하면 기존 파일 재사용(신규 생성/번호 X).
    try {
      const existing = await fsp.readFile(path.join(assetsDir, candidate));
      if (existing.length === buffer.length && Buffer.compare(existing, buffer) === 0) {
        return { reuse: candidate };
      }
    } catch (_) { /* 읽기 실패 시 보수적으로 넘버링으로 진행 */ }
    // 이름은 같지만 내용이 다름 → 다음 후보(_N)로 넘버링(서로 다른 이미지 보호).
    candidate = `${stem}_${i}${ext}`;
    i += 1;
  }
  return { write: candidate };
}

// assets 폴더의 이미지 목록 반환.
async function listAssetFiles() {
  try {
    const assetsDir = resolveInProject(ASSETS_DIRNAME);
    if (!fs.existsSync(assetsDir)) return [];
    const names = await fsp.readdir(assetsDir);
    // SVG 제외: 사용자 임포트 신뢰불가 파일이며 <script> 임베드 가능(보안).
    return names
      .filter((n) => /\.(png|jpe?g|gif|webp)$/i.test(n))
      .map((n) => ({ name: n, relPath: `${ASSETS_DIRNAME}/${n}` }));
  } catch (_) {
    return [];
  }
}

// =============================================================================
// kioskasset:// 커스텀 프로토콜 — assets 파일을 안전하게 서빙(경로 검증 포함)
// =============================================================================
function registerAssetProtocol() {
  protocol.handle('kioskasset', async (request) => {
    try {
      // kioskasset://assets/x.png  → host + pathname 합쳐 상대경로 복원
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.host + url.pathname).replace(/^\/+/, '');
      const abs = resolveInProject(rel); // 폴더 밖이면 예외
      // SVG 는 스크립트 임베드 가능 → 프로토콜로 서빙 거부(이미지 임포트는 래스터만).
      if (path.extname(abs).toLowerCase() === '.svg') {
        return new Response('SVG not allowed', { status: 415 });
      }
      const data = await fsp.readFile(abs);
      return new Response(data, { headers: { 'Content-Type': mimeOf(abs) } });
    } catch (err) {
      return new Response('Not found: ' + err.message, { status: 404 });
    }
  });
}

function mimeOf(p) {
  const e = path.extname(p).toLowerCase();
  const map = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2', '.json': 'application/json', '.html': 'text/html'
  };
  return map[e] || 'application/octet-stream';
}

// 프로토콜 권한 등록(앱 ready 전에 호출해야 함)
// bypassCSP 제거: 정적 에셋 서빙에는 불필요하며, CSP 우회는 사용자 임포트 SVG의
// 잠재적 스크립트 실행을 무력화하지 못하게 만든다(보안 강화).
protocol.registerSchemesAsPrivileged([
  { scheme: 'kioskasset', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

// =============================================================================
// BrowserWindow — 보안 기본값 강제(절대 완화 금지)
// =============================================================================
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#f4f5f7',
    title: APP_TITLE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,   // 강제
      nodeIntegration: false,   // 강제
      sandbox: true,            // 강제
      webSecurity: true
    }
  });

  // 에디터 단축키(Ctrl+S/D/Z 등)는 렌더러가 처리하므로 메뉴 가속기와 충돌 방지: 메뉴 최소화.
  Menu.setApplicationMenu(buildMenu());

  // 내비게이션/새창 하드닝(심층 방어): 외부 URL 이동·window.open 차단.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const blockExternalNav = (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); };
  mainWindow.webContents.on('will-navigate', blockExternalNav);
  mainWindow.webContents.on('will-redirect', blockExternalNav);

  // 버전 타이틀 고정: index.html 의 <title> 이 로드되며 page-title-updated 를 발생시켜
  //   창 제목을 덮어쓰므로, ① 기본 이벤트(e.preventDefault)로 자동 갱신을 막고
  //   ② 우리 APP_TITLE 로 재설정한다. did-finish-load 후에도 한 번 더 강제(이중 안전).
  mainWindow.webContents.on('page-title-updated', (e) => {
    e.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(APP_TITLE);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(APP_TITLE);
    // 렌더러가 update-status 구독을 마칠 시간을 준 뒤(레이스 방지) 자동 업데이트 확인 시작.
    setTimeout(startAutoUpdate, 4000);
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// 단축키 충돌을 피한 최소 메뉴(에디터 단축키는 렌더러 전용).
function buildMenu() {
  // 키오스크 대상 빌드에서는 DevTools 노출을 막는다(패키징 빌드에서 렌더러 콘솔로
  // 임의 코드 실행되는 것을 차단). 개발 빌드에서만 F12 토글 제공.
  const submenu = [];
  if (!app.isPackaged) {
    submenu.push({ label: '개발자 도구', accelerator: 'F12', click: () => mainWindow && mainWindow.webContents.toggleDevTools() });
    submenu.push({ type: 'separator' });
  }
  submenu.push({ role: 'quit', label: '종료' });
  return Menu.buildFromTemplate([{ label: '파일', submenu }]);
}

// =============================================================================
// 자동 업데이트(electron-updater + GitHub Releases) — 공개 저장소 피드.
//  · packaged(설치본) 빌드에서만 동작. dev(electron .)에선 app-update.yml 이 없어 비활성.
//  · 실행 후 1회 확인 → 새 버전 있으면 백그라운드 자동 다운로드 → 렌더러에 상태 전송.
//  · 사용자가 렌더러의 [설치하고 재시작](quitAndInstall)을 누를 때 적용.
//    누르지 않아도 autoInstallOnAppQuit 로 다음 종료 시 자동 적용된다.
//  · 공개 GitHub 저장소를 피드로 쓰므로 앱에 토큰을 내장하지 않는다(설치 PC 토큰 유출 방지).
//  · 네트워크 오류/오프라인은 조용히 무시(에디터 사용에 지장 없게).
// =============================================================================
let _autoUpdateStarted = false;

// 업데이트 상태를 렌더러로 전송(update.js 가 받아 토스트/업데이트 바로 표시).
function sendUpdateStatus(status, extra) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', Object.assign({ status }, extra || {}));
  }
}

// 자동 업데이트 시작(1회). did-finish-load 후 지연 호출되어 렌더러 구독 레이스를 피한다.
function startAutoUpdate() {
  if (_autoUpdateStarted) return; // 창 reload 등 중복 시작 방지
  if (!app.isPackaged) return;    // dev 빌드 비활성(테스트는 설치본으로)
  _autoUpdateStarted = true;

  autoUpdater.autoDownload = true;         // 새 버전 발견 시 자동 다운로드
  autoUpdater.autoInstallOnAppQuit = true; // 설치 안 누르고 종료해도 다음 실행 때 적용

  autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
  autoUpdater.on('update-available', (info) => sendUpdateStatus('available', { version: info && info.version }));
  autoUpdater.on('update-not-available', () => sendUpdateStatus('none'));
  autoUpdater.on('download-progress', (p) => sendUpdateStatus('progress', { percent: Math.round((p && p.percent) || 0) }));
  autoUpdater.on('update-downloaded', (info) => sendUpdateStatus('downloaded', { version: info && info.version }));
  autoUpdater.on('error', (err) => sendUpdateStatus('error', { message: err && err.message ? err.message : String(err) }));

  autoUpdater.checkForUpdates().catch((err) => sendUpdateStatus('error', { message: String((err && err.message) || err) }));
}

// =============================================================================
// 앱 생명주기
// =============================================================================
app.whenReady().then(() => {
  registerAssetProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// =============================================================================
// IPC 핸들러 — 모두 try/catch. 실패 시 { ok:false, error } 형태로 반환.
// 렌더러(io.js)는 이를 받아 한국어 토스트로 안내(앱이 죽지 않게).
// =============================================================================

// 직렬화 가능한 plain object 인지 + 크기 한계 검증(무한 디스크 쓰기 방지).
function serializeBounded(json) {
  if (json == null || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('유효하지 않은 문서 데이터입니다.');
  }
  const txt = JSON.stringify(json, null, 2);
  if (Buffer.byteLength(txt, 'utf-8') > MAX_PAYLOAD_BYTES) {
    throw new Error('문서 데이터가 허용 크기를 초과했습니다.');
  }
  return txt;
}

// HTML 문자열 검증(타입 + 최대 바이트 길이).
function assertHtmlString(htmlString) {
  if (typeof htmlString !== 'string') throw new Error('HTML 데이터가 유효하지 않습니다.');
  if (Buffer.byteLength(htmlString, 'utf-8') > MAX_PAYLOAD_BYTES) {
    throw new Error('HTML 데이터가 허용 크기를 초과했습니다.');
  }
  return htmlString;
}

// 핸들러를 안전 래핑(에러를 객체로 변환).
function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

// ── 프로젝트 폴더 ───────────────────────────────────────────────────────────
// 폴더 선택은 오직 OS 다이얼로그를 통해서만 이뤄진다(사용자 동의). 렌더러가 임의
// 절대경로를 신뢰 앵커로 지정하는 경로(구 openProjectDir)는 제거 — 경로 탈출 방어의
// 기준점(projectDir) 자체가 공격자 통제 하에 들어가는 것을 막는다.
handle('pickProjectDir', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '프로젝트 폴더 열기 / 새로 만들기',
    properties: ['openDirectory', 'createDirectory']
  });
  if (res.canceled || !res.filePaths.length) return null;
  return adoptProjectDir(res.filePaths[0]);
});

// 앱 버전(렌더러 툴바/헤더의 'v<version>' 라벨용). 창 타이틀과 동일 소스(package.json).
handle('getVersion', async () => app.getVersion());

// ── 자동 업데이트 제어(렌더러 업데이트 바에서 호출) ──────────────────────────
// 다운로드 완료된 업데이트를 지금 설치(앱 종료 → NSIS 설치 → 재실행).
// 핸들러 응답이 렌더러로 돌아갈 틈을 준 뒤(setImmediate) 종료/설치를 실행한다.
handle('quitAndInstall', async () => {
  setImmediate(() => { try { autoUpdater.quitAndInstall(); } catch (_) { /* 무시 */ } });
  return true;
});

// 수동 업데이트 확인(선택 — '업데이트 확인' 버튼/메뉴 연결용). packaged 에서만 의미.
// 실패(네트워크 등)는 throw → handle 래퍼가 { ok:false, error } 로 반환(렌더러가 안내).
handle('checkForUpdate', async () => {
  if (!app.isPackaged) return { skipped: true };
  startAutoUpdate();                 // 아직 시작 전이면 리스너 배선 + 첫 확인
  await autoUpdater.checkForUpdates(); // 이미 시작됐어도 재확인
  return { started: true };
});

// 앱 환경설정 read/write(최근 폴더·뷰 상태). 문서 데이터는 절대 여기 저장하지 않음.
handle('readSettings', async () => readSettings());
handle('writeSettings', async (partial) => writeSettings(partial));

// 시작 시 자동 복구 부트스트랩: settings.lastProjectDir 가 유효하면 채택해 알려준다.
// 렌더러는 경로를 제공하지 않으며, 이미 다이얼로그로 한 번 동의한 폴더만 대상.
handle('bootstrapLastProject', async () => {
  // 시작 인자로 넘어온 폴더(바로가기 더블클릭)가 있으면 그 폴더를 우선 채택.
  const argvDir = argvProjectDirCandidate();
  if (argvDir) {
    try { return await adoptProjectDir(argvDir); } catch (_) { /* fall through */ }
  }
  const { lastProjectDir } = readSettings();
  if (!lastProjectDir) return null;
  try {
    return await adoptProjectDir(lastProjectDir);
  } catch (_) {
    return null; // 폴더가 사라졌으면 조용히 무시(빈 무대로 시작)
  }
});

// ── 프로젝트 문서(JSON) ─────────────────────────────────────────────────────
handle('readProject', async () => {
  const p = resolveInProject(PROJECT_FILE);
  if (!fs.existsSync(p)) return null;
  const txt = await fsp.readFile(p, 'utf-8');
  return JSON.parse(txt);
});

handle('writeProject', async (json) => {
  const txt = serializeBounded(json);
  const p = resolveInProject(PROJECT_FILE);
  await fsp.writeFile(p, txt, 'utf-8');
  return true;
});

// ── 에셋 ────────────────────────────────────────────────────────────────────
handle('writeAsset', async (name, arrayBuffer) => {
  const safe = sanitizeFileName(name);
  const buffer = Buffer.from(arrayBuffer);
  // 콘텐츠 인지: 동일 이름·동일 내용이면 기존 파일 재사용(중복 _N 방지), 내용 다르면 _N 넘버링.
  const resolved = await resolveAssetName(safe, buffer);
  if (resolved.reuse) {
    return { name: resolved.reuse, relPath: `${ASSETS_DIRNAME}/${resolved.reuse}`, reused: true };
  }
  const finalName = resolved.write;
  const abs = resolveInProject(`${ASSETS_DIRNAME}/${finalName}`);
  await fsp.writeFile(abs, buffer);
  return { name: finalName, relPath: `${ASSETS_DIRNAME}/${finalName}` };
});

handle('listAssets', async () => listAssetFiles());

// 단일파일 추출 시 main이 파일을 읽어 base64로 인라인하기 위한 헬퍼.
handle('readAssetBase64', async (relPath) => {
  const abs = resolveInProject(relPath);
  const buf = await fsp.readFile(abs);
  return { base64: buf.toString('base64'), mime: mimeOf(abs) };
});

// ── 자동저장(파일 기반 — localStorage 아님) ────────────────────────────────
handle('autosave', async (json) => {
  serializeBounded(json); // 타입/크기 검증(아래는 들여쓰기 없이 저장)
  const p = resolveInProject(AUTOSAVE_FILE);
  await fsp.writeFile(p, JSON.stringify(json), 'utf-8');
  return true;
});

handle('readAutosave', async () => {
  const p = resolveInProject(AUTOSAVE_FILE);
  if (!fs.existsSync(p)) return null;
  const projP = resolveInProject(PROJECT_FILE);
  const autoStat = fs.statSync(p);
  const projStat = fs.existsSync(projP) ? fs.statSync(projP) : null;
  const newer = !projStat || autoStat.mtimeMs > projStat.mtimeMs;
  const txt = await fsp.readFile(p, 'utf-8');
  return { json: JSON.parse(txt), newerThanProject: newer };
});

// ── 추출 ─────────────────────────────────────────────────────────────────────
// 사용된 폰트를 assets/fonts/ 로 복사(분리추출 공유 헬퍼).
// 번들 폰트와 업로드 폰트(프로젝트 assets/fonts) 양쪽을 동일하게 탐색(resolveFontSource).
// 추출 위치가 같으면 src===dest 가 될 수 있으니 그 경우엔 복사를 건너뛴다(자기복사 방지).
async function copyFontsToProject(fontsToBundle) {
  const destFontsDir = resolveInProject(`${ASSETS_DIRNAME}/fonts`);
  await fsp.mkdir(destFontsDir, { recursive: true });
  for (const file of fontsToBundle || []) {
    const safe = sanitizeFileName(file);
    const src = resolveFontSource(safe);
    if (!src) continue; // 번들·프로젝트 어디에도 없음 → 폴백 스택에 맡김
    const dest = path.join(destFontsDir, safe);
    if (path.resolve(src) !== path.resolve(dest)) {
      await fsp.copyFile(src, dest);
    }
  }
}

// 전체 추출 .html 파일명 생성 — 배치-스코프 dedup(덮어쓰기 기본).
// 디스크의 과거 산출물과는 비교하지 않는다(같은 이름은 그냥 덮어쓴다 → _N 누적 방지).
// 번호는 *이번 추출 배치 안에서* 서로 다른 대지가 우연히 같은 sanitize 파일명을 가질 때만
// 구분용으로 붙인다. usedNames: 이번 배치에서 이미 사용한 파일명 Set(호출자가 관리·갱신).
function batchHtmlName(baseName, usedNames) {
  const safe = sanitizeFileName(baseName);
  const stem = safe.replace(/\.html?$/i, '') || 'artboard';
  let candidate = `${stem}.html`;
  let i = 1;
  while (usedNames.has(candidate)) {
    candidate = `${stem}_${i}.html`;
    i += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

// 분리형(레거시): <dir>/index.html + assets/fonts/ 로 폰트 복사. (회귀 유지용 보존)
// 재추출은 덮어쓰기 기본 — 매번 묻지 않는다(사용자 요청). 경로는 resolveInProject 로
// 프로젝트 폴더 하위만 허용(폴더 밖 쓰기 차단 유지). 어떤 파일을 썼는지 savedFileName 반환.
handle('exportFolder', async (htmlString, fontsToBundle) => {
  assertHtmlString(htmlString);
  const savedFileName = 'index.html';
  const indexPath = resolveInProject(savedFileName); // 폴더 밖이면 예외(보안 유지)
  await fsp.writeFile(indexPath, htmlString, 'utf-8');
  await copyFontsToProject(fontsToBundle);
  return { savedPath: indexPath, savedFileName };
});

// 멀티 대지: 현재(활성) 대지 1장을 <대지이름>.html 로 분리추출 + 폰트 공유 복사.
// 파일명은 대지 이름 sanitize. 재추출은 덮어쓰기 기본 — 매번 묻지 않는다(사용자 요청).
// 경로는 resolveInProject 로 프로젝트 폴더 하위만 허용(폴더 밖 쓰기 차단 유지).
handle('exportArtboardFolder', async (name, htmlString, fontsToBundle) => {
  assertHtmlString(htmlString);
  const fileName = sanitizeFileName(String(name || 'artboard').replace(/\.html?$/i, '')) + '.html';
  const htmlPath = resolveInProject(fileName); // 폴더 밖이면 예외(보안 유지)
  await fsp.writeFile(htmlPath, htmlString, 'utf-8');
  await copyFontsToProject(fontsToBundle);
  return { savedPath: htmlPath, fileName, savedFileName: fileName };
});

// 멀티 대지: 모든 대지를 각각 <대지이름>.html 로 프로젝트 폴더에 기록.
// 재추출은 덮어쓰기 기본 — 같은 이름의 기존 산출물은 그냥 덮어쓴다(디스크 과거본과 비교 X).
// 번호는 이번 배치 안에서 서로 다른 대지가 같은 sanitize 이름을 가질 때만 구분용으로 붙인다.
// assets/fonts 는 1번만 공유 복사. pages: [{ name, html }]. 단일파일 모드는 fontsToBundle 빈 배열.
handle('exportAllArtboards', async (pages, fontsToBundle) => {
  if (!Array.isArray(pages) || !pages.length) throw new Error('추출할 대지가 없습니다.');
  const written = [];
  const usedNames = new Set(); // 배치-스코프 dedup(이번 추출에서 쓴 이름만 추적).
  for (const p of pages) {
    assertHtmlString(p && p.html);
    const fileName = batchHtmlName(p.name || 'artboard', usedNames);
    await fsp.writeFile(resolveInProject(fileName), p.html, 'utf-8');
    written.push(fileName);
  }
  // 분리형일 때만 폰트 복사(단일파일 모드는 base64 인라인이라 fontsToBundle 빈 배열).
  if (Array.isArray(fontsToBundle) && fontsToBundle.length) await copyFontsToProject(fontsToBundle);
  return { count: written.length, files: written };
});

// 단일파일: showSaveDialog 로 임의 위치에 단일 html 저장.
// defaultFileName(선택): 대지 이름 기반 제안 파일명(.html). 미지정 시 kiosk.html.
handle('exportSingleFile', async (htmlString, defaultFileName) => {
  assertHtmlString(htmlString);
  const suggested = defaultFileName ? sanitizeFileName(defaultFileName) : 'kiosk.html';
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '단일 HTML 파일로 추출',
    defaultPath: projectDir ? path.join(projectDir, suggested) : suggested,
    filters: [{ name: 'HTML', extensions: ['html'] }]
  });
  if (res.canceled || !res.filePath) return null;
  await fsp.writeFile(res.filePath, htmlString, 'utf-8');
  return { savedPath: res.filePath };
});

// =============================================================================
// 대지 PNG 내보내기(핵심) — 현재 대지의 단일파일 추출 HTML 을 오프스크린 BrowserWindow
//   에 실해상도(stageW×stageH)로 로드해 캡처 → PNG 저장(에디터 줌 무관, 가이드/숨김 제외).
// 입력 html 은 렌더러가 buildDocumentHtml(인라인 이미지·폰트)로 만든 단일파일 문서.
//   뷰포트==스테이지(useContentSize:width=w,height=h)면 zoom-to-fit scale 이 1 이 되어
//   스테이지가 좌상단(0,0)부터 w×h 로 뷰포트를 꽉 채운다 → 캡처가 1:1 로 일치.
// 보안: 입력 html 은 assertHtmlString 으로 검증, 오프스크린 창도 contextIsolation/sandbox 강제.
//   저장은 showSaveDialog 사용자 선택 경로(내보내기 산출물이라 프로젝트 폴더 제약 없음).
// 실패/타임아웃 시에도 반드시 win.close() 로 창을 정리(앱이 죽지 않게).
// =============================================================================
const PNG_LOAD_TIMEOUT_MS = 20000; // did-finish-load 까지 최대 대기(폰트/이미지 로드 포함 별도).

handle('exportArtboardPng', async (htmlString, w, h, suggestedName) => {
  assertHtmlString(htmlString);
  const W = clampDim(w);
  const H = clampDim(h);

  // 1) 저장 경로를 먼저 받는다(취소면 창도 안 띄움). 기본명 <대지이름>.png.
  const suggested = suggestedName ? sanitizeFileName(String(suggestedName)) : 'artboard.png';
  const defName = /\.png$/i.test(suggested) ? suggested : suggested + '.png';
  const saveRes = await dialog.showSaveDialog(mainWindow, {
    title: '대지 PNG 내보내기',
    defaultPath: projectDir ? path.join(projectDir, defName) : defName,
    filters: [{ name: 'PNG', extensions: ['png'] }]
  });
  if (saveRes.canceled || !saveRes.filePath) return null;

  // 2) 오프스크린 창 생성(실해상도). useContentSize 로 콘텐츠 영역을 정확히 W×H 로.
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: W,
    height: H,
    webPreferences: {
      offscreen: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  // 캡처 창에는 네비게이션/새창을 모두 차단(심층 방어 — data: URL 외 이동 금지).
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  try {
    // 3) data: URL 로 단일파일 HTML 로드(임시파일 불필요 — 인라인 base64 라 외부 참조 없음).
    const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(htmlString);
    await loadUrlWithTimeout(win, dataUrl, PNG_LOAD_TIMEOUT_MS);

    // 4) 폰트·이미지 로드 완료 보장(추출과 동일 시각 보장 — base64 라 즉시 decode 되지만 안전 대기).
    await win.webContents.executeJavaScript(
      '(async()=>{await document.fonts.ready;'
      + 'await Promise.all([...document.images].map(i=>i.complete?1:i.decode().catch(()=>{})));'
      + 'return true})()'
    );

    // 5) 캡처 → PNG 저장. capturePage 는 콘텐츠 영역(=스테이지 W×H)을 그대로 캡처한다.
    //    devicePixelRatio 로 픽셀이 어긋날 수 있어, 결과가 W×H 보다 크면 rect 로 좌상단 W×H 만 캡처.
    let img = await win.webContents.capturePage();
    const sz = img.getSize();
    if (sz.width > W || sz.height > H) {
      img = await win.webContents.capturePage({ x: 0, y: 0, width: W, height: H });
    }
    await fsp.writeFile(saveRes.filePath, img.toPNG());
    return { savedPath: saveRes.filePath, width: W, height: H };
  } finally {
    // 성공/실패/타임아웃 모두 창 정리(누수·앱 멈춤 방지).
    try { if (!win.isDestroyed()) win.close(); } catch (_) { /* 무시 */ }
  }
});

// 캡처 치수 검증(양의 정수, 상한 클램프 — 비정상 입력으로 거대한 창 생성 방지).
const MAX_PNG_DIM = 16384;
function clampDim(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) throw new Error('PNG 해상도가 유효하지 않습니다.');
  return Math.min(MAX_PNG_DIM, n);
}

// did-finish-load 까지 대기하되 타임아웃을 둔다(로드 실패/무한대기 시 reject → 창 정리).
function loadUrlWithTimeout(win, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; clearTimeout(timer); fn(arg); } };
    const timer = setTimeout(() => finish(reject, new Error('PNG 렌더링 시간 초과')), timeoutMs);
    win.webContents.once('did-finish-load', () => finish(resolve));
    win.webContents.once('did-fail-load', (_e, code, desc) => finish(reject, new Error('로드 실패(' + code + '): ' + desc)));
    win.loadURL(url).catch((err) => finish(reject, err));
  });
}

// 번들된 폰트 woff2 를 base64로 읽기(단일파일 추출 @font-face 인라인용).
// 앱 번들(assets/fonts)에 없으면 프로젝트 폴더(assets/fonts)에서 사용자 업로드 폰트를 찾는다.
handle('readFontBase64', async (fontFile) => {
  const safe = sanitizeFileName(fontFile);
  const src = resolveFontSource(safe); // 번들 우선, 없으면 프로젝트 폴더(분리추출 복사와 동일 규칙)
  if (!src) throw new Error('폰트 파일 없음: ' + safe);
  const buf = await fsp.readFile(src);
  return { base64: buf.toString('base64') };
});

// =============================================================================
// 폰트 업로드 / 목록 (피드백 G) — 사용자 폰트를 프로젝트 assets/fonts/ 로 복사
// =============================================================================
// 프로젝트 폴더의 assets/fonts 절대경로 보장.
async function ensureFontsDir() {
  const dir = resolveInProject(FONTS_DIRNAME);
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

// 사용자 폰트 파일(.woff2/.ttf/.otf/.woff)을 프로젝트 assets/fonts/ 로 저장.
// arrayBuffer 를 받아 sanitize 된 이름으로 기록(덮어쓰기 허용 — 동일 폰트 재업로드 의미).
handle('addFont', async (name, arrayBuffer) => {
  const safe = sanitizeFileName(name);
  if (!FONT_EXT_RE.test(safe)) throw new Error('지원하지 않는 폰트 형식입니다(.woff2/.woff/.ttf/.otf).');
  await ensureFontsDir();
  const abs = resolveInProject(`${FONTS_DIRNAME}/${safe}`);
  await fsp.writeFile(abs, Buffer.from(arrayBuffer));
  return { file: safe, relPath: `${FONTS_DIRNAME}/${safe}` };
});

// 프로젝트 assets/fonts/ 의 사용자 업로드 폰트 목록(번들 폰트는 fonts.css 가 따로 처리).
handle('listFonts', async () => {
  try {
    const dir = resolveInProject(FONTS_DIRNAME);
    if (!fs.existsSync(dir)) return [];
    const names = await fsp.readdir(dir);
    return names
      .filter((n) => FONT_EXT_RE.test(n))
      .map((n) => ({ file: n, relPath: `${FONTS_DIRNAME}/${n}` }));
  } catch (_) {
    return [];
  }
});

// =============================================================================
// 폴더 바로가기 생성 (피드백 F) — 프로젝트 폴더에 .bat (+ 가능하면 .lnk) 작성
// =============================================================================
// 더블클릭하면 에디터를 현재 프로젝트 폴더로 바로 여는 런처를 만든다.
// ps1 실행정책 우회를 위해 electron.cmd 를 직접 호출한다.
handle('createShortcut', async () => {
  if (!projectDir) throw new Error('프로젝트 폴더가 열려 있지 않습니다.');
  const editorDir = __dirname; // 에디터(앱) 폴더
  const electronCmd = path.join(editorDir, 'node_modules', '.bin', 'electron.cmd');
  // .bat: 에디터 폴더로 cd 후 electron.cmd 로 현재 프로젝트 폴더를 인자로 실행.
  const batLines = [
    '@echo off',
    'chcp 65001 > nul',
    `cd /d "${editorDir}"`,
    `".\\node_modules\\.bin\\electron.cmd" . "${projectDir}"`,
    ''
  ];
  const batPath = resolveInProject(SHORTCUT_BAT);
  // BOM 없는 UTF-8 (한글 경로 콘솔 처리). chcp 65001 로 보강.
  await fsp.writeFile(batPath, batLines.join('\r\n'), 'utf-8');

  // 추가: PowerShell WScript.Shell 로 .lnk 도 시도(실패해도 .bat 로 충분).
  let lnkPath = null;
  try {
    lnkPath = await tryCreateLnk(editorDir, electronCmd, projectDir);
  } catch (_) { lnkPath = null; }

  return { batPath, lnkPath };
});

// PowerShell 로 .lnk 바로가기 생성 시도(베스트 에포트). 실패 시 예외→null 처리.
function tryCreateLnk(editorDir, electronCmd, projDir) {
  return new Promise((resolve, reject) => {
    const lnkPath = resolveInProject('키오스크에디터 열기.lnk');
    // electron.cmd 가 없으면(미설치) .lnk 생성 의미 없음 → 건너뜀.
    if (!fs.existsSync(electronCmd)) { reject(new Error('electron.cmd 없음')); return; }
    const ps = [
      '$ws = New-Object -ComObject WScript.Shell;',
      `$s = $ws.CreateShortcut('${lnkPath.replace(/'/g, "''")}');`,
      `$s.TargetPath = '${electronCmd.replace(/'/g, "''")}';`,
      `$s.Arguments = '. \"${projDir.replace(/"/g, '\\"').replace(/'/g, "''")}\"';`,
      `$s.WorkingDirectory = '${editorDir.replace(/'/g, "''")}';`,
      '$s.Save();'
    ].join(' ');
    const { execFile } = require('child_process');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], (err) => {
      if (err) { reject(err); return; }
      resolve(lnkPath);
    });
  });
}
