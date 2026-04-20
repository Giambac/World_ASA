/**
 * ProposeAllianceToThreat — piano per il desire `FormAlliance`.
 *
 * Propone un'alleanza al vicino strutturalmente più forte, quello
 * identificato dalla belief derivata `strongestNeighbor`. È la mossa
 * diplomatica difensiva "ovvia": se il nostro antagonista numero uno
 * è anche il nostro vicino di terra, un patto di non aggressione ci
 * compra tempo per consolidarci.
 *
 * Il plan è single-shot: emette un solo `proposeAlliance` e ritorna.
 * Se la proposta viene rifiutata, al tick successivo `FormAlliance`
 * potrà riattivarsi e lo stesso plan sarà selezionato di nuovo — ma in
 * pratica vogliamo evitare lo spam di proposte, quindi il context
 * controlla anche che non siamo già alleati.
 *
 * Riferimenti:
 *   - Rao (1996) — plan come risposta a trigger di desire.
 *   - Wooldridge (2009), cap. 4.6 — "rational action under uncertainty".
 */

export const ProposeAllianceToThreat = {
  id: "ProposeAllianceToThreat",
  trigger: "formAlliance",
  priority: 5,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    const strongest = B.derive("strongestNeighbor");
    if (!strongest) return false;
    const allies = Array.isArray(B.self.alliances) ? B.self.alliances : [];
    return !allies.includes(strongest);
  },

  body: function* (B, actions) {
    const strongest = B.derive("strongestNeighbor");
    if (!strongest) return;
    yield actions.proposeAlliance(strongest);
  },
};
