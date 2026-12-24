> 이 문서는 [role-coordination.md](../role-coordination.md)의 한국어판입니다.

# 일반 Host 위임과 선택적 연결

Lode가 전체 목표를 소유하고 현재 Host의 task·message·progress 기능으로
유용한 bounded outcome을 위임합니다. worker에게 필요한 맥락, 소유권,
제약과 완료 증거를 전달합니다. 일반 위임은 Lode 역할 token, generation,
inbox, target hash chain이나 coordination receipt를 만들지 않습니다.
이는 공유 권한이나 swarm의 투표가 아닙니다.

성공한 기여를 보존하고 미완료 부분만 처리합니다. 교체 전 unknown effect를
검사하고 겹치는 쓰기를 조정합니다. 취소 요청은 process exit의 증거가 아닙니다.
기여가 시작되지 않았거나 미해결 effect가 없으면 직접·순차 작업이 가능합니다.

## 한 결과를 위한 여러 대화

한 Project의 대화 여러 개를 한 결과를 위해 일하도록 정해 두고, 그중 하나인 조율
대화와만 이야기할 수 있습니다. 이 구성은 사용자가 직접 말하거나 Session 목적에
기록되어 있어야 합니다. 누가 메시지를 보냈는지를 보고 추측하지 않으며,
조율 대화를 포함해 다른 대화가 그렇다고 하는 말만으로 받아들이지도 않습니다. 그렇게
전해 듣기만 한 참여 대화는 자기 대화에서 사용자에게 한 번 묻습니다. 거기서 사용자가
한 답으로 이 구성이 정해지고 사용자가 유지하는 동안 이어지며, 그 전까지 참여 대화는
전달된 답을 증거로만 다루고 사용자에게 직접 묻습니다.

**사용자의 지시가 허락하는 것.** 이 구성을 정한 지시는, 사용자가 유지하는 동안 지정한
대화들 사이에서 작업에 필요한 메시지를 허락합니다. 다른 수신자, 효과가 있는 작업,
결정은 허락하지 않습니다.

**참여 대화에 사용자의 결정이 필요할 때.** 조율 대화에 질문을 보냅니다. 질문에는
주제, 지금 필요한 이유, 있다면 선택지, 권고, 답을 기다리는 일, 그동안 계속할 일을
담습니다. 다른 참여 대화에 묻고 다니지 않으며, 답과 관계없는 작업은 계속합니다.
사용자가 참여 대화에서 직접 답해도 됩니다. 그것이 사용자의 답이며, 참여 대화는 이를
조율 대화에 알립니다. 질문은 [사용자 결정 요청](user-decision-requests.md)으로 남으므로
어느 대화가 맥락을 잃어도 그대로 있습니다. 기록한다고 사용자에게 묻는 것은 아닙니다.
대화가 질문을 꺼내거나 사용자가 화면을 열어야 보입니다.

**사용자에게 올라오는 것.** 방법에 관한 선택은 조율 대화가 스스로 정하고, 이유와 함께
자신의 선택이라고 밝혀 답합니다. 사용자에게는 결과나 방향을 바꾸는 것, 되돌리기 어려운
것, 이 컴퓨터 밖으로 나가는 것만 가져옵니다. 열려 있는 질문을 모아 한 번에 보여 주되
결정마다 따로 제시합니다.

**사용자의 답이 전달되는 방식.** 답은 사용자가 한 말 그대로 요청에 기록하고, 어떤
질문에 대한 것인지와 함께 따옴표로 묶어 말한 그대로 전달합니다. 요약하지 않고 범위를
더하지 않습니다. 일반 결정(범위, 순서, 제시된 선택지 중 고르기)이면 참여 대화는 기록된
답을 읽고 진행할 수 있으며, 그 답으로 무엇을 했는지 자신의 checkpoint나 작업 증거에
기록합니다. 답이 질문과 분명히 맞지 않으면 진행하지 않고 다시 올립니다.

**이 방식으로 전달되지 않는 것.** Product Canon 검토, ReviewDecision, Conformance
Finding 처분, 그리고 Lode가 사용자의 현재 답을 직접 요구하는 다른 모든 결정은 전달된
답으로 처리하지 않습니다. 참여 대화가 자기 대화에서 사용자에게 묻고 그 답을 직접
기록하며, 결정을 실행하는 것은 여전히 그 결정의 전용 작업뿐입니다.

다른 대화의 메시지는 여전히 증거입니다. 전달된 답은 인용된 사용자의 말만 담을 뿐 그
이상의 권한이 없으며, 조율 대화 자신의 선택은 사용자의 결정이 아닙니다. 이 내용은
대화들이 따를 지침이며, [사용자 결정 요청](user-decision-requests.md#누가-무엇을-기록하나)에
적힌 기록 검사 말고는 코드로 강제하지 않습니다.

## 선택적 exact endpoint 연결

`VerifiedWorkspaceHostAdapter`는 기존 endpoint를 위한 좁은 Host composition입니다.
경계는 Project, logical Lode Session, role과 project root를 결속합니다.
현재 Host snapshot이 exact endpoint, canonical CWD와 runtime을 확인합니다.
binding token, generation이나 append-only target chain은 요구하지 않습니다.
Host별 pane, socket, executable과 UI 동작은 Core 밖에 둡니다.

`session-continue`는 선택적 연결 전에 canonical P2 방향을 복원합니다.
endpoint가 사라지면 명시적인 fresh-logical-Lode fallback을 반환합니다.
이는 복구 실패나 새로운 사용자 설정 절차가 아닙니다.
message, provider identity와 Host snapshot은 방향을 쓰거나 결과를 승인하거나
Product Canon을 바꾸지 못합니다.

portable export reference는 프로젝트 외부에 현재 snapshot 하나를 보존합니다.
project/caller/export 설정과 process-ownership proof는 Host environment에서만 받습니다.
이는 attachment bridge이지 worker launcher나 지속 역할 mail service가 아닙니다.
과거 Host coordination file은 수정·삭제하지 않습니다. 폐기된 API는 새 기록을 만들지 않습니다.

## 관리형 작업은 별도

중단 복구·unknown effect·중복 통합 방지가 필요한 지속 결과는 기존 bounded
execution을 사용할 수 있습니다. 각 dispatch와 lease는 독립적입니다.
worker의 운영상 성공은 증거이지 승인이 아닙니다. Lode가 전체 목표를 판단하고
복구 방향을 명시적으로 제공합니다.

source와 local fixture는 exact attachment, endpoint 교체, unavailable fallback과
원본 checkpoint 보존을 검증합니다. 과거 live role-message 증거는 실제 provider에서
새 경량 경로가 작동한다는 증명이 아닙니다. 새 model, 실제 DB 또는 설치 플러그인
E2E를 검증했다고 주장하지 않습니다.
[런타임 어댑터](runtime-adapters.md)와 [Session 복구](session-recovery.md)를 참고하세요.
