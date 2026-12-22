> 영어 원문: [project-portability.md](../project-portability.md)

# Project와 선택한 기록 옮기기

“이 폴더에서 기존 Project 작업을 이어가자”, “이 대화의 작업을 다른 PC에서 이어갈 수
있게 내보내 줘”라고 요청합니다. Lode는 합의한 방향, 현재 공통 제약, 선택한 Session의
기록과 그 근거 원본을 옮깁니다. Product 온보딩, World 재구축, Run, 별도의 저장·승인
절차를 선행 조건으로 요구하지 않습니다.

## 폴더를 복사한 경우

일반 `resume`은 기존 Project의 위치 계보를 검증합니다. 기록이 최초 위치를 증명하는
사본(Project ID가 기록된 루트에서 파생되었거나 위치 이력이 검증되는 경우)은 원래
폴더가 남아 있든 없든 명시적 resume에서 이동으로 받아들입니다. status 읽기만으로는
아무것도 받아들이지 않습니다. 그 증명이 없는 구형 사본은, 최초 출처가 미확인임을
설명한 뒤 해당 사본에 대해 명시적으로 선택한
`copied_project: "verified-copy"` 초기화·재개 경로를 사용할 수 있습니다. 같은 옛 경로나
Project ID가 있는 모든 파일을 신뢰한다는 뜻은 아닙니다.

수용한 원본 중 바뀌지 않은 것만 계속 읽습니다. 나중에 추가하거나 바꾼 옛 경로의
기록은 그 증명을 빌릴 수 없습니다. 과거 실행 authorization·lease·공급자 연결·현재
실행 권한은 이전하지 않습니다. 이후 정상적인 checkpoint·Run 변경은 검증된 현재
소유자를 사용합니다.

알려진 텍스트 파일이 LF/CRLF 변환으로만 달라졌고, 기존에 기록된 digest를 정확히
재현할 수 있으면 복구할 수 있습니다. 관측한 변경 전 원문을 보관하고 파일별로 적용
직전의 before/after를 확인합니다. BOM 제거, 과거 경로 치환, 임의 JSON 수정이나
변경된 내용을 받아들이기 위한 재해시는 하지 않습니다. 중단 후 확인 가능한 게시이지,
모든 파일을 한꺼번에 바꾸는 원자적 트랜잭션은 아닙니다.
복구는 명시적 resume만 합니다. 이 상태인 옮긴 Project에 대해 읽기 전용 status와 대화
진입은 `relocation_available`(`PROJECT_RELOCATION_AVAILABLE`)과
`projectLocation.byteRepair`를 보고하고 다음 단계로 resume을 안내합니다. 옮기지 않은
Project의 status는 `core_drifted`와 `byteRepair`, 다음 단계
`resume_line_ending_repair`를 보고합니다. 복구 결과는 폴더를 옮기지 않은 경우에도
resume 결과의 `byteRepair`에 나옵니다. 관리 파일이 줄 끝 이외의 내용까지 바뀌었거나
없으면 옮겼든 아니든 아무것도 복구하지 않습니다. resume은 그 파일을 알려 주는
`PROJECT_NOT_READY`로 거절하고, 옮긴 Project의 대화 진입도 같은 코드로 답합니다.

## 선택한 기록을 번들로 옮기기

인자는 에이전트가 작성합니다. 사용자가 JSON이나 ID 목록을 직접 만들 필요는 없습니다.
플러그인 폴더에서 사용할 수 있는 고급 CLI는 다음과 같습니다.

```sh
node scripts/lode.mjs project-export "<project>" --destination "<new-bundle-folder>" --session "<selected-logical-session>"
node scripts/lode.mjs project-bundle-inspect "<bundle-folder>"
node scripts/lode.mjs project-import "<target-project>" --bundle "<bundle-folder>"
```

동일한 typed 도구는 `lode_project_bundle` (`export`/`read`/`import`)입니다. 공통 방향, 선택한 P2·Canon·참조의 정확한 원본과
작업 근거를 담습니다. 다른 Session의 본문, 캐시, 루트 통합 설정, 인증 정보, 살아 있는
lease와 네이티브 연결은 제외합니다. 저장소 작업 파일이나 첨부도 이 작업으로 복사하지
않습니다. 누락한 자료가 필요한 경우 번들뿐 아니라 원래 프로젝트 작업 파일·첨부 또는
별도로 검증한 사본도 함께 보관합니다.

