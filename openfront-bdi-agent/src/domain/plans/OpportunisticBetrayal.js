/**
 * OpportunisticBetrayal — piano per il desire `BetrayAlliance`.
 *
 * Rompe l'alleanza con un alleato indebolito e lancia un attacco
 * immediato su un suo tile confinante. Il plan è *deliberatamente
 * sequenziale*: il `breakAlliance` precede l'`attack` perché in
 * OpenFront attaccare un alleato attivo viene rifiutato dal server.
 * Dato lo stile generator, i due `yield` sono emessi in due tick
 * consecutivi — il server registra la rottura al primo tick e
 * consente l'attacco al secondo.
 *
 * Priorità **bassa** (3): in presenza di qualunque piano più nobile
 * (HoldFrontline, LaunchNukeOnTroopCluster, ExpandToWeakestNeighbor
 * su neutri) sarà quest'ultimo a vincere, evitando che il tradimento
 * diventi la mossa di default. Coerentemente con il caveat etico del
 * brief §6 e con la penalità reputazionale del desire corrispondente.
 *
 * Riferimenti:
 *   - Bratman (1987), cap. 5 — "reconsideration of intentions" quando
 *     emerge una nuova opportunità dominante.
 *   - Rao & Georgeff (1995), §3 — filtering e costi delle mosse.
 */

export const OpportunisticBetrayal = {
  id: "OpportunisticBetrayal",
  trigger: "betrayAlliance",
  priority: 3,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return pickBetrayTarget(B) != null;
  },

  body: function* (B, actions) {
    const target = pickBetrayTarget(B);
    if (!target) return;
    yield actions.breakAlliance(target.allyId);
    // Subito dopo aver rotto l'alleanza, sfrutta il vantaggio tattico
    // con ~40% delle truppe disponibili: lasciamo una riserva per
    // eventuali ritorsioni di altri alleati dell'ex-alleato.
    const troops = Math.max(1, Math.floor((B.self.troops ?? 0) * 0.4));
    yield actions.attack(target.tile, troops);
  },
};

/**
 * Sceglie l'alleato più debole col confine più esposto e un tile
 * adiacente al nostro territorio. `null` se nessun alleato qualifica.
 * @returns {{allyId:string, tile:number}|null}
 */
function pickBetrayTarget(B) {
  const myId = B.self.id;
  if (!myId) return null;
  const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
  if (allies.length === 0) return null;
  const myTroops = Math.max(1, B.self.troops ?? 1);

  const frontline = B.derive("frontlineTiles");
  let best = null;
  let bestWeakness = -Infinity;
  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      const owner = B.ownerOf(n);
      if (!owner || !allies.includes(owner)) continue;
      const ally = B.players.get(owner);
      if (!ally || ally.isAlive === false) continue;
      const theirs = ally.troops ?? 0;
      if (theirs >= myTroops) continue;
      // Più è debole (truppe basse), più è appetibile.
      const weakness = myTroops - theirs;
      if (weakness > bestWeakness) {
        bestWeakness = weakness;
        best = { allyId: owner, tile: n };
      }
    }
  }
  return best;
}
