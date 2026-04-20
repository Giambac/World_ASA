/**
 * planLibrary.test.js — verifica la Fase 5a.
 *
 * Copre il contratto della PlanLibrary:
 *   - registrazione + validazione struttura dei plan;
 *   - indicizzazione per `trigger` e ordinamento per priorità;
 *   - `select(trigger, B)` restituisce il plan applicabile di priorità
 *     massima e gestisce il tie-break fra plan con stessa priorità;
 *   - `select` ritorna null se nessun plan è applicabile;
 *   - degrado grazioso quando un `context()` lancia eccezione;
 *   - tutti i plan di default sono sani e hanno `trigger` coerenti coi
 *     desire registrati nella DesireLibrary.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { PlanLibrary } from "../src/bdi/PlanLibrary.js";
import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { DesireLibrary } from "../src/bdi/DesireLibrary.js";

const W = 5;
const H = 5;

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
// Contratto strutturale
// ---------------------------------------------------------------------------

describe("PlanLibrary.register", () => {
  it("rejects plans missing required fields", () => {
    const lib = new PlanLibrary({ plans: [] });
    assert.throws(() => lib.register({}), TypeError);
    assert.throws(
      () => lib.register({ id: "x", trigger: "t", context: () => true }),
      TypeError,
      "missing body",
    );
    assert.throws(
      () => lib.register({ id: "", trigger: "t", context: () => true, body: function* () {} }),
      TypeError,
    );
    assert.throws(
      () =>
        lib.register({
          id: "x",
          trigger: "",
          context: () => true,
          body: function* () {},
        }),
      TypeError,
      "empty trigger",
    );
  });

  it("keeps plans indexed by trigger sorted by priority desc", () => {
    const lib = new PlanLibrary({ plans: [] });
    const a = makePlan("A", "t", { priority: 1 });
    const b = makePlan("B", "t", { priority: 5 });
    const c = makePlan("C", "t", { priority: 3 });
    lib.register(a);
    lib.register(b);
    lib.register(c);
    const order = lib.plansFor("t").map((p) => p.id);
    assert.deepEqual(order, ["B", "C", "A"]);
  });
});

// ---------------------------------------------------------------------------
// Selezione e tie-break
// ---------------------------------------------------------------------------

describe("PlanLibrary.select", () => {
  it("returns the highest-priority applicable plan", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("Low", "t", { priority: 1, context: () => true }));
    lib.register(makePlan("High", "t", { priority: 9, context: () => true }));
    lib.register(makePlan("Mid", "t", { priority: 5, context: () => true }));
    const picked = lib.select("t", buildStandardBelief());
    assert.equal(picked.id, "High");
  });

  it("skips plans whose context is false", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("NotNow", "t", { priority: 10, context: () => false }));
    lib.register(makePlan("Fallback", "t", { priority: 1, context: () => true }));
    const picked = lib.select("t", buildStandardBelief());
    assert.equal(picked.id, "Fallback");
  });

  it("tie-breaks by registration order among equal-priority plans", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("First", "t", { priority: 5, context: () => true }));
    lib.register(makePlan("Second", "t", { priority: 5, context: () => true }));
    assert.equal(lib.select("t", buildStandardBelief()).id, "First");
  });

  it("returns null when no plan is applicable", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("X", "t", { priority: 5, context: () => false }));
    assert.equal(lib.select("t", buildStandardBelief()), null);
  });

  it("returns null when no plan matches the trigger", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("X", "other", { context: () => true }));
    assert.equal(lib.select("missing", buildStandardBelief()), null);
  });

  it("degrades gracefully when a plan's context throws", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(
      makePlan("Broken", "t", {
        priority: 10,
        context: () => {
          throw new Error("boom");
        },
      }),
    );
    lib.register(makePlan("Safe", "t", { priority: 1, context: () => true }));
    const picked = lib.select("t", buildStandardBelief());
    assert.equal(picked.id, "Safe");
  });
});

// ---------------------------------------------------------------------------
// Default plans + coerenza con DesireLibrary
// ---------------------------------------------------------------------------

describe("PlanLibrary default plans", () => {
  it("include one plan per ground desire planTag", () => {
    const planTags = new Set(
      new PlanLibrary().all().map((p) => p.trigger),
    );
    const desireTags = new Set(
      new DesireLibrary().ground.map((d) => d.planTag),
    );
    // Ogni plan deve matchare un desire; l'inverso non è obbligatorio
    // (es. `eliminate` è servito indirettamente in Fase 5).
    for (const tag of planTags) {
      assert.ok(
        desireTags.has(tag),
        `plan trigger "${tag}" non corrisponde a nessun desire`,
      );
    }
  });

  it("exposes contract-compliant plan objects", () => {
    for (const p of new PlanLibrary().all()) {
      assert.equal(typeof p.id, "string", `${p.id} id`);
      assert.equal(typeof p.trigger, "string", `${p.id} trigger`);
      assert.equal(typeof p.context, "function", `${p.id} context`);
      assert.equal(typeof p.body, "function", `${p.id} body`);
    }
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePlan(id, trigger, { priority = 0, context = () => true, body = null } = {}) {
  return {
    id,
    trigger,
    priority,
    context,
    body:
      body ??
      function* () {
        yield { type: "wait" };
      },
  };
}
