// ArrayField entries must be replaced as arrays; Foundry does not reliably merge dotted indices.
export function assignSpellArrayField(mechanics, path, value) {
  const parts = path.split(".");
  if (parts[0] !== "system" || parts[1] !== "mechanics") return null;
  const segments = parts.slice(2);
  if (segments[0] === "effects" && /^\d+$/.test(segments[1]) && segments.length === 3) {
    const effect = mechanics.effects?.[Number(segments[1])];
    if (!effect || !(segments[2] in effect)) return null;
    effect[segments[2]] = value;
    return "effects";
  }
  if (segments[0] === "upgrades" && /^\d+$/.test(segments[1])) {
    const upgrade = mechanics.upgrades?.[Number(segments[1])];
    if (!upgrade) return null;
    if (segments.length === 3 && segments[2] in upgrade) {
      upgrade[segments[2]] = value;
      return "upgrades";
    }
    if (segments[2] === "effects" && /^\d+$/.test(segments[3]) && segments.length === 5) {
      const effect = upgrade.effects?.[Number(segments[3])];
      if (!effect || !(segments[4] in effect)) return null;
      effect[segments[4]] = value;
      return "upgrades";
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
