/**
 * HoldFrontline — piano per il desire `Survive` sotto attacco.
 *
 * Strategia: concentrare l'attenzione sul tile di frontiera più
 * esposto — quello che ha più vicini nemici — e mantenerla fintanto
 * che la situazione è critica. Il body è un loop potenzialmente
 * "infinito": è il commitment strategy (Rao & Georgeff 1995, §3) a
 * decidere quando rilasciare l'intention:
 *   - blind          → fino a che `Survive.isAchieved(B)` diventa true;
 *   - single-minded  → anche quando il context del plan decade (niente
 *                      più fronte, es. territorio collassato o pace);
 *   - open-minded    → se un altro desire prevale per utilità.
 *
 * Non emettiamo un Intent offensivo qui: la difesa in OpenFront è
 * largamente *passiva* (le truppe generate sui tile di confine
 * difendono automaticamente). Ciò che la belief e il log devono
 * mostrare è quindi "dove stiamo guardando" — il descrittore `focus`.
 *
 * Riferimenti:
 *   - Bratman (1987), cap. 3 — stabilità delle intention sotto stress.
 *   - Rao & Georgeff (1995), §3 "The Abstract Interpreter".
 */

export const HoldFrontline = {
  id: "HoldFrontline",
  trigger: "survive",
  // Priorità alta: in caso di tie sul trigger "survive" (se in futuro si
  // aggiungessero ritirate navali o simili) vogliamo che la difesa
  // del confine venga scelta per prima.
  priority: 10,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return B.derive("frontlineTiles").length > 0;
  },

  body: function* (B, actions) {
    // Loop indefinito: ogni tick ricalcoliamo il tile critico sulla belief
    // aggiornata (la variabile `B` è un riferimento live: `update()` sulla
    // BeliefBase invalida le derivate e le riesponiamo con `derive`).
    while (true) {
      const frontline = B.derive("frontlineTiles");
      if (frontline.length === 0) {
        // Nessun fronte residuo: il plan non ha più senso. Usciamo con
        // `return` → generator done → l'intention viene ripulita.
        return;
      }
      const tile = pickMostThreatenedTile(B, frontline);
      if (tile == null) {
        yield actions.wait();
        continue;
      }
      yield actions.focus(tile);
    }
  },
};

/**
 * Tile di frontiera con il massimo numero di vicini nemici.
 * È un proxy efficace per "dove il fronte sta per cedere": dove ci sono
 * più pressioni locali, serve maggiore attenzione (e in Fase 6 l'Agent
 * potrà concretizzarlo con un riallineamento truppe).
 */
function pickMostThreatenedTile(B, frontline) {
  const myId = B.self.id;
  if (!myId) return null;
  let bestTile = null;
  let bestHostile = 0;
  for (const tile of frontline) {
    let hostile = 0;
    for (const n of B.neighborsOf(tile)) {
      const owner = B.ownerOf(n);
      if (owner && owner !== myId) hostile++;
    }
    if (hostile > bestHostile) {
      bestHostile = hostile;
      bestTile = tile;
    }
  }
  return bestTile;
}
