> 이 문서는 영어 원문 [`change-sets.md`](../change-sets.md)의 한국어 번역입니다.

# 제공자 중립적 ChangeSet 및 검토된 영향

이 계약을 바꾸려면 먼저 [`architecture.md`](architecture.md)와
[`authority-plane-contract.md`](authority-plane-contract.md)를 읽으세요.

## 목적과 권한

ChangeSet record protocol `0.3.0`은 Git commit, branch, provider 또는 executor attempt와 독립적으로 검토된 하나의 logical change를 기록합니다. ChangeSet은 다음으로부터만 생성됩니다.

- ExecutionContract ContextCapsule에 고정된 검증된 World Model 및 temporal GraphSnapshot;
- 서로 다른 현재의 post-execution World Model 및 SourceSnapshot;
- 일치하는 ResultPacket;
- 수락된 execution ReviewDecision.

ChangeSet은 추가, 수정 및 제거된 `File`, `Symbol`, `Test` revision을 정확히 기록합니다. 검토된 change-lineage status를 갖지만 instruction authority 또는 promotion authority는 없습니다. 새 기록은 생성 전에 이미 관측한 정확한 `worldModelId`, `graphSnapshotId`, `sourceSnapshotId`를 각 endpoint에 고정합니다. 조회 시 보관된 World의 identity·Project·graph/source 쌍을 직접 검증하므로 관련 없는 snapshot 목록을 탐색할 필요가 없습니다. World ID는 정확한 보관 근거의 위치이며 권한을 부여하지 않습니다. Git과 독립적인 graph/source revision, ResultPacket, ReviewDecision이 의미적 근거로 유지됩니다. 기존 record `0.1.0`·`0.2.0` 원문은 두-key endpoint와 bytes·hash·ID를 유지하며, 제한된 pair 조회는 부분 탐색으로 표시할 수 있습니다. state·impact candidate·impact review는 protocol `0.2.0`을 유지합니다. Git은 나중에 선택적 `VcsEvidence`를 첨부할 수 있으며, `.git` directory 또는 commit identity는 필요하지 않습니다.

## 2단계 identity 경계

pre-change snapshot과 post-change snapshot은 ChangeSet이 존재하기 전에 고정됩니다. 그런 다음 후속 World Model rebuild가 ChangeSet을 projection합니다. 이는 자기 참조적인 graph identity를 방지합니다. ChangeSet을 추가하면 GraphSnapshot 및 World Model projection은 변경되지만 이미 고정된 observed SourceSnapshot identity는 변경되지 않습니다.

ChangeSet은 정렬된 0개 이상의 `parentChangeSetIds`를 포함합니다. protocol `0.1.0`부터 여러 parent가 유효합니다. Lode는 ChangeSet을 병합하거나, 조상을 찾아내거나, 서로의 충돌을 감지하고 해결하지 않습니다.

## 영향 candidate 및 review

plugin은 정확한 before/after revision을 비교하고, 기존에 검토된 `IMPLEMENTS` 및 `VERIFIED_BY` receipt만 따라 Feature 또는 Capability impact를 추론합니다. inference는 불변 `ChangeImpactCandidateSet`을 생성하며, `IMPACTS`를 직접 생성하지 않습니다.

명시적 change-impact ReviewDecision은 다음 중 하나를 수행할 수 있습니다.

- `accept-all`;
- 지정된 candidate ID와 함께 `accept-selection`;
- `reject`.

acceptance는 별도의 불변 `ReviewedImpact` receipt와 검토된 `ChangeSet -[:IMPACTS]-> Feature|Capability` edge를 생성합니다. 이 edge는 ChangeSet의 after snapshot이 현재 snapshot이고 대상이 아직 활성일 때만 보입니다. 그 뒤에는 receipt가 과거 또는 stale 증거로 남습니다. rejection은 canonical impact edge를 생성하지 않습니다. candidate node는 temporal traversal과 모든 Context Capsule에서 계속 제외됩니다. 명시적 read-only traversal은 이를 포함하도록 선택할 수 있습니다. 프로젝트 graph(`lode_project_graph`)는 candidate라고 표시해 기본으로 보여 줍니다.

