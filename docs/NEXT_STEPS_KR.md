# 규빈님 — 아침에 바로 하실 것 (5분)

## 0. 지금 상태 한 줄
**HEARTTAPE** — 60초 앉아 있으면 심박·호흡·HRV·얼굴 랜드마크로 로파이 곡 한 곡과 카세트 슬리브를 만들어 주는 로컬 앱.
SDK 실동작·데모 영상(1:32)·세션 JSON·Audio·DEV 글 초안까지 전부 완성. **공개 GitHub 저장소만 아직 못 만들었습니다** (GitHub 연결 권한에 저장소 생성 권한이 없음 — 아래 1번).

## 1. GitHub 공개 저장소 만들기 (1분) ← 유일하게 남은 차단 요소
GitHub 웹 → **New repository** →
- Owner: `gyubinh001`, Repository name: **`presage-hearttape`**, Public, Add README **No**, 나머지 기본값 → Create.

그다음 이 폴더에서 한 줄 (저장소가 생기면 푸시 권한은 있습니다):
```bash
cd work/hackathons/presage-round2
git remote add origin https://github.com/gyubinh001/presage-hearttape.git
git push -u origin main
```
(로컬 커밋은 이미 완료: `865998e` · 28개 파일 · 21MB)

> 다른 이름으로 만드시면: `README.md`·`docs/DEVTO_DRAFT.md`·`demo/cards.html`(아웃트로 카드)의 `gyubinh001/presage-hearttape` 표기를 바꾸고 커밋 후 푸시하면 됩니다. 데모 영상 아웃트로에도 주소가 박혀 있어서, 이름을 바꿀 땐 영상 아웃트로 재렌더가 필요합니다(가장 쉬운 건 그냥 `presage-hearttape`로 만드는 것).

## 2. DEV.to 제출 글 발행 (2분)
- `docs/DEVTO_DRAFT.md` 전체를 `https://dev.to/new`에 붙여넣기 (front-matter `tags: devchallenge, presagechallenge, webdev, javascript` 포함).
- 커버 이미지(선택): `demo/screens/during-30s.png` 업로드.
- 데모 영상 링크는 GitHub 주소 그대로. (선택) YouTube 업로드 시 링크 교체 — `demo/hearttape-demo.mp4` (1:32, 6.7MB).
- **Publish** → 발행 후 **좋아요(리액션) 1개** 눌러 두기 (동점자 결정에 쓰임, 규정).
- 마감 2026-12-28 16:59 KST.

## 3. (참고) PRESAGEDEV26 코드
- 새 Presage 계정 생성·이메일 인증·로그인·API 키 발급은 끝냈고, 키는 볼트 `PRESAGE_API_KEY_SHELL`(전체 사용) / 로그인은 `physiology.presagetech.com`에 저장.
- 프로모션 코드 `PRESAGEDEV26`은 Stripe 결제창에서 **KRW·USD 모두 "이 프로모션 코드는 유효하지 않습니다"** 로 거절됨(12-25 02:40경, 새 체크아웃 세션에서 2회 확인). 250명 한도가 이미 소진된 것으로 보이는 상태 — 대신 **무료 티어 100크레딧(약 50분)으로 충분히 진행**했고, 이번 작업에서 쓴 크레딧은 10분 남짓.
- 카드는 끝까지 입력하지 않았습니다.

## 4. 만든 것 목록
- `demo/hearttape-demo.mp4` — 1:32 데모 영상 (0:06 통합 코드+실측값, 0:15 실제 60초 테이크, 1:16 결과)
- `demo/hearttape-take.wav` — 데모 테이크 오디오 (62.4초, 44.1kHz stereo)
- `sessions/demo-take.session.json` — 데모 영상의 실제 SDK 패킷 1,798개 (pulse 51 · breath 36 · HRV 13 · landmarks 60초)
- `sessions/demo-ash60.session.json` — 같은 클립 첫 프로브 (pulse 73.1→65.1 등)
- `demo/screens/*.png` — 스크린샷 (커버용)
- `src/`, `public/`, `scripts/` — 앱 전체 소스 + 재현 스크립트
- `docs/DEVTO_DRAFT.md` — 제출 글 (템플릿 7개 섹션 + Consent and Data Handling)
