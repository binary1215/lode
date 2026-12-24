# 기여 안내

[English](CONTRIBUTING.md)

변경을 구체적인 동작이나 반례에 연결하세요. 기존 작업·저작자 표시·소스 식별자와
근거·승인·실행의 구분을 유지하세요. 전면 재작성이나 평상시 작업의 새 게이트를 피하세요.

## 변경 검증

package.json에 명시된 Node.js 24 이상과, native supervisor를 빌드할 Go가 필요합니다.
Go는 `native/lode-agent-worker/go.mod`에 적힌 버전 이상을 쓰세요. 스위트에는 빌드된
supervisor가 필요합니다. `LODE_AGENT_PROCESS_SUPERVISOR_FIXTURE_ROOT`가 가리키는 폴더에
프로그램과 manifest가 모두 있으면 `npm test`가 그것을 쓰고, 아니면 먼저 소스에서
빌드합니다. 영향을 받는 테스트부터 실행하고,
의미 있는 검사 이름·실패 조건·skip 사유·테스트별 임시 루트를 유지하세요.
공용 helper도 호출마다 새로운 가변 상태를 만들어야 합니다.
프로세스 소유 검증을 mock으로 대체하지 마세요.

스위트는 한 프로세스에서 실행됩니다. `LODE_AGENT_*`나 `HEAD_AGENT_*`(이전 이름) 변수를
바꿔 놓고 끝나는 테스트는 실패하므로 `t.after`에서 되돌리세요. 한 운영체제 전용
테스트는 `{ skip: condition && "other-os: reason" }`로 선언하고, 그 테스트를
건너뛰는 운영체제마다 `test/fixtures/skip-ledger.json`에 이름을 넣으세요.
`node --test test/npm-test-entrypoint.test.mjs`가 어느 운영체제에서든 이를 확인합니다.

pull request를 올리기 전에 다음을 실행하세요. 하나라도 실패하면 CI가 통과시키지 않습니다.

```text
npm run format:check
npm run verify:docs
npm test
```

CI는 이보다 더 많은 검사를 실행합니다. 전체 목록은
`.github/workflows/go-worker-build-release.yml`에 있습니다.

영향을 받는 계약에 따라 네이티브·배포·런타임 검증을 추가하세요. 통과할 때까지
반복하는 대신 실패 로그를 보존하세요. 검사한 소스 식별자·명령·실제 결과·남은 한계를
기록하세요. 작업 소유 프로세스는 정확한 식별자로 정리하고 공유 프로세스 이름으로
일괄 종료하지 마세요.

## 검증 범위 설명

영어·한국어 문서의 내용을 맞추세요. 소스·단위 검사, 합성 프로토콜 검사,
실제 브라우저 GUI, 실제 provider 동작, 게시·설치·Host 재로드를 구분하세요.
한 종류의 검사나 리뷰 통과가 다른 종류의 성공을 뜻하지 않습니다.

버전을 올릴 때는 `package.json`과 `.codex-plugin/plugin.json`에 같은 버전을 적고,
CHANGELOG.md와 CHANGELOG.ko.md 양쪽에 그 버전의 항목을 같은 수의 최상위 항목으로
넣으세요. 테스트가 변경 기록을 `package.json`과 비교하고, CI가 두 버전 값을 비교합니다.

버전을 올린 변경을 `main`에 병합하면 게시됩니다. workflow는 누구에게도 묻지 않고 작업이
통과하면 마켓플레이스 브랜치를 갱신합니다. 게시 승인은 그 병합 전에 받으세요. GitHub
Release는 버전 태그가 있거나 태그를 지정해 수동으로 실행할 때만 만듭니다. 마켓플레이스 스냅샷을
직접 편집하지 마세요. 로컬 개발 목표·비공개 테스트 데이터·자격 증명을 기여에
포함하지 마세요. 민감한 문제를 신고하기 전 [보안 안내](SECURITY.ko.md)를 확인하고,
게시 정책은 [변경 기록](CHANGELOG.ko.md)을 참고하세요.
