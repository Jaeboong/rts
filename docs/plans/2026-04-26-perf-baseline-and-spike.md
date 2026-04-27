# Phase 54 — Performance baseline cuts + spatial-grid incremental + spike clamp

## Goal
- **Steady-state**: 18fps → 30fps+ during light combat (avg frame <33ms)
- **Spike**: 462ms (2fps) max → <100ms p99 during heavy combat
- 동일 시나리오 (`expansion-custom2` + Scripted AI) 마이크로벤치 재실행으로 검증

## Background (실측)
- avg 62.5ms / median 54.5ms / p95 76.9ms / **p99 223.7ms / max 462.1ms**
- 매 tick `world.entities.values()` 호출 ~28회 (전체 엔티티 풀스캔)
- 매 tick `rebuildSpatialGrid` 2회 (combat.ts:23 + collision.ts:44)
- worst frame 462ms = sim **5 tick 연속 실행** (catchup 메커니즘) — `MAX_CATCHUP_MS=250`이 spike의 직접 원인
- 모든 100ms+ frame에서 `attacking>0, inAttackMove=4, retreating>0, pathChanges 2-9` — combat-triggered

## Why this approach (vs incremental cut만)
- **Spatial grid는 RTS 정석이 incremental update** (entity가 bucket 경계 넘을 때만 update). 매 tick 전체 rebuild는 안티패턴.
- 단순 cut만 해도 일부 개선되지만 grid rebuild가 남으면 N 증가 시 재발.
- 한 phase로 묶어서 가는 게 비용 대비 효과 큼.

## Read first (do not modify until plan approved)
- `src/game/systems/spatial-grid.ts` — 현재 매 tick rebuild 구조
- `src/game/systems/combat.ts:23, 209` — rebuild + ensureSpatialGrid
- `src/game/systems/collision.ts:44` — rebuild
- `src/game/systems/tactical.ts:67, 255` — main loop + computeAttackMoveCentroid
- `src/game/systems/movement.ts` — 위치 업데이트 시점
- `src/game/world.ts` — addEntity/removeEntity
- `src/game/loop.ts:49, 113-129` — MAX_CATCHUP_MS, advanceTickAccumulator
- `src/game/players/runner.ts:14-51` — buildView 호출 지점
- `src/game/players/types.ts` — Player interface
- `src/game/simulate.ts:77-88` — cleanupDead 풀스캔

## Changes

### Group A: Spatial-grid incremental update

**`src/game/systems/spatial-grid.ts`**
- `SpatialGrid`에 `entityBuckets: Map<EntityId, number[]>` 필드 추가 — 각 엔티티가 현재 차지한 bucket 키 배열 기록.
- 신규 함수:
  - `addEntityToGrid(world, e)` — aabb → bucket set 계산 → 각 bucket에 id push + entityBuckets에 set 저장
  - `removeEntityFromGrid(world, id)` — entityBuckets에서 set 가져와 각 bucket에서 id 제거 → entityBuckets에서 delete
  - `updateEntityInGrid(world, e)` — 새 bucket set 계산 → 기존 set과 비교 → 변경 없으면 no-op, 변경이면 remove+add
- 기존 `rebuildSpatialGrid` / `clearSpatialGrid` / `ensureSpatialGrid` 유지 (테스트/세이브로드 fallback). `empty` 플래그도 유지.

**`src/game/world.ts`**
- `addEntity` 끝에서 `addEntityToGrid(world, entity)` 호출
- `removeEntity` 시작에서 `removeEntityFromGrid(world, id)` 호출 (entity 삭제 전)

**`src/game/systems/movement.ts`**
- 위치 업데이트 후 `updateEntityInGrid(world, unit)` 호출 (cell 경계 넘으면 bucket 변경 가능)

**`src/game/systems/collision.ts`**
- 라인 44 `rebuildSpatialGrid(world)` 호출 제거. collision은 movement 직후 실행되니까 movement가 update해둔 grid 그대로 사용.
- separation displacement 적용 후에도 `updateEntityInGrid` 호출 (마지막 push가 bucket을 바꿀 수 있음).

**`src/game/systems/combat.ts`**
- 라인 23 `rebuildSpatialGrid(world)` 호출 제거. 주석에 "production이 collision 뒤에 spawn하니까 필요"라 했는데, production이 incremental insert를 쓰면 불필요.

