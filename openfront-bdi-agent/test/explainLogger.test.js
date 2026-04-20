/**
 * explainLogger.test.js — verifica la Fase 7 (ExplainLogger).
 *
 * Copre:
 *  - struttura del record per tick (tick, beliefsSalient, desires,
 *    chosenIntention, action, why) come da brief Fase 7;
 *  - `why` in italiano, con i quattro casi: Idle, adozione, mantenimento
 *    via commitment, plan completato;
 *  - persistenza JSONL su file (apertura/chiusura senza eccezioni);
 *  - integrazione con `Agent`: `logCycle` viene invocato a ogni tick e
 *    conserva la sequenza degli eventi;
 *  - tolleranza allo stato parziale (BeliefBase senza `derive`/players).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ExplainLogger, buildExplainRecord } from "../src/logging/ExplainLogger.js";
import { Agent } from "../src/bdi/Agent.js";
import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { IntentionStack } from "../src/bdi/IntentionStack.js";

// ---------------------------------------------------------------------------
// Helpers riusati dal test di Agent: piccole factory per desire/plan/library.
// ---------------------------------------------------------------------------

class FakeGameClient extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  sendIntent(intent) {
    this.sent.push(intent);
  }
}

function makeDesire(id, { planTag = id, utility = 0.5, isAchieved = () => false } = {}) {
  return {
    id,
    planTag,
    precondition: () => true,
    utility: () => utility,
    isAchieved,
  };
}

function makePlan(id, trigger, body, { priority = 0, context = () => true } = {}) {
  return { id, trigger, priority, context, body };
}

function makeDesireLib(desires) {
  return {
    generateDesires() {
      return desires.map((d) => ({ ...d, utility: d.utility(null) }));
    },
  };
}

function makePlanLib(plans) {
  const byTrigger = new Map();
  for (const p of plans) {
    const list = byTrigger.get(p.trigger) ?? [];
    list.push(p);
    byTrigger.set(p.trigger, list);
  }
  return {
    select(trigger) {
      const list = byTrigger.get(trigger) ?? [];
      for (const p of list) {
        try {
          if (p.context(null)) return p;
        } catch {
          /* ignore */
        }
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// buildExplainRecord — pure function: struttura e why.
// ---------------------------------------------------------------------------

describe("buildExplainRecord()", () => {
  it("emits the brief-Phase-7 schema (tick, beliefsSalient, desires, chosenIntention, action, why)", () => {
    const beliefs = new BeliefBase();
    beliefs.update({
      tick: 7,
      myPlayerID: "me",
      self: { id: "me", troops: 1820, gold: 540, territoryTiles: 31 },
    });
    const desires = [
      { id: "Survive", utility: 0.91 },
      { id: "Expand", utility: 0.44 },
    ];
    const intentions = new IntentionStack({ strategy: "single-minded" });
    const cycle = {
      tick: 7,
      adopted: { planId: "HoldFrontline", desireId: "Survive", reason: "top desire" },
      action: { type: "attack", targetTile: 84, troops: 5000 },
      dispatched: { type: "attack", targetID: null, targetTile: 84, troops: 5000 },
      idle: false,
      reconsidered: true,
      done: false,
    };

    const rec = buildExplainRecord({
      beliefs,
      desires,
      intentions,
      cycle,
      commitment: "single-minded",
      time: new Date("2024-01-01T00:00:00.000Z"),
    });

    assert.equal(rec.tick, 7);
    assert.equal(rec.time, "2024-01-01T00:00:00.000Z");
    assert.equal(rec.beliefsSalient.troops, 1820);
    assert.equal(rec.beliefsSalient.gold, 540);
    assert.equal(rec.beliefsSalient.territoryTiles, 31);
    assert.equal(rec.beliefsSalient.underAttack, false);
    assert.deepEqual(rec.desires, [
      { id: "Survive", u: 0.91 },
      { id: "Expand", u: 0.44 },
    ]);
    assert.deepEqual(rec.chosenIntention, {
      planId: "HoldFrontline",
      desireId: "Survive",
      status: "adopted",
    });
    assert.deepEqual(rec.action, { type: "attack", targetTile: 84, troops: 5000 });
    assert.deepEqual(rec.dispatched, {
      type: "attack",
      targetID: null,
      targetTile: 84,
      troops: 5000,
    });
    assert.equal(rec.idle, false);
    assert.equal(rec.reconsidered, true);
    // why: italiano, contiene il plan adottato e la commitment strategy.
    assert.match(rec.why, /Adottata HoldFrontline/);
    assert.match(rec.why, /Survive/);
    assert.match(rec.why, /commitment single-minded/);
  });

  it("`why` describes the Idle stall-protection branch in Italian", () => {
    const rec = buildExplainRecord({
      beliefs: new BeliefBase(),
      desires: [],
      intentions: new IntentionStack({ strategy: "blind" }),
      cycle: { tick: 3, idle: true, action: { type: "wait" }, adopted: null, reconsidered: true, done: false },
      commitment: "blind",
      time: new Date(0),
    });
    assert.match(rec.why, /Stall protection/);
    assert.match(rec.why, /Idle/);
    assert.match(rec.why, /tick 3/);
  });

  it("`why` describes maintaining an existing intention when reconsider is false", () => {
    const intentions = new IntentionStack({ strategy: "single-minded" });
    intentions.adopt({
      plan: { id: "KeepGoing", trigger: "x", body: function* () { yield { type: "wait" }; } },
      desire: { id: "Expand", planTag: "x", isAchieved: () => false },
      B: new BeliefBase(),
      actions: {},
      tick: 0,
    });
    const rec = buildExplainRecord({
      beliefs: new BeliefBase(),
      desires: [{ id: "Expand", utility: 0.4 }],
      intentions,
      cycle: { tick: 4, adopted: null, idle: false, reconsidered: false, action: null, done: false },
      commitment: "single-minded",
    });
    assert.match(rec.why, /Mantenuta KeepGoing/);
    assert.match(rec.why, /reconsider=false/);
  });

  it("sorts desires by utility descending", () => {
    const rec = buildExplainRecord({
      beliefs: new BeliefBase(),
      desires: [
        { id: "Low", utility: 0.1 },
        { id: "High", utility: 0.9 },
        { id: "Mid", utility: 0.5 },
      ],
      intentions: new IntentionStack(),
      cycle: { tick: 1, adopted: null, idle: true, reconsidered: true, action: null, done: false },
    });
    assert.deepEqual(rec.desires.map((d) => d.id), ["High", "Mid", "Low"]);
  });

  it("tolerates partial state without throwing (mock beliefs without derive)", () => {
    const fakeBeliefs = { self: {}, players: new Map(), tick: 12, lastEvents: [] };
    const rec = buildExplainRecord({
      beliefs: fakeBeliefs,
      desires: [{ id: "X", utility: 0.3 }],
      intentions: { top: () => null },
      cycle: { tick: 12, adopted: null, idle: false, reconsidered: false, action: null, done: false },
    });
    assert.equal(rec.tick, 12);
    assert.equal(rec.beliefsSalient.underAttack, null);
    assert.ok(typeof rec.why === "string" && rec.why.length > 0);
  });
});

