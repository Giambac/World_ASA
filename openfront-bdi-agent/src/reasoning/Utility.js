/**
 * Utility.js — funzioni di supporto per il calcolo delle utilità dei desire.
 *
 * Nel modello BDI (Rao & Georgeff, 1995; Wooldridge, 2009 cap. 4.6) la
 * funzione `options()` del ciclo deliberativo produce un insieme di desire
 * candidati; per poter poi `filter()` in modo razionale abbiamo bisogno di
 * confrontare quei desire su una scala comune. Seguiamo la convenzione del
 * brief: **ogni utilità vive in [0, 1]**, dove 0 = desire irrilevante e
 * 1 = desire massimamente urgente/saliente. Questo file raccoglie in un
 * unico posto le trasformazioni standard (clamp, sigmoide, normalizzazione,
 * somma pesata), così che la logica di ogni desire resti leggibile e le
 * costanti non si propaghino a macchia di leopardo nel codice.
 *
 * Nota didattica: tutte le funzioni sono *pure*, senza stato. Sono pensate
 * per essere chiamate dal `utility()` di ciascun desire e quindi dal
 * `Deliberation.filter()` della Fase 5; possono essere riusate anche per
 * tie-break fra plan nella stessa fase.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §3 "The Abstract Interpreter", fig. 1.
 *   - Wooldridge (2009), cap. 4.6 "Practical Reasoning Agents".
 */

/**
 * Riporta `x` nell'intervallo `[lo, hi]`. Difesa elementare contro NaN
 * (ritornato come `lo`, coerente con "utilità minima" per input invalidi).
 * @param {number} x
 * @param {number} [lo]
 * @param {number} [hi]
 * @returns {number}
 */
export function clamp(x, lo = 0, hi = 1) {
  if (!Number.isFinite(x)) return lo;
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

/**
 * Sigmoide logistica centrata in `x0` con pendenza `k`. Utile per
 * trasformare segnali lineari ma potenzialmente illimitati (differenze di
 * truppe, oro, numero di tile) in un'utilità [0, 1] che satura dolcemente
 * a +∞ e −∞. Scegliere `k` piccolo per una transizione lenta (desire
 * "graduali", es. BuildEconomy), `k` grande per una transizione netta
 * (desire binari, es. Survive).
 *
 * @param {number} x       valore grezzo
 * @param {number} [x0]    punto di mezzo (output = 0.5)
 * @param {number} [k]     pendenza
 * @returns {number} in [0, 1]
 */
export function sigmoid(x, x0 = 0, k = 1) {
  if (!Number.isFinite(x)) return 0;
  // Protezione contro overflow dell'esponente per |k*(x-x0)| molto grandi.
  const z = -k * (x - x0);
  if (z >= 500) return 0;
  if (z <= -500) return 1;
  return 1 / (1 + Math.exp(z));
}

/**
 * Normalizzazione lineare min-max in [0, 1]. Se `hi <= lo` restituisce 0
 * (configurazione degenere, evita divisione per zero). Valori fuori range
 * vengono clampati.
 *
 * @param {number} x
 * @param {number} lo
 * @param {number} hi
 * @returns {number} in [0, 1]
 */
export function normalize(x, lo, hi) {
  if (!Number.isFinite(x) || !Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
  if (hi <= lo) return 0;
  return clamp((x - lo) / (hi - lo), 0, 1);
}

/**
 * Media pesata di una lista di componenti `[{value, weight}]`. I pesi non
 * devono necessariamente sommare a 1: la funzione normalizza dividendo per
 * la somma dei pesi. Componenti con peso ≤ 0 vengono ignorate. Utile per
 * comporre più segnali in un'unica utilità senza far proliferare costanti
 * magiche nei desire.
 *
 * Esempio (desire `Expand`):
 *   weightedSum([
 *     { value: availableNeighbors,  weight: 0.6 },
 *     { value: troopSuperiority,    weight: 0.4 },
 *   ])
 *
 * @param {Array<{value:number, weight:number}>} components
 * @returns {number} in [0, 1] se tutti i `value` sono in [0, 1].
 */
export function weightedSum(components) {
  if (!Array.isArray(components) || components.length === 0) return 0;
  let num = 0;
  let den = 0;
  for (const c of components) {
    if (!c || typeof c !== "object") continue;
    const w = Number(c.weight);
    const v = Number(c.value);
    if (!Number.isFinite(w) || w <= 0) continue;
    if (!Number.isFinite(v)) continue;
    num += w * v;
    den += w;
  }
  if (den === 0) return 0;
  return clamp(num / den, 0, 1);
}

/**
 * Rapporto saturante `a / (a + b)`. Restituisce 0 se entrambi sono 0,
 * evitando NaN. Comodo per esprimere "quota" di un aggregato (truppe nostre
 * sul totale, tile disputati, etc.).
 *
 * @param {number} a
 * @param {number} b
 * @returns {number} in [0, 1]
 */
export function ratio(a, b) {
  const aa = Math.max(0, Number(a) || 0);
  const bb = Math.max(0, Number(b) || 0);
  if (aa + bb === 0) return 0;
  return aa / (aa + bb);
}
