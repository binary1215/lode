# 스냅샷 저장과 보존

[English](../snapshot-storage.md)

새 로컬 World·Graph 스냅샷은 공백을 줄인 JSON을 gzip으로 압축해 `.json.gz`로 저장합니다. 기존 `.json`은 원래 경로와 바이트를 유지하며 같은 ID로 재사용합니다. 설치·재개·조회는 원본을 이관하지 않습니다.

검증된 Project 소유 근거가 있는 신규 완전 로컬 저장의 기본값은 `chunked-code-v3`입니다. gzip 루트는 물리 schema 3 / producer 0.3.0이며 불변 코드 index·leaf를 참조합니다. 원래 다섯 배열은 정확한 경로를 기준으로 고정된 64개 버킷에 나뉩니다. World leaf 하나에 세 배열 family를, Graph leaf 하나에 두 family를 묶고 World와 Graph가 같은 Graph leaf를 공유합니다. index는 중복과 알 수 없는 row 필드를 포함한 모든 원문 항목을 정확한 순서로 복원합니다. 이전 snapshot 연쇄 재생은 없습니다.

저장량을 우선한 선택이며 지연 증가를 감수합니다. 파일 48개·파일당 함수 16개의 동일 조건 합성 비교에서 한 줄 수정의 신규 저장량은 410,222→99,716바이트로 75.7% 줄었지만 첫 생성은 약 28% 느렸습니다. 파일 네 개 사례에서는 첫 저장량이 약 28%, 최초 시간이 22%, 코드 refresh 시간이 23% 늘었습니다. warm-cache 로컬 측정이며 보편적 속도·Host/model·총 I/O 개선을 뜻하지 않습니다. 전체 복원·원본 검증·메타데이터 비용은 그래프 크기에 따라 남습니다.

기존 `shared-domains-v2`는 물리 schema 2 / producer 0.2.0과 전체 코드 묶음을 유지합니다. whole JSON/gzip과 함께 제자리에서 읽고 기존 programmatic adapter 옵션으로 선택할 수 있습니다. 별도 공개 CLI/MCP 선택 옵션을 추가한 것은 아닙니다. Git·domain-v1·zstd 스냅샷은 계속 읽지만 Lode는 더 이상 쓰지 않습니다. 같은 ID를 반복하면 원래 저장 표현과 바이트를 재사용합니다. 설치·재개·조회·같은 입력의 색인은 원본을 변환하지 않으며, 실제 새 snapshot만 신규 기본값을 쓸 수 있습니다.

선택된 Project 소유 근거가 없는 순수 하위 adapter는 기존 whole 문서 저장을
유지하며 초기화를 요구하지 않습니다. 명시적 composition 선택은 소유 근거를
요구하고 전체 검증을 그대로 수행합니다.

물리 schema 3은 beta.75에 도입된 `chunked-code-v3` 지원 reader가 필요합니다. Beta.74 이하는 새 루트를 읽지 못합니다. Beta.69 이하는 schema-2 루트도 `INVALID_SNAPSHOT_COMPOSITION`으로 거부합니다. 새 snapshot을 쓰기 전에 공유 Project의 각 클라이언트를 업데이트하세요. 이는 형식 호환 안내이며 새 설정·승인 게이트가 아닙니다. 새 reader는 옛 경로·바이트를 그대로 읽으며 과거 원문이 없다고 현재 자료로 바꾸지 않습니다. 물리 layout을 의미 World payload의 새 필드로 넣지 않습니다.

묶음 주소·Project·타입·producer·digest와 재구성한 전체 World·Graph 검증은
유지합니다. 기존 보존·삭제 closure와 reader·publisher 수명이 참조 묶음을 포함합니다.
누락·손상·권한 거부는 해당 읽기의 오류이며 현재 데이터로 대체하지 않습니다.
Graph 포인터 다음 World 포인터를 게시하는 기존 부분 실패 보고도 유지합니다.
새 형식이 두 포인터의 원자적 트랜잭션이나 이미 완료된 효과의 롤백을 만들지는 않습니다.


## status의 reader 호환성

새 World/Graph pointer를 게시할 때 실제 검증한 저장 표현에서 advisory `readerRequirements`를 만들고 정확한 snapshot ID와 함께 기록합니다. Graph pointer는 기존 pointer digest에 선언을 포함하고, World pointer는 기존 snapshot ID/hash 검사를 유지합니다. 이 안내 자체는 World 무결성의 독립 증명이 아닙니다. status는 크기가 제한된 로컬 pointer만 읽어 Core 준비와 각 투영의 물리 layout·schema·producer 지원 선언을 구분합니다. World 전체를 복원하지 않으며 snapshot 무결성·현재성·의미 충분성을 증명하지 않습니다. 요구 정보가 없는 기존 pointer는 `not-inspected`로 표시하고 호환된다고 추정하지 않습니다. 지원하지 않거나 조회할 수 없는 층의 사유는 CLI·typed MCP에서 볼 수 있고 일반 Core 작업은 계속됩니다. 새 setup·refresh·승인 절차는 없습니다.

실제 읽기는 전체 검증을 유지합니다. 더 새거나 더 오래된 composition schema·producer는 `STORAGE_VERSION_MISMATCH`이며, 이 Lode 버전과 읽을 수 있는 schema를 메시지에 적습니다. 이 메시지는 데이터 손상이 아닙니다. 복구 방법도 적습니다. Lode를 올리거나, 그 layout을 읽는 reader에서 `world-index`를 실행합니다. 다운그레이드도 같은 버전 불일치이며 저장소 손상이 아닙니다. 그 상태에서는 refresh와 storage GC가 삭제나 재작성 전에 멈춥니다. layout은 이 reader가 이미 읽는데 `minimumReader`가 없던 포인터(beta.80과 같은 모양)는 그 불일치가 아닙니다. refresh가 writer lease 아래에서 포인터에만 `minimumReader`와 `writer`를 기록합니다. storage GC는 그런 포인터를 읽기만 하고 그대로 두며, `world-index`는 새 포인터를 씁니다. 스냅샷 파일, 레코드 ID, 해시, 원문 텍스트는 바이트 그대로입니다. 누락·손상·ID/digest·권한 실패는 오류로 남습니다. 이미 배포된 구버전 reader의 동작을 바꾸지는 못합니다. 저장 형식 안내와 로드된 패키지·설정 패키지의 불일치 안내는 서로 다른 사실입니다.

## 저장 방식 요약

