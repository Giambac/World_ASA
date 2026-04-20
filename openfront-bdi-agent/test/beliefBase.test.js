/**
 * beliefBase.test.js — verifica i comportamenti della BeliefBase (Fase 3).
 *
 * Ogni test costruisce una piccola mappa deterministica, applica percetti
 * sintetici e controlla gli invarianti attesi (stato, derivate, snapshot,
 * caching). Nessuna I/O, nessun timer.
 *
 * Convenzione della mappa di test:
 *   - 5×5, indici lineari 0..24.
 *   - `me` possiede un 2×2 in alto a sinistra (tile 0, 1, 5, 6).
 *   - `P2` possiede un 2×2 adiacente a destra (tile 2, 3, 7, 8).
 *   - `P3` possiede un 2×2 in basso a destra (tile 18, 19, 23, 24).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { BeliefBase } from "../src/bdi/BeliefBase.js";

const W = 5;
const H = 5;

function buildSeededBase() {
  const b = new BeliefBase({ mapWidth: W, mapHeight: H });
  const mapUpdates = [];
  for (const t of [0, 1, 5, 6]) mapUpdates.push({ tile: t, owner: "me" });
  for (const t of [2, 3, 7, 8]) mapUpdates.push({ tile: t, owner: "P2" });
  for (const t of [18, 19, 23, 24]) mapUpdates.push({ tile: t, owner: "P3" });

  b.update({
    tick: 1,
    myPlayerID: "me",
    self: { id: "me", troops: 1000, gold: 500, territoryTiles: 4, cities: 0 },
    players: [
      { id: "me", troops: 1000, gold: 500, territoryTiles: 4 },
      { id: "P2", troops: 2000, gold: 800, territoryTiles: 4, outgoingAttacks: [] },
      { id: "P3", troops: 500, gold: 200, territoryTiles: 4 },
    ],
    mapUpdates,
    inFlight: { boats: [], missiles: [] },
  });
  return b;
}

// ---------------------------------------------------------------------------
// Stato di base
// ---------------------------------------------------------------------------

describe("BeliefBase.update", () => {
  it("records tick, self id and player counts", () => {
    const b = buildSeededBase();
    assert.equal(b.tick, 1);
    assert.equal(b.self.id, "me");
    assert.equal(b.self.troops, 1000);
    assert.equal(b.players.size, 3);
    assert.equal(b.players.get("P2").troops, 2000);
  });

  it("keeps self and players[self.id] in sync after a partial update", () => {
    const b = buildSeededBase();
    b.update({
      tick: 2,
      players: [{ id: "me", gold: 750 }],
    });
    assert.equal(b.tick, 2);
    assert.equal(b.self.gold, 750);
    assert.equal(b.self.troops, 1000, "campi non toccati restano invariati");
    assert.equal(b.players.get("me").gold, 750);
  });

  it("applies map updates and resolves ownership via ownerOf", () => {
    const b = buildSeededBase();
    assert.equal(b.ownerOf(0), "me");
    assert.equal(b.ownerOf(2), "P2");
    assert.equal(b.ownerOf(24), "P3");
    assert.equal(b.ownerOf(4), null, "tile non aggiornato = neutro");
    assert.equal(b.ownerOf(-1), null);
    assert.equal(b.ownerOf(999), null);
  });

  it("tolerates partial and empty percepts without throwing", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({});
    b.update(null);
    b.update(undefined);
    b.update({ players: [{ id: "P1", troops: 10 }] });
    assert.equal(b.players.get("P1").troops, 10);
  });
});

// ---------------------------------------------------------------------------
// Derivate di default
// ---------------------------------------------------------------------------

describe("BeliefBase derived beliefs", () => {
  it("isUnderAttack is false when no enemy boat is inbound", () => {
    const b = buildSeededBase();
    assert.equal(b.derive("isUnderAttack"), false);
  });

  it("isUnderAttack triggers on an enemy boat targeting us by playerID", () => {
    const b = buildSeededBase();
    b.update({
      tick: 2,
      inFlight: { boats: [{ owner: "P2", targetPlayerID: "me" }] },
    });
    assert.equal(b.derive("isUnderAttack"), true);
  });

  it("isUnderAttack triggers on an enemy boat whose dst sits on our territory", () => {
    const b = buildSeededBase();
    b.update({
      tick: 2,
      inFlight: { boats: [{ owner: "P2", dst: 0 }] },
    });
    assert.equal(b.derive("isUnderAttack"), true);
  });

  it("isUnderAttack ignores retreating boats and our own boats", () => {
    const b = buildSeededBase();
    b.update({
      tick: 2,
      inFlight: {
        boats: [
          { owner: "P2", targetPlayerID: "me", retreating: true },
          { owner: "me", dst: 2 },
        ],
      },
    });
    assert.equal(b.derive("isUnderAttack"), false);
  });

  it("frontlineTiles returns our tiles that touch foreign territory", () => {
    const b = buildSeededBase();
    const front = b.derive("frontlineTiles");
    // Tile 1 confina con 2 (P2); tile 6 confina con 7 (P2). 0 e 5 non
    // toccano territorio straniero nella mappa di test.
    assert.deepEqual([...front].sort((a, z) => a - z), [1, 6]);
  });

  it("frontlineTiles is empty when we own no land adjacent to anyone else", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "me",
      self: { id: "me", troops: 10, territoryTiles: 1 },
      mapUpdates: [{ tile: 12, owner: "me" }], // tile isolato, vicini neutri
    });
    assert.deepEqual(b.derive("frontlineTiles"), []);
  });

  it("strongestNeighbor picks the adjacent player with most troops", () => {
    const b = buildSeededBase();
    // Gli unici vicini di `me` sono P2 (2000 troops). P3 non confina.
    assert.equal(b.derive("strongestNeighbor"), "P2");
  });

  it("strongestNeighbor returns null if we have no frontiers", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "me",
      self: { id: "me", troops: 10 },
      mapUpdates: [{ tile: 12, owner: "me" }],
    });
    assert.equal(b.derive("strongestNeighbor"), null);
  });

  it("threatLevel is bounded to [0,1] and combines ratio + adjacency + incoming", () => {
    const b = buildSeededBase();
    // P2: troops 2000 vs nostri 1000 → ratio ≈ 0.667; adj +0.2 (confina).
    // Niente outgoing attacks → totale ~0.867.
    const t = b.derive("threatLevel", "P2");
    assert.ok(t > 0.8 && t <= 1, `threatLevel(P2) ≈ ${t}`);

    // P3: non confina, ratio 500/1500 ≈ 0.333, niente attacchi → ~0.333.
    const t3 = b.derive("threatLevel", "P3");
    assert.ok(t3 > 0.3 && t3 < 0.4, `threatLevel(P3) ≈ ${t3}`);

    // Self: sempre 0.
    assert.equal(b.derive("threatLevel", "me"), 0);

    // Un attacco in corso fa saturare la somma a 1.
    b.update({
      tick: 2,
      players: [{ id: "P2", troops: 2000, outgoingAttacks: [{ targetID: "me", troops: 9999 }] }],
    });
    assert.equal(b.derive("threatLevel", "P2"), 1);
  });

  it("economicRatio is gold per territory tile", () => {
    const b = buildSeededBase();
    assert.equal(b.derive("economicRatio"), 500 / 4);
  });
});

// ---------------------------------------------------------------------------
// addDerived, query, snapshot, caching
// ---------------------------------------------------------------------------

describe("BeliefBase.addDerived", () => {
  it("registers a custom belief usable via get() and derive()", () => {
    const b = buildSeededBase();
    b.addDerived("richestPlayer", (B) => {
      let best = null;
      let bestGold = -Infinity;
      for (const p of B.players.values()) {
        const g = p.gold ?? 0;
        if (g > bestGold) {
          bestGold = g;
          best = p.id;
        }
      }
      return best;
    });
    assert.equal(b.get("richestPlayer"), "P2");
    assert.equal(b.derive("richestPlayer"), "P2");
  });

  it("rejects invalid registrations", () => {
    const b = new BeliefBase();
    assert.throws(() => b.addDerived("", () => 0), TypeError);
    assert.throws(() => b.addDerived("foo", null), TypeError);
    assert.throws(() => b.derive("nope"), /non registrata/);
  });
});

describe("BeliefBase.query", () => {
  it("runs a predicate against a fresh snapshot", () => {
    const b = buildSeededBase();
    const total = b.query((s) =>
      Object.values(s.players).reduce((acc, p) => acc + (p.troops ?? 0), 0),
    );
    assert.equal(total, 1000 + 2000 + 500);
  });

  it("throws if the argument is not a function", () => {
    const b = buildSeededBase();
    assert.throws(() => b.query("not a function"), TypeError);
  });
});

describe("BeliefBase.snapshot", () => {
  it("returns a self-contained deep-ish copy without typed arrays", () => {
    const b = buildSeededBase();
    const s = b.snapshot();
    assert.equal(s.tick, 1);
    assert.equal(s.self.id, "me");
    assert.deepEqual(Object.keys(s.players).sort(), ["P2", "P3", "me"]);
    assert.equal(s.map.width, W);
    assert.deepEqual(s.map.ownedTiles, { me: 4, P2: 4, P3: 4 });
    // Mutare lo snapshot non altera la base.
    s.self.troops = 0;
    assert.equal(b.self.troops, 1000);
  });
});

describe("BeliefBase caching of derived beliefs", () => {
  it("caches parameter-less beliefs until the next update invalidates them", () => {
    const b = buildSeededBase();
    let calls = 0;
    b.addDerived("counter", () => {
      calls++;
      return calls;
    });
    assert.equal(b.derive("counter"), 1);
    assert.equal(b.derive("counter"), 1, "seconda chiamata: cache hit");
    b.update({ tick: 2 });
    assert.equal(b.derive("counter"), 2, "update invalida la cache");
  });

  it("does not cache parametric beliefs (arity > 1)", () => {
    const b = buildSeededBase();
    let calls = 0;
    b.addDerived("echo", (_B, x) => {
      calls++;
      return x;
    });
    assert.equal(b.derive("echo", 7), 7);
    assert.equal(b.derive("echo", 7), 7);
    assert.equal(calls, 2);
  });
});
