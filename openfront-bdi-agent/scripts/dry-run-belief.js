/**
 * dry-run-belief.js — stampa a schermo uno snapshot della `BeliefBase`
 * dopo aver applicato percetti sintetici. Serve come end-of-phase check
 * della Fase 3: mostra al lettore la forma concreta dei dati che
 * l'agente BDI usa come "vista del mondo".
 *
 * La mappa di esempio è 6×6; `me` controlla 6 tile in alto-sinistra,
 * `P2` un cuneo adiacente, `P3` una piccola enclave lontana. Viene
 * simulato anche un boat ostile in rotta verso di noi e un missile
 * nostro ("AtomBomb") indirizzato a `P2`, così lo snapshot contiene
 * contemporaneamente `inFlight` pieno e `isUnderAttack = true`.
 *
 * Esecuzione: `node scripts/dry-run-belief.js`.
 */

import { BeliefBase } from "../src/bdi/BeliefBase.js";

const W = 6;
const H = 6;

const belief = new BeliefBase({ mapWidth: W, mapHeight: H });

const mapUpdates = [];
// `me`: tile 0,1,2,6,7,8 (2×3 angolo alto-sinistra)
for (const t of [0, 1, 2, 6, 7, 8]) mapUpdates.push({ tile: t, owner: "me" });
// `P2`: tile 3,4,9,10 (blocco adiacente a destra di `me`)
for (const t of [3, 4, 9, 10]) mapUpdates.push({ tile: t, owner: "P2" });
// `P3`: tile 28,29,34,35 (angolo basso-destra, non confinante)
for (const t of [28, 29, 34, 35]) mapUpdates.push({ tile: t, owner: "P3" });

belief.update({
  tick: 42,
  myPlayerID: "me",
  self: {
    id: "me",
    troops: 1200,
    gold: 340,
    territoryTiles: 6,
    cities: 1,
    ports: 0,
    samSites: 0,
    missileSilos: 1,
    alliances: ["P3"],
  },
  players: [
    {
      id: "me",
      troops: 1200,
      gold: 340,
      territoryTiles: 6,
      cities: 1,
      missileSilos: 1,
      alliances: ["P3"],
    },
    {
      id: "P2",
      troops: 2600,
      gold: 500,
      territoryTiles: 4,
      cities: 0,
      outgoingAttacks: [{ targetID: "me", troops: 900 }],
      isTraitor: true,
    },
    {
      id: "P3",
      troops: 700,
      gold: 150,
      territoryTiles: 4,
      cities: 1,
      alliances: ["me"],
    },
  ],
  mapUpdates,
  inFlight: {
    boats: [
      { owner: "P2", targetPlayerID: "me", dst: 1, troops: 900 },
      { owner: "me", targetPlayerID: "P2", dst: 4, troops: 400 },
    ],
    missiles: [{ owner: "me", kind: "AtomBomb", dst: 10 }],
  },
  events: [
    { type: "alliance_formed", a: "me", b: "P3", tick: 40 },
    { type: "war_declared", from: "P2", to: "me", tick: 41 },
  ],
});

// Stampa richiesta dal brief: snapshot + derivate "salient".
const snap = belief.snapshot();
const derived = {
  isUnderAttack: belief.derive("isUnderAttack"),
  frontlineTiles: belief.derive("frontlineTiles"),
  strongestNeighbor: belief.derive("strongestNeighbor"),
  economicRatio: Number(belief.derive("economicRatio").toFixed(3)),
  threatLevel_P2: Number(belief.derive("threatLevel", "P2").toFixed(3)),
  threatLevel_P3: Number(belief.derive("threatLevel", "P3").toFixed(3)),
};

// JSON ordinato ma leggibile a mano.
// eslint-disable-next-line no-console
console.log("=== snapshot() ===");
// eslint-disable-next-line no-console
console.log(JSON.stringify(snap, null, 2));
// eslint-disable-next-line no-console
console.log("\n=== derived beliefs (al tick " + belief.tick + ") ===");
// eslint-disable-next-line no-console
console.log(JSON.stringify(derived, null, 2));
