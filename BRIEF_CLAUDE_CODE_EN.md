# Brief for Claude Code — Autonomous BDI Agent for OpenFront.io

> **Meta-instructions for Claude Code:** read this brief in full before writing any code. This is a university project: the value lies in **architectural clarity** and **faithfulness to the Rao & Georgeff BDI model (1991, 1995)**, not just in winning games. Proceed through the numbered phases, and **stop at the end of each phase** to show me the output and wait for my confirmation before moving on.

---

## Language conventions (IMPORTANT — read first)

- **This brief is written in English for precision.** Technical directives to you (Claude Code) should be interpreted as-is.
- **ALL code comments, docstrings, and user-facing documentation** (`README.md`, `ARCHITECTURE.md`, `PROTOCOL.md`, log explanation strings, the `why` field of explain logs) **MUST be written in Italian** — this is a university project in Italy and the examiner will read those artifacts.
- Keep technical terms in English even inside Italian comments, where they are standard in the literature: *"deliberation cycle", "commitment strategy", "belief revision", "plan library", "practical reasoning", "trigger/context/body"*.
- **Variable names, function names, class names, file names: English** (standard practice).
- **Git commit messages: English.**
- **Test descriptions (`describe`/`it` strings): English** (they read like code).

Example of the expected style inside a source file:

```javascript
/**
 * BeliefBase — rappresenta l'insieme delle credenze dell'agente sul mondo.
 *
 * Nel modello BDI (Rao & Georgeff, 1995) le belief sono la componente
 * informativa: ciò che l'agente "crede" essere vero del mondo in un
 * dato istante, derivato dai percetti. Le belief non sono la verità
 * oggettiva — possono essere obsolete o errate (fog of war, latenza rete).
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §2.1 "Belief"
 *  - Wooldridge (2009), cap. 4.4
 */
export class BeliefBase {
  /**
   * Aggiorna la belief base a partire dai percetti ricevuti dal turn.
   * @param {TurnPayload} percepts
   */
  update(percepts) { /* ... */ }
}
```

---

## 0. Context and constraints

**Goal:** build an autonomous agent in **JavaScript (Node.js)** that plays OpenFront.io by connecting via **native WebSocket** (no browser automation). The agent must implement a **classical BDI architecture** (Belief-Desire-Intention) in AgentSpeak style, with clean separation of the three modules, an explicit deliberation cycle, and a configurable commitment strategy.

**User-imposed constraints:**
- Language: **JavaScript** (Node.js ≥ 20). No TypeScript in the agent code (but we can read TS from the game sources).
- Transport: **native WebSocket** (`ws` library). No Playwright/Puppeteer.
- Architecture: **rigorous BDI**, with bibliographic references in the comments.
- Priorities: **(1) clean B/D/I architecture, (2) competitive performance**.
- Didactic: every module must have a header comment block explaining the component's role in the BDI model, with a reference to the relevant paper.