acceptance에는 정확한 candidate evidence가 현재 상태여야 한다는 조건이 계속 적용됩니다. 명시적 `reject`는 freshness를 주장하지 않으므로 오래된 정확한 candidate set을 닫을 수 있습니다. Core는 파생 World view만 먼저 갱신한 뒤 rejection을 기록합니다. 불변 P1 `ReviewDecision`은 재구축 가능한 P4 World/Graph projection과 변경 가능한 state pointer보다 먼저 기록됩니다. 뒤의 쓰기가 실패하면 변경되지 않은 재시도는 그 정확한 영속 결정을 재사용하고, 사용자에게 결정을 다시 요구하지 않은 채 누락된 projection 또는 pointer만 복구합니다. 충돌하는 재시도는 fail closed됩니다. 레거시 orphan P4 projection은 현재의 명시적 요청, 전체 projection digest, review digest, source identity 및 모든 비파생 drift 검사가 일치할 때만 복구할 수 있습니다. Graph는 누락된 권한을 제공하지 않습니다.

변경된 code 또는 test를 Product Canon에 연결하는 검토된 mapping이 없으면 candidate set은 열린 Unknown을 기록하고 `awaiting-evidence` 상태로 유지됩니다.

## 선택적 VCS 증거

VCS evidence protocol `0.1.0`은 명시적으로 선택된 하나 이상의 Git commit observation을 기존 ChangeSet에 첨부합니다. attachment command는 현재 다이제스트가 검증된 `GitDecisionHistory`에 존재하는 commit object ID만 허용합니다. timestamp, message, diff, branch name 또는 executor session에서 equivalence를 추론하지 않습니다.

불변 `VcsEvidence` artifact는 정규화된 `GitCommitObservation` record와 이를 검증한 Git-history identity를 포함합니다. 이를 통해 `.git`, Git executable 또는 원래의 history adapter를 사용할 수 없는 경우에도 나중에 GraphSnapshot을 재구성할 수 있습니다. attachment는 ChangeSet을 편집하지 않으며 그 hash에 Git identity를 추가하지 않습니다. 다음 항목만 projection합니다.

```text
ChangeSet -MATERIALIZED_AS-> VcsEvidence -REFERENCES-> GitCommit
```

이러한 node와 edge는 `instructionAuthority: false`, `promotionAuthority: false`, `evidence-not-instruction`을 갖는 derived evidence입니다. commit은 ChangeSet도 아니며 implementation이 Product Canon을 충족한다는 증거도 아닙니다. missing history, unknown commit ID, source drift, artifact tampering 및 active/pending Run conflict가 있으면 attachment는 fail-closed 방식으로 실패하며, Git과 독립적인 모든 operation은 계속 사용할 수 있습니다.

## 명령

```text
lode-agent change-set-record <project> --input <change-set.json>
lode-agent change-set-status <project>
lode-agent change-set-read <project> --change-set <change-set-id>
lode-agent change-impact-candidates <project> --candidate-set <candidate-set-id>
lode-agent change-impact-review <project> --input <review.json>
lode-agent change-impact-review-read <project> --review <review-decision-id>
lode-agent change-set-vcs-attach <project> --input <vcs-evidence.json>
lode-agent change-set-vcs-read <project> --vcs-evidence <vcs-evidence-id>
```

최소 recording input:

```json
{
  "resultPacketId": "result-packet-<24-hex>",
  "reviewDecisionId": "review-decision-<24-hex>",
  "parentChangeSetIds": []
}
```

