/**
 * BuildEconomy — desire di crescita economica: piazzare città per aumentare
 * la generazione di oro e truppe.
 *
 * Intuizione (brief Fase 4): l'utilità è inversa al numero di città che
 * già possediamo (decrescenza marginale: la prima città vale molto più
 * della decima) e modulata dall'oro disponibile (senza oro non possiamo
 * costruire e quindi non serve desiderarlo attivamente). È un desire
 * "di investimento": ragionevole quando il fronte è calmo, pericoloso
 * quando siamo sotto attacco.
 *
 * Formula:
 *   - `scarcity`   = 1 / (cities + 1)  — decrescenza armonica classica;
 *   - `goldReady`  = sigmoide sull'oro disponibile, saturata a 1 quando
 *                    supera abbondantemente il costo stimato di una città.
 *   - utility      = scarcity * goldReady.
 *
 * Il costo reale di una città in OpenFront è dinamico e dipende dal
 * numero di città già costruite (`src/core/execution/CityExecution.ts`
 * e `Game.ts`); qui approssimiamo con una sigmoide centrata su un costo
 * tipico di metà partita (≈ 125 gold). È una stima deliberatamente
 * morbida: serve solo a far sì che il desire "si spenga" quando siamo
 * in bancarotta, non a decidere quando costruire esattamente.
 *
 * Riferimenti:
 *   - Wooldridge (2009), cap. 4.6 — "utility-based decision making".
 *   - Rao & Georgeff (1995), §3 — `options()` restituisce i desire
 *     applicabili, non solo i più salienti.
 */

import { clamp, sigmoid } from "../../reasoning/Utility.js";
import { Weights } from "../../reasoning/weights.js";

/** Costanti di tuning lette da `Weights.buildEconomy` (Fase 8). */
const W = Weights.buildEconomy;

export const BuildEconomy = {
  id: "BuildEconomy",
  planTag: "buildEconomy",

  /** Serve essere vivi, aver spawnato e avere almeno qualche tile dove
   * piazzare una città (evita desire "impossibili" già in `options`). */
  precondition: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return (B.self.territoryTiles ?? 0) >= 3;
  },

  /** Consideriamo l'economia "a regime" oltre `W.matureCities`. */
  isAchieved: (B) => (B.self.cities ?? 0) >= W.matureCities,

  utility: (B) => {
    const cities = Math.max(0, B.self.cities ?? 0);
    const gold = Math.max(0, B.self.gold ?? 0);

    const scarcity = 1 / (cities + 1);
    // `goldReady` supera 0.5 intorno al costo stimato, satura ben prima di
    // 2× il costo. Usa una pendenza moderata per non pulsare fra tick.
    const goldReady = sigmoid(gold, W.cityCostEstimate, W.goldReadyK);

    return clamp(scarcity * goldReady, 0, 1);
  },
};
