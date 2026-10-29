# svc-web 구현 기록

## 2026-10-28

- 설정 화면에 계정 정보 조회·수정, 비밀번호 변경, 로그인 세션 조회·개별 종료를 연결했다. 비밀번호 변경이 성공하면 현재 탭의 토큰과 개인 화면 상태를 지우고 로그인 화면으로 돌려보낸다. 세션 종료는 refresh 권한을 폐기하며 이미 발급된 access token은 최대 잔여 TTL까지 유효할 수 있다고 안내한다.
- 날짜 연도 표시, 12/24시간제, 주 시작 요일을 브라우저 `localStorage`에 저장한다. 인증 정보와 저장 일정의 실제 시각은 변경하지 않는다.
- 일정 생성·수정 폼의 초기값과 변경값을 비교해 화면 이동을 확인하고, 새로고침·탭 닫기에도 브라우저 경고를 요청한다. 확인 후 이탈을 선택하면 해당 폼 초안을 비운다.
- 기간 조회는 Core의 bounded paging API(`from`, `to`, 선택 `status`·`q`, `limit=20`, opaque `cursor`)로 요청하고 더 보기로 다음 페이지를 추가한다. 조회 조건은 날짜 범위 검증 후 전송하고 종료 날짜는 현지 시간대의 다음 날 경계로 변환한다.
- `Functional-Spec.md`/`Done-Spec.md` 기준으로 UX-007, UX-013, SES-011 세션 확인, SES-012 개별 세션 종료, 기간 검색의 VIW-003/004 및 bounded query의 VIW-005를 UI에서 지원한다. 계정·비밀번호 API는 이번 작업 root가 확정한 추가 계약에 맞춘다.

### 검증

- `npm test`: 25/25 통과.
- `npm run build`: 통과.
- Playwright 가짜 API 테스트: 전체 86/86 통과(데스크톱·모바일 프로젝트). 표시 설정·세션 조작·계정/비밀번호·미저장 경고·기간 조회·cursor 더 보기 및 계정 전환 중 늦게 도착한 응답을 확인했다. `PLAYWRIGHT_PORT=5191`로 기존 공유 포트와 분리해 실행했다.
- 브라우저 테스트는 API를 가짜 응답으로 대체한 UI 검사이며 실제 서비스 E2E가 아니다.

### 남은 요구사항

- **VIW-006**: 달력형 일·주·월 보기, 날짜 이동, 오늘로 이동은 아직 없다. 현재 기간 검색 결과 목록이 제공된다.
- **VIW-005 잔여**: 선택 기간 검색은 Core cursor paging을 사용하지만, 무범위 기존 전체 목록 경로는 legacy 응답을 유지하고 브라우저에서 페이지를 나눈다. 전체 범위·상한을 새 계약에서 표현할 수 없어 이 경로를 서버 pagination 완료로 간주하지 않는다.
- **SES-011 현재 세션 표시 잔여**: 목록의 시작·최근 활동 시각은 표시하지만 현재 브라우저 세션을 식별하는 응답 필드가 계약에 없어 `현재 세션` 배지를 붙이지 않는다.
- 이메일 확인, 비밀번호 복구, 탈퇴는 해당 API 계약·구현이 없어 성공 동작을 표시하지 않는다.

## 2026-10-29

### 이번 변경
- 일정 목록 조회를 Core bounded cursor API로 전환하고, 달력 day/week/month 탐색, 오늘·이전·다음 이동, 시간대 기준 목록 범위를 추가했습니다. 목록은 현재 페이지 수만 표시하며 전체 건수라고 주장하지 않습니다.
- 일정 생성·수정 화면에 IANA 시간대, 종일 date-only 구간(종료일은 exclusive), DST 중복 시각 선택을 추가했습니다. 수정에는 revision 기반 `If-Match`를 보내고 412/428 충돌을 사용자에게 알립니다. 기존 UTC 입력/저장 instant는 계속 사용 가능합니다.
- 설정에서 프로필 조회·수정, 이메일 확인 재요청/변경, 비밀번호 변경, 계정 삭제 요청/영수증 상태 확인, 로그인 세션 개별 종료/다른 세션 일괄 종료를 연결했습니다. 회복·확인 토큰은 URL fragment에서 읽어 POST하고 브라우저 주소에서 제거합니다. 삭제 영수증은 URL/query에 넣지 않습니다.
- Telegram 알림 채널 연결 링크, 채널별 명시 동의·철회, 방해 금지 시간, 30일 이력, 사용자 명시 동작에 의한 테스트 알림을 `/v1/notify` API에 연결했습니다. capabilities가 비활성이면 연결을 비활성화하며 테스트 알림은 mock API만 사용했습니다.
- 계정/세션/채널 요청에서 `sessionVersion`이 바뀌면 오래된 응답을 무시합니다. 인증 화면 로그아웃 처리에서 `.auth-form` 클래스가 붙은 `<details>`를 form으로 잘못 처리하던 문제도 바로잡았습니다.
- 런타임 notify API 기본값은 `https://api.ggang.cloud/v1/notify`입니다. 서비스 경로·CORS·SMTP·Telegram 자격 증명의 실제 운영 설정은 이 서비스 범위에서 변경하지 않았습니다.

