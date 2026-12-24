> 이 문서는 영어 원문 [`incremental-refresh.md`](../incremental-refresh.md)의 한국어 번역입니다.

# 관찰 상태의 증분 새로 고침

상태: 명시적 새로 고침, 디바운스된 파일시스템/CI 수집, 선택형 새로 고침 후 Markdown 프로젝션 활성화

프로토콜 버전: `0.2.0`; 다이제스트가 검증된 `0.1.0` 요청과 영수증도 계속 읽을 수 있음

## 목적

증분 새로 고침은 watcher, compute backend, graph 또는 document에 Product Canon에 대한 권한을 부여하지 않으면서 관찰된 프로젝트 상태를 재구성합니다. 이제 수동 트리거, 디바운스된 파일시스템 트리거, 구조화된 CI 트리거가 모두 동일한 검증된 새로 고침 파이프라인으로 들어갑니다.

현재 활성 파이프라인은 다음과 같습니다.

```text
manual request or verified RefreshTriggerBatch
  -> exclusive project World Model writer lease
  -> verified current World Model
  -> content-derived IncrementalRefreshRequest
  -> rediscover every eligible file
  -> re-read and byte-hash a file unless the stat taken before the read still matches the stat taken after it and that agreed stat matches the last verified scan; only that agreed pair reuses the verified digest and analysis
  -> re-read a file whose modification time has no sub-second part until two seconds have passed since that time (a filesystem that keeps whole seconds can hide a second write inside one tick)
  -> when those agreed stats and the non-snapshot inputs are unchanged, keep the published World and Graph instead of rebuilding them
  -> the non-snapshot inputs are the project store outside snapshots and the local git head and refs, as they were before the scan and the build read anything: a record saved or a commit made while a refresh runs is seen by the next refresh
  -> a full refresh that finds nothing changed renews that record; a different plugin or analysis version takes the full path once
  -> a caller that supplies its own store, projection, history, runtime-state or scan source always takes the full path
  -> the fast path also requires the snapshot files (whole files, bundles, the git snapshot store) to be as they were when the current World was last written or verified, and the files the scan skips (links, unsupported types, over-size files, excluded folders) to match the World's skipped counters; otherwise the full path reads the snapshot and reports what it finds
  -> the first refresh of a store whose pointers predate minimumReader upgrades the pointers and keeps the published World when only these still match: the recorded source file paths and digests, the git head (status, commit, ref) and the Product Model canon hash. It does not compare other store records (Sessions, work records, direction, runs, observations), other git refs or history, the skipped-file counters, the source scope or runtime state; it writes no fast-path record, so the next refresh takes the full path and sees a change there
  -> reuse analysis only for digest-identical verified files
  -> validate one complete RepositoryScanResult
  -> preview a child SourceSnapshot and GraphSnapshot and build the refresh receipt from that preview
  -> persist the refresh request, then publish the World only when its id is the preview id
  -> persist an immutable IncrementalRefreshReceipt after the published World matches that receipt
  -> advance the refresh receipt pointer
  -> evaluate a separate PostRefreshProjectionPolicy
  -> persist an immutable PostRefreshProjectionReceipt
```

파일시스템 및 CI adapter는 변경된 파일의 진실을 제공하지 않습니다. 이들은 전체 검색 및 hashing 파이프라인을 실행하게 하는 범위가 한정된 증거를 제공합니다. 새로 고침 core 자체는 문서를 게시하지 않습니다. 별도의 안전한 기본 수동 정책이 새로 고침 성공 후 결정론적 Markdown을 다시 생성할 수 있습니다. [`refresh-trigger.md`](refresh-trigger.md)와 [`post-refresh-projection.md`](post-refresh-projection.md)를 참조하세요.

## 권한 경계

새로 고침은 다음과 같은 관찰된 사실을 업데이트할 수 있습니다.

- 파일 콘텐츠 다이제스트 및 분류;
- 휴리스틱 symbol, import, dependency, binding, call;
- 불변 File, Symbol, Test revision;
- SourceSnapshot, GraphSnapshot, World Model materialization;
- 이미 검증된 adapter를 통해 제공된 읽기 전용 runtime observation.

새로 고침은 다음을 수행할 수 없습니다.

