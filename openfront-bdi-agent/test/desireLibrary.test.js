/**
 * desireLibrary.test.js — verifica la Fase 4.
 *
 * I test costruiscono belief deterministiche e controllano:
 *   - la lista dei desire attivi contiene quelli attesi;
 *   - tutte le utilità sono in [0, 1];
 *   - l'ordinamento è decrescente in utilità;
 *   - le precondizioni e gli isAchieved si comportano correttamente;
 *   - i toggle `betrayAllowed`/`nukesAllowed` escludono i relativi desire;
 *   - `Eliminate(...)` viene generato dinamicamente sui candidati giusti.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { DesireLibrary } from "../src/bdi/DesireLibrary.js";
import { Survive } from "../src/domain/desires/Survive.js";
import { Expand } from "../src/domain/desires/Expand.js";
import { BuildEconomy } from "../src/domain/desires/BuildEconomy.js";
import { BuildNavy } from "../src/domain/desires/BuildNavy.js";
import { FormAlliance } from "../src/domain/desires/FormAlliance.js";
import { BetrayAlliance } from "../src/domain/desires/BetrayAlliance.js";
import { NukeThreat } from "../src/domain/desires/NukeThreat.js";
import { createEliminate } from "../src/domain/desires/Eliminate.js";

const W = 5;
const H = 5;

/**
 * Scenario "standard": `me` 2×2 in alto-sinistra (4 tile), `P2` 2×2
 * adiacente minacciante, `P3` enclave lontana senza confine.
 */
function buildStandardBelief(overrides = {}) {
  const b = new BeliefBase({ mapWidth: W, mapHeight: H });
  const mapUpdates = [];
  for (const t of [0, 1, 5, 6]) mapUpdates.push({ tile: t, owner: "me" });
  for (const t of [2, 3, 7, 8]) mapUpdates.push({ tile: t, owner: "P2" });
  for (const t of [18, 19, 23, 24]) mapUpdates.push({ tile: t, owner: "P3" });

  b.update({
    tick: 1,
    myPlayerID: "me",
    self: {
      id: "me",
      troops: 1000,
      gold: 300,
      territoryTiles: 4,
      cities: 0,
      ports: 0,
      missileSilos: 0,
      alliances: [],
      ...(overrides.self ?? {}),
    },
    players: [
      { id: "me", troops: 1000, gold: 300, territoryTiles: 4 },
      { id: "P2", troops: 2400, gold: 500, territoryTiles: 4 },
      { id: "P3", troops: 500, gold: 150, territoryTiles: 4 },
      ...(overrides.extraPlayers ?? []),
    ],
    mapUpdates,
    inFlight: overrides.inFlight ?? { boats: [], missiles: [] },
  });
  return b;
}

// ---------------------------------------------------------------------------
// Contract universale di ogni desire
// ---------------------------------------------------------------------------

