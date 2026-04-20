/**
 * BuildPortOnCoast — piano per il desire `BuildNavy`.
 *
 * Piazza un porto su un tile costiero di nostra proprietà. In OpenFront
 * il porto è prerequisito per gli attacchi via nave: senza porto non
 * possiamo proiettare forze oltremare. Il plan è single-shot come
 * `BuildCityInSafeHinterland`: emette un solo Intent e ritorna.
 *
 * **Nota sulla rilevazione del confine marino**: il brief non fissa
 * ancora lo schema del byte `terrain` in BeliefBase (lo risolveremo in
 * Fase 1/2 guardando `src/core/game/Game.ts` di OpenFront). In attesa
 * di quel dato definitivo usiamo un'euristica conservativa: un tile
 * "costiero" è un nostro tile *sul bordo della mappa* — coerente col
 * fatto che la mappa dei test e gran parte delle mappe di OpenFront
 * hanno acqua ai margini. Quando il byte terrain sarà documentato, basterà
 * sostituire `isEdgeTile` con `isWaterAdjacent`.
 *
 * Riferimenti:
 *   - Rao (1996), §3 — "plan selection under uncertain world state".
 *   - Wooldridge (2009), cap. 4.6.
 */

export const BuildPortOnCoast = {
  id: "BuildPortOnCoast",
  trigger: "buildNavy",
  priority: 5,

  context: (B) => {
    if (!B?.self?.id || B.self.isAlive === false) return false;
    return pickCoastalTile(B) != null;
  },

  body: function* (B, actions) {
    const tile = pickCoastalTile(B);
    if (tile == null) return;
    yield actions.buildPort(tile);
  },
};

/**
 * Primo tile posseduto da noi che tocca il bordo della mappa.
 * @returns {number|null}
 */
function pickCoastalTile(B) {
  const myId = B.self.id;
  if (!myId) return null;
  const { owners, width, height } = B.map;
  if (!width || !height) return null;

  for (let i = 0; i < owners.length; i++) {
    if (B.ownerOf(i) !== myId) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    if (x === 0 || x === width - 1 || y === 0 || y === height - 1) return i;
  }
  return null;
}