- Feature, Capability, Requirement, Constraint, Decision 또는 기타 Product Canon 변경;
- Feature mapping, Change impact, onboarding candidate 또는 document change 수락;
- instruction, promotion, canon-mutation 또는 control authority 부여;
- 기존 World Model, SourceSnapshot, revision, Capsule, contract, Run 또는 ResultPacket 재작성;
- 활성 Run에 고정된 ContextCapsule 교체;
- document publication을 Canon, promotion, instruction 또는 active-Run mutation authority로 사용.

명시적인 새로 고침 후 운영 정책은 World Model 전환 검증이 끝난 뒤에만 Markdown을 게시할 수 있습니다. 편집되었거나 관리되지 않는 view는 보존되고, 현재 편집 내용은 base graph에 대한 비권위적 candidate로 캡처되며, projection 실패는 검증된 World Model pointer를 롤백하지 않습니다. 자동 Obsidian 및 Notion publication은 계속 유예됩니다.

graph는 계속 재구축 가능한 projection입니다. Git과 GraphDB는 선택 사항이며 새로 고침 identity, ancestry 또는 recovery에 필요하지 않습니다.

## 변경 파일 재사용 경계

증분이라는 말은 timestamp나 watcher hint를 신뢰한다는 뜻이 아니라 semantic analysis를 재사용한다는 뜻입니다. 모든 대상 path를 다시 검색하고 모든 대상 파일을 읽으며, `repository.scan.v1`과 동일한 한도 아래 raw byte를 SHA-256으로 hashing합니다.

이전 analysis는 다이제스트가 검증된 이전 scan과 다음 항목이 모두 일치할 때만 재사용됩니다.

- 정규화된 상대 path;
- raw-byte digest;
- byte length;
- classification;
- language;
- repository-scan 및 source-analysis protocol version.

변경되거나 추가된 파일은 JavaScript reference semantics로 분석합니다. 제거된 path는 완전한 이전/이후 path set에서 탐지합니다. 최종 `RepositoryScanResult`는 기존 `repository.scan.v1` schema와 identity를 사용하므로, conforming full scan과 incremental scan은 동일한 result, result digest, semantic graph 및 World Model input을 생성합니다.

reuse count, analyzed path, backend name 및 execution mode는 운영 진단 정보입니다. 이들은 repository-scan, World Model, SourceSnapshot, GraphSnapshot, ContextCapsule, request 또는 receipt의 semantic identity에 참여하지 않습니다.

## 요청 계약

`IncrementalRefreshRequest`는 다음 항목을 결속합니다.

- project identity;
- 정확한 base World Model 및 SourceSnapshot identity;
- trigger kind 및 정렬된 evidence identity;
- 발견된 change 또는 정확히 정렬된 changed-path expectation 중 하나;
- 선택적인 명시적 추가 SourceSnapshot parent;
- 거짓으로 설정된 instruction, promotion 및 canon-mutation authority.

명시적 CLI는 `trigger.kind: manual`을 내보냅니다. 활성 filesystem watcher와 structured CI ingestion은 `filesystem` 및 `ci`를 내보내며, 각 요청은 정확히 하나의 불변 `RefreshTriggerBatch`를 evidence로 지정합니다. `change-set`과 `runtime-observation`은 이후의 검증된 adapter를 위해 계속 예약되어 있습니다. event path는 hint일 뿐이며 exact change expectation이 되지 않습니다.

exact changed-path expectation은 관찰된 added, changed, removed path의 합집합이 다를 경우 World Model pointer를 변경하기 전에 실패합니다.

## Snapshot 및 revision ancestry

관찰된 input이나 canonical input이 변경되지 않았고 새로운 명시적 parent도 제공되지 않았다면, 새로 고침은 `unchanged` receipt를 기록하고 현재 World Model 및 SourceSnapshot identity를 유지합니다.

새로 고침이 필요한 경우:

- 검증된 현재 SourceSnapshot이 자동으로 parent가 됩니다;
- 선택적인 명시적 추가 parent는 정렬되고 중복 제거됩니다;
- 변경되지 않은 logical entity는 기존 revision identity와 parent set을 유지합니다;
- 변경된 logical entity는 이전 current revision을 parent로 삼는 새 revision을 생성합니다;
- 새 entity는 revision parent 없이 시작합니다;
- 제거된 entity는 다음 current projection에는 없지만 이전 immutable snapshot에서는 계속 참조할 수 있습니다.

