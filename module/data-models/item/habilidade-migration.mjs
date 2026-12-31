function activationTypeFromLegacyText(value) {
  const type = String(value ?? "").trim();
  if (/^passiva\s+e\s+ativa\b/i.test(type)) return "";
  if (/^aprimoramento\s+de\s+habilidade\s+ativa\b/i.test(type)) return "ativa";
  if (/^aprimoramento\s+passivo\b/i.test(type) || /^passiva\b/i.test(type)) return "passiva";
  if (/^reativa\b/i.test(type)) return "reativa";
  if (/^ativa\b/i.test(type)) return "ativa";
  return undefined;
}

function costFromLegacyText(value) {
  const match = String(value ?? "").match(/^\s*(\d+)\b/);
  return match ? Number(match[1]) : undefined;
}

export function migrateLegacyAbilityMetadata(source = {}, migrated = {}) {
  const data = { ...migrated };
  if (!Object.hasOwn(source, "activationType") && typeof source.typeText === "string") {
    const activationType = activationTypeFromLegacyText(source.typeText);
    if (activationType !== undefined) data.activationType = activationType;
  }
  if (!Object.hasOwn(source, "cost") && typeof source.costText === "string") {
    const cost = costFromLegacyText(source.costText);
    if (cost !== undefined) data.cost = cost;
  }
  delete data.typeText;
  delete data.costText;
  return data;
}

export function migrateCommonAbilityUpgradeState(source = {}, migrated = {}) {
  const data = { ...migrated };
  for (const field of ["upgradeDefinitions", "acquiredUpgradeIds", "upgradeChoices"]) {
    if (Array.isArray(source[field])) data[field] = source[field];
    else data[field] = [];
  }
  if (Array.isArray(source.manualResolutions)) {
    data.manualResolutions = source.manualResolutions.map((resolution) => ({
      ...resolution,
      requiresAcquiredUpgrade: resolution.requiresAcquiredUpgrade === true,
      upgradeId: typeof resolution.upgradeId === "string" ? resolution.upgradeId : "",
      choiceKey: typeof resolution.choiceKey === "string" ? resolution.choiceKey : "",
      choiceField: typeof resolution.choiceField === "string" ? resolution.choiceField : ""
    }));
  }
  return data;
}
