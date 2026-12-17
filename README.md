# svc-web

Planned 일정 관리 웹입니다. 순수 JavaScript 정적 화면을 비특권 nginx로 제공하며, 브라우저가 API Gateway를 통해 auth/core/notify 서비스를 호출합니다.

## 제공하는 화면

- 로그인·회원가입·로그아웃, 같은 탭에서 새로고침 시 세션 복원
- 다가오는 일정 개요, 과거 일정을 포함한 전체 목록, 일정 생성·삭제
- 계정 이름·시간대 변경, 비밀번호 변경, 로그인 세션 조회·종료
- 날짜·시간·주 시작 표시 설정과 기간·상태·출처·키워드 검색 및 커서 더 보기
- 일정 입력 중 화면 이동·새로고침 시 미저장 변경 경고
- 로딩·빈 목록·실패·재시도·저장 성공 피드백
- 모바일 메뉴, 가로 스크롤 일정 표, 라이트·다크 테마

## 일정 검색과 알림 기록

- 모든 일정에서 시작일과 종료일을 입력하고 출처를 골라 **기간 조회**를 누릅니다. 직접 입력, AI 추출, iCalendar는 각각 `source=manual|ai|ics`로 조회합니다. 전체는 출처를 생략합니다. 조건을 바꾸고 다시 조회하면 첫 페이지로 돌아갑니다. 기간 초기화로 조건을 모두 지웁니다.
- iCalendar 내보내기는 조회한 기간(종료일 포함)과 출처만 적용합니다. 검색어·상태 조건은 제외하며, 기간 조회 전에는 오늘부터 90일을 내보냅니다. 종일 일정의 날짜가 목록과 일치하도록 표시 시간대(`timezone`)를 함께 보냅니다. 출처를 지정하면 첫 이벤트 전 달력 헤더에 `X-PLANNED-SOURCE`가 정확히 한 번 있고 선택한 값과 일치해야 다운로드합니다. 구버전 core 등에서 확인되지 않으면 오류를 표시합니다.
- 일정 상세의 **알림 기록 조회**를 누르면 최근 30일 동안 해당 일정에 잡힌 알림을 최대 100건 조회합니다. notify의 `GET /notifications` 응답과 각 항목에 요청한 `schedule_id`가 있어야 표시합니다. 조회 실패 시 상세에서 다시 시도할 수 있습니다. 발송이 비활성화되어 있어도 과거 이력을 조회할 수 있습니다. 설정의 전체 이력은 출처와 일정에 관계없이 조회합니다.
- 설정의 로그인 세션은 `GET /sessions`에 유효한 `refresh_expires_at`이 있으면 현재 갱신 토큰의 만료 시각을 브라우저 시간대로 표시합니다. 갱신에 따라 바뀔 수 있으며 세션을 종료해도 이미 발급된 access token은 만료 전까지 유효할 수 있습니다.
- **설정 → 로그인 세션 → 별명 추가/수정**에서 각 로그인에 최대 40자까지 별명을 붙입니다. `PATCH /sessions/{familyId}`로 저장하며 **별명 삭제**는 `label: null`을 보냅니다. 로그인 시작 시각과 만료 시각은 바뀌지 않습니다. 같은 기기에서 다시 로그인해도 새 세션에는 별명이 이어지지 않습니다.
- **설정 → 알림 기록과 예정 → 예정 알림 30일**은 notify의 `GET /notifications?view=upcoming&days=30&limit=100`을 사용합니다. 조회 기준은 서버 시각이고, 표시와 방해 금지 판정에는 계정 시간대를 씁니다. 일정 상세의 **예정 알림 조회**는 `schedule_id`를 추가해 해당 일정만 표시합니다. 전체·일정별 조회 모두 가까운 순으로 최대 100건을 표시하며, 더 있으면 안내합니다.
- 방해 금지 시간에 해당하는지와 함께 현재 채널 비활성·연결 필요·동의 필요·방해 금지·발송 가능을 구분합니다. 조회는 실제 발송이나 성공 처리를 하지 않습니다. 예정 알림 조회가 실패해도 최근 기록과 일정 조회를 계속 사용할 수 있습니다.

## UI 출처