이는 자동 merge 또는 conflict resolution을 구현하지 않으면서 multiple-parent DAG 형태를 지원합니다.

## 활성 실행의 drift

활성 Run은 새로 고침으로 중지되거나 변경되지 않습니다. 해당 Run record, ExecutionContract, WholePlanSnapshot 및 ContextCapsule은 고정된 상태로 유지됩니다. receipt는 다음 항목을 기록합니다.

- Run, plan, contract 및 Capsule identity;
- 존재하는 경우 Capsule에 고정된 SourceSnapshot;
- 새로 고친 SourceSnapshot;
- drift 존재 여부;
- 필요한 Lode 선택: 고정된 input으로 계속 진행, 재컴파일, 수정 또는 취소.

Run은 World가 생기기 전에도 시작할 수 있습니다. 그런 Run의 Capsule에는 SourceSnapshot이 없어 비교할 것이 없습니다. 이때 `pinnedSourceSnapshotId`는 null이고, 그 Run에 없던 World가 지금은 있으므로 `driftDetected`는 true입니다.

pending ResultPacket도 마찬가지로 Fresh Lode review를 위해 동결된 상태로 유지됩니다. 새로 고침은 이 결과에 대해서는 아무것도 비교하지 않습니다. 고정된 identity 두 개는 모두 null이고, 바뀐 것이 없어도 `driftDetected`는 항상 true입니다. 새로 고침 evidence는 review에 정보를 제공할 수 있지만 result 또는 그 result가 수락한 execution input을 재작성할 수 없습니다.

## 불변 아티팩트

로컬 reference implementation은 다음 위치에 저장합니다.

```text
.lode/refresh/requests/incremental-refresh-request-*.json
.lode/refresh/receipts/incremental-refresh-receipt-*.json
.lode/refresh/current.json
.lode/refresh/triggers/batches/refresh-trigger-batch-*.json
.lode/refresh/triggers/deliveries/refresh-trigger-delivery-*.json
.lode/refresh/triggers/current.json
.lode/document-projection/post-refresh/policies/post-refresh-projection-policy-*.json
.lode/document-projection/post-refresh/receipts/post-refresh-projection-receipt-*.json
.lode/document-projection/post-refresh/current-policy.json
.lode/document-projection/post-refresh/current.json
```

request와 receipt는 콘텐츠에서 파생되는 불변 아티팩트입니다. current file은 다이제스트가 검증된 교체 가능 pointer입니다. 이후의 full index 또는 refresh로 최신 receipt가 stale 상태가 될 수 있지만 그 역사적 증거가 무효화되지는 않습니다.

`refresh/`에는 다른 두 종류의 파일도 있습니다. `refresh/file-stat-cache.json`과 `refresh/input-generation.json`은 캐시입니다. 지우면 다음 refresh가 한 번 full path를 탈 뿐입니다. `refresh/retention-releases/retention-release-*.json`은 보존 창을 쓴 storage GC가 남긴 release 기록입니다([snapshot storage](snapshot-storage.md) 참고). 캐시가 아니며 지우면 안 됩니다. 하나를 지워도 저장된 것은 바뀌지 않지만, 그 기록이 다루던 역사가 다시 손상된 것처럼 보입니다. 예전 receipt를 `world-refresh-read`로 읽으면 World가 release된 것이 아니라 없는 것으로 나오고, 보존 창 없는 storage GC는 참조 범위가 불완전하다고 보고하며 역사가 정리될 때까지 아무것도 지우지 않습니다.

## CLI 및 MCP

```powershell
node scripts/lode.mjs world-refresh <project>
node scripts/lode.mjs world-refresh <project> --expect-changed src/a.mjs,src/b.mjs
node scripts/lode.mjs world-refresh-status <project>
node scripts/lode.mjs world-refresh-read <project> --receipt incremental-refresh-receipt-<24-hex>
node scripts/lode.mjs world-refresh-events <project> --input refresh-events.json
node scripts/lode.mjs world-refresh-watch <project> --debounce-ms 350 --max-events 1024
node scripts/lode.mjs world-refresh-trigger-status <project>
node scripts/lode.mjs world-refresh-trigger-read <project> --delivery refresh-trigger-delivery-<24-hex>
node scripts/lode.mjs world-docs-policy-set <project> --input post-refresh-policy.json
node scripts/lode.mjs world-docs-policy-status <project>
node scripts/lode.mjs world-docs-refresh-status <project>
node scripts/lode.mjs world-docs-refresh-read <project> --receipt post-refresh-projection-receipt-<24-hex>
```