// ---------------------------------------------------------------------------
// Sink in-memory + file JSONL.
// ---------------------------------------------------------------------------

describe("ExplainLogger — sinks", () => {
  it("calls the in-memory sink with one JSON line per record", () => {
    const lines = [];
    const logger = new ExplainLogger({ sink: (line, rec) => lines.push({ line, rec }) });
    logger.write({ tick: 1, foo: "bar" });
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0].line).foo, "bar");
    assert.equal(lines[0].rec.tick, 1);
    assert.equal(logger.records, 1);
    assert.deepEqual(logger.lastRecord, { tick: 1, foo: "bar" });
  });

  it("info/warn/debug emit a structured `level` record (Agent compat)", () => {
    const lines = [];
    const logger = new ExplainLogger({
      sink: (line) => lines.push(line),
      now: () => new Date("2024-05-05T00:00:00Z"),
    });
    logger.warn("adopting Idle intention", { tick: 7, reason: "stall" });
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.level, "warn");
    assert.equal(parsed.msg, "adopting Idle intention");
    assert.equal(parsed.meta.tick, 7);
    assert.equal(parsed.time, "2024-05-05T00:00:00.000Z");
  });

  it("persists records on disk as JSONL when filePath is provided", () => {
    const dir = mkdtempSync(join(tmpdir(), "explain-log-"));
    const file = join(dir, "run.jsonl");
    const logger = new ExplainLogger({ filePath: file });
    logger.write({ tick: 1, msg: "first" });
    logger.write({ tick: 2, msg: "second" });
    logger.close();
    // Idempotente: una seconda close() non deve lanciare.
    assert.doesNotThrow(() => logger.close());

    const text = readFileSync(file, "utf8");
    const parsed = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].msg, "first");
    assert.equal(parsed[1].tick, 2);

    // cleanup
    rmSync(dir, { recursive: true, force: true });
  });

  it("defaultLogPath produces a path inside `logs/` named `run-<stamp>.jsonl`", () => {
    const path = ExplainLogger.defaultLogPath("logs", new Date("2024-06-01T12:34:56.789Z"));
    assert.match(path, /logs[\\/]run-2024-06-01T12-34-56-789Z\.jsonl$/);
  });

  it("logCycle returns null when the cycle is missing", () => {
    const logger = new ExplainLogger({ sink: () => {} });
    assert.equal(logger.logCycle({}), null);
    assert.equal(logger.logCycle({ cycle: null }), null);
  });
});

