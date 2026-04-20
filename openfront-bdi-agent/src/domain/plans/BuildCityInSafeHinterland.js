/**
 * BuildCityInSafeHinterland — piano per il desire `BuildEconomy`.
 *
 * Piazza una città nel tile *interno* più lontano dal fronte, ovvero
 * un tile posseduto da noi tutti i cui vicini sono anch'essi nostri.
 * È il modo più conservativo di investire: una città sul fronte sarebbe
 * esposta alla conquista — e in OpenFront la conquista di una città la
 * distrugge, sprecando l'oro investito.
 *
 * Il body del plan è volutamente *breve*: a differenza di `HoldFrontline`
 * l'azione economica si esaurisce in un singolo Intent. Dopo il build la
 * generator termina → l'intention si chiude → la Deliberation sceglierà
 * il prossimo desire. Se il desire `BuildEconomy` resta saliente al tick
 * successivo (non abbiamo ancora abbastanza città), verrà ripreso e il
 * plan selezionato nuovamente.
 *
 * Riferimenti:
 *   - Rao (1996) — plan body come sequenza di azioni primitive/sub-goal.
 *   - Wooldridge (2009), cap. 4.6 — "committed means-ends reasoning".
 */

export const BuildCityInSafeHinterland = {
  id: "BuildCityInSafeHinterland",
  trigger: "buildEconomy",
  priority: 5,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return pickInteriorTile(B) != null;
  },

  body: function* (B, actions) {
    const tile = pickInteriorTile(B);
    if (tile == null) return;
    yield actions.buildCity(tile);
  },
};

/**
 * Sceglie il tile "più interno": tile posseduto da noi con tutti e 4 i
 * vicini anch'essi nostri. Se non ne esiste (territorio piccolo o
 * frammentato) ripiega su un tile qualsiasi non in frontiera. `null` se
 * proprio nessun tile interno esiste.
 */
function pickInteriorTile(B) {
  const myId = B.self.id;
  if (!myId) return null;

  const frontline = new Set(B.derive("frontlineTiles"));
  const { owners } = B.map;

  // Passo 1: tile completamente circondati dai nostri (ideali).
  for (let i = 0; i < owners.length; i++) {
    if (B.ownerOf(i) !== myId) continue;
    if (frontline.has(i)) continue;
    const neigh = B.neighborsOf(i);
    if (neigh.length === 0) continue;
    if (neigh.every((n) => B.ownerOf(n) === myId)) return i;
  }

  // Passo 2: fallback — qualunque tile nostro non in frontiera.
  for (let i = 0; i < owners.length; i++) {
    if (B.ownerOf(i) !== myId) continue;
    if (!frontline.has(i)) return i;
  }

  return null;
}