**Things I already know about the game (don't rediscover them, verify them directly in the source):**
- OpenFront is open source, repo: `https://github.com/openfrontio/OpenFrontIO` (AGPL-3.0, TypeScript).
- Structure: `src/client` (frontend), `src/core` (shared client/server logic — **message types live here**), `src/server` (backend).
- **Deterministic lockstep architecture**: client and server run the same `GameImpl` on the same turn data.
- **Turn-based protocol**: the client sends `Intent` objects (attack, build, spawn, ...) via WebSocket; the server collects all intents, bundles them into a `Turn`, and broadcasts them **every 100ms** (`turnIntervalMs` in `src/core/configuration/DefaultConfig.ts`).
- Key files to study first: `src/core/Schemas.ts` (if it exists, otherwise search for `ClientMessage`/`ServerMessage`/`Intent`/`Turn`), `src/core/game/GameUpdates.ts`, `src/core/execution/` (contains action types).

**Key implication for the BDI agent:** the agent's BDI cycle must **synchronize on the 100ms server turns**. At every received turn we update beliefs, redeliberate if needed, and emit zero or more Intents. This avoids race conditions and makes behavior reproducible.

---

## 1. Bibliographic references to cite in the comments

Header comments of the main modules must cite the correct references. Use these canonical citations:

- **Rao, A. S., & Georgeff, M. P. (1991).** *Modeling Rational Agents within a BDI-Architecture.* In KR'91. — Initial formalization.
- **Rao, A. S., & Georgeff, M. P. (1995).** *BDI Agents: From Theory to Practice.* In ICMAS'95. — The reference paper for the **deliberation cycle** we'll implement.
- **Rao, A. S. (1996).** *AgentSpeak(L): BDI Agents Speak Out in a Logical Computable Language.* In MAAMAW'96. — Inspiration for the syntax of **plans** (triggering event + context + body).
- **Bratman, M. E. (1987).** *Intention, Plans, and Practical Reason.* Harvard UP. — Philosophical basis of intention-as-commitment.
- **Wooldridge, M. (2009).** *An Introduction to MultiAgent Systems* (2nd ed.), Wiley, ch. 4. — Standard didactic reference.

Suggested format at the top of modules (note: **the prose is in Italian**, the refs stay in their original form):

```javascript
/**
 * BeliefBase — rappresenta l'insieme delle credenze dell'agente sul mondo.
 *
 * Nel modello BDI (Rao & Georgeff, 1995) le belief sono la componente
 * informativa: ciò che l'agente "crede" essere vero del mondo in un
 * dato istante, derivato dai percetti. Le belief non sono la verità
 * oggettiva — possono essere obsolete o errate (fog of war, latenza rete).
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §2.1 "Belief"
 *  - Wooldridge (2009), cap. 4.4
 */
```

---

## 2. Project structure

Create **exactly** this structure:

```
openfront-bdi-agent/
├── package.json
├── README.md                    # Project overview for the exam (Italian)
├── PROTOCOL.md                  # Produced in Phase 1 (Italian)
├── ARCHITECTURE.md              # Diagram + BDI cycle explanation (Italian)
├── run.js                       # Entry point: launches one agent
├── src/
│   ├── transport/
│   │   ├── GameClient.js        # WS connection, lobby join, send/recv
│   │   └── protocol.js          # Constants, message encoder/decoder
│   ├── bdi/
│   │   ├── Agent.js             # Main BDI cycle (orchestrator)
│   │   ├── BeliefBase.js        # B component
│   │   ├── DesireLibrary.js     # D component (goal catalog)
│   │   ├── IntentionStack.js    # I component + commitment strategy
│   │   ├── PlanLibrary.js       # Available plans (AgentSpeak-like)
│   │   └── Deliberation.js      # Filter/selection functions
│   ├── domain/
│   │   ├── desires/             # One file per desire: Expand.js, Defend.js, ...
│   │   ├── plans/               # One file per plan
│   │   └── actions/             # Primitive actions (wrapping OpenFront Intents)
│   ├── reasoning/
│   │   ├── Utility.js           # Utility functions for deliberation
│   │   └── ThreatModel.js       # Threat analysis (derived beliefs)
│   └── logging/
│       └── ExplainLogger.js     # Structured BDI cycle log
├── test/
│   ├── beliefBase.test.js
│   ├── deliberation.test.js
│   └── planLibrary.test.js
└── scripts/
    └── probe.js                 # Tool to inspect WS traffic
```

Organization principle:
- `src/bdi/` = **domain-agnostic BDI framework**. Must be reusable for another game.
- `src/domain/` = **OpenFront-specific knowledge** (desires, plans, actions).
- `src/transport/` = **communication layer**, isolated.

This separation is the core of the "clean architecture" requirement and must be emphasized in `ARCHITECTURE.md`.

---

## 3. Development phases (proceed in order, stop between each)

### Phase 1 — Protocol reconnaissance (do NOT write the agent yet)

1. Clone `https://github.com/openfrontio/OpenFrontIO` into a sibling folder `OpenFrontIO-ref/`.
2. Explore `src/core/` and list all types that define WebSocket messages. Look especially for:
   - Definitions of `ClientMessage`, `ServerMessage`, `Intent`, `Turn` (could be `Schemas.ts` or inside `game/`).
   - The config file with `turnIntervalMs` (confirm it's 100ms).
   - Available intents (`AttackIntent`, `BuildIntent`, `SpawnIntent`, `AllianceIntent`, etc.) — search in `src/core/execution/`.
   - How lobby join works (search for `JoinGame`, `lobby`, WS handshake).
   - The actual WebSocket endpoint: find where the client does `new WebSocket(...)`.
3. **Inspect real traffic** as a sanity check: write `scripts/probe.js` that connects to the discovered WS URL, logs raw messages for 30 seconds, then disconnects. Run the probe once against the public server and save a sample to `scripts/samples/raw-traffic.jsonl` (gitignored).
4. Produce **`PROTOCOL.md`** (in Italian) containing:
   - WebSocket URL (staging/prod).
   - Handshake sequence (what the client sends to join).
   - Schema of a `Turn` and an `Intent` (JSON example).
   - Table of available intents with their fields.
   - Format of state events (how territory/troops/gold updates arrive).
   - Notes on encoding (JSON? MessagePack? compressed?).

**End-of-phase check:** `PROTOCOL.md` complete and `scripts/probe.js` working. Show me the doc before proceeding.

### Phase 2 — Transport layer

Write `src/transport/GameClient.js`:
- Connects via WS.
- Joins a lobby with a configurable nickname.
- Exposes an `EventEmitter` with events: `connected`, `gameStart`, `turn` (with turn payload), `gameEnd`, `disconnected`, `error`.
- Exposes a `sendIntent(intent)` method that queues intents to be shipped at the next turn boundary.
- Handles reconnect with exponential backoff.
- **Contains no BDI logic.** Pure I/O.

Write `src/transport/protocol.js` with message-type constants and pure `encode(msg)` / `decode(buffer)` functions (testable).

**Tests:** `test/transport.test.js` with a mock WS verifying encoding/decoding and the join sequence. Must pass offline.

**End-of-phase check:** `node scripts/probe.js` now uses `GameClient` and prints cleanly the events of a real game (even just as a spectator, if possible).

### Phase 3 — BeliefBase

Write `src/bdi/BeliefBase.js`:
- API: `update(percepts)`, `get(key)`, `query(predicate)`, `addDerived(name, fn)`, `snapshot()`.
- Internal state:
  - `self`: `{ id, troops, gold, territoryTiles, cities, ports, samSites, missileSilos, alliances }`
  - `players`: `Map<playerId, PlayerBelief>` (same schema as `self`)
  - `map`: tile structure (compact, e.g. indexed `Uint16Array`) with owner + terrain
  - `inFlight`: `{ boats: [...], missiles: [...] }`
  - `tick`: current turn number
- **Derived beliefs** (recomputed lazily when queried):
  - `isUnderAttack` — true if an enemy boat is heading to our territory.
  - `frontlineTiles` — border tiles adjacent to enemies.
  - `strongestNeighbor(self)` — neighbor with most troops.
  - `threatLevel(playerId)` — 0..1.
  - `economicRatio` — gold per territory tile.
- Header comment with references to Rao & Georgeff (1995) §2.1 and Wooldridge (2009) §4.4.
- **Important**: BeliefBase is *data-only*, decides nothing. Receives percepts from `GameClient` via `Agent`.

Write `test/beliefBase.test.js` with fake percepts to verify updates and derived beliefs.

**End-of-phase check:** the test passes; show me an example `snapshot()`.

### Phase 4 — DesireLibrary and base desires

Every **desire** is a declarative object:
```javascript
{
  id: 'Expand',
  precondition: (B) => /* bool, is the desire applicable? */,
  utility:      (B) => /* number 0..1 */,
  isAchieved:   (B) => /* bool, goal reached? */,
  planTag:      'expand'   // identifies which PlanLibrary plans satisfy it
}
```

Desires to implement in `src/domain/desires/`:
1. **Survive** — always active, utility jumps to 1.0 if `threatLevel > 0.7` or troops falling fast.
2. **Expand** — acquire territory toward neutral/weak tiles. Utility ∝ (nearby available territory) × (troop superiority).
3. **BuildEconomy** — place cities to boost gold/troop generation. Utility ∝ 1 / (current cities + 1) modulated by available gold.
4. **BuildNavy** — place ports for naval attacks. Utility high if there are relevant overseas targets.
5. **FormAlliance** — propose alliance to the strongest neighbor if we're weaker. Utility ∝ threatLevel(neighbor) × (1 − our_power).
6. **BetrayAlliance** — break an alliance if the ally got weak and has appetizing territory. **In-game ethical caveat**: reputation penalty, must be modeled.
7. **NukeThreat** — launch a missile on an enemy troop cluster if we own a silo and the target is worth the cost.
8. **Eliminate(targetId)** — parametric desire, generated dynamically against a specific player when eliminating them would meaningfully shift the political map.

`DesireLibrary.js` exposes: `generateDesires(B)` returning the list of **active** desires (precondition true and not isAchieved) with their current utilities.

**Note on utility**: define all utilities in [0, 1] with `Utility.js` providing helpers (`sigmoid`, `normalize`, `weightedSum`). Comment every formula explaining the intuition (in Italian).

**End-of-phase check:** a script `scripts/dry-run-desires.js` that loads a sample belief (from Phase 3 snapshot) and prints the list of desires with utilities, sorted. Show me the output.

### Phase 5 — PlanLibrary, IntentionStack, Deliberation

**5a) PlanLibrary** (`src/bdi/PlanLibrary.js` + plans in `src/domain/plans/`):

An AgentSpeak-style plan (Rao 1996):
```javascript
{
  id: 'ExpandToWeakestNeighbor',
  trigger: 'expand',            // matches the desire's planTag
  context: (B) => /* bool, plan applicable now? */,
  priority: 5,                  // tie-break between plans for the same trigger
  body: function* (B, actions) {
    // generator: each yield is a primitive action or a sub-goal
    const target = selectWeakestNeighborTile(B);
    yield actions.focus(target);
    while (B.self.troops < requiredTroops(target) && !interrupted()) {
      yield actions.wait();      // wait = skip this turn
    }
    yield actions.attack(target, troopsToSend);
  }
}
```

Minimal set of plans to write:
- `ExpandToWeakestNeighbor` (for desire `Expand`).
- `HoldFrontline` (for `Survive` when attacked): concentrate troops on frontlineTiles.
- `BuildCityInSafeHinterland` (for `BuildEconomy`): place city in least-exposed interior tile.
- `BuildPortOnCoast` (for `BuildNavy`).
- `ProposeAllianceToThreat` (for `FormAlliance`).
- `LaunchNukeOnTroopCluster` (for `NukeThreat`).
- `OpportunisticBetrayal` (for `BetrayAlliance`).

**5b) IntentionStack** (`src/bdi/IntentionStack.js`):

