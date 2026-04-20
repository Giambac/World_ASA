/**
 * LaunchNukeOnTroopCluster — piano per il desire `NukeThreat`.
 *
 * Lancia un AtomBomb sul cluster di truppe nemico più pericoloso.
 * "Cluster" è approssimato come il primo tile posseduto dal giocatore
 * con massimo `threatLevel`: una volta in Fase 6, con la belief sul
 * movimento delle truppe, potremo raffinare con un centro-di-massa
 * territoriale. Per Fase 5 la scelta di tile è intenzionalmente
 * semplice e deterministica — così il log BDI resta leggibile
 * dall'esaminatore.
 *
 * Caveat etico (brief §6): la soglia di utilità di `NukeThreat` è
 * già calibrata per scattare solo contro minacce reali (≥ 0.5); qui
 * manteniamo l'approccio conservativo e non tentiamo MIRV di default.
 *
 * Riferimenti:
 *   - Rao (1996), §3 — plan come risposta deterministica a un goal.
 *   - Bratman (1987), cap. 2 — l'intention *protegge* il commitment
 *     dall'essere rivalutato ogni tick, ma resta rivedibile se
 *     un'opzione migliore emerge.
 */

export const LaunchNukeOnTroopCluster = {
  id: "LaunchNukeOnTroopCluster",
  trigger: "nukeThreat",
  // Priorità alta: il nucleare è costoso e va preferito rispetto a
  // piani alternativi "più aggressivi" che possano in futuro condividere
  // lo stesso trigger (es. MIRV, HydrogenBomb).
  priority: 8,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    if ((B.self.missileSilos ?? 0) <= 0) return false;
    return pickTargetTile(B) != null;
  },

  body: function* (B, actions) {
    const target = pickTargetTile(B);
    if (target == null) return;
    yield actions.launchMissile(target, "AtomBomb");
  },
};

/**
 * Tile del nemico con `threatLevel` massimo. Nulla di più sofisticato:
 * va bene per Fase 5; Fase 6 potrà scegliere la tile più densamente
 * popolata di truppe quando quella informazione sarà parte della belief.
 */
function pickTargetTile(B) {
  const myId = B.self.id;
  if (!myId) return null;

  let bestPlayer = null;
  let bestThreat = 0;
  for (const p of B.players.values()) {
    if (!p || p.id === myId) continue;
    if (p.isAlive === false) continue;
    const t = B.derive("threatLevel", p.id);
    if (t > bestThreat) {
      bestThreat = t;
      bestPlayer = p.id;
    }
  }
  if (!bestPlayer) return null;

  const { owners } = B.map;
  for (let i = 0; i < owners.length; i++) {
    if (B.ownerOf(i) === bestPlayer) return i;
  }
  return null;
}