**`src/game/systems/production.ts`**
- 신규 unit spawn 시 (이미 addEntity 사용 중이면 자동 반영). spawn 시 `addEntity` 경로로만 들어가는지 확인. 직접 entities.set 하는 곳 있으면 addEntity로 통일.

### Group B: buildView throttle / HumanPlayer skip

**`src/game/players/types.ts`**
- `Player` interface에 optional `viewIntervalTicks?: number` 추가 (기본 1 = 매 tick).

**`src/game/players/runner.ts`**
- `runPlayers` 시그니처에 `tickCount: number` 추가 (caller가 world.tickCount 전달).
- 각 player에 대해: `interval = p.viewIntervalTicks ?? 1; if (tickCount % interval !== 0) continue;` 으로 skip.
- buildView 호출 자체를 skip (cache 안 함 — 단순 skip이 가장 안전).

**`src/game/loop.ts`**
- `runPlayers(game.world, game.players, TICK_DT)` → `runPlayers(game.world, game.players, TICK_DT, game.world.tickCount)` 로 인자 추가.

**`src/game/players/human-player.ts`**
- `viewIntervalTicks: Number.POSITIVE_INFINITY` (실질적으로 영원히 skip — HumanPlayer는 input.ts가 별도 처리).

**`src/game/players/scripted-ai.ts`**
- `viewIntervalTicks: 5` (4Hz — Tier 3 wave dispatch는 30s 주기라 충분).

**`src/game/players/nanoclaw-player.ts`, `openclaw-player.ts`**
- `viewIntervalTicks: 5` (LLM 응답이 5-15s라 view를 자주 만들어도 무의미).

### Group C: Tactical 스캔 통합

**`src/game/systems/tactical.ts`**
- `tacticalSystem` 메인 루프 안에서 centroid 계산 (sumX/sumY/count 누적) — `computeAttackMoveCentroid` 별도 루프 제거.
- 단, retreat/chase/holdline은 centroid가 필요 — 1차 pass는 centroid + armed units 수집, 2차 pass는 수집된 배열만 순회 (전체 entities.values 재호출 X).

### Group D: cleanupDead 이벤트화

**`src/game/world.ts`**
- `World`에 `deathQueue: number[]` 필드 추가.
- `markDead(world, id)` helper 추가: `e.dead = true` + `deathQueue.push(id)` (중복 push 방지: 이미 dead면 no-op).

**`src/game/systems/combat.ts`**
- `if (target.hp <= 0) target.dead = true;` → `if (target.hp <= 0) markDead(world, target.id);`

**기타 dead set 위치 grep audit**
- `e.dead = true`로 grep해서 모든 site를 markDead로 교체. (combat 외에 cleanupDead 자체나 테스트 setup 정도일 것)

**`src/game/simulate.ts`**
- `cleanupDead` 풀스캔 제거 → `world.deathQueue` 드레인:
  ```ts
  function cleanupDead(world: World): void {
    while (world.deathQueue.length > 0) {
      const id = world.deathQueue.pop()!;
      const e = world.entities.get(id);
      if (!e) continue;
      releaseStampedResource(world, e);
      removeEntity(world, id);
      reapplyResourceOccupancy(world, e);
    }
  }
  ```

### Group E: Spike clamp

**`src/game/loop.ts`**
- `MAX_CATCHUP_MS = 250` → `100` (5 tick → 2 tick max).
- 효과: tick 80ms 걸려도 한 frame에서 최대 2 tick = 160ms로 캡 (current 400ms+ 절반 이하).

## Verification (모든 항목 통과 후 다음 단계)

### 자동
- [ ] `npm run typecheck` clean
- [ ] `npm test` — 기존 baseline brittle 3건 외 전부 그린 (특히 spatial-grid, combat, collision, production, simulate, gather, healing, tactical, runner)
- [ ] 신규 spatial-grid incremental 테스트 추가:
  - [ ] add → in expected buckets
  - [ ] move (cross bucket) → removed from old, in new
  - [ ] move (same bucket) → no-op (entityBuckets 변경 없음 검증)
  - [ ] remove → not in any bucket
  - [ ] queryRadius 결과가 rebuildSpatialGrid 후 결과와 동일
- [ ] 신규 deathQueue 테스트:
  - [ ] markDead → cleanupDead 후 entity 제거됨
  - [ ] 같은 id 두 번 markDead → 중복 처리 안 됨
- [ ] 신규 runner throttle 테스트:
  - [ ] viewIntervalTicks=5 player는 tick 0,5,10에만 buildView 호출
  - [ ] HumanPlayer는 호출 0회