`--trigger-evidence`는 정렬된 evidence identity를 추가합니다. `--parent-snapshot`은 추가 SourceSnapshot parent를 선언하며, merge를 요청하거나 수행하지 않습니다.

읽기 전용 MCP는 다음을 노출합니다.

- `lode_projection` (`incremental_refresh_status`);
- `lode_projection` (`incremental_refresh_receipt`);
- `lode_projection` (`refresh_trigger_status`);
- `lode_projection` (`refresh_trigger_delivery`);
- `lode_projection` (`post_refresh_projection_status`);
- `lode_projection` (`post_refresh_projection_receipt`).

대화에서는 `lode_world` (`refresh`)로 새로 고침을 시작할 수 있습니다. 다음 절에서 설명합니다.

## 대화에서 새로 고치기

`lode_world` (`refresh`)는 두 명령이 하는 일을 합니다. World가 있으면 `world-refresh`와 같은 규칙, 같은 거절, 같은 영수증으로 새로 고칩니다. World가 없으면 `world-index`처럼 새로 만들고 `rebuilt`라고 답합니다. 새로 만들 때는 새로 고침 영수증을 쓰지 않습니다. 선택 입력 세 가지는 명령과 같습니다. 바뀌었다고 예상하는 정확한 경로, 트리거 근거, 추가 부모 스냅샷이며, World가 있을 때만 쓸 수 있습니다. 하위 에이전트는 이 작업을 호출할 수 없습니다.

큰 저장소에서는 새로 고침이 몇 분 걸릴 수 있습니다. 그래서 별도 프로세스에서 실행하며, 그동안 다른 Lode 도구를 계속 쓸 수 있습니다. 호출은 최대 45초 기다립니다. 이 값은 Lode가 정한 것으로, Codex가 기본 설정에서 도구 호출을 끝내는 60초보다 짧게 잡았습니다. Claude Code와 OpenCode는 몇 시간까지 허용합니다. 답은 다음 중 하나입니다.

| 상태 | 뜻 |
| --- | --- |
| `refreshed` | 바뀐 것이 있었고 이제 World가 최신입니다. 답에 영수증이 있습니다. 경로 목록이 아주 길면 목록만 빠집니다(표 아래 설명). |
| `unchanged` | 바뀐 것이 없었습니다. 답에 영수증이 있습니다. |
| `rebuilt` | World가 없어서 새로 만들었습니다. |
| `running` | 아직 끝나지 않았습니다. 대화를 계속하다가 나중에 `lode_projection` (`incremental_refresh_status`)로 어떻게 끝났는지 확인하세요. |

영수증에는 바뀐 경로가 모두 들어 있습니다. 답이 64 Ki자(65,536자)보다 길어지면 그 경로만 뺍니다. 이때 `receipt`에는 `observedChanges`가 없고, `leftOut`에 추가·변경·삭제된 경로의 개수와 그 경로를 읽는 방법이 있습니다. 나머지는 그대로 있습니다. 예를 들어 `executionDrift`는 진행 중인 작업이나 기다리는 검토를 살펴야 하는지 알려 줍니다. 빠진 경로는 `lode_projection` (`incremental_refresh_receipt`)이나 명령줄의 `world-refresh-read`로 읽습니다. 영수증 자체에는 길이 제한이 없습니다. 아주 긴 영수증은 Host에 따라 대화에서 받지 못할 수 있으니, 그때는 명령줄에서 읽으세요. 상태 답도 같은 방식으로 줄입니다. 새로 고침은 끝까지 마친 것이며, 저장된 영수증에는 빠진 것이 없습니다.

상태 작업과 명령줄의 `world-refresh-status`는 다음 중 하나로 답합니다.

