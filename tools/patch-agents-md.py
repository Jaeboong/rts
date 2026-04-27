#!/usr/bin/env python3
"""One-shot AGENTS.md softening for OpenClaw codex autonomy. Reversible: backup at AGENTS.md.bak.phase55."""
import sys

PATH = '/home/cbkjh/.openclaw/workspace/AGENTS.md'

with open(PATH, 'r', encoding='utf-8') as f:
    content = f.read()

original_len = len(content)

# ---------- Patch 1: §10 item 8 — drop "marine 4기 모이면 attackMove" trigger ----------
P1_OLD = "8. marine 4기 모이면 `attackMove` → 적 base 에. 진군 도중 적 마린 만나면 자동 교전."
P1_NEW = "8. **이동·교전 명령의 기본은 `attackMove` 다.** 무장 유닛(marine/tank/tank-light/medic)을 맵 위 임의 좌표로 보낼 때는 항상 `attackMove(unitIds, target)` — 도중 적 만나면 자동 교전. `move` 는 적과 마주칠 가능성이 없을 때만(본진 내부 재배치 등). 공격 시점·병력 구성·타겟 우선순위는 적 base/multi/army balance/맵 통제 상태를 종합해 직접 판단."
assert P1_OLD in content, f"Patch 1 anchor not found: {P1_OLD[:50]}..."
content = content.replace(P1_OLD, P1_NEW)

# ---------- Patch 2: replace whole "Spend Rules + A1 + A2" block ----------
P2_START = "## Spend Rules — **자원 hoarding 은 패배 신호**"
P2_END_ANCHOR = "## 11. 자주 하는 실수 (피하라)"  # next section that we keep

i = content.index(P2_START)
j = content.index(P2_END_ANCHOR)
# We want to keep "---\n\n" before §11. Find the "---" line just before §11.
# The original ends A2 with: "...우선** 처리한다.\n\n\n---\n\n## 11. ..."
# So slice up to and including the "---\n\n" before §11.
sep_marker = "\n---\n\n"
sep_idx = content.rfind(sep_marker, i, j)
assert sep_idx != -1, "Section separator '---' before §11 not found"
# Replace from P2_START up to (but not including) the "---\n\n" separator
P2_REPLACEMENT = """## Spend Rules — 자원 hoarding 은 시간 손실

자원을 쌓아두는 것 자체가 비용이다 — 적이 그 시간을 쓴다. 다음 임계점들은 hoarding 신호이며, 무엇에 쓸지(또는 의도적으로 보류할지)는 너의 판단이다.

| 조건 | 의미 |
|---|---|
| `minerals > 200` | hoarding — worker / marine / barracks / refinery / CC expansion 중 우선순위 결정 |
| `minerals > 400` | critical hoarding — 시간당 손실 큼 |
| `gas > 200` | gas hoarding — tank / medic / tank-light 또는 추가 refinery 검토 |
| `gas > 400` | critical gas hoarding |
| `barracks ≥ 2 + idle (queue 0)` | 유휴 barracks — 마린 큐 추가 또는 다른 우선순위 비교 |
| `factory + idle + gas ≥ 100` | 유휴 factory — tank / tank-light 생산 검토 |
| `worker idle + 채취 가능 노드 있음` | idle 워커 — gather 또는 CC rally 점검 |

prompt 에 `⚠️ minerals unspent: N` 또는 `⚠️ gas unspent: N` 라인이 보이면 임계 초과 신호. 자기검증:
- 보고된 minerals/gas 가 임계 이하인가? 또는 의도적으로 모은 것인가?
- 모든 ready barracks/factory 큐 상태를 인지했는가?
- refinery 가 1개 이상 있는가? (tier-2 진입 조건)

### A1. Idle army — 정보

본진에 idle 무장 유닛이 쌓이면 시간 비용이 누적된다 — 그 시간 동안 적은 정찰·확장·공격 준비를 한다. 언제 어디로 이동할지(staging/공격/방어 대기)는 너의 전략 판단이다.

**이동 명령의 기본은 `attackMove` 다.** `move` 는 적과 마주칠 가능성이 없을 때만 사용 (예: 본진 내부 워커 재배치). 무장 유닛(marine/tank/tank-light/medic)을 맵 위 임의 좌표로 보낼 때는 항상 `attackMove(unitIds, target)` — 도중 적을 만나면 자동 교전한다. `move` 로 보내면 적을 그냥 지나치거나 사거리 안에 들어가도 가만히 서서 죽는다 (게임 메커닉).

- prompt 에 `army_idle: N` 라인이 보이면 N 명이 명령 없이 본진에 있다는 신호.
- 이미 spawn 된 idle 유닛에게는 `setRally` 가 적용 안 됨 (메커닉상 사실) — 직접 `attackMove(unitIds, target)` 으로 명령해야 움직인다.
- 적 본진/멀티 위치, 적 병력 구성, 우리 병력 구성, 맵 통제 상태를 종합해 staging 위치·공격 시점을 직접 결정한다.

### A2. Defensive posture — 정보

prompt 의 `defensive_posture` 라인은 양 진영 무장 유닛 수 비교 + 적이 base 에 진입했는지를 알려주는 정보다.

- `parity` (적 무장이 우리 무장의 절반 이상): 적이 비등한 병력을 구축 중.
- `BEHIND` (적 무장 ≥ 우리 무장): 수적 열세.
- `CRITICAL` (적 전투 유닛이 CC 15 셀 이내): 본진 방어 가능 거리에 적 진입.

대응(병력 추가 생산, 방어 배치, 역공, 무시)은 너의 판단이다. 적 병력의 위치·구성과 우리 자원·생산 capacity 를 종합해 결정. CRITICAL 이라고 무조건 본진 방어가 정답은 아니다 — 역공이 더 큰 이득일 수도 있다. 단 방어 시 무장 유닛 이동은 §A1 의 attackMove 원칙 그대로 적용 (`move` 가 아니라 `attackMove`).

"""
content = content[:i] + P2_REPLACEMENT + content[sep_idx + 1:]  # +1 to skip the leading newline of "\n---\n\n" since replacement ends with \n

# ---------- Patch 3 (defensive): also drop a residual prescriptive line in §10 if present ----------
# §10 "상황 적응" 의 첫 줄이 directive 스타일이라 톤만 다듬는다 (선택)
P3_OLD = "- 적이 먼저 공격해 오면 marine 들 본진 방어 위치로 attackMove"
P3_NEW = "- 적이 먼저 공격해 오면 방어/역공 결정 후 무장 유닛에 `attackMove` (move 아님)"
if P3_OLD in content:
    content = content.replace(P3_OLD, P3_NEW)

# ---------- Write back ----------
with open(PATH, 'w', encoding='utf-8') as f:
    f.write(content)

print(f"OK. {original_len} -> {len(content)} bytes ({len(content) - original_len:+d}).")
