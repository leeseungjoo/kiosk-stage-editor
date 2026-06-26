// stub-noop.mjs — render.js / io.js 스텁. 테스트에서 부수효과 불필요 → no-op.
export function render() {}
export function scheduleAutosave() {}
export function toast() {}
// panels.js 가 io.js 에서 정적 import 하는 이미지 교체 함수(테스트 경로 미사용 → no-op).
// ESM 정적 named import 는 인스턴스화 시점에 export 가 존재해야 하므로 스텁도 노출한다.
export async function replaceImageSrc() {}
