# svc-web 구현 기록

## 2026-10-29 최종 상태

- **UX-007 / UX-013**: 일정 편집 중 미저장 변경 보호, 날짜·12/24시간·주 시작 요일 표시 설정을 유지했습니다.
- **SCH-015 / SCH-017 / VIW-006**: bounded 커서 일정 목록, 일·주·월 캘린더, 복제, 선택 항목 원자적 삭제, 반복 미리보기 및 이번 회차/이후 회차 삭제를 연결했습니다. 반복 규칙 자체 교체 및 예외 회차 편집은 Core API가 제공되지 않아 제한됩니다.
- **시간대 / 충돌**: 일정 입력에 IANA 시간대, 종일 날짜 구간, DST fold 선택을 반영하고 revision 기반 If-Match 수정 동작을 유지했습니다. 기존 UTC instant 입력은 지원합니다.
- **EXT-006 / ICS**: `POST /schedules/import/preview` multipart `file` 계약과 `{preview_id, item_ids}` + Idempotency-Key 확인 저장을 연결했습니다. preview는 201과 `{preview_id, expires_at, duplicate_file, events}`, confirm은 201과 `{schedules}` 응답을 확인합니다. 400/409/410/413을 사용자에게 구분해 안내하고, 잘못된 성공 응답은 완료로 취급하지 않습니다. 중복 파일·항목 경고를 표시하며 선택 항목만 저장합니다.
- **AI duplicate / KEY-002**: `possible_duplicate`를 저장 전 사용자 확인으로 처리하고 개인 API 키 오류에서 공용 키로 자동 전환하지 않습니다.
- **NTF-008**: 최근 30일/향후 30일 알림 내역을 조회합니다. 내역 실패는 채널 및 환경 설정 상태와 분리해 표시합니다.
- **인증/세션/알림 설정**: 계정·이메일 확인/변경/복구/삭제, 세션 관리, Telegram 동의·quiet hours·명시적 테스트 알림 UI를 API 계약에 연결했습니다. 실제 알림 발송은 테스트하지 않았습니다.

## 검증

- `npm test`: 26/26 통과.
- `npm run build`: 통과.
- `PLAYWRIGHT_PORT=5191` 가짜 API 기반 desktop/mobile 전체 Playwright: 110/110 통과.
- ICS preview/confirm 계약과 만료·충돌 재시도 테스트를 포함합니다. 실제 서비스 통합 E2E는 수행하지 않았습니다.

## 잔여 요구사항

- Core API 미제공: 기존 반복 규칙 교체 및 예외 회차 편집.
- 운영 환경 반영: API gateway/runtime 설정 반영과 실제 서비스 통합 검증.
- Notify 외부 provider 전송은 운영 설정이 연결되지 않아 실제 발송 검증을 하지 않았습니다.

## 2026-10-29 리마인더 계약 보완

- 일정 생성과 상세 화면은 알림 기능 상태와 채널 목록을 새로 확인하고, 사용자가 연결·인증하고 동의한 Telegram 채널에만 리마인더를 추가합니다. `none` 등 잘못된 채널 값은 보내지 않습니다. 알림 API 장애나 미설정 상태에서도 리마인더 없이 일정 생성과 조회는 계속됩니다.
- 종일 일정 상세는 표시 시간대가 바뀌어도 `start_date`와 종료일 미포함 `end_date`를 그대로 표시합니다. iCalendar 가져오기 출처와 종일 리마인더의 일정 시간대 기준 09:00 발송 기준을 표시합니다.
- 알림 상태를 비동기로 갱신해도 상세 대화상자 키보드 포커스를 유지합니다.
- 검증: `npm test` 26/26, `npm run build` 성공, 가짜 API를 사용한 desktop/mobile Playwright 112/112 성공. 실서비스 통합 E2E 및 실제 알림 발송은 실행하지 않았습니다.