`beforeWorldModelId`는 선택 사항입니다. 생략하면 core가 ExecutionContract ContextCapsule에 고정된 정확한 World Model을 복구합니다. 값을 준다면 바로 그 World Model을 가리켜야 합니다. 보존된 다른 World Model을 가리키면 `CHANGE_SET_BASE_SNAPSHOT_MISMATCH`로, 보존되지 않은 것을 가리키면 `WORLD_MODEL_SNAPSHOT_MISSING`으로 거부하고 아무것도 기록하지 않습니다. Lode는 graph snapshot을 비교하며, ContextCapsule에 World Model의 hash가 있으면 그것도 비교합니다. 현재 post-change World Model은 fresh 상태여야 하고 서로 다른 SourceSnapshot을 포함해야 합니다.

review input:

```json
{
  "candidateSetId": "change-impact-candidates-<24-hex>",
  "disposition": "accept-all",
  "acceptedCandidateIds": [],
  "rationale": "Reviewed revision evidence supports the impact."
}
```

VCS evidence attachment input:

```json
{
  "changeSetId": "change-set-<24-hex>",
  "commitIds": ["<40-or-64-hex-git-object-id>"],
  "rationale": "This verified commit observation materializes the reviewed logical change."
}
```

읽기 전용 MCP tool `lode_vcs` (`change_set_status`)와 `lode_vcs` (`evidence`)는 어떤 것도 기록, 검토 또는 promote하지 않고 검증된 state와 attachment를 노출합니다. 정확한 영속 impact decision이 있지만 state pointer 반영이 남았다면 status는 `requiresNewUserDecision: false`인 복구 상태를 표시하고 변경되지 않은 결정을 재시도하도록 안내합니다.

## 프로젝트 아티팩트

```text
.lode/change-sets/current.json
.lode/change-sets/records/change-set-*.json
.lode/change-sets/impact-candidate-sets/change-impact-candidates-*.json
.lode/change-sets/impact-review-decisions/change-impact-review-decision-*.json
.lode/change-sets/vcs-evidence/vcs-evidence-*.json
```

모든 artifact와 pointer는 콘텐츠에서 파생되고 다이제스트로 검증됩니다. source drift, 수락되지 않은 execution review, 일치하지 않는 ResultPacket/ReviewDecision, 누락된 pinned snapshot, stale candidate identity, tampering, active/pending Run conflict 및 빈 revision difference는 fail-closed 방식으로 실패합니다.

각 기록은 자기 id를 이름으로 하는 `<id>.json`에 저장됩니다. 다른 이름으로 복사하거나 이름을 바꾼 파일은 그 이름의 기록이 아닙니다. 프로젝트 그래프는 그런 파일을 인용하지 않고 제외한 입력 목록에 경로를 적습니다. World 빌드(`world-index` 또는 다시 빌드하는 `world-refresh`)는 그런 파일을 그 안에 든 기록의 id와 함께 하나씩 알려 줍니다. 마지막 전체 비교 뒤로 바뀐 것이 없다고 확인한 `world-refresh`는 파일을 다시 살펴보지 않습니다. 복사본은 World에 아무것도 더하지 않습니다. 복사본은 치우고, 이름이 바뀐 파일은 기록의 id로 이름을 되돌리세요.

## Lode가 하지 않는 일

- CI나 filesystem event에서 ChangeSet을 스스로 만들기
- 어떤 commit이 어떤 ChangeSet에 속하는지 추측하거나 스스로 병합하기
- ticket이나 backlog 가져오기
- 변경의 실행 기록 전체를 World graph에 넣기: graph에는 그 변경의 결과와 실행 review를 가리키는 참조만 있고, lineage trace가 나머지 기록을 원본에서 읽습니다
- ChangeSet을 Obsidian이나 Notion에 별도 페이지로 게시하기. 작업 문서와 Project 문서에는 자체 게시 방법이 있습니다. [작업 문서](work-document-projection.md)를 참고하세요.

## 관련된 다른 review

Conformance Finding은 이 review의 state pointer를 재사용하지 않으며 아무것도 막지 않습니다. [Conformance 재정](conformance-reconciliation.md)을 참고하세요. 바뀐 문서를 review하고 적용해도 ChangeSet을 생성하거나 ChangeSet authority를 변경하지 않습니다. [문서 변경 review](document-change-review.md)를 참고하세요.