구형 사본의 일부 채택 증명에는 다른 Session의 경로·ID·해시 메타데이터가 들어 있습니다.
기본값인 `provenance_scope: "project-proof-metadata"`는 복구에 필요한 원래 공통 증명
메타데이터만 포함하며, 다른 Session 본문은 제외합니다. Lode는 내보내기를 호출하기 전에
이 범위를 대화로 알립니다. CLI와 stdio MCP도 대상 폴더 생성·첫 복사 전에 범위 안내를
내보냅니다. stdout JSON과 원래 manifest·증명 바이트는 그대로 역할을 유지합니다.
안내는 P4 정보이며, 읽었다는 수신 증명·승인·권한이 아닙니다. 추가 승인 토큰이나
plan·save·bind 절차를 만들지 않습니다.

명시적인 `provenance_scope: "selected-only"` 또는 CLI `--provenance selected-only`는
다른 Session을 언급하는 증명 목록을 제외합니다. 필요한 구형 증명이 빠지면 부분 상태로
표시하고, 빠진 증명을 고쳐 채택을 통과시키지 않습니다. 불완전한 출처 증명은 그 증명에
의존하는 채택만 제한하며, 보관한 선택 원본 조회와 독립적인 일반 작업은 계속합니다.
코드 호출자는 선택적 동기 `onExportScope` Host 콜백을 사용할 수 있으며 콜백이 없어도
raw API를 사용할 수 있습니다. 반환되는 `exportScope`는 저장되지 않는 투영이며,
번들 원본이나 사용자가 안내를 읽었다는 기록으로 승격되지 않습니다.

가져오기는 기본 Session을 바꾸지 않습니다. 같은 Project가 이미 있으면 아직 없는
정확한 선택 Session만 추가하고, 대상의 더 새로운 공통 방향·지식·취소를 유지합니다.
설치 투영은 대상의 현재 설치에서 생성하며, 사용자의 통합 파일·모델·권한 설정은
보존합니다. 반환된 정확한 Session 경로로 이어갑니다. 같은 파일은 재사용하고, 소유가
확인된 미완료 게시만 이어가며, 제3의 상태는 충돌로 보존합니다. 완료했거나 결과가
불확실한 효과를 다시 실행하지 않습니다.

## 보관 원문과 정확한 과거 diff

기본 내보내기는 선택한 Session의 작업 근거가 정확히 인용한, 이미 Lode에 보관된
적격 파일 원문을 포함합니다. 호출 전에 이 범위를 알리며 SourceObservation의 원래
바이트를 그대로 복사합니다. 파일 SHA-256, bundleKey, observation ID·hash는 서로
구별해 보존합니다. 현재 작업 파일 전체·다른 Session 본문·Git의 새 원문 수집은
포함하지 않습니다. 소스·호출 관계·선언의 알려진 형식에는 내보내기 전용 필드 검사를
추가합니다. 모든 깊이와 구조 응답 JSON 내부의 중복 키·이스케이프된 동일 키도
검출합니다. 알 수 없는 profile이나 추가 필드는 원본을 고치지 않고 제외합니다. 일반
원문 조회의 형식을 제한하는 검사는 아닙니다. 해시는 바이트 동일성만 증명하므로 선택
파일의 민감 정보나 생산자 주장의 진실성까지 검증됐다고 하지 않습니다. 공유 전에
포함 범위를 확인합니다.

원문 없이 참조만 옮기려면 대화로 요청하거나 `--sources refs-only`, typed MCP의
`source_mode: "refs-only"`를 사용합니다. 누락·미지원·조회 불가 원문은 범위 안내,
manifest, Handoff, 가져오기 결과에서 참조별 이유로 표시하고 일반 Session 복구는
계속합니다. 확인하지 못한 바이트수는 알 수 없음으로 남깁니다. 내보내기는 로컬 Git을
조회해 누락 원문을 분류하지 않습니다. 기존 조회의 제한된 로컬 Git fallback은 유지하며
그때 찾은 근거와 이관한 원문을 구별합니다. Git 전용 원문 수집은 후속 범위입니다.

새 Project와 기존 동일 Project의 Session 가져오기 모두 원문을 공통 불변 저장 경로에
설치합니다. 검증된 채택·Session 영수증의 정확한 연결로 원문을 직접 찾아, 무관한 보관
번들이 많아도 같은 diff를 읽게 합니다. 원 PC와 작업 파일이 없어도 복구 후 CLI·MCP·
Explorer에서 보관된 두 인용 버전을 비교하며 재내보내기에도 이 연결을 유지합니다.
복사됨·원본 검증됨과 실제 diff 조회 성공은 별도 결과이며 없는 쌍은 부분 상태입니다.