| 상태 | 뜻 |
| --- | --- |
| `current` | World가 마지막 영수증의 World이고, 그 바탕이 된 것도 그 뒤로 바뀌지 않았습니다. |
| `stale` | World의 바탕이 된 파일, Git 상태, Session 상태 등이 그 뒤에 바뀌었거나, 나중에 만든 World가 마지막 영수증의 World를 대신했습니다. |
| `not-refreshed` | World는 있지만 만들기만 하고 새로 고친 적이 없어 영수증이 없습니다. |
| `not-built` | World가 없습니다. 마지막 실행이 어떻게 끝났는지도 알 때 이렇게 답합니다. 모르면 `WORLD_MODEL_NOT_BUILT` 같은 이유와 함께 읽기를 거절합니다. |
| `running` | 누가 시작했든 새로 고침이나 새로 만들기가 진행 중입니다. 결과는 아직 모르며, 두 번째 요청은 `REFRESH_WRITER_BUSY`로 거절됩니다. |

마지막 실행이 어떻게 끝났는지 알 수 있으면 `lastRun`에 함께 나옵니다.

- `finished` 또는 `failed`: 대화에서 시작한 마지막 새로 고침입니다. 이후 다른 새로 고침이나 새로 만들기가 끝나면 더는 나오지 않습니다.
- `ended-without-receipt`: 일을 마치기 전에 프로세스가 끝났습니다. 복구할 것은 없으며 새로 고침을 다시 시작하면 됩니다.
- `held-under-another-computer-name`: 잠금에 적힌 이름이 이 컴퓨터의 이름과 다릅니다. 그 새로 고침이 아직 진행 중인지는 알 수 없으며, 잠금이 있는 동안 이 컴퓨터의 새로 고침은 `REFRESH_WRITER_BUSY`로 거절됩니다.

Lode는 컴퓨터를 이름으로만 구분합니다. 그래서 마지막 경우는 여러 컴퓨터가 함께 쓰는 프로젝트 폴더, 새로 고침 중에 복사한 폴더, 잠금이 남은 채로 이 컴퓨터의 이름을 바꾼 뒤에 생깁니다. 이름이 같은 두 컴퓨터는 한 대로 봅니다. 다른 컴퓨터에서 새로 고침이 아직 진행 중이면 끝날 때까지 기다리세요. 이런 잠금을 지우는 Lode 작업은 없습니다. 어느 컴퓨터도 이 프로젝트를 새로 고치고 있지 않다고 확신할 때, 프로젝트의 Lode 폴더(`.lode`)에 있는 `refresh/writer.lock` 폴더를 직접 지우세요. World와 영수증은 그 안에 없습니다.

새로 고침이 어떻게 끝났는지는 실행한 컴퓨터에서만 알 수 있습니다. 다른 컴퓨터에서 보면 실패한 새로 고침은 시작한 적이 없는 것처럼 보이고, 중단된 새로 고침은 폴더에 잠금이 있을 때 그 잠금만 보입니다. `finished`와 `failed`는 프로젝트 밖에 있는 Lode의 로컬 상태 폴더에 기록하므로 그 폴더를 비우면 사라집니다. 중단된 새로 고침은 프로젝트에 남긴 잠금으로 알기 때문에 그 뒤에도 알려 줍니다. World와 저장된 영수증에는 영향이 없습니다.

Windows에서는 대화의 서버가 끝나면 새로 고침도 끝납니다. 예를 들어 앱을 닫을 때입니다. Linux와 macOS에서는 앱이 서버가 시작한 프로세스를 모두 끝내지 않는 한 계속됩니다. 중단된 새로 고침은 중단된 명령과 같은 상태를 남기고, 같은 컴퓨터의 다음 새로 고침이 그 잠금을 이어받습니다.

프로젝트 상태는 Product 온보딩이 준비된 프로젝트에서만 새로 고침을 안내합니다. 다른 프로젝트에서는 World가 없거나 오래되었다는 말을 하지 않지만, 새로 고침은 똑같이 동작합니다.

## 저장된 World를 얼마나 자주 검사하는가

모든 것이 지난번 새로 고침이 끝난 때와 같으면, 새로 고침은 이 문서 맨 앞의 "목적"에서 설명한 빠른 경로로 끝납니다. 이때는 저장된 World를 읽지 않습니다. 스냅샷 파일의 이름, 크기, 시각을 World를 마지막으로 저장하거나 검증했을 때의 기록과 비교할 뿐입니다. 그래서 크기와 시각이 그대로인 손상은 이런 새로 고침이 알아채지 못합니다.

