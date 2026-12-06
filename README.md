# api-router

Claude Code 모드(mod)입니다. 구독 사용량(5시간·주간·모델별 주간)을 채팅창 위 띠와 대시보드에 보여 주고, 주간 한도가 차 가면 무거운 글 작업을 **내 API 키로 Claude Message Batches API**(반값)에 보냅니다. API 크레딧과 프로모션 크레딧 잔액도 추정해 보여 줍니다.

> **⚠️ 실제 과금 안내**
>
> 이 모드로 API에 보내는 것은 모두 **내 API 키로 실제 과금**됩니다. 프로모션 크레딧을 먼저 쓰고, 다 쓰면 구매한 크레딧에서 빠집니다.
> 라우팅 레벨 3(오퍼레이터 방식)이나 메인 대화 API 전환은 작업 한 시간에 **몇 달러**가 들 수 있습니다.
> 처음에는 **레벨 2**로 시작하고 `delegate`는 `ask`로 두세요.
> 화면의 금액은 추정치입니다. `/api-router sync`로 콘솔 값에 맞춰 바로잡으세요.

![api-router 대시보드](assets/screenshot-dashboard.png)

## 설치

터미널에서 Claude Code를 열고 프롬프트에 입력합니다.

```
/plugin install api-router --marketplace techkwon/api-router
```

`Add marketplace?`에 `y`, 범위는 user(기본)를 고릅니다.

Claude Code 최신 버전 권장(오래된 버전에서는 키 삭제·sync 자동 요청 등 일부 기능이 대체 동작으로 바뀝니다)

최소 Claude Code 엔진 버전은 2.1.335입니다. 그보다 오래된 CLI(예: 2.1.322)에서는 `claude plugin validate`가 `"tool.run" is not an event`로 실패합니다.

셸에서 설치할 때:

```bash
claude plugin install api-router --marketplace techkwon/api-router
```

데스크톱 앱에서는 프롬프트 옆 **+** → Plugins → Add marketplace에 `techkwon/api-router` → Add plugin.

## 처음 설정

1. **API 키:** `/api-router key`로 입력 칸을 열어 Claude Console에서 만든 키를 붙여 넣습니다. 키는 `~/.claude/api-router/key` 파일에만 저장되고 대화에는 남지 않습니다.
2. **잔액:** 콘솔 결제 페이지(platform.claude.com/settings/billing)에 보이는 값을 넣습니다.
   - `/api-router balance <구매 크레딧> [프로모 크레딧]` 예: `/api-router balance 50.00 80.00`
   - 또는 대시보드에서 `b`(콘솔 값 맞추기)
   - 또는 `/api-router sync`: Claude가 콘솔 결제 페이지에서 **구매 크레딧 잔액과 프로모 크레딧(남은 금액·총액·만료일) 숫자만** 읽어 맞춥니다. 로그인이 필요하면 직접 로그인하고, 결제 수단·주소·이름 등 다른 내용은 읽거나 저장하지 않습니다.
3. **프로모션 크레딧이 있으면** `/plugin configure api-router@techkwon`에서 `promoBudget`(지급액), `promoGranted`·`promoExpires`(지급일·만료일)를 넣습니다. 0이면 프로모 부분은 숨겨집니다.

## 사용법

| 명령 | 하는 일 |
|---|---|
| `/api-router` | 대시보드 열기 |
| `/api-router status` | 사용량·잔액 요약 |
| `/api-router on` / `off` / `auto` | API 보내기 켜기·끄기·자동(주간 기준 % 이상이면 켜짐) |
| `/api-router ask [opus\|sonnet\|haiku\|fable] <질문>` | 모델 없이 바로 API 호출 (구독을 다 써도 동작) |
| `/api-router batch [모델] <질문>` | 배치 1건 보내기 |
| `/api-router result <배치 번호>` | 배치 결과 받기 |
| `/api-router sync` | Claude가 브라우저로 콘솔 결제 페이지를 열어 잔액을 맞춤 (숫자만 읽고, 로그인은 직접 합니다) |
| `/api-router level 1` / `2` / `3` | API ON일 때 보낼 양: 큰 글 작업만 / 글 작업+여러 단계 파일 작업(기본) / 오퍼레이터 방식: 코드 작성까지 전부 api-worker로 (대시보드 z·c·v) |
| `/api-router delegate ask` / `auto` / `off` | API ON일 때 파일·명령 작업을 api-worker에 넘기는 방식: 먼저 묻기 / 묻지 않고 넘기기 / 안 넘기기 (대시보드 q·w·e) |
| `/api-router main on` / `off` / `auto` | 이 세션의 메인 대화를 API 키로 보내기 / 구독만 쓰기 / 자동(한도 100%가 되면 API, 초기화되면 구독) |
| `/api-router lang auto` / `ko` / `en` | 표시 언어: 자동 / 한국어 / English (명령 결과, 대시보드, 상태 띠, 키 입력 칸에 모두 적용) |
| `/api-router help` | 명령 목록 보기 |

### 표시 언어