// ---------------------------------------------------------------------------
// Integrazione end-to-end: ExplainLogger collegato all'Agent.
// ---------------------------------------------------------------------------

describe("Agent + ExplainLogger integration", () => {
  it("emits one explain record per tick with the expected schema", () => {
    const records = [];
    const logger = new ExplainLogger({
      sink: (_line, rec) => records.push(rec),
      now: () => new Date("2024-01-01T00:00:00Z"),
    });
    const gc = new FakeGameClient();
    const desires = [makeDesire("Expand", { planTag: "expand", utility: 0.9 })];
    const expandPlan = makePlan("ExpandSeq", "expand", function* (_B, A) {
      yield A.focus(0);
      yield A.attack(10, 500);
    });

    const agent = new Agent({
      gameClient: gc,
      beliefs: new BeliefBase(),
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([expandPlan]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
      logger,
    });

    agent.onTurn({ turnNumber: 1 });
    agent.onTurn({ turnNumber: 2 });

    // Filtriamo i record di ciclo (hanno `tick`, vs i meta che hanno `level`).
    const cycleRecords = records.filter((r) => "tick" in r && r.tick != null);
    assert.equal(cycleRecords.length, 2);

    const r1 = cycleRecords[0];
    assert.equal(r1.tick, 1);
    assert.equal(r1.chosenIntention.planId, "ExpandSeq");
    assert.deepEqual(r1.action, { type: "focus", tile: 0 });
    assert.equal(r1.dispatched, null, "focus è interno al BDI, niente Intent dispatched");
    assert.match(r1.why, /Adottata ExpandSeq/);

    const r2 = cycleRecords[1];
    assert.equal(r2.tick, 2);
    assert.equal(r2.action.type, "attack");
    assert.equal(r2.dispatched.type, "attack");
    assert.match(r2.why, /Mantenuta ExpandSeq|Adottata ExpandSeq/);
  });

  it("logs the Idle warning via warn() and the cycle record both", () => {
    const records = [];
    const logger = new ExplainLogger({ sink: (_l, rec) => records.push(rec) });
    const agent = new Agent({
      desireLibrary: makeDesireLib([]),
      planLibrary: makePlanLib([]),
      intentions: new IntentionStack({ strategy: "single-minded" }),
      reconsiderFn: () => true,
      logger,
    });
    agent.onTurn({ turnNumber: 1 });

    const warns = records.filter((r) => r.level === "warn");
    const cycles = records.filter((r) => r.tick != null && r.level === undefined);
    assert.ok(warns.some((w) => /Idle/.test(w.msg)));
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0].idle, true);
    assert.match(cycles[0].why, /Stall protection/);
  });

  it("does not crash the BDI cycle if logCycle throws", () => {
    const brokenLogger = {
      logCycle() {
        throw new Error("kaboom");
      },
      warns: [],
      warn(msg, meta) {
        this.warns.push({ msg, meta });
      },
    };
    const desires = [makeDesire("D", { planTag: "d", utility: 0.5 })];
    const planDef = makePlan("Stay", "d", function* (_B, A) {
      while (true) yield A.wait();
    });
    const agent = new Agent({
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([planDef]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
      logger: brokenLogger,
    });
    assert.doesNotThrow(() => agent.onTurn({ turnNumber: 1 }));
    assert.ok(brokenLogger.warns.some((w) => /explain log failed/.test(w.msg)));
  });

  it("persists Agent cycles to a real JSONL file on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "explain-agent-"));
    const file = join(dir, "run.jsonl");
    const logger = new ExplainLogger({ filePath: file });

    const desires = [makeDesire("D", { planTag: "d", utility: 0.7 })];
    const plan = makePlan("Once", "d", function* (_B, A) {
      yield A.attack(1, 1);
    });
    const agent = new Agent({
      gameClient: new FakeGameClient(),
      desireLibrary: makeDesireLib(desires),
      planLibrary: makePlanLib([plan]),
      intentions: new IntentionStack({ strategy: "blind" }),
      reconsiderFn: () => true,
      logger,
    });

    agent.onTurn({ turnNumber: 1 });
    agent.onTurn({ turnNumber: 2 });
    logger.close();

    const stats = statSync(file);
    assert.ok(stats.size > 0, "il file di log deve essere non vuoto");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const parsed = lines.map((l) => JSON.parse(l));
    const cycles = parsed.filter((p) => p.tick != null && p.level === undefined);
    assert.ok(cycles.length >= 2);
    assert.match(cycles[0].why, /Adottata Once/);

    rmSync(dir, { recursive: true, force: true });
  });
});
