// =============================================================================
// update.js — 자동 업데이트 렌더러 UI(상태 바 + 토스트).
// main.js(autoUpdater) 가 보내는 'update-status' 이벤트를 받아 상단 업데이트 바와
// 토스트로 안내한다. 다운로드 완료 시 [설치하고 재시작] 버튼으로 quitAndInstall.
//   · checking/none/error : 비방해(바 숨김, 콘솔만). 평소 사용에 지장 없게.
//   · available           : '새 버전 다운로드 중' 안내(토스트 1회 + 바).
//   · progress            : 바에 진행률 표시.
//   · downloaded          : 초록 바 + [설치하고 재시작] 노출. 닫아도 다음 종료 때 자동 적용.
// preload(window.api) 가 없거나 dev 빌드면 조용히 무시(null-safe).
// =============================================================================

import { toast } from './io.js';

export function initAutoUpdateUI() {
  const api = window.api;
  if (!api || typeof api.onUpdateStatus !== 'function') return; // 미보안 컨텍스트/구 preload

  const bar = document.getElementById('update-bar');
  const msg = document.getElementById('update-bar-msg');
  const installBtn = document.getElementById('update-bar-install');
  const dismissBtn = document.getElementById('update-bar-dismiss');

  let toastedAvailable = false; // '다운로드 시작' 토스트 1회만

  const hideBar = () => { if (bar) bar.style.display = 'none'; };
  const showBar = (text, ready) => {
    if (!bar) return;
    bar.style.display = 'flex';
    bar.classList.toggle('ready', !!ready);
    if (msg) msg.textContent = text;
    if (installBtn) installBtn.style.display = ready ? 'inline-flex' : 'none';
  };

  if (installBtn) {
    installBtn.onclick = () => {
      installBtn.disabled = true;
      if (msg) msg.textContent = '설치 준비 중… 잠시 후 앱이 재시작됩니다.';
      Promise.resolve(api.quitAndInstall && api.quitAndInstall())
        .catch((err) => {
          installBtn.disabled = false;
          toast('업데이트 설치를 시작하지 못했습니다: ' + (err && err.message ? err.message : err), 'err');
        });
    };
  }
  // 닫기: 바만 숨긴다. 이미 다운로드됐다면 main 의 autoInstallOnAppQuit 로 다음 종료 때 적용된다.
  if (dismissBtn) dismissBtn.onclick = hideBar;

  const fmtVer = (v) => (v ? 'v' + v : '새 버전');

  api.onUpdateStatus((p) => {
    if (!p || !p.status) return;
    switch (p.status) {
      case 'available':
        if (!toastedAvailable) {
          toast(`${fmtVer(p.version)} 업데이트를 발견해 다운로드를 시작합니다.`, 'info');
          toastedAvailable = true;
        }
        showBar(`${fmtVer(p.version)} 다운로드 중…`, false);
        break;
      case 'progress':
        showBar(`업데이트 다운로드 중… ${p.percent || 0}%`, false);
        break;
      case 'downloaded':
        showBar(`${fmtVer(p.version)} 다운로드 완료 — 지금 설치할 수 있습니다.`, true);
        toast('업데이트 다운로드 완료 — 상단의 [설치하고 재시작]을 누르세요.', 'ok');
        break;
      case 'error':
        // 네트워크/오프라인 등 일시 오류 — 비방해(바 숨김, 콘솔만).
        console.warn('[update] ', p.message || '업데이트 확인 오류');
        hideBar();
        break;
      case 'checking':
      case 'none':
      default:
        // 표시 안 함(자동·비방해). 새 버전 없음/확인 중은 조용히.
        break;
    }
  });
}
