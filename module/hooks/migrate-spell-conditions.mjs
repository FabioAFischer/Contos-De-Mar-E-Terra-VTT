import { resolveConditionKey } from "../services/combat-condition-service.mjs";

const CONDITION_OPERATIONS = new Set(["conditionAdd", "conditionRemove"]);

function normalizeEffect(effect, path, invalid) {
  if (!effect || !CONDITION_OPERATIONS.has(effect.type)) return effect;
  const input = String(effect.conditionKey ?? "").trim();
  const resolution = resolveConditionKey(input);
  if (resolution.key) {
    if (resolution.key === effect.conditionKey) return effect;
    return { ...effect, conditionKey: resolution.key };
  }
  invalid.push({ path, conditionKey: input, reason: resolution.reason });
  return effect;
}

export function normalizeSpellConditionData(system = {}) {
  const mechanics = system?.mechanics ?? {};
  const invalid = [];
  let changed = false;
  const normalizeEffects = (effects, prefix) => (Array.isArray(effects) ? effects : []).map((effect, index) => {
    const normalized = normalizeEffect(effect, `${prefix}.${index}`, invalid);
    if (normalized !== effect) changed = true;
    return normalized;
  });
  const effects = normalizeEffects(mechanics.effects, "effects");
  const upgrades = (Array.isArray(mechanics.upgrades) ? mechanics.upgrades : []).map((upgrade, upgradeIndex) => {
    if (!Array.isArray(upgrade?.effects)) return upgrade;
    const nested = normalizeEffects(upgrade.effects, `upgrades.${upgradeIndex}.effects`);
    if (nested.every((effect, effectIndex) => effect === upgrade.effects[effectIndex])) return upgrade;
    changed = true;
    return { ...upgrade, effects: nested };
  });
  return {
    changed,
    invalid,
    mechanics: { ...mechanics, effects, upgrades }
  };
}

function collectSpellItems() {
  const embedded = (game.actors?.contents ?? []).flatMap((actor) => actor.items?.contents ?? []);
  const synthetic = (globalThis.canvas?.tokens?.placeables ?? []).flatMap((token) => token.actor?.items?.contents ?? []);
  const all = [...(game.items?.contents ?? []), ...embedded, ...synthetic];
  return [...new Map(all.filter((item) => item?.type === "magia").map((item) => [item.uuid ?? item, item])).values()];
}

export async function migrateSpellConditionKeys(items = null) {
  if (items === null && !game.user?.isGM) return { updated: 0, invalid: [] };
  const targets = items ?? collectSpellItems();
  let updated = 0;
  const invalid = [];
  for (const item of targets) {
    if (!item || item.type !== "magia") continue;
    const result = normalizeSpellConditionData(item._source?.system ?? item.system ?? {});
    for (const issue of result.invalid) {
      const diagnostic = { item: item.name ?? null, itemUuid: item.uuid ?? null, ...issue };
      invalid.push(diagnostic);
      console.error("CMET | Condição de magia não reconhecida; corrija o efeito no Item.", diagnostic);
    }
    if (!result.changed || !item.update) continue;
    try {
      await item.update({
        "system.mechanics.effects": result.mechanics.effects,
        "system.mechanics.upgrades": result.mechanics.upgrades
      });
      updated += 1;
    } catch (error) {
      console.error("CMET | Falha ao migrar condições da magia.", { item: item.name ?? null, itemUuid: item.uuid ?? null, error });
    }
  }
  return { updated, invalid };
}
