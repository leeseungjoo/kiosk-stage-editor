// 빌드 후(postdist) 자동 실행 — dist/ 에서 '현재 버전' 외의 옛 설치파일을 제거해
// 항상 최신 설치파일 1개만 남긴다. 빌드 성공 후에만 돌므로 실패 시 기존 파일은 보존된다.
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const keepToken = `Setup ${pkg.version}.`; // 예: "Setup 1.3.0." → 1.3.0 의 exe/blockmap 보존
const distDir = path.join(__dirname, '..', 'dist');

try {
  for (const f of fs.readdirSync(distDir)) {
    const isInstaller = /Setup .*\.(exe|blockmap)$/i.test(f);
    if (isInstaller && !f.includes(keepToken)) {
      fs.rmSync(path.join(distDir, f), { force: true });
      console.log(`[clean-dist] 옛 설치파일 제거: ${f}`);
    }
  }
} catch (err) {
  // dist 폴더가 없거나 접근 불가 등은 무시(빌드 실패 등) — 정리는 비필수 단계.
  console.log(`[clean-dist] 건너뜀: ${err.message}`);
}