| 선택 | 용도 |
| --- | --- |
| gzip `chunked-code-v3` | 검증된 선택 소유 근거의 신규 완전 저장 기본값입니다. 저장 중복을 줄이며 지연 비용을 공개합니다. |
| gzip `shared-domains-v2` | 명시적으로 선택하는 전체 코드 묶음 형식과 보존된 schema-2 이력입니다. |
| Whole JSON/gzip | 보존된 과거 파일과 선택 소유 근거가 없는 하위 adapter입니다. |
| Private Git | 읽기 전용이며 기존 원본 검증을 유지합니다. Lode는 더 이상 쓰지 않습니다. |
| Domain-v1 또는 zstd | 읽기 전용입니다. zstd는 런타임 지원이 필요하며 없으면 알립니다. Lode는 더 이상 둘 다 쓰지 않습니다. |
| GC 조회 | 읽기 전용이며 일반 시작에 정리가 필요하지 않습니다. |
| 명시적 GC 적용 | 기존 안전 계약에 따라 지원되고 검증된 미참조 저장물만 삭제합니다. |

## 인코딩과 역사 조회

기존 어댑터가 두 형식을 모두 나열하고 읽으며 실제 물리 경로를 반환합니다. 인코딩은 의미 ID·해시·부모 계보·권한을 바꾸지 않습니다. `snapshotEncoding: "json"`을 명시하면 새 파일에 공백을 줄인 비압축 JSON을 사용합니다.

신규 파일은 기존 파일을 덮어쓰지 않는 원자적 생성으로 게시합니다. 잘림·손상·충돌하는 형식은 실패로 처리하며 다른 스냅샷으로 대체해 오류를 숨기지 않습니다. 단일 파일 게시 실패는 해당 파일의 이전 포인터를 유지합니다. Graph와 World 포인터 게시가 별도이므로 부분 성공은 여전히 보고될 수 있습니다. 일반 소스 폴백도 기존 계약대로 사용할 수 있습니다.

압축 해제 중 할당을 제한하기 위해 압축 입력은 256 MiB, 해제된 JSON은 512 MiB로 제한합니다. Context 토큰 단계·자식 stdout·MCP 한도는 바꾸지 않습니다. 기존 원시 JSON은 호출자가 적용하던 한도를 유지합니다. 해제된 객체의 ID·다이제스트·구조는 기존 typed reader가 검증합니다.

역사 boundary 참조는 정확한 물리 경로·바이트 길이·원시 SHA에 계속 묶입니다. World 참조는 두 접미사를 지원하지만 해제한 내용이 같더라도 원본을 대체할 수는 없습니다. 기존 boundary 바이트 한도도 유지합니다.

압축은 디스크 사용량을 줄이고 계산을 추가합니다. 파싱·검증·질의가 빨라졌다는 근거가 아닙니다. 같은 Project·식별자·질의를 사용해 읽기·해제·파싱·typed 검증을 구분해 측정해야 합니다. fixture 준비 뒤 첫 질의는 OS 캐시까지 비운 측정이 아닙니다.

## 저장 진단과 명시적 정리

```powershell
lode-agent storage-gc C:\path\to\project
lode-agent storage-gc C:\path\to\project --json
lode-agent storage-gc C:\path\to\project --apply --json
```

기본 진단은 파일을 쓰거나 삭제하지 않습니다. 관측상 미참조 용량은 진단이며, 안전한 삭제의 증명이나 실행 권한은 아닙니다. 선택된 Session·새 MCP 도구·사용자 pin/save 입력·상주 수집기가 필요하지 않습니다.

CLI에서 `--apply`를 명시하면 별도의 typed 참조 검증이 끝날 때까지 기다린 뒤, 미참조가 증명된 World/Graph JSON·gzip 표현, 지원하는 private Git 스냅샷 주소·객체, 보존 참조가 없는 domain 조각을 정리합니다. 현재 포인터, Capsule, 지원하는 ChangeSet/VCS·실행 계보·Session/checkpoint 및 정확한 물리 바이트 참조를 보존합니다. 보존 창이 없으면 남는 스냅샷이나 기록이 가리키는 부모와 source alias도 모두 보존하고, 나이·최근 N개 기준은 없습니다. 남는 것이 아무것도 가리키지 않는 스냅샷만 지웁니다. Canon·Session 기록과 유효 source bundle은 삭제하지 않습니다. 성공·실패 source bundle은 파일 자체가 P3 관찰 기록 원본이므로 보존 root입니다. 모두 참조 중이면 정상 완료해도 삭제는 0개입니다.

보존 창은 직접 켜야 합니다. `storage-gc <project> [--apply] --keep-count <n> --keep-days <n>`은 그 실행에만 창을 씁니다. 두 값은 정수(개수 1–10000, 일수 0–3650)이고 그 밖의 값은 사용 오류입니다. 실행에서 빠진 값은 정책 파일에서, 없으면 World 8개나 14일로 채웁니다. `refresh/snapshot-retention.json`(`{ "schemaVersion": 1, "keepCount": n, "keepDays": n }`)은 Project에 창을 정합니다. 바이트 순서 표시(BOM)로 시작하는 파일(Windows PowerShell 5.1 기본값)도 읽습니다. 파일이 있는데 쓸 수 없으면 보존 창을 끄고 결과에 이유를 적습니다. 기본값으로 대신하지 않습니다. 모든 결과는 보존 창이 꺼졌는지, 정책 파일에서 왔는지 이번 실행 옵션에서 왔는지, 적용된 창, 지운 스냅샷마다 어떤 규칙으로 지웠는지를 적습니다.

창이 있으면 apply는 창이 지키지 않는 World/Graph 역사도 지울 수 있습니다. 그래도 다음은 언제나 지킵니다.

- 현재 World·Graph·refresh·post-refresh 포인터와 그것이 가리키는 것, refresh 포인터가 가리키는 receipt·request, World 포인터가 가리키는 이전 World
- 기록이 id나 해시로 가리키는 스냅샷: Capsule, ChangeSet, knowledge 결정, product graph Canon, Session 작업 기록의 정확한 바이트 참조와 그 밖의 지원 기록. 기록은 자기가 가리키는 모든 스냅샷을 묶고, 자기가 적은 부모도 묶습니다(Capsule은 컴파일한 World와 그 World의 `parentSourceSnapshotIds`에 적힌 부모를 묶습니다). 그래서 창은 기록이 가리키는 저장된 스냅샷을 지우지 않습니다(release된 뒤에 쓴 기록은 그것을 되살릴 수 없습니다. 아래 참고). 실행 계약이나 checkpoint는 스냅샷을 가리키지 않고 Capsule이나 Session 기록을 가리키며, 그것이 World를 가리킵니다. 저장된 스냅샷 안의 계보 id(`parentSourceSnapshotIds`, `parentSnapshotIds`, `previousWorldModelId`, `referencedSourceSnapshotId` 아래에 적은 모든 id. World가 revision 안에서도 부모의 source snapshot을 가리키므로 id 단위로 판단합니다)는 역사 순서일 뿐이라, 남는 World의 오래된 부모는 창과 함께 지워집니다. 기록에는 이 구분을 쓰지 않습니다.
- 믿을 만한 시각이 없는 스냅샷(git 스냅샷 저장소 안의 것)
- 계보와 상관없이 가장 최근 World n개나 최근 n일 안에 쓴 World, 그리고 남는 스냅샷이 쓰는 모든 것

