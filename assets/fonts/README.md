# 번들 폰트 (assets/fonts)

이 폴더의 woff2 폰트는 **앱에 로컬 번들**되어 완전 오프라인으로 동작합니다. **CDN을 런타임에 사용하지 않습니다.**

## 현재 번들된 폰트

| 패밀리 | 파일 | 굵기 |
|---|---|---|
| Pretendard | `Pretendard-Regular.woff2` | 400 |
| Pretendard | `Pretendard-Bold.woff2` | 700 |
| Noto Sans KR | `NotoSansKR-Regular.woff2` | 400 |
| Noto Sans KR | `NotoSansKR-Bold.woff2` | 700 |
| Gowun Dodum (둥근 한글) | `GowunDodum-Regular.woff2` | 400 |

`renderer/css/fonts.css`의 `@font-face`가 위 파일을 상대경로로 로드합니다.
모든 텍스트는 항상 다음 시스템 폴백 스택을 함께 지정하므로, **위 파일 중 일부가 없어도 앱과 추출물은 정상 동작**합니다:

```
'Pretendard','Noto Sans KR','Malgun Gothic','Apple SD Gothic Neo',sans-serif
```

## 폰트를 직접 받아 채우려면

빌드 환경에서 인터넷이 막혀 일부 폰트가 비어 있다면, 아래 공개 소스에서 woff2를 받아 같은 파일명으로 이 폴더에 넣으세요.

```bash
# Pretendard (jsDelivr npm)
curl -L -o Pretendard-Regular.woff2 \
  https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/static/woff2/Pretendard-Regular.woff2
curl -L -o Pretendard-Bold.woff2 \
  https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/static/woff2/Pretendard-Bold.woff2

# Noto Sans KR / Gowun Dodum (fontsource jsDelivr, 한국어 서브셋)
curl -L -o NotoSansKR-Regular.woff2 \
  https://cdn.jsdelivr.net/fontsource/fonts/noto-sans-kr@latest/korean-400-normal.woff2
curl -L -o NotoSansKR-Bold.woff2 \
  https://cdn.jsdelivr.net/fontsource/fonts/noto-sans-kr@latest/korean-700-normal.woff2
curl -L -o GowunDodum-Regular.woff2 \
  https://cdn.jsdelivr.net/fontsource/fonts/gowun-dodum@latest/korean-400-normal.woff2
```

PowerShell이면 `Invoke-WebRequest -Uri <URL> -OutFile <파일명> -UseBasicParsing` 으로 받으면 됩니다.

> 다운로드는 폰트 파일을 미리 채우기 위한 **빌드 시점** 작업일 뿐이며, 앱 실행/추출 시점에는
> 어떤 네트워크 접근도 하지 않습니다.
