const CHOICE_FIELDS = new Set([
  "targetMode", "targetRelation", "targetRange", "areaRadius", "areaOrigin",
  "attackMode", "attackItemId", "attackSkill", "modifierSkill", "modifierMode", "modifierContext",
  "modifierValue", "conditionKey", "stage", "region", "fearOrigin", "grappler",
  "uses", "durationTurns", "movementSpaces", "movementDirection", "movementKind",
  "resourceKey", "direction", "amount", "formula", "nature", "damageType",
  "reductionCharacteristic", "reductionValue", "reductionTarget"
]);
const NUMERIC_CHOICE_FIELDS = new Set(["targetRange", "areaRadius", "modifierValue", "uses", "durationTurns", "movementSpaces", "amount", "reductionValue"]);

function list(value) {
  return Array.isArray(value) ? value : [];
}

export function getCommonAbilityUpgradeDefinitions(item) {
  return list(item?.system?.upgradeDefinitions).filter((entry) => entry?.id && String(entry.name ?? "").trim());
}

export function getAcquiredCommonAbilityUpgradeIds(item) {
  return new Set(list(item?.system?.acquiredUpgradeIds).filter((id) => typeof id === "string" && id));
}

export function isCommonAbilityUpgradeAcquired(item, upgradeId) {
  return getAcquiredCommonAbilityUpgradeIds(item).has(String(upgradeId ?? ""));
}

export function getCommonAbilityUpgradeChoice(item, upgradeId, key) {
  return list(item?.system?.upgradeChoices).find((choice) => choice?.upgradeId === upgradeId && choice?.key === key) ?? null;
}

export function getCommonAbilityUpgradeChoiceFields() {
  return [...CHOICE_FIELDS];
}

export function getCommonAbilityExecutionResolutions(item, resolutions = list(item?.system?.manualResolutions)) {
  const acquired = getAcquiredCommonAbilityUpgradeIds(item);
  const definitions = new Set(getCommonAbilityUpgradeDefinitions(item).map(({ id }) => id));
  const available = resolutions
    .filter((operation) => {
      if (operation?.requiresAcquiredUpgrade === true && !operation?.upgradeId) return false;
      if (!operation?.upgradeId) return true;
      return definitions.has(operation.upgradeId) && acquired.has(operation.upgradeId);
    })
    .map((operation) => {
      if (!operation?.choiceKey) return operation;
      const upgradeId = operation.upgradeId ?? "";
      const choice = getCommonAbilityUpgradeChoice(item, upgradeId, operation.choiceKey);
      if (!choice || String(choice.value ?? "").trim() === "") return operation;
      const configuredChoice = { label: choice.label || operation.choiceKey, value: choice.value };
      if (!CHOICE_FIELDS.has(operation.choiceField)) return { ...operation, configuredChoice };
      const value = NUMERIC_CHOICE_FIELDS.has(operation.choiceField) ? Number(choice.value) : choice.value;
      return Number.isFinite(value) || !NUMERIC_CHOICE_FIELDS.has(operation.choiceField)
        ? { ...operation, [operation.choiceField]: value, configuredChoice }
        : { ...operation, configuredChoice };
    });
  const replacements = new Map();
  const standalone = [];
  for (const operation of available) {
    const targetId = String(operation?.replacesOperationId ?? "").trim();
    if (!targetId) {
      standalone.push(operation);
      continue;
    }
    const candidates = replacements.get(targetId) ?? [];
    candidates.push(operation);
    replacements.set(targetId, candidates);
  }

  return standalone.flatMap((operation) => {
    const candidates = replacements.get(operation.id) ?? [];
    if (candidates.length !== 1) return [operation];
    const [replacement] = candidates;
    replacements.delete(operation.id);
    return [{ ...operation, ...replacement, id: operation.id, replacesOperationId: "" }];
  });
}

export function getMissingCommonAbilityUpgradeChoices(item, resolutions = getCommonAbilityExecutionResolutions(item)) {
  const definitions = new Map(getCommonAbilityUpgradeDefinitions(item).map((entry) => [entry.id, entry]));
  const missing = new Map();
  for (const operation of resolutions) {
    if (!operation?.choiceKey || !CHOICE_FIELDS.has(operation.choiceField)) continue;
    const upgradeId = operation.upgradeId ?? "";
    const choice = getCommonAbilityUpgradeChoice(item, upgradeId, operation.choiceKey);
    const configured = choice && String(choice.value ?? "").trim() && (!NUMERIC_CHOICE_FIELDS.has(operation.choiceField) || Number.isFinite(Number(choice.value)));
    if (configured) continue;
    const key = `${upgradeId}:${operation.choiceKey}`;
    if (missing.has(key)) continue;
    missing.set(key, {
      key: operation.choiceKey,
      upgradeId,
      label: choice?.label || operation.choiceKey,
      field: operation.choiceField,
      upgradeName: definitions.get(upgradeId)?.name ?? (upgradeId ? "" : String(item?.name ?? ""))
    });
  }
  return [...missing.values()];
}