refresh trigger의 delivery는 역사가 아닙니다. 읽을 때 그 앞과 뒤의 World를 열기 때문에 창이 있어도 둘 다 지킵니다. 그 결과는 "정리가 읽는 폴더" 절에 적었습니다. 포인터가 더는 가리키지 않는 예전 refresh 역사(receipt, request, post-refresh receipt)는 World를 지키지 않고, 남는 World의 부모도 창 밖이면 함께 지워집니다. "최근"은 스냅샷 파일의 수정 시각이며 World를 처음 쓸 때 정해집니다. 나중에 다시 발행된 World는 처음 시각을 유지하므로 개수에서 밀려날 수 있습니다. 미래 시각인 파일은 그 시각이 지날 때까지 자리를 차지합니다. 시각을 바꾸거나 모두 같게 만드는 복원은 창을 넓히거나 순서를 바꿀 수 있습니다(시각이 같으면 id 순서). 어떤 경우에도 포인터나 기록이 묶은 스냅샷은 지우지 않습니다.

창이 있는 apply는 무엇이든 지우기 전에 release 기록을 씁니다. Lode 저장소의 `refresh/retention-releases/retention-release-<24 hex>.json`이며, Project, 적용된 정책, 시각, 수집 시도, 이제 지울 모든 World와 Graph(해시와 identity id 포함)를 담습니다. 큰 apply는 항목 2,000개 이하인 기록 여러 개로 나눠 쓰므로 reader가 받는 4 MiB에 한참 못 미칩니다. 기록은 덧붙이기만 합니다. 고쳐 쓰지 않고 정리 대상도 아닙니다. 쓰지 못하면 아무것도 지우지 않습니다. 기본 apply(창 없음), 모든 dry run, 지울 것이 없는 apply는 기록을 쓰지 않습니다. ref가 pack된 git 저장 스냅샷(미뤄짐)은 적지 않습니다. World를 Graph보다 먼저 지우므로, 중간에 실패하거나 취소된 apply는 기껏해야 현재 아무것도 가리키지 않는 Graph를 남길 뿐 Graph 없는 World를 남기지 않습니다. 그 뒤에는 어떤 모드(창, 창 없음, 정책 파일을 지웠거나 잘못됨)에서든, 저장돼 있지 않고 유효한 release 기록에 적힌 스냅샷을 가리키는 참조는 모든 dry run과 apply에서 문제가 아니라 보고 항목입니다. 그것을 가리키는 역사(예전 refresh receipt·request·post-refresh receipt, 저장된 스냅샷 자신의 계보 id)는 그 날짜에 보존 정책으로 release됐다고 적습니다(`retention.releasedReferences`). 그 밖의 기록(Capsule, checkpoint, Session 작업, 결정 등, release 전이든 후든)이 가리키면 "보존 정책이 release한 스냅샷을 가리키는 기록"(`retention.recordsNamingReleased`, 기록 경로, id, release 기록과 날짜)으로 적고 사람이 읽는 출력에 개수를 보입니다. pin은 스냅샷이 release되지 않게 막을 수는 있어도 이미 release된 것을 되살릴 수 없으므로 GC를 막지 않습니다. 해시로 가리킨 World는 release 기록에 같은 해시가 있을 때만 이렇게 셉니다. 현재 포인터, 또는 refresh 포인터가 가리키는 receipt와 request가 현재로 가리키는 것은 결코 면제하지 않습니다(그것이 담은 부모 목록만 역사입니다). 내용이 돌아오면 World id도 돌아오므로 release된 World가 다시 현재가 될 수 있고, 그 뒤 현재 World가 없으면 예전 기록이 뭐라 하든 없는 것으로 보고합니다(문제가 되고, reader에는 `WORLD_MODEL_SNAPSHOT_MISSING`). 저장된 스냅샷 자신의 내용이 가리키는 참조, 바이트 pin, 유효한 기록이 없는 없는 스냅샷 참조는 전처럼 문제입니다. 저장된 스냅샷은 기록이 뭐라 하든 언제나 pin 대상입니다. 그런 receipt를 `world-refresh-read`로 읽으면 날짜와 함께 `released-by-retention`으로 답하고(receipt와 request는 여전히 digest로 검증됩니다), 그 밖의 refresh receipt reader와 World 자체를 읽는 경우는 `WORLD_MODEL_SNAPSHOT_RELEASED`로 실패하며, `graph-lineage-status`는 release된 World를 나열합니다. 저장된 스냅샷은 기록이 뭐라 하든 언제나 있는 것으로 읽습니다. 어떤 기록에도 없는 스냅샷이 없으면 여전히 문제입니다. 읽거나 검증할 수 없는 기록, 다른 Project의 기록은 아무것도 면제하지 않습니다. 그 기록을 이름으로 적은 문제가 되고, 그 기록이 다루던 참조는 다시 없는 것으로 셉니다. 중단된 생성이 그 폴더에 남긴 staging 파일(혼자이거나 발행한 기록과 hard link로 이어진 것)은 dry run과 apply 결과(`retention.releaseStaging`)에 이름을 적고 무시합니다. 손으로 지워도 됩니다. 기록을 쓴 뒤 unlink가 실패하거나 취소되면 그 스냅샷은 저장된 채 읽을 수 있고, 나중에 그것을 지우는 창 있는 apply가 새 기록에 다시 적습니다. 폴더째 복사해 채택한 Project는 release 기록과 정책 파일을 함께 가져가며, 창은 복사본 자신의 파일 시각으로 World 순서를 정합니다. 포터블 export bundle은 World 역사, refresh receipt, release 기록을 모두 옮기지 않으므로 가져온 Project에는 손상돼 보일 예전 receipt가 없습니다. release 기록을 모르는 예전 Lode는 release된 역사를 없는 것으로 보고합니다.

dry run은 apply와 같은 walk, root 검증, 선택을 거치고, 저장소의 모든 경로(root, 캐시, product graph 폴더 안의 사용자 파일, mailbox 파일, 문제)를 같은 규칙으로 판단하므로 `reclaim`으로 적은 줄이 같은 창의 apply가 지울 스냅샷 파일입니다. 포인터가 더 새 reader를 요구하는 저장소는 apply처럼 거절합니다. apply가 들어가지 않는 폴더(mailbox, 사용자 자신의 폴더, 지원하지 않는 폴더)에는 들어가지 않습니다. git 스냅샷 저장소와 bundle 저장소는 열지 않고, 파일 시스템 자격 확인이나 다른 곳에서 진행 중인 storage GC 확인도 하지 않습니다. 결과에 그렇게 적으며(`retention.unseenBackends`, `retention.checksNotMade`), apply는 그것까지 읽고 확인하므로 더 지키거나 거절할 수 있습니다. git 저장소 안의 Graph는 자신의 시각이 없어 그 World가 남는 동안 남습니다. 창이 없으면 dry run은 같은 walk를 거치고 부모를 모두 남기므로, `reclaim`으로 적은 줄은 아무것도 가리키지 않는 스냅샷입니다.

