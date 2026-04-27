#!/usr/bin/env python3
"""Add explicit Economy section to AGENTS.md so codex stops underproducing.
Idempotent (re-run is safe — anchor check prevents double-insertion)."""
PATH = '/home/cbkjh/.openclaw/workspace/AGENTS.md'

with open(PATH, 'r', encoding='utf-8') as f:
    content = f.read()

ANCHOR = "## Spend Rules — 자원 hoarding 은 시간 손실"
NEW_HEADING_MARKER = "## Economy — 일꾼 배치 / 생산 / 확장"

if NEW_HEADING_MARKER in content:
    print("Already patched (Economy section present). Skipping.")
    raise SystemExit(0)

assert ANCHOR in content, f"Anchor not found: {ANCHOR}"

NEW_SECTION = """## Economy — 일꾼 배치 / 생산 / 확장

빈곤한 자원 기반은 적과 같은 시간을 줘도 더 적은 병력만 만들게 한다. 다음은 채취 효율·생산량 관점의 mechanical 가이드 — 절대 규칙은 아니지만 어기면 자원 누수가 누적된다. (전투 시점·병력 구성은 §A1·§A2 그대로 너의 판단.)

### 일꾼 배치 (worker placement)

- **노드 1개당 worker 2~3명**이 최적. 그 이상은 줄서기로 한계 효율 하락, 그 이하는 노드 미가동.
- **본진 mineralCluster 기준 16~20 worker** 가 표준 saturation. 본진만 있는데 worker 8명 이하면 자원 leak 중.
- **닿을 수 있는 mineralNode 마다 supplyDepot 1개** 가 채취의 전제 — depot 없는 raw mineralNode 는 무가치 자산. 게임 초반 5~10 호출 안에 본진 mineralCluster 의 모든 노드에 depot 이 서야 정상 빌드.
- 시작 시점: supplyDepot 1개 + worker 4명. 추가 depot + worker 안 뽑으면 분당 채취량이 200~300 mineral 에서 정체돼 적의 생산을 못 따라간다.

### 생산량 최대화 (production)

- **CC 의 worker 생산 큐는 끊기지 않게 유지**. 큐가 비면 그 50 mineral × 비어있는 시간만큼 직접 손실. `minerals ≥ 50` + `CC.productionQueue 비어있음` = `produce worker` 발행 우선순위.
- worker 1명의 채취량 ≈ 100 mineral/min. 본진 saturation 16 worker → 약 1600 mineral/min. 이 페이스를 못 만들면 빈곤 confirm.
- gas: refinery 1개당 약 300 gas/min. tank/medic tier 갈 거면 refinery 1~2개가 필수 인프라.
- barracks/factory 도 동일 원칙 — idle queue 는 손실. 무엇을 생산할지(marine/medic/tank/등)는 §A1·§A2 의 전략 판단.

### 확장 (expansion)

- 본진 mineral 잔량 < 30% 또는 worker > 16 → 본진 saturation 한계 → multi 검토 신호.
- expansion CC: 750 mineral, 60s 건설. 본진을 saturation 채우기 전에 멀티 가면 ROI 음수 (양쪽 다 부족 worker).
- 새 CC 부근에도 worker 8~16 명 확보 필요 → 양 본진 동시에 worker 큐 유지.

### 경제 자기검증 (매 턴)

- 본진 mineralCluster 의 모든 mineralNode 에 own-team supplyDepot 가 서 있는가? 없는 노드 = 미가공 자산.
- worker 수가 active 노드 수 × 2~3 의 saturation 라인에 닿는가? 미달이면 CC produce worker.
- CC 가 worker 큐를 비우고 idle 인 상태인가? `minerals ≥ 50` 이면 즉시 큐 보충.
- 본진 saturation 후 multi 를 고려했는가? 본진 한계까지 가면 멀티 없이 자원 증가율이 평탄해진다.

"""

content = content.replace(ANCHOR, NEW_SECTION + ANCHOR)

with open(PATH, 'w', encoding='utf-8') as f:
    f.write(content)

print(f"OK. now {len(content)} bytes.")
