// =============================================================================
// loader.mjs — ESM resolve 훅 등록기. 실제 panels.js 를 그대로 import 하되, 그 4개
//   상대 의존(state/render/io/coords)만 가벼운 스텁으로 치환한다. 이로써 commit* 와
//   commitFocusedPropInput 의 실제 소스 코드를 테스트가 직접 실행한다(복붙 아님).
// 사용: node --import ./test/loader.mjs ./test/commit-on-stage-interaction.test.mjs
// =============================================================================
import { register } from 'node:module';

// 두번째 인자는 부모 URL — import.meta.url 은 이미 file:// URL 문자열이다.
register('./resolve-hook.mjs', import.meta.url);