describe("desire contract", () => {
  const ground = [
    Survive,
    Expand,
    BuildEconomy,
    BuildNavy,
    FormAlliance,
    BetrayAlliance,
    NukeThreat,
  ];

  it("each ground desire exposes the required shape", () => {
    for (const d of ground) {
      assert.equal(typeof d.id, "string", `${d.id} id`);
      assert.equal(typeof d.planTag, "string", `${d.id} planTag`);
      assert.equal(typeof d.precondition, "function", `${d.id} precondition`);
      assert.equal(typeof d.utility, "function", `${d.id} utility`);
      assert.equal(typeof d.isAchieved, "function", `${d.id} isAchieved`);
    }
  });

  it("each active desire yields a utility in [0,1] for the standard scenario", () => {
    const B = buildStandardBelief();
    for (const d of ground) {
      const u = d.utility(B);
      assert.ok(
        Number.isFinite(u) && u >= 0 && u <= 1,
        `${d.id} utility out of range: ${u}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Singoli desire: comportamento atteso
// ---------------------------------------------------------------------------

describe("Survive", () => {
  it("saturates to 1.0 when threatLevel > 0.7", () => {
    const B = buildStandardBelief({
      extraPlayers: [{ id: "P2", outgoingAttacks: [{ targetID: "me", troops: 9999 }] }],
    });
    assert.equal(Survive.utility(B), 1);
  });

  it("stays observable (>= 0.05) in peaceful scenarios", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "solo",
      self: { id: "solo", troops: 1000, territoryTiles: 40 },
      players: [{ id: "solo", troops: 1000, territoryTiles: 40 }],
      mapUpdates: [{ tile: 0, owner: "solo" }],
    });
    assert.ok(Survive.utility(b) >= 0.05);
  });

  it("isAchieved when peaceful and well-established", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "solo",
      self: { id: "solo", troops: 1000, territoryTiles: 40 },
      players: [{ id: "solo", troops: 1000, territoryTiles: 40 }],
      mapUpdates: [{ tile: 0, owner: "solo" }],
    });
    assert.equal(Survive.isAchieved(b), true);
  });
});

describe("Expand", () => {
  it("precondition is false if we have no frontline", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "me",
      self: { id: "me", troops: 100, territoryTiles: 1 },
      mapUpdates: [{ tile: 12, owner: "me" }],
    });
    assert.equal(Expand.precondition(b), false);
  });

  it("utility increases when we dominate the frontier", () => {
    const weak = buildStandardBelief();
    const strong = buildStandardBelief({
      self: { troops: 5000 },
      extraPlayers: [{ id: "P2", troops: 400 }],
    });
    assert.ok(Expand.utility(strong) > Expand.utility(weak));
  });
});

describe("BuildEconomy", () => {
  it("is higher early game than late game (decreasing marginal)", () => {
    const early = buildStandardBelief({ self: { cities: 0, gold: 400 } });
    const late = buildStandardBelief({ self: { cities: 4, gold: 400 } });
    assert.ok(BuildEconomy.utility(early) > BuildEconomy.utility(late));
  });

  it("drops to ~0 without gold", () => {
    const broke = buildStandardBelief({ self: { gold: 0, cities: 0 } });
    assert.ok(BuildEconomy.utility(broke) < 0.1);
  });
});

describe("BuildNavy", () => {
  it("precondition requires other players", () => {
    const b = new BeliefBase({ mapWidth: W, mapHeight: H });
    b.update({
      tick: 1,
      myPlayerID: "solo",
      self: { id: "solo", troops: 100, territoryTiles: 4 },
      players: [{ id: "solo", troops: 100, territoryTiles: 4 }],
      mapUpdates: [{ tile: 0, owner: "solo" }],
    });
    assert.equal(BuildNavy.precondition(b), false);
  });

  it("utility goes up with overseas weak targets", () => {
    const withOverseas = buildStandardBelief({
      self: { gold: 600 },
      extraPlayers: [{ id: "P5", troops: 100, territoryTiles: 10, isAlive: true }],
    });
    const withoutOverseas = buildStandardBelief({ self: { gold: 600 } });
    assert.ok(BuildNavy.utility(withOverseas) >= BuildNavy.utility(withoutOverseas));
  });
});

describe("FormAlliance", () => {
  it("activates when a strong neighbor is a real threat", () => {
    const B = buildStandardBelief();
    assert.equal(FormAlliance.precondition(B), true);
    assert.ok(FormAlliance.utility(B) > 0.2);
  });

  it("isAchieved once the strongest neighbor is already an ally", () => {
    const B = buildStandardBelief({ self: { alliances: ["P2"] } });
    assert.equal(FormAlliance.isAchieved(B), true);
  });
});

describe("BetrayAlliance", () => {
  it("precondition requires an adjacent weaker ally", () => {
    const noAlly = buildStandardBelief();
    assert.equal(BetrayAlliance.precondition(noAlly), false);

    // P2 è confinante; lo rendiamo alleato ma debole.
    const betrayable = buildStandardBelief({
      self: { alliances: ["P2"] },
      extraPlayers: [{ id: "P2", troops: 200 }],
    });
    assert.equal(BetrayAlliance.precondition(betrayable), true);
  });

  it("utility is tempered by the reputation penalty", () => {
    const betrayable = buildStandardBelief({
      self: { alliances: ["P2"], troops: 2000 },
      extraPlayers: [{ id: "P2", troops: 100 }],
    });
    const u = BetrayAlliance.utility(betrayable);
    assert.ok(u >= 0 && u <= 1, `u=${u}`);
    assert.ok(u <= 0.8, "la penalità reputazionale impedisce saturazione immediata");
  });
});

describe("NukeThreat", () => {
  it("precondition requires a silo and a sufficiently threatening target", () => {
    const noSilo = buildStandardBelief();
    assert.equal(NukeThreat.precondition(noSilo), false);

    const armed = buildStandardBelief({
      self: { missileSilos: 1, gold: 1500 },
      extraPlayers: [
        { id: "P2", outgoingAttacks: [{ targetID: "me", troops: 5000 }] },
      ],
    });
    assert.equal(NukeThreat.precondition(armed), true);
    assert.ok(NukeThreat.utility(armed) > 0.2);
  });
});

describe("Eliminate(targetId)", () => {
  it("isAchieved when the target is dead", () => {
    const B = buildStandardBelief({
      extraPlayers: [{ id: "P2", isAlive: false }],
    });
    const d = createEliminate("P2");
    assert.equal(d.isAchieved(B), true);
    assert.equal(d.precondition(B), false);
  });

  it("requires troop superiority in precondition", () => {
    const B = buildStandardBelief();
    const d = createEliminate("P2"); // P2 has 2400 vs our 1000
    assert.equal(d.precondition(B), false);
  });

  it("factory rejects bad ids", () => {
    assert.throws(() => createEliminate(""), TypeError);
    assert.throws(() => createEliminate(42), TypeError);
  });
});

// ---------------------------------------------------------------------------
// DesireLibrary
// ---------------------------------------------------------------------------

describe("DesireLibrary.generateDesires", () => {
  it("returns active desires sorted by utility descending", () => {
    const B = buildStandardBelief();
    const lib = new DesireLibrary();
    const desires = lib.generateDesires(B);
    assert.ok(desires.length > 0);
    for (let i = 1; i < desires.length; i++) {
      assert.ok(
        desires[i - 1].utility >= desires[i].utility,
        `sorted descending at ${i}`,
      );
    }
    for (const d of desires) {
      assert.ok(d.utility >= 0 && d.utility <= 1);
    }
  });

  it("includes Survive, Expand, FormAlliance in the standard scenario", () => {
    const B = buildStandardBelief();
    const ids = new Set(new DesireLibrary().generateDesires(B).map((d) => d.id));
    assert.ok(ids.has("Survive"));
    assert.ok(ids.has("Expand"));
    assert.ok(ids.has("FormAlliance"));
  });

  it("honors the betrayAllowed / nukesAllowed toggles", () => {
    const B = buildStandardBelief({
      self: { alliances: ["P2"], missileSilos: 1, gold: 2000, troops: 5000 },
      extraPlayers: [
        { id: "P2", troops: 100, outgoingAttacks: [{ targetID: "me", troops: 9999 }] },
      ],
    });
    const open = new DesireLibrary({ betrayAllowed: true, nukesAllowed: true });
    const strict = new DesireLibrary({ betrayAllowed: false, nukesAllowed: false });

    const openIds = new Set(open.generateDesires(B).map((d) => d.id));
    const strictIds = new Set(strict.generateDesires(B).map((d) => d.id));

    assert.ok(!strictIds.has("BetrayAlliance"));
    assert.ok(!strictIds.has("NukeThreat"));
    // I toggle non devono nascondere gli altri desire.
    assert.ok(strictIds.has("Survive"));
    assert.ok(openIds.has("NukeThreat"));
  });

  it("dynamically spawns Eliminate(...) for relevant rivals", () => {
    // `territoryTiles` >= 5 è la soglia che rende un rivale "politicamente
    // rilevante" per la libreria (ELIMINATE_CANDIDATE_MIN_TILES).
    const B = buildStandardBelief({
      self: { troops: 5000 },
      extraPlayers: [
        { id: "P2", troops: 100, territoryTiles: 8 },
        { id: "P3", troops: 200, territoryTiles: 6 },
      ],
    });
    const lib = new DesireLibrary();
    const desires = lib.generateDesires(B);
    const eliminateTargets = desires
      .filter((d) => d.planTag === "eliminate")
      .map((d) => d.targetId);
    assert.deepEqual(eliminateTargets.sort(), ["P2", "P3"]);
  });

  it("skips Eliminate for current allies", () => {
    const B = buildStandardBelief({
      self: { troops: 5000, alliances: ["P2"] },
      extraPlayers: [
        { id: "P2", troops: 100, territoryTiles: 8 },
        { id: "P3", troops: 200, territoryTiles: 6 },
      ],
    });
    const lib = new DesireLibrary();
    const desires = lib.generateDesires(B);
    const eliminateTargets = desires
      .filter((d) => d.planTag === "eliminate")
      .map((d) => d.targetId);
    assert.ok(!eliminateTargets.includes("P2"));
  });

  it("is resilient to a desire that throws", () => {
    const broken = {
      id: "Broken",
      planTag: "broken",
      precondition: () => true,
      isAchieved: () => false,
      utility: () => {
        throw new Error("boom");
      },
    };
    const lib = new DesireLibrary({ ground: [Survive, broken] });
    const B = buildStandardBelief();
    const ids = new Set(lib.generateDesires(B).map((d) => d.id));
    assert.ok(ids.has("Survive"));
    assert.ok(!ids.has("Broken"));
  });
});