dry run은 apply가 할 답을 그대로 합니다. 아무것도 바꾸지 않으므로 `status`는 언제나 `gc_dry_run`입니다. `applyStatus`는 apply가 할 답을 적습니다. `gc_applied`이거나, apply와 같은 `code`가 붙은 `gc_preserved`입니다. 뒤의 경우에는 `coverage.issues`에 apply의 답과 같은 폴더와 기록이 있고, `reclaim`으로 적는 줄은 없습니다. dry run의 종료 코드는 두 경우 모두 0입니다. dry run이 보지 못하는 것은 git 스냅샷 저장소 안의 손상, git 스냅샷 저장소와 bundle 저장소에 든 양, Project가 있는 드라이브의 종류, 지금 진행 중인 다른 정리입니다. apply는 이런 이유로 여전히 거절할 수 있습니다. bundle 저장소의 조각이 손상되면 dry run은 그 조각으로 만든 스냅샷을 적고, apply는 그 조각도 적습니다.

### 정리가 읽는 폴더

Lode가 저장소에 쓰는 모든 폴더와 저장소 바로 아래의 모든 파일은 `scripts/lib/world/snapshot-store-folders.mjs`에 적혀 있고, 정리가 그 폴더를 어떻게 다룰지 이 목록이 정합니다.

- **스냅샷을 가리킬 수 있는 기록**은 그 종류의 reader로 검증하고, 기록이 가리키는 스냅샷을 모두 남깁니다. Lode가 읽을 저장소 폴더의 선택, Session 기록과 checkpoint, 작업 근거, Run과 실행 계보, Capsule, product graph 문서, change set, 관찰 기록, refresh 기록과 trigger delivery, conformance의 finding과 resolution, 문서 변경의 후보·검토·적용, Markdown 보기 자신의 기록, feature mapping, 온보딩 후보, 옮겨 온 예전 Project의 파일을 묶은 경계, 그래프 데이터베이스의 활성화·동기화 기록이 여기에 듭니다.
- **스냅샷을 적는 필드가 없는 파일**은 검증하지 않으며, 그 내용 때문에 정리가 멈추지 않습니다. 프로젝트 방향, 올린 결정 요청, 메모리, product policy, 제품 신호부터 결과까지의 기록, release 관찰, 온보딩의 결정·복구용 사본·연속성 receipt, 그래프 데이터베이스의 수명 기록, 압축, 가져오기, 옮기거나 복사한 Project의 이력, 관리 실행과 worker, 작업 문서 게시, 생성된 Markdown 페이지, 직접 만든 역할 파일(`roles/<name>.md`, 이름은 영문 소문자로 시작하고 소문자·숫자·하이픈만 씀)이 여기에 듭니다. 이런 파일의 글 안에 World, 그래프 스냅샷, 소스 스냅샷의 id(`world-model-`, `graph-snapshot-`, `source-snapshot-` 뒤에 16진수 24자리)가 있으면 그 스냅샷은 그래도 남깁니다. base64나 UTF-16으로 저장하거나 압축한 내용 안의 id, 파일 이름에 있는 id, 바로 옆에 글자·숫자·밑줄이 붙은 id는 알아보지 못합니다. 앞에 그 이름이 없는 해시도 알아보지 못합니다.
- **기록을 쓰는 쪽의 잠금**은 남아 있는 동안 정리를 멈춥니다. 잠금을 남긴 프로그램이 이미 끝났어도 마찬가지입니다. refresh의 잠금(`refresh/writer.lock`), `.operations`에 있는 명령의 잠금, 예전 버전의 실행이 남긴 잠금이 여기에 듭니다. 비어 있는 `refresh/writer.lock`은 이미 풀린 잠금이라 아무것도 멈추지 않습니다. 작업 문서 게시의 잠금은 정리를 멈추지 않습니다. 게시가 쓰는 기록에는 저장된 스냅샷이 필요하지 않기 때문입니다.
- **목록에 없는 폴더나 파일**은 정리를 멈춥니다. reader가 받아들이지 않는 기록, 없는 스냅샷을 가리키는 기록, 끝나지 않은 가져오기·옮기기·복사, 중단된 쓰기가 남긴 파일, 링크도 마찬가지입니다. 그때는 아무것도 지우지 않습니다.

결과에는 정리를 멈춘 것마다 경로와 할 수 있는 일을 적습니다(`coverage.issues`의 `nextStep` 필드). 읽지 못한 파일은 그 파일의 경로로 적고 나머지를 계속 읽으므로, 한 번의 답에서 다른 문제도 볼 수 있습니다. 답하지 않고 남겨 두는 것이 하나 있습니다. 손상된 World 안에 있을지도 모르는 그래프·소스 스냅샷은 그 World를 복구할 때까지 없다고 적지 않습니다.

한 번의 정리는 저장소의 파일과 폴더를 50,000개까지, 검증하는 파일은 합쳐 1 GiB까지 읽습니다. 그보다 많으면 아무것도 지우지 않으며, 이 수를 늘리는 옵션은 없습니다. 검증하지 않는 파일은 첫 번째 수에만 들어가고 두 번째 수에는 들어가지 않습니다. 이런 파일에는 크기 한도가 없습니다. dry run과 apply가 매번 끝까지 읽으므로, `runtime`에 수 기가바이트짜리 로그가 있으면 매번 느려집니다.

Lode는 `runtime`에 있는 관리 실행과 worker의 기록을 지우지 않으며, 이 기록만으로 첫 번째 수에 이를 수 있습니다. 기록된 실행 하나는 그 프로그램이 알린 이벤트마다 파일을 하나씩 남깁니다. 실행에 다른 한도(최대 16,384개)를 주지 않았다면 많아야 4,096개입니다. 이벤트가 4,096개인 실행 13번이나 100개인 실행 500번쯤이면 충분합니다. 그때부터 이 Project에서는 정리가 거절됩니다.

묶음에서 가져온 Project에는 함께 온 Session만 있고 기본 Session(`sessions/current.json`)이 없습니다. 그런 Project에서는 아직 정리가 되지 않습니다. `GC_DEFAULT_SESSION_MISSING`으로 답하고 아무것도 지우지 않습니다. dry run은 그곳의 스냅샷 파일 수를 그대로 셉니다.

다음 기록은 생각보다 더 많이 남깁니다.