### 마이크로벤치 (브라우저, expansion-custom2 + Scripted)
- [ ] avg <33ms (30fps+) — 현재 62.5ms
- [ ] p99 <100ms — 현재 223.7ms
- [ ] max <150ms — 현재 462.1ms
- [ ] scans/tick <20 — 현재 ~28
- [ ] pathChanges/spike <10 (변동 작음 — combat 변화 미미한지)

### 시각 (사용자 몫 — 자동 검증 X)
- [ ] F5 후 expansion-custom2 + Scripted 시작 → 전투 시 체감 끊김 사라짐 (사용자 확인)
- [ ] 일반 플레이 (Default 맵 + Scripted) 회귀 없음 (시각)
- [ ] 워커 채취/건설/생산 동작 정상 (회귀 없음, 시각)

## Risks & Mitigation

1. **Incremental spatial grid 누락 site** — entity 위치가 변경되는데 updateEntityInGrid 호출 안 하면 broad-phase에서 stale. 회귀 위험.
   - **완화**: dev 모드에서 매 tick 끝에 `assertGridConsistent(world)` (rebuild 결과와 incremental 결과 비교) 호출하는 옵션 — production 빌드에서는 비활성. 일정 횟수 통과 후 제거.
   - 또는: 신규 테스트에서 movementSystem 호출 후 grid 일관성 검증.

2. **markDead 누락** — `e.dead = true` 직접 쓴 site 놓치면 cleanupDead 안 돌고 dead entity가 영원히 world에 남음.
   - **완화**: grep audit + linter 룰 (eslint custom rule? 또는 그냥 PR diff 검토). 테스트에서 dead-but-not-removed 시나리오 검증.

3. **buildView throttle stale view** — ScriptedAI Tier 3가 5-tick 묵은 데이터로 결정하면 부정확.
   - **완화**: 실제 ScriptedAI 결정 주기는 build-order 단위 (수백 tick 단위)라 5 tick stale은 문제 없음. 기존 `scripted-ai.test.ts` Tier 3 테스트로 회귀 감지.

4. **MAX_CATCHUP_MS=100 후 sim drift** — load가 너무 무거우면 sim이 real-time 따라 못 잡음.
   - **완화**: drift 자체는 게임 시간 지연일 뿐 게임 깨지지 않음 (deterministic). 시각적으로 sim이 느려지는 게 frame stutter보다 낫다는 판단. 추후 부족하면 100→150으로 조정.

## Out of scope (future phases)

- **HPA*** / Hierarchical pathfinding — 64×64 / 200 unit 스케일에는 과잉. 1000+ unit 스케일에서 재검토.
- **Flow fields** — 50+ 동시 이동 케이스 발생하면 검토.
- **Path request global budget** — 본 phase 후에도 spike 잔존 시 추가 (예: max 3 A*/tick, 초과 queue).
- **Squad/group attackMove path 공유** — Tier 3 wave 4기 동시 명령 최적화. 별도 phase.
- **Web Worker로 sim 분리** — 브라우저 멀티스레딩. RTS2 스케일에는 premature.
- **Autoacquire 결과 캐싱** — N tick 동안 같은 target 유지 (현재는 매 tick 재계산).
- **idleAutoGatherSystem 이벤트화** — 워커 idle 진입/이탈 이벤트로 trigger.

## Constraints

- TypeScript strict, no `any`, no `as` for silencing
- Named exports
- 파일 ≤500줄 — spatial-grid.ts가 늘어날 가능성 있음, 초과 시 split
- 주석 기본 안 씀, WHY 비자명할 때만 한 줄 (특히 incremental update의 invariant 한 줄 권장)
- 새 로직에는 vitest 테스트 추가
- `--no-verify` 금지
- **Subagent 위임**: implementation은 general-purpose subagent, `run_in_background: true`. 메인 Claude는 진단/조율/CDP 모니터링.
- 시각 검증은 사용자 몫 — typecheck/test/build 그린이 곧 fix 검증 아님 (frame timing 마이크로벤치로 보강).

## Acceptance

1. `npm run typecheck` clean
2. `npm test` 그린 (pre-existing 3 brittle fail 외)
3. `npm run build` clean
4. 사용자 F5 → expansion-custom2 + Scripted → 마이크로벤치 재실행 (avg <33ms, p99 <100ms, max <150ms 만족)
5. 사용자 시각 확인: 전투 spike 사라짐