이미 포함 원문을 확정한 manifest의 가져오기는 정확히 수행해야 합니다. 대상 원문이
다르면 조용히 생략해 성공시키지 않고 충돌·미완료로 남깁니다. 대상의 기존 일반 작업은
계속할 수 있습니다. 같은 중단 작업의 재시도는 동일 원본과 영수증을 재사용하고 다른
바이트는 덮어쓰지 않습니다. 참조만 이관하려면 별도로 명시해 새 번들을 만듭니다.

원문 증거 형식은 유지하며 새 portable manifest는 schema 2와
`portable-selected-retained-sources-v1` 기능을 사용합니다. 복구·재이관의 채택·소유 증명
경로도 이를 검사합니다. 새 reader는 schema 1 번들도 읽되 원문 이관은 기록 없음·미검증으로
표시합니다. 구형 reader는 schema 2를 쓰기 전에 거부합니다. 이는 해당 가져오기의
호환성 경계이며 기존 기록이나 일반 작업을 차단하지 않습니다. 원문 증명과 coverage는
P2 방향·승인·실행 권한을 만들지 않습니다.

## 제공자 대화 기록이 들어 있는 번들

0.3.0-beta.142까지는 Claude Code·Codex·OpenCode의 대화 기록을 번들 폴더에 붙이고 같은
클라이언트에서 복원할 수 있었습니다. 이 기능은 0.3.0-beta.143에서 제거했습니다. Windows
x64의 정확히 정해진 클라이언트 빌드에서만 동작했고, Lode는 옛 대화가 아니라 Project
기록에서 작업을 이어가기 때문입니다. 대신하는 기능은 없습니다.

그런 기록(`native-history.json` 또는 `native/<provider>/history`)이 남아 있는 번들도
예전처럼 조회하고 가져올 수 있습니다. 조회 결과의 `nativeHistory`는 기록이 있다는 것과 이
버전이 그것을 읽지 않는다는 것을 알려 줍니다. 있는지만 확인하고 내용은 열지 않습니다.
`lode_project_bundle` (`read`)에 `include_native_history: true`를 주면 기록이 없을 때도
없다고 알려 줍니다. Lode는 이 파일들을 복사하거나 바꾸거나 지우지 않습니다. 비공개 대화
내용이 들어 있을 수 있으니 번들과 함께 둘지는 직접 정하세요.

## HANDOFF.md만 읽고 이어가기

새 export는 읽기 쉬운 `HANDOFF.md`를 기본 생성하고, 생성 당시 digest와 정확한
원본 basis를 최초 bundle manifest에 함께 고정합니다. 선택한 작업 목적, 원본의
조건·취소, 판단과 이유, 보고된 결과, 불확실한 효과와 남은 일을 담습니다.
저장된 관측만으로 완료를 추정하지 않습니다. 긴 작업 필드의 부분 범위와 bundle
안의 원문 object 링크도 표시합니다.

“이 HANDOFF.md를 읽고 현재 요청에 맞게 미완료 작업을 이어가자”라고 요청하면 됩니다.
파일을 읽는 데 Project·DB·provider·checkpoint·새 초기화가 필요하지 않습니다.

```sh
node scripts/lode.mjs project-bundle-inspect "<HANDOFF.md>"
```

기존 `lode_project_bundle` (`read`)에도 `bundle_root` 대신 `handoff_file`을 전달할 수
있습니다. 인자는 에이전트가 준비합니다. byte 페이지는 부분 출력과 다음 offset을
표시하며, 필요한 나머지 근거를 추가로 읽을 수 있습니다.

Handoff는 인용된 P4 맥락이며 새로운 P2 방향이나 재승인이 아닙니다. 현재 대상의
조건·설정·취소가 우선합니다. 읽기는 링크 추적·명령 실행·선택 변경·완료 또는
불확실한 효과의 재시도를 하지 않습니다. 화면용 escaping을 원문 보존으로 주장하지
않으며, 연결된 object가 원래 byte를 보존합니다.

Handoff 누락·변경·안전한 읽기 실패는 공통 원본 검증·import 결과와 별도로 표시합니다.
digest가 다르다는 사실만으로 편집 주체를 사용자라고 단정하지 않습니다. 읽기는
파일을 복구하지 않으며 같은 export를 반복해도 기존 변경 파일을 덮지 않습니다.
manifest·sourceBasis 변조는 여전히 공통 검증 실패입니다. 구형 bundle은 Handoff 없음으로
표시하며 조용히 다시 쓰지 않습니다.