An **intention** is a plan *in execution* with state: `{ planId, desireId, generator, status: 'active'|'suspended'|'done'|'dropped', startedAt, reason }`.

Implement three configurable **commitment strategies** (Rao & Georgeff 1995 §3):
- `blind`: drops only when `isAchieved` or the plan terminates.
- `single-minded`: also drops if the plan's `context()` stops being valid.
- `open-minded`: also drops if another desire has significantly higher utility (threshold e.g. +0.2).

Recommended default: **single-minded**. Expose the choice in `run.js`.

**5c) Deliberation** (`src/bdi/Deliberation.js`):

Implement the BDI cycle functions (Rao & Georgeff 1995, fig. 1):
- `options(B, I)` → candidate desires (delegates to DesireLibrary).
- `filter(B, D, I)` → picks the subset of D to pursue. Strategy: keep current intentions consistent with the commitment strategy, add the max-utility desire if not in conflict.
- `plan(B, goal)` → picks a plan from the PlanLibrary (matching trigger + context true + max priority).
- `reconsider(B, I)` → returns true if it's worth redeliberating now (avoids redeliberating every tick, expensive). Heuristic: true if `tick % 5 == 0` OR an "important" event fired (`isUnderAttack` just became true, alliance broken, player eliminated, etc.).

**End-of-phase check:** `test/deliberation.test.js` covers: all three commitment strategies, plan selection with tie-break, reconsider heuristic.