### 검증
- `npm test`: 26/26 통과.
- `npm run build`: 통과.
- Playwright mock API desktop/mobile 검증: 기존 전체 90개 중 72개 통과, 18개 실패를 확인했습니다. 후속 수정 후 계정 로그아웃, bounded summary, 세션 제어, notify consent/DND/test를 포함한 targeted desktop/mobile 검증은 통과했습니다. 일부 구형 AI mock 및 페이지 갱신 기대값 테스트는 아직 실패하며, 전체 E2E 성공으로 간주하지 않습니다. 외부 서비스 호출 없이 fake API만 사용했습니다.

### 잔여 요구사항
- **SCH-015**: 선택 일정 일괄 삭제 UI/atomic API 호출 미구현. core 계약에 미소유/허용 범위 외 항목 일괄 작업 거부를 포함한 endpoint가 필요합니다.
- **SCH-017**: 일정 복제 UI/API 미구현. 원본 reminders·발송 이력·생성 식별자를 복사하지 않는 duplicate 계약이 필요합니다.
- **반복 일정 / EXT-006 / ICS 가져오기**: core의 recurrence/occurrence/export/import-preview 제안은 승인 대기 중이며 실제 route 구현도 아직 없습니다. 계약이 확정되기 전 성공 UI를 만들지 않았습니다.
- **NTF-003~011**: 사용자 채널·동의·quiet hours·history·test 설정 UI는 연결했지만 일반 일정 reminder dispatch, 실제 provider 결과/재시도/장애 표시, channel capability 운영 설정은 별도 notify/batch 및 운영 gateway 설정이 필요합니다. 이 작업에서는 외부 발송을 실행하지 않았습니다.
- **AI duplicate warning**: 중복 후보 판단을 지원하는 API 응답 계약 및 UI 확인 흐름이 없어 미구현입니다.
- **전체 화면 회귀**: 90개 fake API Playwright 중 잔여 실패를 해결하고 desktop/mobile 전체 재검증해야 합니다. E2E 실제 서비스 검증을 수행하지 않았습니다.


## 2026-10-29 ?? ??

- SCH-015: ?? ?? ??? Core atomic bulk-delete API? ????. ??? ???? Idempotency-Key? ????.
- SCH-017: ??? ??? ???? ?? ? ??? ????. ?? ??/?? ??? ???? ???.
- ?? ??: ??/??/count ?? 1? ?? until/??/exdates ??? API ????, skipped ?? ??? ????. ?? ??? ?? ??? Core ??? ?? ???? ???.
- EXT-006/ICS: ?? ?? ICS ????, 1 MiB ?? preview ? ?? ??? idempotent confirm?? UI? ????.
- AI duplicate: possible_duplicate? ???? ????, ?? ?? ?? ???? ???. AI ?? ???? ???? ?? fold ?? ??? ?? ?? ? ??? ??? ??? ????.
- NTF-008: ?? 30?/?? 30? ??? ????. history? capability/channel/preferences ??? ??? history 503? ?? ???? ???? ?? ??, history_incomplete? ?? ????.

### ?? ? ?? ??

- npm test: 26/26 ??; npm run build: ??.
- PLAYWRIGHT_PORT=5191 fake API Playwright: ?? 102? ? 100? ??. ?? 2?? ??? fixture? ?? ??? ?? ??? ?? ????, fixture ?? ? ?????.
- ?? auth/core/notify/Telegram ??? E2E? ?? ???. ?? gateway/runtime provisioning ? ?? ??? ? ??? ??? ???.
- ?? ??? ?? ??/?? ?? UI? ?? ??? ?? ??? Core ??? ?? ????.

## 2026-10-29 구현 검증 갱신

- SCH-015/017: bounded 목록, 커서 탐색, 일/주/월 캘린더, 선택 일정 일괄 삭제, 복제, 반복 미리보기 및 회차별 삭제 범위를 연결했습니다. 반복 규칙 자체를 기존 시리즈에 교체하는 API는 아직 없어 편집 요청에서 보내지 않습니다.
- EXT-006: iCalendar 내보내기와 파일 미리보기/선택 가져오기를 연결했습니다. 중복 파일·일정 경고를 표시하고 명시 선택한 항목만 멱등 키와 함께 저장합니다. unsupported/invalid 항목은 API 오류를 표시하며 성공 처리하지 않습니다.
- AI duplicate: `possible_duplicate` 후보를 경고하고 사용자가 확인하기 전 저장하지 않습니다. 개인 API 키 실패 시 공용 키로 자동 전환하지 않습니다.
- NTF-008: 최근 30일/앞으로 30일 내역을 선택할 수 있고, 내역 API 실패는 채널/환경 설정 실패와 분리해 표시합니다.
- 기존 UX-007 변경사항 이탈 보호, UX-013 날짜·시간·주 시작 설정, 계정 세션 응답 가드, 한국어 모바일 UI를 유지했습니다.

검증: `npm test` 26/26, `npm run build` 통과. `PLAYWRIGHT_PORT=5191` 가짜 API 기반 desktop/mobile Playwright 106/106 통과. 이는 실제 서비스 통합 E2E가 아닙니다. 실제 notify 발송은 수행하지 않았습니다.

잔여: 반복 규칙 교체/예외 편집은 Core API 미제공으로 UI에서 제한됩니다. 공개 API gateway/runtime 설정 반영과 실제 서비스 통합 검증은 운영 환경 작업으로 남습니다.