그 밖의 새로 고침은 여러 단계에서 저장된 World를 사용합니다. 전체를 읽고 검증하는 것은 한 번입니다. 그다음 단계부터는 파일의 크기와 시각이 어떻든 저장된 파일을 다시 읽어 검증했을 때의 digest와 비교합니다. 하나라도 다르거나 새로 고침이 잠금을 잃었으면, 그 단계에서 전체를 다시 읽고 검증하며 손상된 것은 거절합니다. 새 World는 저장한 뒤 항상 다시 읽어 검증합니다.

검증한 결과는 새로 고침이 끝나면 버립니다. 빠른 경로로 끝나지 않는 다음 새로 고침과 World를 읽는 다른 모든 작업은 전체를 다시 검증합니다. 새로 고침 상태를 읽을 때도 그 읽기 한 번 안에서 같은 방식을 씁니다.

다음 World는 단계마다 전체를 검증합니다.

- **Git 스냅샷 저장소에 있는 World.**
- **이 Project의 폴더로 알려지지 않은 폴더에서 기록된 World.** 복사본을 받아들인 Project가 그렇습니다. Lode가 기록한 이동이라면 이전 폴더도 이 Project의 폴더로 압니다.
- **사용자 지정 저장소 어댑터의 World.** Lode의 파일 저장소가 아닌 모든 어댑터 객체를 말합니다. 그 클래스를 확장한 것과, 그 클래스의 객체에서 메서드를 바꾼 것도 포함합니다.

새로 고침은 새 World로 포인터를 옮기기 직전에 두 가지를 한 번 더 비교합니다.

- **현재 World를 가리키는 포인터.** 새로 고침이 바탕으로 삼은 World가 아닌 다른 World를 가리키거나, 새 World를 저장하는 동안 다른 식으로 다시 쓰였으면 `REFRESH_POINTER_CONFLICT`로 끝납니다. 변경을 찾지 못한 새로 고침도 receipt를 쓰기 전에 포인터를 비교합니다. 거절하지 않는 변경이 두 가지 있습니다. 새로 고침이 바탕으로 삼을 World를 정하기 전, 맨 처음에 바뀐 포인터는 그대로 받아들여 바뀐 World에서 시작합니다. 스캔하는 동안 다시 쓰였지만 여전히 같은 World를 가리키는 포인터는, 변경이 있으면 새 World를 가리키는 포인터로 바뀝니다.
- **이전 World의 저장된 파일.** 다르면 그 World 전체를 다시 읽고 검증한 뒤 파일을 한 번 더 비교합니다. 손상됐거나 없으면 새로 고침을 거절합니다. 검증은 통과하는데 파일이 계속 바뀌면 세 번 비교한 뒤 `SNAPSHOT_STORAGE_DRIFT`로 그만둡니다. 일부 백업 프로그램처럼 파일의 시각을 바꾸거나 하드 링크를 만드는 것도 변경으로 칩니다. 이 파일들을 건드리는 것이 없을 때 다시 실행하십시오.

저장된 파일의 digest는 포인터를 옮길 때 쓰는 짧은 Project 잠금을 기다리기 전에 비교합니다. 다른 작업이 잠금을 쥐고 있으면 이 기다림이 길어질 수 있습니다. 잠금을 얻은 뒤에는 각 파일의 크기, 수정 시각, 변경 시각(change time)만 digest를 비교할 때의 값과 비교합니다. 그래서 digest를 비교한 뒤에 생긴 변경은 이 셋 중 하나에 나타날 때만 알아챕니다. NTFS는 변경 시각을 기록하므로, 같은 크기로 다시 쓰고 수정 시각을 되돌려 놓아도 알아챕니다. FAT, exFAT, 일부 네트워크 공유처럼 변경 시각이 없거나 거칠 수 있는 파일 시스템에서는 크기와 수정 시각이 그대로인 변경을 알아채지 못합니다.

이 두 비교에서 거절된 새로 고침은 포인터를 옮기지 않았고 receipt도 쓰지 않았습니다. 새로 고침 request, 새 World의 파일, 그 그래프의 파일은 이미 저장돼 있을 수 있지만 아무것도 이들을 가리키지 않습니다.

