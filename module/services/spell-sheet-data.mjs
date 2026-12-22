function randomId() {
  return globalThis.foundry?.utils?.randomID?.()
    ?? `spell-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function stableEntries(entries = []) {
  const used = new Set();
  return entries.map((entry) => {
    const next = { ...(entry ?? {}) };
    let entryId = typeof next.id === "string" ? next.id.trim() : "";
    if (!entryId || used.has(entryId)) entryId = randomId();
    while (used.has(entryId)) entryId = randomId();
    used.add(entryId);
    next.id = entryId;
    return next;
  });
}

/**
 * Ensures editor entities have identifiers before an ArrayField is persisted.
 * The caller supplies a document clone, so this does not mutate the live Item.
 */
export function ensureSpellEffectIds(mechanics = {}) {
  const normalized = mechanics;
  normalized.effects = stableEntries(normalized.effects ?? []);
  normalized.upgrades = stableEntries(normalized.upgrades ?? []).map((upgrade) => ({
    ...upgrade,
    effects: stableEntries(upgrade.effects ?? [])
  }));
  return normalized;
}

function findEntry(entries, index, entryId) {
  if (entryId) {
    const byId = entries?.find((entry) => entry?.id === entryId);
    if (byId) return byId;
  }
  return entries?.[Number(index)] ?? null;
}

function assignNestedValue(target, path, value) {
  let current = target;
  for (const segment of path.slice(0, -1)) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, segment)) return false;
    current = current[segment];
  }
  const last = path.at(-1);
  if (!current || typeof current !== "object" || !Object.hasOwn(current, last)) return false;
  current[last] = value;
  return true;
}

// ArrayField entries must be replaced as arrays; Foundry does not reliably merge dotted indices.
// IDs identify the entry when available; indexes remain only as a compatibility fallback.
export function assignSpellArrayField(mechanics, path, value, { effectId = "", upgradeId = "" } = {}) {
  const parts = path.split(".");
  if (parts[0] !== "system" || parts[1] !== "mechanics") return null;
  const segments = parts.slice(2);
  if (segments[0] === "effects" && /^\d+$/.test(segments[1]) && segments.length === 3) {
    const effect = findEntry(mechanics.effects, segments[1], effectId);
    return effect && assignNestedValue(effect, segments.slice(2), value) ? "effects" : null;
  }
  if (segments[0] === "effects" && /^\d+$/.test(segments[1]) && segments.length > 3) {
    const effect = findEntry(mechanics.effects, segments[1], effectId);
    return effect && assignNestedValue(effect, segments.slice(2), value) ? "effects" : null;
  }
  if (segments[0] === "upgrades" && /^\d+$/.test(segments[1])) {
    const upgrade = findEntry(mechanics.upgrades, segments[1], upgradeId);
    if (!upgrade) return null;
    if (segments.length === 3 && Object.hasOwn(upgrade, segments[2])) {
      return assignNestedValue(upgrade, segments.slice(2), value) ? "upgrades" : null;
    }
    if (segments[2] === "effects" && /^\d+$/.test(segments[3]) && segments.length >= 5) {
      const effect = findEntry(upgrade.effects, segments[3], effectId);
      return effect && assignNestedValue(effect, segments.slice(4), value) ? "upgrades" : null;
    }
  }
  return null;
}

export function spellLegacyMigration(rawSystem = {}) {
  const mechanics = rawSystem.mechanics ?? {};
  const targeting = mechanics.targeting ?? {};
  const concentration = mechanics.concentration ?? {};
  const update = {};
  const target = String(rawSystem.target ?? "").trim().toLowerCase();
  if (target && !Object.hasOwn(targeting, "type")) {
    const mapped = { "próprio conjurador": "self", "proprio conjurador": "self", "um alvo": "single", "vários alvos": "multiple", "varios alvos": "multiple", "área": "area", "area": "area" }[target];
    if (mapped) update["system.mechanics.targeting.type"] = mapped;
  }
  const range = String(rawSystem.range ?? "").trim();
  if (range && !Object.hasOwn(targeting, "rangeMode")) {
    if (/^\d+$/.test(range) && !Object.hasOwn(targeting, "range")) {
      update["system.mechanics.targeting.rangeMode"] = "distance";
      update["system.mechanics.targeting.range"] = Number(range);
    } else if (/^(pessoal|próprio|proprio)$/i.test(range)) update["system.mechanics.targeting.rangeMode"] = "self";
    else if (/^toque$/i.test(range)) update["system.mechanics.targeting.rangeMode"] = "touch";
  }
  const duration = String(rawSystem.duration ?? "").trim();
  if (duration && !Object.hasOwn(mechanics, "durationUnit")) {
    const turns = duration.match(/^(\d+)\s+turnos?$/i);
    if (turns && !Object.hasOwn(mechanics, "durationTurns")) {
      update["system.mechanics.durationUnit"] = "turns";
      update["system.mechanics.durationTurns"] = Number(turns[1]);
      update["system.mechanics.durationValue"] = Number(turns[1]);
    } else if (/^instant[âa]nea$/i.test(duration)) update["system.mechanics.durationUnit"] = "instant";
  }
  if (Number(mechanics.durationTurns) > 0 && !Object.hasOwn(mechanics, "durationUnit")) {
    update["system.mechanics.durationUnit"] = "turns";
    update["system.mechanics.durationValue"] = Number(mechanics.durationTurns);
  }
  const legacyConcentration = String(rawSystem.concentration ?? "").trim();
  if (legacyConcentration && !Object.hasOwn(concentration, "required")) {
    if (/^instant[âa]nea$/i.test(legacyConcentration)) update["system.mechanics.concentration.required"] = false;
    const turns = legacyConcentration.match(/^(\d+)\s+turnos?$/i);
    if (turns) {
      update["system.mechanics.concentration.required"] = true;
      update["system.mechanics.concentration.turns"] = Number(turns[1]);
    }
  }
  return update;
}
