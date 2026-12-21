# Google Drive Document Viewer (옵시디언 구글 드라이브 문서 뷰어)

[English](README.md) | **한국어**

<a href="https://www.buymeacoffee.com/lungo" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="41" width="174"></a>

**Google Docs(워드)**, **Google Sheets(엑셀)**, **Google Slides(파워포인트)** 및 구글 드라이브에 업로드된 MS Office 파일(`.docx`, `.xlsx`, `.pptx`, `.csv`, `.pdf`)을 **데스크톱과 모바일(iOS / Android) 옵시디언 내부에서 바로 열어보는** 플러그인입니다.

👉 **[Obsidian 커뮤니티 플러그인에서 설치하기](https://community.obsidian.md/plugins/gdrive-viewer)**

## 왜 모바일에서도 잘 동작하나요?

옵시디언 모바일(iOS `WKWebView` / Android WebView)에서는 보안 정책상 `<iframe>` 내부의 구글 계정 로그인이 차단되어, 단순 iframe 방식으로는 비공개 구글 드라이브 문서를 볼 수 없습니다.

이 플러그인은 **네이티브 렌더링 + 선택적 Embed/PDF 모드**를 결합해 데스크톱과 모바일 모두에서 쾌적하게 동작합니다.

- **Google Docs / `.docx` (워드)**: HTML+이미지를 인라인으로 안전하게 파싱·살균(XSS 방지)하여 렌더링합니다. **옵시디언 테마(다크/라이트) 맞춤 모드**와 **원본 흰 종이(Paper) 모드** 전환, 글꼴 크기 조절, **Markdown 복사**를 지원합니다.
- **Google Sheets / `.xlsx` / `.csv` (엑셀)**: 순수 TypeScript 기반 스프레드시트 뷰어로 다중 시트 탭(`#gid=` 자동 선택), 실시간 행 검색/필터, 수식 표시줄(`fx`), 병합 셀, 고정 헤더, 날짜/숫자 서식, 대용량 시트 분할 렌더링(모바일 성능 보호), **Markdown 표 복사**를 지원합니다.
- **Google Slides / `.pptx` (파워포인트)**: 옵시디언 내장 PDF.js(`loadPdfJs`) 기반의 선명한 슬라이드 렌더러와 네이티브 `.pptx` 렌더러를 제공합니다. 모바일 좌우 **스와이프 넘김**·데스크톱 화살표 키를 지원하는 **단일 슬라이드(Deck) 모드**, 세로 **연속 스크롤(Scroll) 모드**, 확대/축소, 발표자 노트/텍스트 개요 패널을 지원합니다.
- **모드 전환**: 상단 툴바에서 `Native` / `PDF` / `Embed(iframe)` 모드를 언제든 전환할 수 있습니다.

## 문서 열기 방법 4가지

1. **볼트 내 `.gdoc` / `.gsheet` / `.gslides` 바로가기 파일 열기**  
   파일 탐색기에서 `.gdoc`, `.gsheet`, `.gslides` 파일을 클릭하거나 노트에서 `[[분기계획.gsheet]]`로 링크해 바로 열 수 있습니다. Google Drive for Desktop JSON 포맷 및 일반 URL 텍스트 포맷을 모두 지원합니다.
2. **마크다운 노트 내 `gdrive` 코드블록 임베드**
   ````markdown
   ```gdrive
   https://docs.google.com/spreadsheets/d/YOUR_FILE_ID/edit#gid=0
   ```
   ````
   옵션 지정 예시:
   ````markdown
   ```gdrive
   url: https://docs.google.com/document/d/YOUR_FILE_ID/edit
   mode: auto
   height: 560
   title: 프로젝트 기획서
   sheet: 요약
   ```
   ````
3. **노트 내 구글 드라이브 링크 클릭**  
   읽기 모드(Reading View)에서 Google Docs / Sheets / Slides / Drive 링크를 클릭하면 옵시디언 새 탭에서 바로 열립니다. (외부 브라우저로 열고 싶을 때는 `Shift + 클릭`하거나 설정에서 끌 수 있습니다. 편집기에서는 링크 우클릭 메뉴를 지원합니다.)
4. **구글 드라이브 파일 탐색기 및 명령 팔레트**
   - `Browse Google Drive documents`: 드라이브 문서 검색·유형별 필터링 후 탭 열기, 임베드 삽입, 마크다운 링크 삽입, `.gdoc/.gsheet/.gslides` 바로가기 저장, 단일/다중 선택 파일 마크다운 노트 변환
   - `Open Google Drive URL in tab`: URL 붙여넣어 바로 열기
   - `Create Google Drive shortcut file (.gdoc / .gsheet / .gslides)`: 볼트에 바로가기 파일 생성
   - `Convert active Google Drive document to Markdown note`: 현재 열어둔 문서를 마크다운 노트로 변환
   - `Convert Google Drive URL to Markdown note`: URL을 붙여넣어 바로 마크다운 노트로 변환
   - `Refresh active Google Drive document`: 현재 문서 새로고침

## 마크다운 노트(`.md`)로 변환

**열어둔 파일**이나 **선택한 파일**(Google Docs, Sheets, Slides, `.docx`, `.xlsx`, `.csv`, `.pptx`, `.pdf`)을 옵시디언 볼트 내 마크다운 노트(`.md`)로 바로 변환해 저장할 수 있습니다.

- **열어둔 파일 변환**: 뷰어 상단 툴바의 **Convert to Markdown note** 버튼(탭 및 ```` ```gdrive ```` 인라인 임베드 모두 지원), 탭 우측 `...` 메뉴, 또는 명령 팔레트의 `Convert active Google Drive document to Markdown note` 명령 사용
- **Google Drive 탐색기에서 선택한 파일 변환**: 파일 행의 변환 버튼으로 단일 변환하거나, 체크박스로 여러 파일을 선택한 뒤 **Convert to Markdown (N)** 버튼으로 일괄 변환
- **파일 탐색기에서 선택한 `.gdoc` / `.gsheet` / `.gslides` 파일 변환**: 단일 파일 또는 여러 파일을 선택해 우클릭 메뉴에서 **Convert to Markdown note** 선택
- **노트 내 링크 / URL 변환**: 편집기 또는 읽기 모드의 구글 드라이브 링크 우클릭 메뉴, 또는 `Convert Google Drive URL to Markdown note` 명령 사용

변환 기능:
- 제목, 굵게/기울임/취소선/인라인 코드, 중첩·순서 목록, GFM 표, 하이퍼링크를 마크다운으로 변환
- 다중 시트 스프레드시트는 시트별 마크다운 표로, 프레젠테이션(Google Slides / `.pptx`)은 슬라이드별 섹션과 발표자 노트 콜아웃(`> [!note]`)으로 변환
- PDF는 옵시디언 내장 PDF.js로 페이지별 텍스트 추출
- YAML 프런트매터(`title`, `source`, `gdrive_id`, `gdrive_type`, `author`, `modified`, `converted`) 포함 여부, 임베드 이미지 볼트 첨부파일 자동 저장 여부, 기본 저장 폴더, 변환 후 자동 열기 옵션을 **설정 → Google Drive Document Viewer → Markdown conversion**에서 설정 가능

## 비공개 문서 연결 설정 (Google OAuth 2.0)

**링크가 있는 모든 사용자(공개) 문서**와 **웹에 게시된 문서**는 별도 로그인 없이 설치 즉시 볼 수 있습니다.

**비공개 구글 드라이브 문서**를 데스크톱과 모바일에서 열람하려면 아래 4단계를 한 번만 설정하세요.

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 생성하거나 선택합니다.
2. **API 및 서비스 → 라이브러리**에서 **Google Drive API**를 사용 설정합니다.
3. **Google Auth Platform(OAuth 동의 화면)**에서 **외부(External)**로 설정하고, **테스트 사용자**에 본인 구글 이메일을 추가합니다.
4. **클라이언트(사용자 인증 정보) → OAuth 클라이언트 ID 만들기**에서 **데스크톱 앱(Desktop app)**을 선택하고 발급된 **Client ID**와 **Client Secret**을 옵시디언 **설정 → Google Drive Document Viewer**에 입력합니다.
5. **Sign in with Google** 버튼을 클릭합니다:
   - **데스크톱**: 로컬 `127.0.0.1` 콜백으로 자동 연결됩니다.
   - **모바일 (가장 간편한 방법)**: Obsidian Sync, iCloud, Git, Syncthing 등으로 `.obsidian/plugins/gdrive-viewer/data.json`이 동기화된다면, 데스크톱에서 한 번 로그인해 두면 모바일에서도 자동으로 토큰을 갱신해 비공개 문서를 열람할 수 있습니다.
   - **모바일 단독 로그인 (서버 불필요)**: 모바일에서 **Sign in with Google** → 브라우저에서 승인 후 리디렉션된 주소창(`http://127.0.0.1:18539/callback?code=...`)을 복사해 설정의 **Complete Sign-in** 입력창에 붙여넣으면 즉시 연결됩니다.
   - **모바일 원탭 자동 복귀 (선택)**: [`oauth-bridge/index.html`](./oauth-bridge/index.html) 정적 파일을 GitHub Pages 등에 호스팅하고 **Custom OAuth Redirect URI**에 입력하면 `obsidian://gdrive-viewer-oauth`로 자동 복귀합니다.

## 설치 방법

### 커뮤니티 플러그인에서 설치 (권장)

1. 옵시디언 **설정 → 커뮤니티 플러그인 → 탐색(Browse)**을 엽니다.
2. **Google Drive Document Viewer**를 검색하거나 [플러그인 페이지](https://community.obsidian.md/plugins/gdrive-viewer)에서 엽니다.
3. **설치(Install)** 후 **활성화(Enable)**합니다.

### BRAT으로 설치

1. 옵시디언에서 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 플러그인을 설치하고 활성화합니다.
2. BRAT 설정 → **Add Beta plugin**을 클릭합니다.
3. `sjeon87/obsidian-gdrive-viewer`를 입력하고 **Add Plugin**을 누릅니다.
4. **설정 → 커뮤니티 플러그인**에서 **Google Drive Document Viewer**를 활성화합니다.

### 수동 설치

1. [최신 릴리즈](https://github.com/sjeon87/obsidian-gdrive-viewer/releases/latest)에서 `main.js`, `manifest.json`, `styles.css`를 다운로드합니다(또는 `npm install && npm run build` 실행).
2. 세 파일을 `<볼트경로>/.obsidian/plugins/gdrive-viewer/` 폴더에 복사합니다.
3. 옵시디언을 재시작하거나 플러그인을 새로고침한 뒤 **Google Drive Document Viewer**를 활성화합니다.

## 테스트 및 빌드

```bash
npm test         # 단위 테스트 실행
npm run typecheck
npm run build
```

## 라이선스

MIT
