/**
 * Expand — desire offensivo: acquisire territorio verso tile neutri o
 * giocatori deboli confinanti.
 *
 * Nel framework BDI il desire `Expand` codifica la pulsione di crescita:
 * è la controparte "di attacco" del desire `Survive`. Formalmente (Rao &
 * Georgeff 1995, §2.2) un desire è uno stato del mondo che l'agente
 * preferirebbe alla situazione attuale; qui lo stato preferito è "più
 * territorio sotto il nostro controllo".
 *
 * Intuizione dell'utilità (brief Fase 4): è alta quando ci sono molti
 * tile disponibili vicino a noi (poco difesi o neutri) **e** abbiamo
 * superiorità numerica rispetto ai vicini. Se una sola delle due condizioni
 * è forte l'utilità resta moderata: non ha senso attaccare un vicino più
 * forte, né serve avere un esercito inutilizzato senza bersagli.
 *
 * Componenti (tutte in [0,1]):
 *   - `availability` — frazione di tile "espandibili" (neutri o di vicini
 *     molto deboli) rispetto al perimetro, normalizzato a una costante.
 *   - `superiority`  — rapporto truppe nostre sul totale truppe dei vicini;
 *     0.5 = parità, → 1 man mano che dominiamo il confine.
 *
 * La combinazione è moltiplicativa (`sqrt(availability * superiority)`):
 * se uno dei due fattori crolla, cala anche l'utilità — più robusto della
 * somma pesata quando entrambe le condizioni sono *necessarie*.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §2.2 "Desires".
 *   - Wooldridge (2009), cap. 4.6 "Means-Ends Reasoning".
 */

import { clamp } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Costanti di tuning lette da `Weights.expand` (Fase 8). */
const W = Weights.expand;

export const Expand = {
  id: "Expand",
  planTag: "expand",

  /**
   * Applicabile se siamo vivi, abbiamo spawnato e almeno un tile di confine
   * esiste (altrimenti non sapremmo nemmeno dove espanderci).
   */
  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    const frontline = B.derive("frontlineTiles");
    return frontline.length > 0;
  },

  /**
   * `Expand` non ha un completamento naturale nella partita: è un desire
   * cumulativo. Restituiamo `false` di default e lasciamo che sia
   * `Deliberation.filter()` a preferirgli altri desire più urgenti.
   */
  isAchieved: () => false,

  utility: (B) => {
    const frontline = B.derive("frontlineTiles");
    if (frontline.length === 0) return 0;

    const availability = estimateAvailability(B, frontline);
    const superiority = estimateSuperiority(B, frontline);

    // Combinazione moltiplicativa con `sqrt`: entrambi i fattori devono
    // essere ≥ 0.5 perché l'utilità superi 0.5. Evita di incitare attacchi
    // quando abbiamo solo uno dei due segnali (es. tanti tile deboli ma
    // poche truppe, o tante truppe ma niente confine sfruttabile).
    return clamp(Math.sqrt(availability * superiority), 0, 1);
  },
};

/**
 * Frazione di tile di frontiera i cui vicini sono neutri o appartengono a
 * giocatori più deboli di noi. Normalizzato su `AVAILABILITY_CAP` per
 * trasformare il conteggio grezzo in un segnale [0,1].
 */
function estimateAvailability(B, frontline) {
  const myTroops = Math.max(1, B.self.troops ?? 1);
  let attackable = 0;

  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      const ownerId = B.ownerOf(n);
      if (ownerId === B.self.id) continue;
      if (ownerId == null) {
        attackable++;
        break;
      }
      const p = B.players.get(ownerId);
      const theirs = p?.troops ?? 0;
      // "Debole" = meno della metà delle nostre truppe: soglia empirica
      // che tiene conto del costo d'attacco in OpenFront.
      if (theirs < myTroops * W.weakNeighborRatio) {
        attackable++;
        break;
      }
    }
  }
  return clamp(attackable / W.availabilityCap, 0, 1);
}

/**
 * Superiority = truppe nostre / (truppe nostre + truppe aggregate dei
 * vicini). 0.5 = parità; 1 → dominio completo. L'uso di `ratio` è più
 * stabile di un rapporto grezzo (niente divisioni per zero).
 */
function estimateSuperiority(B, frontline) {
  const myTroops = Math.max(0, B.self.troops ?? 0);
  const neighborIds = new Set();
  for (const tile of frontline) {
    for (const n of B.neighborsOf(tile)) {
      const ownerId = B.ownerOf(n);
      if (ownerId && ownerId !== B.self.id) neighborIds.add(ownerId);
    }
  }
  let theirs = 0;
  for (const id of neighborIds) {
    theirs += B.players.get(id)?.troops ?? 0;
  }
  if (myTroops + theirs === 0) return 0;
  return myTroops / (myTroops + theirs);
}
