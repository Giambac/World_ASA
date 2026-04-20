/**
 * deliberation.test.js — verifica le Fasi 5b e 5c.
 *
 * Copre:
 *   - IntentionStack: adopt / advance / compact con generator;
 *   - le tre commitment strategy (blind, single-minded, open-minded)
 *     e le condizioni di drop previste dal brief §5b;
 *   - Deliberation.options/filter/plan con tie-break di priorità;
 *   - l'euristica `reconsider` (periodica, spike underAttack, eventi,
 *     stack vuota).
 *
 * Filosofia dei test: costruiamo scenari *minimi*, senza dipendere dalla
 * DesireLibrary/PlanLibrary di default dove non serve, così gli
 * assertions sono ancorate al comportamento del modulo sotto test.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { IntentionStack } from "../src/bdi/IntentionStack.js";
import { PlanLibrary } from "../src/bdi/PlanLibrary.js";
import {
  options,
  filter,
  plan,
  createReconsider,
} from "../src/bdi/Deliberation.js";
import { actions as realActions } from "../src/domain/actions/index.js";

// ---------------------------------------------------------------------------
// Helper: factory per belief di test e fake desire/plan.
// ---------------------------------------------------------------------------

function makeBelief({ tick = 1, events = [], underAttack = false } = {}) {
  const b = new BeliefBase({ mapWidth: 3, mapHeight: 3 });
  b.update({
    tick,
    myPlayerID: "me",
    self: { id: "me", troops: 100, territoryTiles: 1, isAlive: true },
    players: [{ id: "me", troops: 100, territoryTiles: 1, isAlive: true }],
    mapUpdates: [{ tile: 0, owner: "me" }],
    inFlight: underAttack
      ? { boats: [{ owner: "P2", targetPlayerID: "me", dst: 0 }], missiles: [] }
      : { boats: [], missiles: [] },
    events,
  });
  return b;
}

function makeDesire(id, {
  planTag = id.toLowerCase(),
  utility = 0.5,
  precondition = () => true,
  isAchieved = () => false,
} = {}) {
  return { id, planTag, utility: () => utility, precondition, isAchieved };
}

function makePlan(id, trigger, {
  priority = 0,
  context = () => true,
  body = null,
} = {}) {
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

// ---------------------------------------------------------------------------
// IntentionStack — basic lifecycle
// ---------------------------------------------------------------------------

describe("IntentionStack.adopt + advance", () => {
  it("adopts a plan and steps through its generator one yield per advance()", () => {
    const stack = new IntentionStack({ strategy: "blind" });
    const B = makeBelief();
    const desire = makeDesire("Expand", { planTag: "expand" });
    const planDef = makePlan("TwoSteps", "expand", {
      body: function* (_B, A) {
        yield A.focus(0);
        yield A.attack(1, 10);
      },
    });
    stack.adopt({ plan: planDef, desire, B, actions: realActions });

    const first = stack.advance(B);
    assert.equal(first.done, false);
    assert.deepEqual(first.action, { type: "focus", tile: 0 });

    const second = stack.advance(B);
    assert.equal(second.done, false);
    assert.deepEqual(second.action, {
      type: "attack",
      targetTile: 1,
      troops: 10,
    });

    const third = stack.advance(B);
    assert.equal(third.done, true);
    assert.equal(third.intention.status, "done");

    stack.compact();
    assert.equal(stack.size(), 0);
  });

  it("catches generator errors, marks intention dropped, and never throws", () => {
    const stack = new IntentionStack({ strategy: "blind" });
    const B = makeBelief();
    const planDef = makePlan("Broken", "t", {
      body: function* () {
        throw new Error("boom");
      },
    });
    stack.adopt({
      plan: planDef,
      desire: makeDesire("D", { planTag: "t" }),
      B,
      actions: realActions,
    });
    const step = stack.advance(B);
    assert.equal(step.done, true);
    assert.equal(step.intention.status, "dropped");
    assert.match(step.intention.reason, /generator error/);
  });
});

// ---------------------------------------------------------------------------
// Commitment strategies
// ---------------------------------------------------------------------------

describe("IntentionStack commitment strategies", () => {
  it("blind: keeps intention as long as generator runs and goal not achieved", () => {
    const stack = new IntentionStack({ strategy: "blind" });
    const B = makeBelief();
    // plan context diventa false, ma blind lo ignora.
    const planDef = makePlan("Infinite", "t", {
      context: () => false,
      body: function* () {
        while (true) yield { type: "wait" };
      },
    });
    const desire = makeDesire("D", { planTag: "t", isAchieved: () => false });
    stack.adopt({ plan: planDef, desire, B, actions: realActions });

    stack.reviseCommitment(B, [{ id: "D", utility: 0.1 }]);
    assert.equal(stack.size(), 1, "blind: non droppa per context invalido");
    assert.equal(stack.top().status, "active");
  });

  it("blind: drops only when desire.isAchieved becomes true", () => {
    const stack = new IntentionStack({ strategy: "blind" });
    const B = makeBelief();
    let done = false;
    const desire = makeDesire("D", {
      planTag: "t",
      isAchieved: () => done,
    });
    const planDef = makePlan("Stay", "t", {
      body: function* () {
        while (true) yield { type: "wait" };
      },
    });
    stack.adopt({ plan: planDef, desire, B, actions: realActions });

    stack.reviseCommitment(B, [{ id: "D", utility: 0.5 }]);
    assert.equal(stack.size(), 1);

    done = true;
    stack.reviseCommitment(B, [{ id: "D", utility: 0.5 }]);
    assert.equal(stack.size(), 0, "blind: droppa quando isAchieved");
  });

  it("single-minded: also drops when plan context turns false", () => {
    const stack = new IntentionStack({ strategy: "single-minded" });
    const B = makeBelief();
    let stillValid = true;
    const planDef = makePlan("ContextSensitive", "t", {
      context: () => stillValid,
      body: function* () {
        while (true) yield { type: "wait" };
      },
    });
    const desire = makeDesire("D", { planTag: "t", isAchieved: () => false });
    stack.adopt({ plan: planDef, desire, B, actions: realActions });

    stack.reviseCommitment(B, [{ id: "D", utility: 0.5 }]);
    assert.equal(stack.size(), 1, "finché context true, resta attiva");

    stillValid = false;
    stack.reviseCommitment(B, [{ id: "D", utility: 0.5 }]);
    assert.equal(stack.size(), 0, "single-minded: droppa per context invalido");
  });

  it("single-minded: ignores a better desire (does not drop)", () => {
    const stack = new IntentionStack({ strategy: "single-minded" });
    const B = makeBelief();
    const planDef = makePlan("Keeper", "t", {
      context: () => true,
      body: function* () {
        while (true) yield { type: "wait" };
      },
    });
    const current = makeDesire("D", { planTag: "t" });
    stack.adopt({ plan: planDef, desire: current, B, actions: realActions });

    stack.reviseCommitment(B, [
      { id: "Better", utility: 0.95 },
      { id: "D", utility: 0.2 },
    ]);
    assert.equal(stack.size(), 1, "single-minded non cede a desire migliori");
  });

  it("open-minded: drops when a different desire exceeds threshold", () => {
    const stack = new IntentionStack({
      strategy: "open-minded",
      utilityThreshold: 0.2,
    });
    const B = makeBelief();
    const planDef = makePlan("Keeper", "t", {
      context: () => true,
      body: function* () {
        while (true) yield { type: "wait" };
      },
    });
    const current = makeDesire("D", { planTag: "t" });
    stack.adopt({ plan: planDef, desire: current, B, actions: realActions });

    // Un desire superiore di poco (< threshold): deve restare committed.
    stack.reviseCommitment(B, [
      { id: "Slightly", utility: 0.6 },
      { id: "D", utility: 0.5 },
    ]);
    assert.equal(stack.size(), 1, "sotto soglia, open-minded non cede");

    // Superiorità netta (> threshold): cede.
    stack.reviseCommitment(B, [
      { id: "Dominant", utility: 0.95 },
      { id: "D", utility: 0.5 },
    ]);
    assert.equal(stack.size(), 0, "sopra soglia, open-minded cede");
    // La ragione di drop deve citare il desire dominante (utile per log).
  });

  it("rejects unknown strategies at construction time", () => {
    assert.throws(() => new IntentionStack({ strategy: "random" }), RangeError);
    assert.throws(
      () => new IntentionStack({ utilityThreshold: -1 }),
      RangeError,
    );
  });
});

// ---------------------------------------------------------------------------
// Deliberation.options / filter / plan
// ---------------------------------------------------------------------------

describe("Deliberation.options", () => {
  it("delegates to DesireLibrary.generateDesires", () => {
    const B = makeBelief();
    const fakeLib = {
      generateDesires(belief) {
        return [{ id: "A", planTag: "a", utility: 0.7 }];
      },
    };
    const result = options(B, new IntentionStack(), fakeLib);
    assert.deepEqual(result, [{ id: "A", planTag: "a", utility: 0.7 }]);
  });

  it("throws if the library is missing", () => {
    assert.throws(() => options(makeBelief(), new IntentionStack(), null), TypeError);
  });
});

describe("Deliberation.filter", () => {
  it("keeps desires still backing active intentions, prepended to the new top", () => {
    const stack = new IntentionStack({ strategy: "single-minded" });
    const B = makeBelief();
    const keeper = makeDesire("Keep", { planTag: "k" });
    stack.adopt({
      plan: makePlan("P", "k"),
      desire: keeper,
      B,
      actions: realActions,
    });

    const desires = [
      { id: "TopNew", planTag: "n", utility: 0.9 },
      { id: "Keep", planTag: "k", utility: 0.4 },
      { id: "Other", planTag: "o", utility: 0.2 },
    ];
    const selected = filter(B, desires, stack);
    assert.deepEqual(
      selected.map((d) => d.id),
      ["Keep", "TopNew"],
      "kept desires first, top new appended",
    );
  });

  it("does not duplicate when top desire is already kept", () => {
    const stack = new IntentionStack();
    const B = makeBelief();
    stack.adopt({
      plan: makePlan("P", "k"),
      desire: makeDesire("Keep", { planTag: "k" }),
      B,
      actions: realActions,
    });

    const desires = [
      { id: "Keep", planTag: "k", utility: 0.9 },
      { id: "Other", planTag: "o", utility: 0.2 },
    ];
    const selected = filter(B, desires, stack);
    assert.deepEqual(selected.map((d) => d.id), ["Keep"]);
  });

  it("returns the top desire when stack is empty", () => {
    const stack = new IntentionStack();
    const desires = [
      { id: "A", planTag: "a", utility: 0.8 },
      { id: "B", planTag: "b", utility: 0.1 },
    ];
    const selected = filter(makeBelief(), desires, stack);
    assert.deepEqual(selected.map((d) => d.id), ["A"]);
  });

  it("handles an empty desire list", () => {
    assert.deepEqual(filter(makeBelief(), [], new IntentionStack()), []);
  });
});

describe("Deliberation.plan", () => {
  it("selects the highest-priority applicable plan for a trigger", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("Low", "t", { priority: 1 }));
    lib.register(makePlan("High", "t", { priority: 9 }));
    const picked = plan(makeBelief(), "t", lib);
    assert.equal(picked.id, "High");
  });

  it("uses planTag from a desire-like goal", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("X", "mytag"));
    const picked = plan(makeBelief(), { planTag: "mytag" }, lib);
    assert.equal(picked.id, "X");
  });

  it("breaks ties by registration order when priorities are equal", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("First", "t", { priority: 5 }));
    lib.register(makePlan("Second", "t", { priority: 5 }));
    lib.register(makePlan("Third", "t", { priority: 5 }));
    assert.equal(plan(makeBelief(), "t", lib).id, "First");
  });

  it("returns null when no applicable plan exists", () => {
    const lib = new PlanLibrary({ plans: [] });
    lib.register(makePlan("N", "t", { context: () => false }));
    assert.equal(plan(makeBelief(), "t", lib), null);
  });

  it("returns null for unknown trigger", () => {
    const lib = new PlanLibrary({ plans: [] });
    assert.equal(plan(makeBelief(), "missing", lib), null);
  });
});

// ---------------------------------------------------------------------------
// reconsider heuristic
// ---------------------------------------------------------------------------

describe("createReconsider", () => {
  it("fires on the periodic boundary", () => {
    const r = createReconsider({ period: 5 });
    // Stack NON vuota: altrimenti `noIntentions` dominerebbe il test.
    const stack = new IntentionStack();
    stack.adopt({
      plan: makePlan("X", "t"),
      desire: makeDesire("D", { planTag: "t" }),
      B: makeBelief({ tick: 1 }),
      actions: realActions,
    });
    // priming call to initialize prevTick
    r(makeBelief({ tick: 1 }), stack);
    assert.equal(r(makeBelief({ tick: 2 }), stack), false);
    assert.equal(r(makeBelief({ tick: 5 }), stack), true, "tick%5==0 attiva");
    assert.equal(r(makeBelief({ tick: 10 }), stack), true);
  });

  it("fires on underAttack rising edge", () => {
    const r = createReconsider({ period: 5 });
    // Usiamo una stack NON vuota così `noIntentions` non inquina il test.
    const stack = new IntentionStack();
    const planDef = makePlan("X", "t");
    stack.adopt({
      plan: planDef,
      desire: makeDesire("D", { planTag: "t" }),
      B: makeBelief({ tick: 1 }),
      actions: realActions,
    });

    // Tick 1: non sotto attacco, non periodic, stack non vuota → false.
    assert.equal(r(makeBelief({ tick: 1 }), stack), false);

    // Tick 2: compare l'attacco → spike → true.
    assert.equal(r(makeBelief({ tick: 2, underAttack: true }), stack), true);

    // Tick 3: ancora sotto attacco ma non più "spike" e non periodico → false.
    assert.equal(r(makeBelief({ tick: 3, underAttack: true }), stack), false);
  });

  it("fires on important events", () => {
    const r = createReconsider({ period: 100 });
    const stack = new IntentionStack();
    stack.adopt({
      plan: makePlan("X", "t"),
      desire: makeDesire("D", { planTag: "t" }),
      B: makeBelief({ tick: 1 }),
      actions: realActions,
    });

    r(makeBelief({ tick: 1 }), stack); // priming
    const B2 = makeBelief({
      tick: 2,
      events: [{ type: "alliance_broken", from: "P2", to: "me" }],
    });
    assert.equal(r(B2, stack), true);
  });

  it("fires when the intention stack is empty", () => {
    const r = createReconsider({ period: 100 });
    assert.equal(r(makeBelief({ tick: 1 }), new IntentionStack()), true);
  });

  it("rejects invalid period at construction time", () => {
    assert.throws(() => createReconsider({ period: 0 }), RangeError);
    assert.throws(() => createReconsider({ period: -2 }), RangeError);
  });
});

// ---------------------------------------------------------------------------
// Integrazione minima — il ciclo completo su un plan giocattolo
// ---------------------------------------------------------------------------

describe("integration — deliberation + intention stack", () => {
  it("runs one full cycle: options → filter → plan → adopt → advance", () => {
    const B = makeBelief();
    const desireLib = {
      generateDesires() {
        return [{ id: "Expand", planTag: "expand", utility: 0.8 }];
      },
    };
    const planLib = new PlanLibrary({ plans: [] });
    planLib.register(
      makePlan("Stub", "expand", {
        priority: 1,
        body: function* () {
          yield { type: "wait" };
        },
      }),
    );
    const stack = new IntentionStack({ strategy: "single-minded" });

    const D = options(B, stack, desireLib);
    assert.equal(D.length, 1);

    const selected = filter(B, D, stack);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].id, "Expand");

    const chosenPlan = plan(B, selected[0], planLib);
    assert.equal(chosenPlan.id, "Stub");

    stack.adopt({
      plan: chosenPlan,
      desire: {
        ...selected[0],
        // isAchieved mancante nel "fake desire": forniamo un default.
        isAchieved: () => false,
      },
      B,
      actions: realActions,
    });
    const step = stack.advance(B);
    assert.deepEqual(step.action, { type: "wait" });
  });
});
