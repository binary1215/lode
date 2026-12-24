# Lode Agent Core 한국어 문서

[English documentation](../README.md)

## Lode를 막 설치했다면

아래 순서로 읽으세요. 첫 번째만 읽어도 바로 시작할 수 있습니다.

1. [첫 요청](../../README.ko.md#first-request): 실제로 할 일을 그대로 적습니다.
2. [용어집](glossary.md): Lode가 말하는 Project, Session, Checkpoint의 뜻입니다.
3. [대화가 저장하고 돌려받는 것](session-work-context.md): 다음 대화로 무엇이 이어지는지,
   내 클라이언트가 무엇을 지원하는지 알려 줍니다.
4. [Graph Explorer](graph-explorer.md): Lode가 프로젝트에 관해 아는 것을 봅니다.

아직 설치하지 않았다면 [설치](../../README.ko.md#설치)를 보세요. 대화가 사라지거나 압축된 뒤
작업을 이어 가려면 [복구](../../README.ko.md#recovery)를 보세요. 스크립트나 CI에서 쓰려면
[명령줄 실행 방법](#running-the-command-line)을 보세요.

## Lode 사용하기

프로젝트를 맡은 사람이 읽는 문서입니다.

- [사용자 결정 요청: Lode가 남겨 둔 질문](user-decision-requests.md)
- [대화가 저장하고 돌려받는 것, Host별](session-work-context.md)
- [Project 옮기기와 복사](project-portability.md)
- [Notion·Obsidian 작업 문서](work-document-projection.md)
- [이 코드가 왜 있는가: 기록된 이유와 변경 전후](context-lineage.md)
- [브라우저에서 그래프 보기](graph-explorer.md)
- [제품 그래프 쓰는 법](product-graph-usage.md)
- [검토된 제품 의미 준비하기(Product 온보딩)](onboarding.md)
- [독립 검토와 병렬 작업](role-coordination.md)
- [같은 Project의 대화끼리 주고받는 메시지](conversation-messaging.md)
- [작업에 쓸 맥락 골라 묶기](context-compiler.md)
- [작업 파일을 저장하는 곳](artifact-storage.md)

## 설치와 운영

설치하고 업데이트하고 정리하는 사람이 읽는 문서입니다.

- [Codex 마켓플레이스](codex-marketplace.md)
- [Claude Code 마켓플레이스](claude-marketplace.md)
- [저장된 스냅샷: 형식, 크기, 정리](snapshot-storage.md)
- [이전 온보딩 기록: 별도 migrator](onboarding-migrator.md)

작업별 명령 예시: [맥락 준비](context-compiler.md#context-examples),
[Product 설정](onboarding.md#product-cli-examples).

## 찾아보기

- [용어집](glossary.md)
- [MCP 도구와 폐기 예정 이름](mcp-surface.md)
- [제품 그래프: 노드 종류, 연결, 규칙](product-graph.md)

## Lode를 고칠 때

Lode의 코드를 고치는 사람이 읽는, 코드가 지키는 계약입니다.

### 기초

- [아키텍처](architecture.md)
- [헌법](lode-constitution.md)
- [권한 평면](authority-plane-contract.md)
- [검증 증거와 한계](verification-evidence.md)

### Session, 복구, 실행

- [복구, Session 선택, World 상태](recovery-state-separation.md)
- [대화 압축 복구](compaction-recovery.md)
- [Session 복원과 검토된 결과](session-recovery.md)
- [실행 계보와 Run](execution-lineage.md)
- [Worker Admission](worker-admission.md)
- [제한된 worker wave](bounded-worker-wave.md)
- [Worker 맥락과 통합](worker-context-integration.md)
- [런타임 어댑터](runtime-adapters.md)
- [런타임 상태 증거](runtime-state.md)
- [Compute 어댑터](compute-adapter.md)

### World와 그래프

- [그래프 탐색과 독립 Session](graph-discovery.md)
- [World Model](world-model.md)
- [증분 갱신](incremental-refresh.md)
- [갱신 트리거](refresh-trigger.md)
- [갱신 뒤의 Markdown](post-refresh-projection.md)
- [시간 출처](temporal-provenance.md)
- [그래프 프로젝션 어댑터](graph-projection-adapter.md)

### 제품, 관찰, 문서

- [Product Model](product-model.md)
- [Product Operating Loop](product-operating-loop.md)
- [Feature 매핑](feature-mapping.md)
- [ChangeSet과 검토된 영향](change-sets.md)
- [Conformance 재정](conformance-reconciliation.md)
- [Observation과 어댑터](observation-adapters.md)
- [전달 관측](delivery-observation.md)
- [릴리스 관측](release-observation.md)
- [문서 프로젝션 어댑터](document-projection-adapter.md)
- [문서 변경 검토](document-change-review.md)

## 기록

적힌 날짜나 버전의 측정, 비교, 설계입니다. 위의 문서보다 우선하지 않습니다.

- [원본 HEAD Core 비교](original-head-core-comparison.md)
- [거절 코드 감사](reason-code-audit.md)
- [규칙 표면 감사](rule-surface-audit.md)
- [fast path 설계](performance-fast-path-design.md)
- [GraphDB Brief v4](Lode_GraphDB_Brief_v4.md)

<a id="command-reference"></a>

## CLI, 자동화와 고급 설정

일반 사용자는 [README의 첫 요청](../../README.ko.md#first-request)처럼 자기 작업을 말하면 됩니다. CLI는 스크립트, CI, 오프라인 복구나
Host 연동에서 안내 대화 없이 같은 결정론적 Core 동작을 실행할 때 사용합니다.

<a id="running-the-command-line"></a>

### 명령줄 실행 방법

문서의 모든 예시는 `lode-agent <command>`로 적습니다. 실제로 실행하는 방법은 Lode를 어떻게
설치했는지에 따라 다릅니다.

| 설치 방법 | 실행 |
| --- | --- |
| `scripts/install.ps1`이나 `scripts/install.sh` | 런처가 있는 폴더가 PATH에 있으면 적힌 대로 `lode-agent <command>`. 그 폴더는 `~/.local/bin`이거나 `--bin-dir` 또는 `LODE_AGENT_BIN_DIR`로 정한 폴더이며, 설치 스크립트는 PATH를 바꾸지 않습니다 |
| Codex나 Claude Code 마켓플레이스 | `node "<plugin-root>/scripts/lode.mjs" <command>`. 런처가 없습니다 |
| 설치하지 않고 받은 소스 폴더 | 그 폴더에서 `node scripts/lode.mjs <command>` |

`<plugin-root>`는 설치된 플러그인 폴더입니다. 대화에서 Lode의 상태를 물으면 답에 이 폴더가
나옵니다(`pluginFolder`). 마켓플레이스 업데이트로 플러그인 폴더가 바뀔 수 있으니 업데이트한
뒤에는 다시 확인하세요.

Lode가 직접 알려 주는 명령은 그 명령을 알려 준 Lode에 맞춰 적습니다. 짧은 이름이 같은
Lode를 실행하면 `lode-agent <command>`로, 아니면 플러그인 폴더를 채운 `node` 형태로
적습니다. 긴 글에서는 짧은 이름을 그대로 쓰고, 대신 입력할 내용을 `Command:` 뒤에 한 번
적기도 합니다. 다음은 알아 둘 한계입니다.

- Lode는 프로세스마다 한 번, 그 프로세스의 PATH에서 `lode-agent`를 찾습니다. 확실하지
  않으면 `node` 형태로 적습니다. 사용하는 셸의 PATH가 다르거나 같은 이름의 alias가 있는
  경우, cmd.exe가 현재 폴더를 먼저 찾는 경우는 알지 못합니다.
- 열려 있는 대화는 처음에 정한 표기를 계속 씁니다. 업그레이드한 뒤에는 그 대화의
  `lode-agent`가 새 릴리스를 실행합니다. 제거한 뒤이거나 그사이 다른 `lode-agent`가
  PATH에서 앞에 놓였다면, 그 다른 프로그램을 실행하거나 아무것도 실행하지 않습니다.
- 명령은 POSIX 셸에 맞춰 적고, Windows에서는 Git Bash와 PowerShell에 맞춰 적습니다.
  폴더 이름에 `%`, `$`, `!`, 백틱이나 둥근 큰따옴표가 있으면 cmd.exe에서는 명령이 잘못될 수
  있습니다.
- Windows에는 모든 셸에서 맞게 읽히도록 적을 수 없는 폴더 이름이 있습니다. `$`와 `&`가 함께
  든 이름이 그렇습니다. 이때는 명령에 `<plugin-root>`나 `<path>` 같은 자리 표시가 나오므로
  폴더를 직접 넣으세요.
- Lode가 Project에 저장하는 글과 공유용 사본에 넣는 글은 이 컴퓨터의 폴더를 담지 않도록
  짧은 이름만 씁니다. Explorer 화면의 일부 글도 짧은 이름만 씁니다.

자주 쓰는 명령은 `lode-agent help`, 거의 모든 명령은 `lode-agent help-all`로 볼 수
있습니다. 관리형 실행을 바꾸는 명령은 `lode-agent managed <command>`로 적으며,
`lode-agent managed help-all`은 이 명령까지 보여 줍니다. 이전 HEAD 패키지에서는 이름이
`head-agent`와 `scripts/head.mjs`입니다.

### Project를 준비하고 상태 보기

기본 경로는 공급자 중립 Lode 헌법과 고정 Project/Session 복구 앵커만
초기화합니다.

```powershell
lode-agent init C:\path\to\project --runtime claude,codex,opencode
```

이 경로는 ID를 보존하고 가능한 기존 관측 자료의 경량 색인을 갱신하면서
`core_ready`를 반환합니다. 제품 의미 추론, 관리 World 구성과 문서 거버넌스는
선택 사항으로 남습니다. 같은 범위 제한 상태는 언제든 확인할
수 있습니다.

```powershell
lode-agent status C:\path\to\project
```

정상 상태는 한 줄("Lode is ready — continue the task.")로 시작하고, 해당하는 알림마다
한 줄씩 더한 뒤, 답한 플러그인의 폴더를 보여 줍니다. 쓰지 않은 루트 지시 파일이나 달라진 관리
파일 같은 알림이라 보통 두 줄에서 일곱 줄입니다. 이 폴더가 [명령줄 실행 방법](#running-the-command-line)의 `<plugin-root>`입니다.
Project에 다른 폴더가 기록되어 있으면 상태를 더 자세히 보여 주면서 한 줄을 더해 그 폴더를 알리고,
할 일을 `Attention` 아래에 적습니다. `--json`에서는 두 폴더가 `pluginFolder`에 있습니다.
플러그인을 업데이트한 뒤 Project를 resume하기 전까지 그렇습니다. 두 Host가 플러그인 복사본을
따로 가지고 있을 때도 한쪽에서는 계속 그런데, 이때는 할 일이 없습니다. Project는 폴더를 하나만 기록하며, 다른 Host에서 resume하면 그 기록과 Lode가 Project에 쓴 MCP 파일이 바뀝니다.
옮긴 Project는 resume을 적은 여섯 줄을 보여 줍니다. 예외가 있으면 담당 주체, 이유, 영향을 받는
작업과 다음 행동을 표시합니다. `doctor` 또는 `--json`에서는 Core, 선택적 Product
관리, Context 준비도, 실행 중인 CLI·라이브러리와 구성된 패키지의 버전, 기술
세부 정보를 확인할 수 있습니다. 이 패키지 조회만으로 Host 도구 로딩을 확인하지는
않습니다. 구조화된 결과는 `readiness.core`, `readiness.product`,
`readiness.context`를 나누어 보여주고, 지금 수행할 `nextAction` 하나와 선택 기능의
실제 선행조건을 표시합니다. Product는 `available-not-activated`, 관리형 bounded
worker는 `requires-session-or-run-authorization`으로 표시됩니다. 일반 독립 검토는
현재 Host의 위임을 쓰며, 워커 수만으로 Run을 요구하지 않습니다. 이 조회 결과는
저장하지 않으며 Product 활성화, Run 생성, 권한 부여나 드리프트 복구를 일으키지
않습니다. `profile`은 한 번의 초기화·재개 범위를 선택하는 값이며 숨은 프로젝트
모드가 아닙니다.

`--runtime`에는 Project를 함께 쓸 Host를 적습니다. 나중에 Host를 더하려면 그 Host를 적어
Project를 resume합니다.

```powershell
lode-agent resume C:\path\to\project --add-runtime claude
```

대화에서는 추가해 달라고 말하면 됩니다. 도구 `lode_project_initialize_or_resume`에
같은 Host를 `add_runtime`으로 넘깁니다.

목록에 Host 하나를 더하고, 없는 파일만 만듭니다. 플러그인이 이미 Project에 연결되어 있지
않으면 Claude Code용 `.mcp.json`을 만들고, `--write-root-instructions`를 함께 쓰면 루트
지시 파일도 만듭니다. 이미 있는 루트 파일과 Project 밖의 설정은 바꾸지 않습니다. 이미 목록에
있는 Host를 적으면 아무것도 더하지 않고 그렇다고 알려 줍니다. Host를 더하는 일은
`--profile product`나 `--instruction-integration` 없이 단독 단계로 실행하세요. 함께 쓰면
거절하고 아무것도 바꾸지 않습니다. Host를 빼는 단계는 없습니다.

옮기거나 복사하거나 가져온 Project에 Lode가 그 뒤 Host나 루트 파일을 더했다면
0.3.0-beta.146 이하 버전은 그 Project를 읽지 못합니다. 거절할 뿐 아무것도 바꾸지 않습니다.
한 PC에서 두 Host의 플러그인 버전이 다르면 둘 다 먼저 업데이트하세요.

목록에 없는 Host에서도 Project 작업은 계속할 수 있습니다. Claude Code나 Codex가 그런
Project의 상태를 물으면, 무엇이 다르고 어떻게 더하는지 한 문장(`hostSetup`)으로 알려
줍니다. OpenCode와 명령줄에서는 어느 Host가 묻는지 알 수 없어 이 문장이 나오지 않습니다.

CLI `resume`은 있는 Project를 재개할 뿐 아무것도 만들지 않습니다. `.lode`가 없는
폴더에서는 거절하고 `init`을 알려 줍니다. `init`과 MCP 도구
`lode_project_initialize_or_resume`은 여전히 Project를 만듭니다. 명령이 읽지 않는
CLI 옵션이나 도구 스키마에 없는 MCP 인자는 그 이름과, 가까운 것이 있으면 맞는
철자를 적어 거절하고 아무것도 실행하지 않습니다.

아직 저장된 것이 없는 상태에서 대화를 시작하면 Lode는 빈 맥락 대신 한 문장만 전달합니다.
`LODE_AGENT_OPERATIONAL_STATE_ROOT`와 옛 이름 `HEAD_AGENT_OPERATIONAL_STATE_ROOT`가 서로
다른 폴더를 가리키면 Lode는 메모리와 그 대화의 상태를 읽지 않으며, 시작할 때 그 사실과
지울 이름을 알려 줍니다.

최상위 상태는 `core_ready`, `product_evidence_required`, `product_review_required`,
`product_ready`, `product_refresh_required`, `core_drifted` 중 하나입니다. 세부 온보딩
상태는 `readiness.product.onboardingStatus`에 남습니다.
