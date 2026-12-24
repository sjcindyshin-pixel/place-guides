# 💸 방콕 정산 수첩

지현·동생 2인, 방콕 6박 7일(2026-12-26 ~ 2027-01-01) 정산용 앱입니다.

- 앱: https://sjcindyshin-pixel.github.io/place-guides/bangkok-split/
- 허브 카드: https://sjcindyshin-pixel.github.io/place-guides/ 의 `💸 방콕 정산 수첩`

## 구성

| 구성 | 내용 |
|---|---|
| Google 시트 | `방콕 정산 데이터` — https://docs.google.com/spreadsheets/d/1ALhO-ImiopqpizDNyfgBQJYMEXwVOBnlLDrBJWqqK9E/edit |
| 시트 탭 | `정산내역`(id, ts, day, payer, title, currency, amount, krw, split, source, raw) · `설정`(rate=39, usd=1430) |
| Apps Script | `방콕 정산 동기화` v1.0.0 (실행: 나 / 액세스: 모든 사용자) — 소스 `appsscript.gs` |
| 웹 앱 `/exec` | https://script.google.com/macros/s/AKfycbyIzXfCNbRnjVywgKqVNMEAFD7sGO5wjH-H3Jqku1XjGAhU2hQqAA0WqC-gMsn6T6Oa/exec |

기존 `지출 트래커 데이터`(가계부)와는 시트·스크립트 모두 완전히 분리되어 있습니다.

## API

`GET  ?action=ping` → `{"ok":true,"version":"1.0.0","rate":39}`
`GET  ?action=list` → `{"ok":true,"rate":39,"usd":1430,"items":[...]}`
`POST {"action":"add","payer":"jihyun|sis","currency":"THB|KRW|USD","amount":500,"title":"그랩","day":"12/26","split":"half|mine|settle"}`
— 정산 송금은 `split: "mine"` + 제목 `[정산송금]` 접두어(또는 `split: "settle"`, v1.1.0)로 저장하면 공동 지출 합계에는 빠지고 정산액에서만 차감됩니다. 앱의 `정산 송금` 칩은 이 조합으로 보냅니다.
`POST {"action":"delete","id":"..."}`
`POST {"action":"setRate","rate":39.5}`
`POST {"payer":"jihyun","text":"<카드 승인 문자>"}` — 해외결제가 아니면 `{"ok":true,"skipped":true,"reason":"non_overseas"}`

## 아이폰 단축어

`단축어 → 자동화 → 메시지`(카드 승인 문자 수신) → `URL 콘텐츠 가져오기`

- 방법: `POST`, 요청 본문: JSON, 헤더 `Content-Type: text/plain`
- 지현 폰: `{"payer":"jihyun","text":"단축어 입력"}`
- 동생 폰: `{"payer":"sis","text":"단축어 입력"}`

## 메모

- 환율은 앱 우측 상단 `1฿ = 39원 ✎`에서 바꾸면 `설정` 시트에 저장되고, 앱은 현재 환율로 다시 계산합니다.
- 달러 결제는 `설정` 시트의 `usd`(1430)로 원화 환산합니다.
- 같은 문자를 5분 안에 다시 보내면 중복으로 저장하지 않습니다.
- `setupSheet()`는 시트 탭·헤더·시드 행·설정값을 만들거나 복구합니다. 시트 이름 변경은 Drive 권한이 없어 스크립트에서 되지 않으니 UI에서 바꿔 주세요.
- 스크립트를 고칠 때는 Apps Script 편집기에서 `appsscript.gs` 내용을 붙여 넣고 `배포 → 배포 관리 → 편집 → 버전: 새 버전`으로 올리면 `/exec` 주소는 그대로 유지됩니다.