- **watcher의 trigger delivery.** Lode는 delivery를 지우지 않으며, 각 delivery는 그 갱신 앞의 World와 뒤의 World를 지킵니다. 그래서 watcher가 갱신하는 Project에서는 보존 창이 있어도 World가 늘기만 합니다. 소스 파일이 하나인 작은 예에서 watcher가 본 편집 열 번은 World 11개를 남겼고, World 하나만 남기는 창으로 정리해도 하나도 지워지지 않았습니다. 같은 편집 열 번을 명령으로 갱신했을 때는 그 창이 2개를 남겼습니다.
- **그래프 데이터베이스의 동기화 기록.** 데이터베이스를 활성화한 Project에서는 build마다 그 그래프를 가리키는 receipt와 활성화 기록이 남고, Lode는 이것을 지우지 않습니다. 그래서 이런 Project에서도 보존 창이 있어도 World가 늘기만 합니다.
- **복사의 기록.** 복사한 Project에서는 복사할 때의 파일 목록이 그때의 스냅샷을 가리키므로 그 스냅샷은 남습니다. Project가 어디에서 왔는지 증명하는 데 필요하므로 이 기록을 지우는 것은 없습니다.
- **생성된 Markdown 페이지.** 페이지를 만든 World와 그 부모의 id가 페이지에 적혀 있습니다. 이 둘은 페이지를 다시 만들거나, 지우거나, 페이지에서 그 id가 없어질 때까지 남습니다.

예전 정리가 계속 거절되던 Project는 처음 성공한 정리에서 오래된 스냅샷을 한꺼번에 많이 잃을 수 있습니다. 먼저 dry run을 실행해 `reclaim`으로 적은 줄을 읽으세요. apply는 그 스냅샷과 그 스냅샷만 쓰던 조각을 지웁니다.

소스 원문이 없는 것과 아직 참조되는지는 별개입니다. 정리는 원문을 대신할 것을 다시 수집하지 않습니다.

협조하는 현재 로컬 writer는 첫 원본 검증 전에 일시적인 Project 내부 P5 수명을 등록하고 실제 비동기 완료까지 유지합니다. 일반 작업이 들어오면 해당 GC 시도는 영구 무효화됩니다. 작업이 scan 도중 시작했다 끝난 경우도 놓치지 않습니다. 짧은 공용 잠금은 등록·한 파일 삭제에만 사용하고 파싱·해시·await 동안 일반 작업을 직렬화하지 않습니다. 빌린 lease·중첩 작업도 보호합니다. 끝난 부모의 detached 작업은 예전 참조를 그대로 게시하지 못합니다. 동기 pointer API와 기존 의미 계약을 유지하며 새 Product 승인 gate를 넣지 않습니다. 별도 저수준 호출 사이의 orphan 예약까지 보장하지는 않습니다.

순수 조회는 관리 파일을 쓰거나 참여 등록을 하지 않습니다. 계속 보존되는 불변 root의 전체 의존성이 과거 조회를 보호하며, 이미 확보한 바이트 계산은 추가 파일을 열 필요가 없습니다. 임의 orphan ID의 직접 조회와 명시 정리가 경합하면 실제 missing/unavailable을 반환할 수 있고 current로 대체하지 않습니다. 미지원·불명 범위에서는 정리를 보류하며 무관한 작업을 막지 않습니다. 등록 실패 후 그 순간 GC가 없다는 이유로 보호 없는 참조 게시를 계속하지 않습니다.

스캔은 한 번에 원본 한 파일만 해제하고 기존 순수 typed 검증을 적용한 뒤 ID·source alias·전체 hash·정확한 물리 pin 요약만 보유합니다. 개별 파일의 기존 512 MiB 해제 상한은 할당/파싱 전에 적용하고, 전체 저장 입력 1 GiB·최대 50,000 항목·인코딩한 요약 64 MiB 상한을 적용합니다. 누적 해제량은 계측하되 작은 누적 decoded 한도로 정상 이력을 일괄 차단하지 않습니다. 이 수치는 V8 전체 RSS 보장이 아닙니다. 파일 사이에 event loop를 양보하고 취소를 확인해 일반 작업이 들어오면 다음 파일 전에 중단합니다.

GC만 OS 파일시스템을 확인합니다. Windows는 창을 띄우지 않는 DriveInfo 조회로 고정 드라이브 여부를 확인하고 mapped/network/불명 드라이브를 보존합니다. 컴퓨터가 바쁘면 조회를 시작하는 데 시간이 걸리므로 답을 최대 30초 기다립니다. 그 안에 답이 없으면 아무것도 지우지 않고 이유를 `GC_FILESYSTEM_ANSWER_LATE`로 알리며, 정리를 다시 실행하면 됩니다. Linux는 statfs의 ext 계열·XFS·Btrfs·tmpfs만 현재 지원합니다. macOS는 `/sbin/mount`(셸 없음)가 적는 APFS·HFS를 지원합니다. msdos/FAT는 Linux와 같이 보존합니다. 그 볼륨은 분리되는 경우가 많습니다. 네트워크와 알 수 없는 FS는 정리를 보존합니다. 저장소 순회와 Git 객체 읽기는 하나의 공유 기한이나 짧은 입장 잠금 안에 두지 않습니다. 일반 Git 명령마다 한도가 있고(pack 단계는 한도 없이 취소로 멈춤), 다음 실행은 이전에 이미 지운 도달 불가 파일 다음을 이어 갑니다. 일반 작업에 PowerShell 조회를 추가하지 않으며, 정적으로 비지원인 플랫폼/UNC/불명 FS에서는 새 writer 등록도 요구하지 않습니다. OS 분류가 모든 숨겨진 backing layer나 비협조 host의 부재를 증명하지는 않습니다.

지원하는 혼합 backend는 함께 검증하며, 디렉터리가 있다는 이유로 GC 전체를 막거나 게시 수명 등록을 우회하지 않습니다. owner/config가 없는 잘못된 Git marker는 계속 GC에서 제외하고 기존 일반 작업 우회를 유지합니다. 초기 Git retirement는 Core 소유 SHA256 direct loose ref이며 packed ref·reflog·snapshot symref가 없는 형식만 지원합니다. 두 lock을 대기 없이 소유하고 ref 하나를 정확한 OID·실물 identity로 비교·삭제합니다. 미지원 형식은 보존하며, source 원본은 다른 Git/domain orphan 정리를 막지 않고 자체 보존합니다.

지원 경계는 협조하는 현재 로컬 entry와 일관된 로컬 파일시스템입니다. 구버전/raw writer·공유 host 전체의 배제를 증명하지 않습니다. 알려진 외부/불명 소유권·미지원 저장소는 보존하고, 새 lock이 없다는 이유로 옛 프로세스가 모두 종료됐다고 보지 않습니다. 나이·PID 추측으로 snapshot 수명 기록을 회수하지 않습니다. 일시 participant/attempt는 P2 방향·review·보존 계획이 아닙니다.

