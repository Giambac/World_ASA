/**
 * ExpandToWeakestNeighbor — piano AgentSpeak-style per il desire `Expand`.
 *
 * Un plan in stile AgentSpeak(L) (Rao, 1996) è una tripla
 * `<trigger, context, body>`:
 *   - `trigger` indica quale desire (o evento) il plan soddisfa;
 *   - `context` è la *guard*: condizione sulla BeliefBase per cui il plan
 *     è applicabile al momento della selezione;
 *   - `body` è una sequenza di azioni primitive e sub-goal, modellata qui
 *     come *generator function* (vedi §5 del brief) per supportare
 *     pause inter-turno (yield actions.wait()) senza bloccare il ciclo.
 *
 * Intuizione operativa: scegliamo il tile confinante di valore massimo
 * (preferendo i neutri, che non costano reputazione né provocano
 * ritorsioni) e, se non abbiamo truppe sufficienti, aspettiamo accumulando.
 * Una volta raggiunta la quota richiesta, sferriamo l'attacco con circa
 * metà delle nostre truppe — conserviamo una riserva difensiva.
 *
 * Riferimenti:
 *   - Rao (1996), §3 "AgentSpeak(L)", definizione di plan.
 *   - Wooldridge (2009), cap. 4.6 "Means-Ends Reasoning".
 */

export const ExpandToWeakestNeighbor = {
  id: "ExpandToWeakestNeighbor",
  trigger: "expand",
  priority: 5,

  /**
   * Applicabile se abbiamo un fronte e almeno un tile avversario/neutro
   * ragionevolmente attaccabile. Senza candidati il plan selector lo
   * scarterà e Deliberation potrà tentare un altro plan con stesso trigger.
   */
  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return pickWeakestTargetTile(B) != null;
  },

  body: function* (B, actions) {
    const target = pickWeakestTargetTile(B);
    if (target == null) return;

    // Annunciamo l'obiettivo nel log BDI. Il descrittore `focus` non
    // produce un Intent di gioco ma rende il ragionamento ispezionabile.
    yield actions.focus(target);

    const required = estimateRequiredTroops(B, target);

    // Accumulo truppe: ogni `wait` è un tick di pausa. Il commitment
    // strategy (single-minded in default) interromperà il plan se il
    // context() smette di essere valido — es. il vicino debole è
    // stato conquistato da qualcun altro.
    while ((B.self.troops ?? 0) < required) {
      yield actions.wait();
    }

    // Mandiamo circa metà delle truppe, mai meno di 1. Con un fattore
    // < 1 teniamo una riserva sul fronte: evita di svuotare la capitale.
    const available = Math.max(1, Math.floor((B.self.troops ?? 0) * 0.5));
    yield actions.attack(target, available);
  },
};

/**
 * Seleziona il tile confinante di valore massimo.
 *
 * Priorità:
 *   1. Tile **neutri** (owner == null): non generano conflitti diplomatici.
 *   2. Tile appartenenti al vicino con meno truppe.
 *
 * @returns {number|null} indice lineare del tile oppure null se non trovato.
 */
function pickWeakestTargetTile(B) {
  const myId = B.self.id;
  if (!myId) return null;
  const frontline = B.derive("frontlineTiles");
  if (frontline.length === 0) return null;

  let bestTile = null;
  let bestScore = -Infinity;
  const seen = new Set();
  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      if (seen.has(n)) continue;
      seen.add(n);
      const owner = B.ownerOf(n);
      if (owner === myId) continue;

      let score;
      if (owner == null) {
        // I neutri hanno punteggio positivo molto alto: vengono sempre
        // preferiti finché esistono.
        score = 1e6;
      } else {
        const p = B.players.get(owner);
        score = -(p?.troops ?? 0);
      }
      if (score > bestScore) {
        bestScore = score;
        bestTile = n;
      }
    }
  }
  return bestTile;
}

/**
 * Stima conservativa delle truppe necessarie per conquistare `tile`.
 * Per tile neutri richiediamo una quota minima; per tile ostili circa il
 * 60% delle truppe del difensore (euristica: in OpenFront attaccare
 * costa meno che difendere sul proprio terreno).
 */
function estimateRequiredTroops(B, tile) {
  const owner = B.ownerOf(tile);
  if (owner == null) return 10;
  const p = B.players.get(owner);
  return Math.max(10, Math.floor((p?.troops ?? 0) * 0.6));
}