화면과 명령 결과의 언어는 아래 순서로 정해지며, 앞에 있는 것이 이깁니다.

1. `/api-router lang ko` 또는 `en`으로 정한 값 (저장되어 다음 세션에도 유지, `auto`로 되돌림)
2. 플러그인 옵션 `uiLanguage`
3. Claude Code의 언어 설정
4. 시스템 로케일
5. 시간대가 `Asia/Seoul`이면 한국어
6. 그 밖에는 English

모델에게 가는 지시문은 언제나 영어이고, 모델은 사용자의 언어로 답합니다.

### 구독 한도를 다 썼을 때 자동 전환

- **메인 대화:** 5시간 또는 주간 한도가 100%가 되면, 모드가 대화의 각 단계를 내 API 키로 Claude API에 보내고 답을 대신 돌려줍니다. 초기화되면 다음 단계부터 구독으로 돌아옵니다. API ON/OFF 스위치가 OFF면 전환하지 않습니다. 터미널에서는 `API_ROUTER_MAIN=on claude`로 처음부터 API로 시작할 수 있습니다.
- **`api-router:api-worker` 서브에이전트:** 언제나 API 키(Sonnet)로 도는 서브에이전트입니다. 파일 읽기·쓰기·수정과 셸 명령을 쓸 수 있습니다.
- 메인 대화는 API로 갈 때도 Claude Code가 만든 원래 시스템 지시문을 그대로 쓰고, 적응형 생각을 켭니다. 도구는 Read·Write·Edit·Bash·Agent·WebFetch·WebSearch·Skill·TodoWrite입니다(MCP 커넥터 도구는 입력 형식을 알 수 없어 빠짐). api-worker는 Read·Write·Edit·Bash만 씁니다.
- 답은 한 번에 나타나고(글자 단위로 흐르지 않음), 단계마다 대화 전체를 정가로 보내므로(캐시 사용) 긴 대화일수록 비쌉니다.

API 보내기가 켜져 있으면 Claude가 `api-routing` 스킬에 따라 대량 문항 생성·요약·번역 같은 일을 배치 도구로 보냅니다. 꺼져 있으면 모델의 배치 도구는 아무것도 보내지 않습니다.

## 알아 둘 점

- **금액은 추정치입니다.** 응답의 토큰 사용량과 공식 단가로 계산합니다. 가끔 콘솔 값으로 다시 맞추면 오차가 0으로 돌아갑니다.
- **API 키는 암호화하지 않고 저장됩니다.** `~/.claude/api-router/key` 파일(Windows: `%USERPROFILE%\.claude\api-router\key`)에 그대로 들어 있어, 내 계정으로 도는 프로그램은 누구나 읽을 수 있습니다. 지우려면 키 입력 칸(`/api-router key`)에서 지우거나 파일을 삭제하세요. 이 모드용으로 **따로 만든 키**를 쓰고, 문제가 생기면 Console에서 폐기하세요.
- **비공개 사용량 주소를 씁니다.** 모델별 주간 사용량(예: Fable)은 Claude Code의 `/usage`가 쓰는 비공개 주소(`api.anthropic.com/api/oauth/usage`)에서 5분마다 읽습니다. 모드는 토큰을 보지 않고 Claude Code 엔진의 `authorize` 기능으로 인증합니다. 공식 문서에 없는 주소라 바뀔 수 있습니다. 바뀌면 사용량 칸은 "–"로 보이고, 자동 전환은 세션이 직접 읽은 값으로 대신 판단합니다.
- **금액 기록은 컴퓨터마다 하나의 파일에 있습니다.** `~/.claude/api-router/ledger.json`(Windows: `%USERPROFILE%\.claude\api-router\ledger.json`)을 그 컴퓨터의 모든 세션이 함께 씁니다. 다른 컴퓨터는 자기 기록을 따로 가지므로, 맞추려면 `/api-router sync`를 쓰세요.
- 각자 **자기 API 키와 자기 크레딧**으로 쓰세요. 크레딧은 계정 주인만 쓸 수 있고 남에게 넘길 수 없습니다(Anthropic 크레딧 약관).
- Anthropic의 공식 제품이 아닙니다.

## Windows

- 설치 명령은 macOS·Linux와 같습니다.
- Windows에서는 표시 언어가 English로 잡힐 수 있습니다. 한국어로 보려면 `/api-router lang ko`를 입력하세요.
- 경로의 `~`는 `%USERPROFILE%`입니다. 예: `%USERPROFILE%\.claude\api-router\key`
- 상태 띠의 `usage endpoint: …`(한국어는 `사용량 주소: …`)로 사용량 읽기가 되는지 알 수 있습니다.
- 문제는 GitHub Issues에 알려 주세요: https://github.com/techkwon/api-router/issues

## 업데이트

```
/plugin marketplace update techkwon
/plugin update api-router@techkwon
```

그다음 새 세션을 시작하세요.

## 개발

```bash
claude plugin validate .
claude plugin test .
```

아이콘 GIF(`hooks/icons.ts`)는 Codex 이미지 생성으로 그린 그림을 변환한 것입니다.

License: MIT