구조화 결과는 삭제·실패·보존 경로를 구분합니다. 취소·변조·후속 unlink 실패가 있어도 이미 삭제한 개수와 바이트를 지우지 않습니다. `gc_applied`는 종료 코드 0, 보존·양보·부분 결과는 유용한 결과를 남기며 종료 코드 1입니다. 일반 출력도 삭제 0건의 성공·다른 작업에 양보·미지원·미완료 보존·부분 효과를 구분하며 오류 코드를 숨기지 않습니다. 효과를 자동 재실행하지 않습니다. Git ref retirement와 실물 회수는 별도 결과입니다. 실제 unlink 바이트·새 pack 바이트·순수 관리 파일 감소량을 구분하며 파일 길이를 OS 할당 블록 반환으로 과장하지 않습니다. 이관·설치는 별도입니다.

## 생성하는 Git ignore 규칙

초기화와 명시적 재개는 선택된 `.lode/.gitignore` 또는 기존 `.head/.gitignore`가 없으면 새로 생성합니다. 이전 생성 파일은 전체 내용이 알려진 원문과 LF 또는 CRLF까지 정확히 일치할 때만 갱신합니다. 추가 주석·규칙 순서 변경·사용자 편집이 있으면 보존하며, marker만으로 소유권을 판단하지 않습니다. 링크되었거나 변경 중인 파일은 보존하고 게시 직전 관측한 정책 바이트를 다시 확인합니다. 비협조 외부 편집기에 대한 파일시스템 compare-and-swap을 보장하지는 않습니다.

정확한 파일 규칙은 루트 예외와 따로 비교합니다. `/snapshot-bundles/`와 `/world-model/snapshots/` 같은 디렉터리 규칙은 루트 `.gitignore`에 `!.gitkeep`, `!docs/`, `!snapshots`, `!.lode/**` 같은 예외가 있어도 그대로 기록합니다. Git은 `.lode/.gitignore`가 제외한 디렉터리의 자식을 다시 포함하지 않으므로, 그 규칙을 빼는 것이 스냅샷을 노출합니다. 정확한 파일 예외는 그 파일 규칙만 건너뛸 수 있습니다. 결과에는 포함·제외된 규칙을 표시합니다. 선택적 ignore 실패는 준비도나 일반 작업을 막지 않습니다. 사용자의 루트 `.gitignore`는 수정하지 않습니다.

| 저장 루트 내부 상대 패턴 | 재생성·폐기 가능한 이유 |
| --- | --- |
| `/graph-discovery/index.json` | 검증된 원본 기록에서 다시 만드는 색인. |
| `/.snapshot-gc/` | 일시적 snapshot participant와 GC 시도. |
| `/.operations/` | 프로세스가 소유하는 일시적 scope 잠금. |
| `/messaging/` | 같은 프로젝트의 살아있는 대화 우편함. Canon이나 복구 상태가 아니다. |
| `/refresh/writer.lock/` | 해당 Host의 실행 중 refresh lease. |
| `/refresh/writer.lock.*.staging/` | 아직 게시되지 않은 lease staging. |

별도 retained-history 블록은 `/world-model/snapshots/`, `/graph-projection/snapshots/`, `/snapshot-bundles/`, `/snapshot-objects.git/`의 새 파일이 실수로 추적되지 않도록 합니다. 이 원본에는 보존·복구 가치가 있으며 폐기 가능한 cache가 아닙니다. Canon·Session 기록·Capsule·pointer·역사 boundary·설치 manifest·사용자 편집 문서는 이 목록에 포함하지 않습니다. helper는 Git을 실행하거나 기존 추적·staging·전역 설정을 바꾸지 않습니다. ignore로 디스크 공간을 회수하지는 않습니다.

## Private Git snapshot 저장소 (읽기 전용)

Lode는 Project 관리 디렉터리의 `snapshot-objects.git`에 있는 snapshot을 읽고 storage GC로 정리합니다. 예전에는 내부 adapter 옵션이 이 저장소에 썼지만, 어떤 명령이나 도구로도 선택할 수 없어 쓰기 코드를 제거했습니다. 조회는 제품 저장소의 Git 설정·index·branch·hook 또는 원격에는 접근하지 않습니다. 원본을 이관하거나 재인코딩하지 않습니다. 기본 소비자는 세 표현을 읽을 수 있으며, 정확한 ID·Project·내용 hash 검증은 그대로 적용됩니다.

Git 원문에는 실제 파일 경로가 없으므로 필요한 World/Graph 반환값에 `file: null` 또는 `snapshotLocation: null`과 작은 `snapshotStorage` 설명을 반환합니다. 여기에는 store ID, object format/ID, encoding, 원문 byte length와 SHA-256이 포함됩니다. current pointer와 refresh receipt 경로는 실제 JSON 파일을 가리킵니다. 경로 필드가 없는 bounded World MCP status에는 새 locator를 추가하지 않습니다.

이 I/O를 소비하는 World·freshness·Compiler·계보·Explorer 및 관련 workflow는 비동기 완료값을 기다립니다. factory, hash, verifier, diff 계산은 동기로 유지합니다. CLI와 MCP는 같은 완료값과 오류를 소비하며, 조회가 snapshot을 새로 수집하거나 외부 adapter를 자동 선택하지 않습니다. legacy historical inventory 0.1의 파일 pin 형식도 바꾸지 않습니다.

각 private Git 작업은 하나의 deadline과 취소 신호를 사용하고 shell·filter·textconv·lazy fetch 없이 실행합니다. 자식 프로세스는 숨김으로 실행하고 종료까지 기다립니다. Project/store/원문/object 불일치, 링크된 경로, 외부 alternates와 허용되지 않은 private 설정은 해당 작업을 실패시킵니다. 일반 조회는 ref 삭제·GC·자동 pack을 하지 않습니다. 위 명시적 정리만 지원하는 orphan 저장물을 회수합니다. 관리 store의 물리적 변경은 코드 source freshness의 입력이 아니며 실제 source·Canon·P3 변경 검사는 유지합니다.

## 이전 domain bundle 배치 (읽기 전용)

gzip 또는 zstd 묶음을 쓰는 `domain-bundles-v1` 스냅샷은 계속 읽습니다. 예전에는 내부 adapter 옵션이 이 형식을 썼지만, 어떤 명령이나 도구로도 선택할 수 없어 쓰기 코드를 제거했습니다. 일반적인 완전한 새 스냅샷은 위의 v3를 쓰며, `snapshotLayout: "whole"`은 전체 파일 저장을 유지합니다. 기존 ID·JSON/gzip 원문·Git 객체·과거 byte pin을 다시 쓰지 않습니다.