### Phase 6 — Agent: the main BDI cycle

`src/bdi/Agent.js`:

```javascript
/**
 * Agent — orchestratore del ciclo BDI.
 *
 * Implementa il "practical reasoning cycle" di Rao & Georgeff (1995, fig. 1):
 *
 *   B := B0; I := I0
 *   while (alive):
 *     p   := get_next_percept()
 *     B   := brf(B, p)                // belief revision
 *     if reconsider(B, I):
 *       D := options(B, I)
 *       I := filter(B, D, I)
 *     π   := plan(B, I)
 *     execute(π)                       // un passo di azione
 *     drop_successful_or_impossible(I)
 *
 * Nel nostro caso i percetti arrivano come eventi 'turn' dal GameClient
 * (un turno = 100ms), quindi il ciclo è event-driven ma deterministico
 * rispetto al turno.
 *
 * Riferimenti:
 *  - Rao & Georgeff (1995), §3 "The Abstract Interpreter"
 *  - Wooldridge (2009), cap. 4.6
 */
```

Hook with `GameClient`:
- `gameClient.on('turn', turn => this.onTurn(turn))`
- In `onTurn`: belief revision → (reconsider?) → execute the next step of the active intention → emit resulting Intents.

Stall protection: if no intention is active after `filter`, fall back to an `Idle` intention that does nothing but logs a warning.

