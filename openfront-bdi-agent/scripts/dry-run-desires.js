/**
 * dry-run-desires.js — end-of-phase check della Fase 4.
 *
 * Carica una belief d'esempio (riusando la mappa di `dry-run-belief.js`)
 * e stampa i desire generati dalla `DesireLibrary`, ordinati per utilità
 * decrescente. Serve a verificare a occhio che i valori di `utility()`
 * cadano in [0,1] e che il ranking sia plausibile rispetto allo scenario.
 *
 * Esecuzione: `node scripts/dry-run-desires.js`.
 */

import { BeliefBase } from "../src/bdi/BeliefBase.js";
import { DesireLibrary } from "../src/bdi/DesireLibrary.js";

const W = 6;
const H = 6;

const belief = new BeliefBase({ mapWidth: W, mapHeight: H });

const mapUpdates = [];
// `me`: tile 0,1,2,6,7,8 (2×3 angolo alto-sinistra) — 6 tile.
for (const t of [0, 1, 2, 6, 7, 8]) mapUpdates.push({ tile: t, owner: "me" });
// `P2`: tile 3,4,9,10 — blocco adiacente a destra di `me`, minaccia diretta.
for (const t of [3, 4, 9, 10]) mapUpdates.push({ tile: t, owner: "P2" });
// `P3`: tile 28,29,34,35 — enclave lontana, alleata di `me`.
for (const t of [28, 29, 34, 35]) mapUpdates.push({ tile: t, owner: "P3" });
// `P4`: tile 20,21,26,27 — nemico di medio livello, non confinante direttamente.
for (const t of [20, 21, 26, 27]) mapUpdates.push({ tile: t, owner: "P4" });

belief.update({
  tick: 120,
  myPlayerID: "me",
  self: {
    id: "me",
    troops: 1800,
    gold: 420,
    territoryTiles: 6,
    cities: 1,
    ports: 0,
    samSites: 0,
    missileSilos: 1,
    alliances: ["P3"],
    incomingAttacks: [{ attackerID: "P2", troops: 700 }],
  },
  players: [
    {
      id: "me",
      troops: 1800,
      gold: 420,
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
      cities: 1,
      outgoingAttacks: [{ targetID: "me", troops: 700 }],
      isTraitor: true,
    },
    {
      id: "P3",
      troops: 450,
      gold: 120,
      territoryTiles: 4,
      cities: 0,
      alliances: ["me"],
    },
    {
      id: "P4",
      troops: 1200,
      gold: 260,
      territoryTiles: 4,
      cities: 0,
      alliances: [],
    },
  ],
  mapUpdates,
  inFlight: {
    boats: [{ owner: "P2", targetPlayerID: "me", dst: 1, troops: 700 }],
    missiles: [],
  },
  events: [{ type: "war_declared", from: "P2", to: "me", tick: 119 }],
});

const library = new DesireLibrary();
const desires = library.generateDesires(belief);

const pretty = desires.map((d) => ({
  id: d.id,
  utility: Number(d.utility.toFixed(3)),
  planTag: d.planTag,
}));

// eslint-disable-next-line no-console
console.log(`=== DesireLibrary.generateDesires() @tick=${belief.tick} ===`);
// eslint-disable-next-line no-console
console.log(JSON.stringify(pretty, null, 2));
// eslint-disable-next-line no-console
console.log(
  `\n${pretty.length} desire attivi su ${library.ground.length} ground + ` +
    `${library.generateEliminateCandidates(belief).length} Eliminate(...) candidati.`,
);