Graph protocol 0.16은 이 배치와 별개이며 관계의 `logicalRelationId`, 근거에 민감한 `contentRevisionId`/`edgeId`, 정확한 `sourceSnapshotId` 관측을 분리합니다. 논리 신원에는 Project, 양 끝의 논리 신원과 연속성 세대/불확실성, 관계 종류·출처·권한·producer가 포함됩니다. 내용 revision은 실제 endpoint·근거·freshness·confidence도 보존합니다. snapshot을 직접 가리키는 관계는 그 정확한 endpoint를 따릅니다. 삭제 후 재생성, 다른 Session, 근거·confidence 변경을 같은 revision으로 합치지 않습니다. 기존 0.15 및 이전 형식의 원래 ID와 검증은 유지합니다.

v1 배치에서는 작은 구성 문서가 최대 세 불변 묶음을 참조합니다. World 코드 사실/의미 분석, snapshot 관측 소속을 분리한 코드 그래프, 나머지 그래프 구성입니다. 전체 저장소 근거를 가진 Repository와 제품/결정 관계는 변경되는 구성에 남습니다. 결정만 바뀌면 코드 묶음을 재사용하고, 정확히 복원할 때 관측 소속을 다시 결합합니다. 노드마다 파일을 만들지 않습니다. zstd 묶음을 읽으려면 runtime 지원이 필요하며, 없으면 알리고 설치하지 않습니다.

코드 분석 결과는 이전에 검증된 World의 전체 입력 basis가 같을 때만 재사용합니다. Project·모든 scanner 사실·소스 범위/규칙·producer 버전·source relation 입력·관리 파일 제외가 포함됩니다. Canon/제품 관계와 연속성은 다시 계산합니다. 실제 재사용 여부를 진단 결과에 표시하며 mtime/크기나 코드 바이트만으로 판단하지 않습니다.

reader는 구성·묶음의 Project/type/schema/producer, 관리 영역 내 정확한 주소, SHA-256·복원 길이를 확인합니다. 깊이·묶음 수·총 복원량은 제한하며 기존 512 MiB 저장 상한 안에서 복원합니다. 검증 재사용은 요청 내부의 불변 주소에만 묶습니다. 누락·손상은 해당 조회에서 실패하고 현재 내용으로 메우지 않습니다. 복원된 World/Graph는 기존 의미·구조 검증도 통과해야 합니다. 물리 원문 참조와 복원 내용 digest를 구분하며 P2 방향 권위를 만들지 않습니다.

private Git 구성 문서가 gzip domain 파일을 참조할 수도 있습니다. 이는 혼합 저장입니다. 모든 묶음이 Git 객체라는 의미가 아닙니다. 일반 조회·승인 시 자동 pack·삭제·ref 삭제·원격 접근은 없습니다. Git 실행 파일 부재는 `SNAPSHOT_GIT_EXECUTABLE_UNAVAILABLE`로 알리고 기존 파일 기반 읽기는 계속 동작합니다. 제품 폴더에 .git이 없어도 private 저장소가 있을 수 있습니다.

### typed 보존 참조 관측

`storage-gc` 구조화 결과의 `typedClosure`는 실제 검증된 Capsule·ChangeSet·실행 계보 원본에서 정확한 World·Graph·domain 묶음·retained source bundle을 따릅니다. 의미상의 path/digest 참조와 물리 byte pin을 구분합니다. 알 수 없는 원본·누락 의존성·게시 중간 상태는 보존하고 불완전성을 표시합니다. World의 파일 메타데이터만으로 실제 소스 원문 보존을 증명하지 않습니다.

이 typedClosure는 조회 순서의 관측이며 삭제 안전성 인증이 아닙니다. 명시 apply는 위의 별도 typed 삭제 의존성 검증과 일시 writer 수명을 사용합니다. 이 관측 결과만으로 삭제하지 않으며 Git ref와 원본 묶음은 보존합니다.

private Git 저장소는 만들어질 때의 ignore 파일을 유지합니다. 중첩된 `*` 제외가 `!.gitkeep` 같은 상위 예외가 있어도 객체를 사용자 index 밖에 둡니다. 내부 객체는 복구 가치가 있는 보존 자료이며 disposable cache가 아닙니다.

정확한 source bundle pin은 기존 bundleKey·Project·schema·observation 검증기가 실제로 파싱한 같은 buffer의 raw digest를 사용합니다. 관측한 물리 바이트가 이 digest와 다르면 파일은 보존하되 미검증·부분 상태로 표시합니다. 경로를 전후로 다시 읽는 것만으로는 이 결합이나 ABA 치환 방지를 증명하지 못합니다. 이후 reader/writer 수명까지 인증하는 것은 아닙니다.

## 증분 규모 개선의 적용 범위

명시적 whole-file gzip과 기존 domain-bundles-v1 스냅샷 읽기는 유지합니다. 전체 World/Graph hash·원문·Project·권한 검증은 줄이지 않습니다. 같은 관측의 변경 원문은 분석 후 누적하지 않으며, 재사용하는 이전 분석의 소유 검증은 유지합니다. 사용자 cache/save/pin/승인 절차나 daemon은 추가하지 않습니다.

다음은 위 coalesced v3 구현보다 앞선, 서로 다른 별도 실험의 기록이며 현재 기본 v3가 미채택이라는 뜻이 아닙니다.

파일별 관계 재사용과 두 packed-chunk 형식은 별도 로컬 고정 후보에서 시험했습니다. 관계 재사용의 검증/복사 비용과 chunk의 전체 복원·파일 검사 비용 때문에 해당 측정에서 전체 지연이 증가해 활성 제품 경로에는 채택하지 않았습니다. 정확한 전체 codeAnalysisInputBasis 재사용은 유지합니다. 전체 탐색/해시·관계 생성·직렬화/검증·스냅샷 목록 및 Git namespace 검사 비용은 남아 있으며, 이 수정만으로 전체 파이프라인이 변경량에 비례한다고 하지 않습니다. 증분 분석 개선이 자동으로 이력·원문 이관이나 GC·ref 삭제를 실행하지 않으며, 명시적 storage-gc는 위의 별도 계약을 따릅니다.

### 요청 안에서의 private Git 읽기

Private Git 객체는 선택한 객체 묶음마다 제한된 `cat-file --batch` 자식으로 읽습니다. 정확한 OID·객체 type·선언 크기·Git 원문 hash·frame 종결자·완전한 EOF를 확인합니다. metadata를 먼저 검증한 뒤 snapshot 본문 한도를 정하고, decoder가 stream buffer를 소유합니다. 같은 작업 deadline·취소를 적용하며 모든 자식의 종료를 확인한 뒤 반환합니다. 격리된 정리 검증도 main store로 우회하지 않고 같은 프로토콜을 소비합니다.

