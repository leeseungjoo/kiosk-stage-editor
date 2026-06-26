// =============================================================================
// resolve-hook.mjs — panels.js 가 요구하는 4개 상대 의존을 스텁으로 치환.
//   ./state.js  → ./stub-state.mjs   (동작하는 모델 + 히스토리)
//   ./render.js → ./stub-noop.mjs    (render 등 no-op)
//   ./io.js     → ./stub-noop.mjs    (scheduleAutosave/toast no-op)
//   ./coords.js → ./stub-coords.mjs  (rotatedAABB)
// 그 외(panels.js 자신 포함)는 기본 해석을 사용 → 실제 소스 그대로 실행.
// =============================================================================
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

function stubUrl(file) {
  return pathToFileURL(join(here, file)).href;
}

const MAP = {
  './state.js': stubUrl('stub-state.mjs'),
  './render.js': stubUrl('stub-noop.mjs'),
  './io.js': stubUrl('stub-noop.mjs'),
  './coords.js': stubUrl('stub-coords.mjs')
};

export async function resolve(specifier, context, nextResolve) {
  // panels.js 내부에서 위 4개를 import 할 때만 치환.
  if (MAP[specifier] && context.parentURL && context.parentURL.includes('panels.js')) {
    return { url: MAP[specifier], shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
