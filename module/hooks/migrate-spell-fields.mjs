import { spellLegacyMigration } from "../services/spell-sheet-data.mjs";

const SYSTEM_ID = "contos-de-mar-e-terra";
const FLAG = "spellFieldsMigrated";

export async function migrateSpellFields() {
  if (!game.user?.isGM) return;
  const items = [...(game.items?.contents ?? []), ...(game.actors?.contents ?? []).flatMap((actor) => actor.items?.contents ?? [])];
  for (const item of items) {
    if (item.type !== "magia" || item.getFlag(SYSTEM_ID, FLAG)) continue;
    const update = spellLegacyMigration(item._source?.system ?? {});
    if (!Object.keys(update).length) continue;
    update[`flags.${SYSTEM_ID}.${FLAG}`] = true;
    try { await item.update(update); }
    catch (error) { console.error(`CMET | Falha ao migrar magia ${item.uuid}`, error); }
  }
}