두 번째 비교가 모든 파일에 적용되는 것은 아닙니다. 사용자 지정 저장소 어댑터는 파일을 알려 주지 않으므로 비교하지 않습니다. Git 스냅샷 저장소의 World는 그 저장소 밖에 있는 bundle 파일만 비교합니다. 직접 실행하는 재구축(`world-index`)과 문서 검토 적용은 이 비교를 하지 않습니다. 이 두 작업은 새 World를 저장하기 시작할 때 이전 World가 이미 없으면 그것 없이 계속합니다. Lode 자체 저장소에서는 두 포인터를 옮기기 전에, 새 World 포인터가 가리킬 스냅샷 파일이 모두 있고 읽을 수 있으며 그 World를 담고 있는지 확인합니다. 그렇지 않으면 작업은 거절되고 포인터는 하나도 옮겨지지 않습니다.

잠금 안에서 마지막으로 확인한 때와 새로 고침이 끝나는 때 사이에는 짧은 순간이 남습니다. 그 사이에 Lode가 아닌 다른 것이 이 파일들을 바꾸거나, digest를 비교한 뒤에 알아채지 못한 변경이 있었으면 다음과 같이 됩니다.

- **이전 World의 bundle 파일이 손상되거나 지워진 경우.** 새로 고침은 성공하고 새 World는 온전합니다. 이전 World를 읽는 다음 작업이 이를 알려 줍니다.
- **이전 World의 스냅샷 파일이 손상되거나 지워진 경우.** 새로 고침은 거절됩니다. 보통 손상된 파일이면 `INVALID_WORLD_MODEL_STORE_DOCUMENT`, 없어진 파일이면 `SNAPSHOT_POINTER_TARGET_MISSING`이고, 손상의 종류에 따라 다른 오류가 날 수도 있습니다. 이때 그래프 포인터는 이미 새 그래프로 옮겨졌고 World 포인터는 아직 이전 World를 가리킵니다. 메시지는 그래프는 게시됐고 World 포인터 게시는 실패했거나 불확실하다고 알려 줍니다. 파일이 없어졌다면 `world-index`가 새 World를 만듭니다. 손상된 파일은 이 명령도 거절하므로, 온전한 사본을 되돌려 놓거나 손상된 파일을 다른 곳으로 옮긴 뒤 `world-index`를 실행하십시오.
- **현재 World를 가리키는 포인터가 바뀐 경우.** 변경이 있는 새로 고침은 그 포인터를 자기 것으로 덮어쓰거나, 두 포인터를 모두 옮긴 뒤에 `REFRESH_POINTER_CONFLICT`로 끝날 수 있습니다. 뒤의 경우 메시지가 새 World는 게시됐다고 알려 줍니다. 변경이 없는 새로 고침은 그대로 `unchanged`라고 답할 수 있으며, 그 뒤에 상태를 물으면 `stale`입니다.

## 실패 정책

새로 고침은 다음 경우 fail-closed 방식으로 실패합니다.

- base artifact 누락, stale 상태, 변조 또는 불일치;
- repository-scan request, response, result 또는 digest 불일치;
- exact changed-path expectation 불일치;
- 잘못된 path 또는 parent identity;
- World Model preview drift 또는 동시 pointer conflict;
- project World Model writer lease ownership이 active, unknown, unsafe 또는 mismatched 상태임;
- trigger batch, delivery, incremental-link 또는 trigger-pointer 불일치;
- graph projection failure 또는 semantic divergence;
- request, receipt 또는 pointer digest 불일치;
- active Run state가 해당 Run 또는 Capsule artifact와 일치하지 않음.

pointer가 전진하기 전에 검증이 실패하면, 기존의 검증된 World Model pointer가 현재 derived state에 대한 authority를 계속 보유합니다.

document policy, adapter, renderer 또는 publication 실패는 refresh-core 전환 후 격리됩니다. 이는 `failed` post-refresh receipt를 기록하고 검증된 World Model, Product Canon, active execution input 및 기존 published view를 보존합니다.

## 유예된 다음 단계

검증된 trigger queue와 선택형 post-refresh Markdown policy는 이제 문서에 authority를 부여하지 않으면서 로컬 자동 observed-state-to-human-view 경로를 완성합니다. 명시적 DocumentChangeCandidate review/application과 그 temporal audit projection은 활성화되어 있습니다. 자동 remote GraphDB refresh, background service installation, provider-specific CI webhook, Obsidian/Notion publication 및 bidirectional document synchronization은 이후 단계로 계속 유예됩니다.