[Adminator](https://github.com/puikinsh/Adminator-admin-dashboard)의 커밋 `3ec0b93b05a3d540e3562e4dd5e22fa58642e26c`을 기준으로 필요한 부분을 채택했습니다.

- `public/styles.css`: 원본 `src/assets/styles/2026/_tokens.scss`, `_base.scss`의 디자인 토큰과 reset/base 규칙
- `public/adminator.css`: 원본 shell, auth, component, form 스타일을 서비스 화면에 맞게 변형
- `public/index.html`: 분할 인증 화면, 사이드바·상단 바·본문으로 구성한 정적 셸
- `public/ui.js`: 화면 전환, 폼 동작, 로딩·오류·성공 표시
- `public/app.js`: 기존 API 계약을 사용하는 인증·일정 클라이언트

Adminator 전체 데모나 별도 UI 프레임워크를 실행하지 않습니다. 외부 CDN 글꼴 없이 시스템 글꼴로 표시합니다. MIT 고지는 [LICENSES/ADMINATOR.md](LICENSES/ADMINATOR.md)와 배포에 포함되는 [public/vendors/adminator/LICENSE.txt](public/vendors/adminator/LICENSE.txt)에 보존합니다.

## 로컬 실행과 검증

저장소 루트에서 Node.js 22 이상을 사용합니다.

```bash
npm ci
npm test
npm run build
npm run dev
```

개발 서버 기본 주소는 `http://127.0.0.1:5173`이며 `HTTP_PORT`, `HTTP_HOST`로 바꿀 수 있습니다. 빌드는 `dist/`를 생성합니다. 빌드와 일반 테스트는 Node 표준 라이브러리를 사용합니다.

브라우저 검사는 별도로 실행합니다.

```bash
npx playwright install chromium
npm run test:e2e
```

Playwright가 기본 `127.0.0.1:5179`에 테스트 서버를 띄워 데스크톱·모바일 Chromium을 검사합니다. 해당 포트가 사용 중이면 `PLAYWRIGHT_PORT=5191 npm run test:e2e`처럼 별도 포트를 지정할 수 있습니다. API는 테스트 내부에서 가짜 응답으로 대체하고 외부 요청은 차단하므로 실제 계정·일정을 만들지 않습니다. 로그인 실패·재로그인, 가입·세션 복원·만료, 목록 재시도, 저장 실패 시 입력 보존, AI 후보의 명시 저장·부분 실패 재시도, 계정 변경 경합, HTML 이스케이프, 테마와 모바일 메뉴를 확인합니다. 캡처는 `test-results/`에 저장됩니다.

이 검사는 운영 환경 E2E가 아닙니다. 실제 Gateway 라우팅, CORS, auth/core 연결은 배포 후 별도로 확인해야 합니다. Playwright는 개발 의존성이며 최종 nginx 이미지에는 브라우저나 Node 패키지가 포함되지 않습니다.

## 런타임 API 설정

| 환경변수 | 기본값 | 설명 |
| --- | --- | --- |
| `APP_VERSION` | Docker `GIT_SHA` | 화면에 표시하는 배포 버전 |
| `AUTH_BASE_PATH` | `https://api.ggang.cloud/v1/auth` | 인증 API 기본 주소 |
| `SCHEDULE_BASE_PATH` | `https://api.ggang.cloud/v1/core` | 일정 API 기본 주소 |

컨테이너 시작 시 `docker-entrypoint.sh`가 환경변수로 `/tmp/html/runtime-config.js`를 생성합니다. HTTPS URL 또는 절대 경로를 지원합니다. 로컬 개발 서버는 `public/runtime-config.template.js`의 값을 제공합니다.

기본 구성은 웹과 API의 origin이 다릅니다. 브라우저는 API를 직접 호출하며 nginx는 API를 프록시하지 않습니다. API Gateway에서 허용된 웹 origin과 요청 헤더에 맞는 CORS 설정이 필요합니다.

- 회원가입: `/register`에 `email`, `password`, `display_name`, `timezone` 전송 후 자동 로그인
- 토큰: access/refresh 쌍을 탭 범위 `sessionStorage`에 보관; 테마와 일정 표시 설정은 인증 정보와 별개로 `localStorage`에 저장
- 복원: 기존 탭을 새로고침하면 `/refresh` 호출; 복원 실패 시 로그인 화면에 오류 표시
- 로그아웃: `/logout`에 refresh 토큰 전송; 실패해도 이 탭의 토큰 제거
- 계정 설정: `/account` 조회·수정, `/password/change` 비밀번호 변경, `/sessions` 조회·세션별 폐기
- 일정: `/schedules`에 Bearer access 토큰으로 GET·POST, `/schedules/{id}`에 PATCH·DELETE. 기본 목록과 검색 모두 기간을 지정하며 `limit=20`과 `cursor`로 다음 페이지를 불러옵니다.
- AI 추출: `#extract`에서 원문·기준 시각·시간대와 선택적 Gemini 키를 `/schedules/extract`로 보내 후보만 받습니다. 사용자가 후보를 확인·선택한 뒤 `/schedules`에 `source=ai`와 후보별 멱등 키로 저장합니다. 개인 키는 현재 화면 메모리에만 두고 이동·로그아웃·새로고침 시 지웁니다.

`/healthz`와 `/readyz`는 nginx 자체 상태입니다. 화면의 '웹 서버' 표시도 이 상태만 나타내며 auth/core의 정상 작동을 보장하지 않습니다.

## Docker와 CI

```bash
docker build -t svc-web:local .
docker run -d --rm --name web-smoke --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -p 127.0.0.1:8080:8080 svc-web:local
curl http://127.0.0.1:8080/
curl http://127.0.0.1:8080/runtime-config.js
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/readyz
docker stop web-smoke
```

Docker 빌더는 `npm ci`, `npm test`, `npm run build`를 실행하고 최종 이미지는 정적 자산만 포함합니다. 기존 CI의 일반 테스트 게이트에는 브라우저 다운로드가 필요하지 않습니다. 브라우저 검사는 `npm run test:e2e`로 별도 실행합니다.

배포 설정은 별도 GitOps 저장소에서 관리합니다. nginx는 포트 8080, UID/GID 101을 사용하고 읽기 전용 루트 파일시스템에서는 쓰기 가능한 `/tmp`가 필요합니다. Prometheus exporter는 포함하지 않습니다.

## 빈 시간 찾기

**모든 일정 → 빈 시간 찾기**에서 날짜, 시간대, 같은 날의 조회 시작·종료 시각, 필요한 시간(1~720분)을 정합니다. 처음에는 목록의 표시 시간대에서 09시부터 18시 사이에 한 시간 일정을 잡을 수 있도록 다가오는 15분 단위 시각을 제안합니다. 오늘 남은 시간이 부족하면 다음 날 09시부터 시작합니다.

**내 기본 시간**을 펼치면 `GET /account/planning`으로 불러온 계정 기본값을 확인할 수 있습니다. **현재 값 저장**은 조회 시작·종료와 소요 시간만 `PUT /account/planning`으로 저장합니다. 소요 시간은 조회 구간 안에 들어가야 합니다. **초기화**는 계정의 기본값을 09시~18시, 60분으로 돌립니다. **기본 시간 적용**은 현재 선택한 날짜와 표시 시간대를 유지합니다. 계정 설정이 늦게 도착해도 입력한 조건은 덮어쓰지 않습니다. 설정 조회가 실패하면 직접 입력해서 검색할 수 있습니다.

**조회하기**를 누르면 core `GET /schedules/availability`에 `date`, `timezone`, `start_time`, `end_time`, `duration_minutes`를 전송합니다. 해당 계정의 확정 일정만 반영하며, 종일 일정은 해당 날짜 전체를 사용하고 종료 시각이 없는 일정은 30분을 사용합니다. 각 빈 구간에서 가장 일찍 시작할 수 있는 시간과 종료 후 여유 시간을 표시합니다.

**이 시간 선택**을 누르면 시간대와 중복 시각 선택을 유지한 일정 초안이 열립니다. 제목을 입력하고 직접 저장해야 일정이 만들어집니다. 조회 결과는 시간을 예약하지 않으므로 그 사이 다른 일정이 추가되면 다시 조회하세요.

## 홈의 7일 일정 요약

**개요 → 7일 일정 요약**에서 표시 시간대의 오늘부터 7일을 비교합니다. 이전·다음 버튼으로 7일씩 이동하고 **오늘**로 돌아올 수 있습니다. core의 `GET /schedules/week-review`에 `from_date`와 `timezone`을 전송하므로 아래 일정 목록의 페이지 크기와 관계없이 해당 기간을 조회합니다.

- 파란 숫자는 해당 날짜에 확정 일정이 차지하는 전체 시간(분)입니다. 주황색 줄무늬와 숫자는 그중 둘 이상의 일정이 겹친 시간입니다. 여러 일정이 동시에 겹쳐도 같은 시간을 한 번만 셉니다. 종일 일정은 시간 계산에서 제외하고, 종료 시각이 없는 일정은 30분으로 계산합니다. 7일 합계는 날짜별 분 단위 값을 더한 결과입니다.
- 날짜를 선택하면 확정·미정 일정 수와 확정 종일 일정 수가 표시됩니다. 여러 날에 걸친 일정은 해당하는 날마다 집계합니다. 처음에는 겹친 일정이 있는 첫날을 보여주고, 겹침이 없으면 첫날을 보여줍니다.
- 겹친 일정은 시작이 빠른 순서로 최대 3개를 표시합니다. **상세**에서 원래 일정 내용을 확인하거나 **이 날 빈 시간 찾기**로 날짜와 시간대를 전달할 수 있습니다. 빈 시간 조회와 일정 저장에는 각각 별도 동작이 필요합니다.