바뀌는 것은 하위 프로세스 조정입니다. 전체 World/Graph·Project 검증과 정확한 snapshot 주소·namespace 검사·기존 게시/정리 수명은 유지합니다. daemon·네트워크·공유 권한·영구 읽기 cache를 추가하지 않습니다. 명시적 whole gzip도 계속 사용할 수 있으며 자식 수 감소만으로 프로젝트 전체 성능 향상을 주장하지 않습니다.

## 혼합 저장소의 실제 물리 회수

명시적 정리는 stdout을 제한된 stream으로 받아 자기완결 pack을 만듭니다. 쓰기 전에 SHA256 index-v2 공간을 예약하고 하나의 전체 deadline을 공유합니다. 기존 DB나 alternate가 없는 격리 scratch에서 필요한 모든 OID·type·raw hash를 검증합니다. 새 pack을 먼저, idx를 마지막으로 공개하고 old idx부터 제거합니다. 완전히 같은 기존 pair는 검증해 재사용하며 삭제 대상에서 제외합니다. 보존·삭제 실패한 snapshot 표현의 domain/object 의존성은 계속 운영상 pin입니다. 실제 history 전체가 참조 중이면 스냅샷 삭제 0이 정답입니다.

Pack 생성·index·검증은 기존 검증된 native process supervisor로 자식 트리를 정리합니다. 이 기능이 없으면 physical pack 단계만 보류하며 일반 조회·작업의 새 필수조건으로 삼지 않습니다. 기존 one-shot 입력 4 MiB 경계를 실행 전에 검사하고 목록을 잘라 부분 pack을 성공으로 만들지 않습니다. 취소·공간 부족·불명 lock/sidecar·부분 효과를 그대로 보고합니다. 일반 작업 옆에서 destructive Git prune/repack을 실행하지 않습니다. 순수 Git 조회는 제한된 pack 열기 경합에서 처음 고른 OID·store·raw hash만 재획득하며 current를 새로 고르거나 권한·digest 실패를 숨기지 않습니다.

동기·zero-write 진단은 Git/domain 바이너리 내부를 잘못 텍스트로 읽지 않고 추가 backend 관측이 필요함을 표시합니다. CLI에는 기존의 비동기 typed 보존 투영도 포함됩니다. 어느 조회도 삭제 인증은 아닙니다. 불명 crash staging/pack은 보존하며 나이·PID 추측으로 소유권을 훔치거나 예전 효과를 자동 재실행하지 않습니다.

후속 명시적 정리는 owner/config·정확한 실물 identity·PACK checksum·snapshot metadata를 격리 scratch에서 검증한 뒤 올바른 이름의 private pack을 idx 없이도 다시 조사할 수 있습니다. scratch는 순차 생성하고 다음 pack·producer 전에 제거하며, 전체 임시 저장 공간과 작업 deadline을 공유합니다. 순수 진단은 계속 무기록 조회입니다. 알 수 없거나 손상된 내용·다른 Project의 metadata, 보존 의존성 증명 부족은 남은 후보 전체를 보존합니다. 전체 의존성은 입증됐지만 main producer가 정확한 보존 객체를 읽을 수 없는 경우에만 물리 pack 단계를 보류합니다. scratch index로 main을 복구하지 않습니다. 새로운 producer가 전체 보존 집합을 독립 검증한 경우에만 변경 없는 동일 unindexed pack을 재사용하고 자기 index를 마지막으로 게시할 수 있으며, 이전 효과의 replay가 아닌 새 명시적 정리입니다.

일시 participant/attempt와 두 create-only ref lock은 Project·nonce·host·PID·고정 Node runtime 시작 기준값을 결합합니다. 짧은 효과 경계에서 검증한 attempt 소유 정보를 전달하며 PID가 같아도 runtime 시작 기준값이 다르면 해당 소유자의 효과나 정리를 수행하지 않습니다. 명시된 runtime 기준값은 별도 조회한 OS CreationDate나 불명·과거 소유자를 회수할 근거가 아닙니다. 일반 작업에 OS 프로세스 조회를 추가하지 않습니다.

GC 취소는 native supervisor에 한 번 종료를 요청하고 작업의 원래 절대 deadline 안에서 정리 증명을 기다립니다. 해당 deadline에 도달해야 강제 종료하며 deadline을 늘리거나 정리 성공을 추정하지 않습니다. 멈춘 supervisor는 남은 작업 deadline까지, 기존 기본값 기준 최대 30초를 사용할 수 있습니다. 용량 상한이나 원래 오류는 그대로 실패이며 정리를 검증할 수 없는 경우도 성공으로 처리하지 않습니다.

## 관측 용량의 범위

`storedBytes`는 기존 snapshot 파일 집계 의미를 유지합니다. 별도 `physicalStorage`는 domain bundle·private Git·source bundle·기타 Project 파일을 포함한 backend별·전체 regular-file 길이를 관측합니다. 제외한 위험 경로·일시적 조정 파일과 제한으로 생긴 부분 범위를 공개합니다. 디스크 할당량이나 안전 회수 가능량이 아닙니다. apply는 별도 재탐색 없이 정리 전 typed inventory 범위를 반환합니다. 이 진단 합계는 삭제 후보 선정에 사용하지 않습니다.

## 코드 조각 형식과 검증

v3 index는 중복되지 않는 bucket descriptor, family별 정확한 개수와 list별 원래 순서를 보관합니다. leaf의 group·bucket·family shape가 엄격히 검증되므로 다른 family가 누락을 가리지 못합니다. index·leaf는 기존 domain envelope schema 1 / producer 0.1.0을 유지합니다. 최대 128개 leaf와 두 index가 필요하며 요청별 검증은 최대 512개 part, 깊이 3과 기존 전체 decoded-byte 상한을 유지합니다. 옛 v1/v2는 기존 여덟 part 상한 그대로입니다. 이 제한은 저장 형식의 범위이며 Context 예산이나 의미 판정 게이트가 아닙니다.

각 descriptor의 Project·domain·관리 주소·encoding·선언 byte·digest를 검증하고 같은 주소의 상충 선언은 거부합니다. root·bundle fd 읽기는 관측한 크기만 할당하고 추가 sentinel 한 바이트까지만 확인하며 전후 identity 검사도 유지합니다. 복원한 전체 byte length·SHA와 원래 World/Graph 검증을 모두 통과해야 합니다.

typed GC는 같은 family 문법으로 index→leaf 의존성을 검증하며 제한된 descriptor·개수 요약만 유지합니다. current·previous·history, 정확한 index/leaf byte pin과 삭제 실패 후 남은 root가 하위 조각을 보존합니다. 알 수 없거나 누락·손상·다른 Project의 조각이면 검증되지 않은 삭제를 막습니다. GC는 명시적 실행, 기존 취소와 전체 deadline을 유지하고 자동 이관·백그라운드 정리를 추가하지 않습니다.