### Phase 7 — Explainability

`src/logging/ExplainLogger.js` produces per-tick JSON records appended to `logs/run-<timestamp>.jsonl`:
```json
{
  "tick": 142,
  "beliefsSalient": { "underAttack": true, "gold": 1820, "threatTop": "P7@0.83" },
  "desires": [ {"id": "Survive", "u": 0.91}, {"id": "Expand", "u": 0.44} ],
  "chosenIntention": { "planId": "HoldFrontline", "desireId": "Survive" },
  "action": { "type": "attack", "target": [84,31], "troops": 5000 },
  "why": "Survive utility 0.91 > Expand 0.44; mantenuto single-minded commitment"
}
```

The `why` field is **in Italian** (human-readable by the examiner).

Exam-presentation bonus: `scripts/replay-log.html` — a standalone HTML file reading a `.jsonl` log and rendering it as a clickable reasoning timeline. **Not mandatory in the first iteration**, flag it as a TODO in `README.md`.

### Phase 8 — Real play and tuning

1. `run.js`: CLI with flags `--nick`, `--map`, `--commitment=single-minded|blind|open-minded`, `--log-level`.
2. Run the agent in 20 FFA games against native bots. Produce `test/bench-report.md` (in Italian) with win rate, average territory, average survival time, and **3 examples of key logged decisions** with their textual explanation.
3. Tuning: adjust utility-function weights in a single file `src/reasoning/weights.js` (externalized so the logic stays untouched). Document in `README.md` how to redo tuning.

---

## 4. Code style

- **JavaScript ES modules** (`"type": "module"` in `package.json`).
- Implicit `"use strict"` via ESM.
- Comments **in Italian** (see Language conventions), technical terms in English where standard.
- JSDoc on public methods of BDI classes (the summary line in Italian, `@param`/`@returns` with English type names is fine).
- Zero runtime dependencies beyond `ws`. For tests: `vitest` (minimal) or native `node:test` if you prefer total zero-dep.
- **No classes where a function suffices**: `BeliefBase`, `Agent`, `IntentionStack` → classes. Desires and plans → objects/modules.
- Naming: BDI files in `PascalCase.js` because they export a class; domain files in `camelCase.js` because they export objects/functions.

---

## 5. Things to avoid explicitly

- **Do not use** a pre-built agent framework (e.g. Jason, SPADE, JaCaMo). We're writing BDI by hand because the exam evaluates understanding.
- **Do not hide deliberation** inside a neural network or a generic planner. Utilities must be human-readable.
- **Do not** call the agent API over HTTP/REST: everything via native WebSocket per the stated constraint.
- **Do not** put domain logic (OpenFront intent names) in `src/bdi/`. That goes in `src/domain/` or `src/transport/`.
- **Do not** "big bang" — write a phase, run its tests, stop, wait for OK.

---

## 6. Expected final deliverables

1. Complete code per the structure above, all tests passing.
2. `README.md` (in Italian) with: project overview, ~20-line BDI cycle explanation with pseudocode, run instructions, benchmark results.
3. `ARCHITECTURE.md` (in Italian) with ASCII diagram of components and dataflow between `GameClient`, `BeliefBase`, `DesireLibrary`, `PlanLibrary`, `IntentionStack`, `Agent`.
4. `PROTOCOL.md` from Phase 1 (in Italian).
5. At least one sample `.jsonl` log from a played game.
6. `test/bench-report.md` with 20-game results (in Italian).

---

## 7. Questions to ask me BEFORE starting (only if blocking)

If something about the protocol is ambiguous after Phase 1, ask. Otherwise proceed. Do not ask design decisions you can make yourself (e.g. variable names, specific test cases). Ask if:
- The WebSocket URL is not publicly reachable without captcha/auth that makes the project infeasible.
- The game has active anti-bot protection that completely changes the approach.
- Some desire/plan requires an in-game ethical call you'd rather I make (e.g. is `BetrayAlliance` disabled by default?).

---

**Spirit of the project, one-liner**: this is a didactic experiment applying a classical cognitive architecture to a non-trivial domain. The code must be readable by a professor who knows BDI theoretically but not OpenFront. Every line should be something you could defend verbally during an oral exam.

Good luck.
