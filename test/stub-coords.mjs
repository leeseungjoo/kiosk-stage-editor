// stub-coords.mjs — coords.js 스텁. panels.js 는 rotatedAABB 만 사용.
// 회전 무시한 단순 AABB(테스트 경로에선 정렬/무대밖 판정에 안 쓰임).
export function rotatedAABB(el) {
  return { x1: el.x, y1: el.y, x2: el.x + el.w, y2: el.y + el.h };
}
