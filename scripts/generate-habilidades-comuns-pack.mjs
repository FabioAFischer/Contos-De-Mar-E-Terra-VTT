import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import {
  ABILITY_CATEGORIES,
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_TRIGGERS,
  COMMON_ABILITY_TEST_TYPES,
  COMMON_ABILITY_TEST_ACTORS,
  COMMON_ABILITY_TEST_METHODS,
  COMMON_ABILITY_USE_RESETS,
  COMMON_ABILITY_TARGET_MODES,
  COMMON_ABILITY_RELATIONS,
  COMMON_ABILITY_AREA_ORIGINS,
  COMMON_ABILITY_ATTACK_TYPES,
  COMMON_ABILITY_ATTACK_MODES,
  COMMON_ABILITY_MOVEMENT_DIRECTIONS,
  COMMON_ABILITY_MOVEMENT_KINDS,
  COMMON_ABILITY_MOVEMENT_TARGET_MODES,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_MODIFIER_MODES,
  COMMON_ABILITY_MODIFIER_CONTEXTS,
  COMMON_ABILITY_MODIFIER_EXPIRIES,
  COMMON_ABILITY_DURATION_UNITS
} from "../module/config/ability-config.mjs";
import { ATTRIBUTE_DEFINITIONS, SYSTEM_ID } from "../module/config/constants.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../module/config/armor-config.mjs";
import { CONDITION_DEFINITIONS } from "../module/config/condition-config.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES, WEAPON_COMBAT_SKILLS } from "../module/config/weapon-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "packs/habilidades-comuns.db");
const manifestPath = resolve(root, "packs/habilidades-comuns-manifest.json");
const outputPath = resolve(root, "packs/habilidades-comuns");
const expectedSourceCount = 253;
const expectedPackCount = 251;
const excludedNames = ["Tocado pelo cosmo", "Iniciado dos Dojos"];
export const ABILITY_TREES = ["Origem", "Místico", "Armamento", "Corpo", "Tática", "Astúcia", "Religião"];
const expectedTreeCounts = {
  Origem: 0,
  "Místico": 57,
  Armamento: 43,
  Corpo: 46,
  "Tática": 31,
  "Astúcia": 47,
  "Religião": 27
};
const categoryBySourceLabel = new Map([
  ["Origem", "origem"],
  ["Místico", "mistico"],
  ["Armamento", "armamento"],
  ["Corpo", "corpo"],
  ["Tática", "tatica"],
  ["Religião", "religiao"]
]);
const operationTypeKeys = new Set(COMMON_ABILITY_OPERATION_TYPES.map(({ key }) => key));
const triggerKeys = new Set(COMMON_ABILITY_TRIGGERS.map(({ key }) => key));
const testTypeKeys = new Set(COMMON_ABILITY_TEST_TYPES.map(({ key }) => key));
const testActorKeys = new Set(COMMON_ABILITY_TEST_ACTORS.map(({ key }) => key));
const testMethodKeys = new Set(COMMON_ABILITY_TEST_METHODS.map(({ key }) => key));
const useResetKeys = new Set(COMMON_ABILITY_USE_RESETS.map(({ key }) => key));
const skillKeys = new Set(ATTRIBUTE_DEFINITIONS.flatMap(({ skills }) => skills));
const targetModeKeys = new Set(COMMON_ABILITY_TARGET_MODES.map(({ key }) => key));
const relationKeys = new Set(COMMON_ABILITY_RELATIONS.map(({ key }) => key));
const areaOriginKeys = new Set(COMMON_ABILITY_AREA_ORIGINS.map(({ key }) => key));
const attackTypeKeys = new Set(COMMON_ABILITY_ATTACK_TYPES.map(({ key }) => key));
const attackModeKeys = new Set(COMMON_ABILITY_ATTACK_MODES.map(({ key }) => key));
const movementDirectionKeys = new Set(COMMON_ABILITY_MOVEMENT_DIRECTIONS.map(({ key }) => key));
const movementKindKeys = new Set(COMMON_ABILITY_MOVEMENT_KINDS.map(({ key }) => key));
const movementTargetModeKeys = new Set(COMMON_ABILITY_MOVEMENT_TARGET_MODES.map(({ key }) => key));
const resourceKeys = new Set(COMMON_ABILITY_RESOURCE_KEYS.map(({ key }) => key));
const resourceDirectionKeys = new Set(COMMON_ABILITY_RESOURCE_DIRECTIONS.map(({ key }) => key));
const modifierModeKeys = new Set(COMMON_ABILITY_MODIFIER_MODES.map(({ key }) => key));
const modifierContextKeys = new Set(COMMON_ABILITY_MODIFIER_CONTEXTS.map(({ key }) => key));
const modifierExpiryKeys = new Set(COMMON_ABILITY_MODIFIER_EXPIRIES.map(({ key }) => key));
const durationUnitKeys = new Set(COMMON_ABILITY_DURATION_UNITS.map(({ key }) => key));
const damageNatureKeys = new Set(DAMAGE_NATURES.map(({ key }) => key));
const damageTypeKeys = new Set(DAMAGE_TYPES.map(({ key }) => key));
const armorElementKeys = new Set(ARMOR_ELEMENTS.map(({ key }) => key));
const conditionByKey = new Map(CONDITION_DEFINITIONS.map((entry) => [entry.key, entry]));
const weaponSkillKeys = new Set(WEAPON_COMBAT_SKILLS.map(({ key }) => key));

function parseJsonLines(text, path) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`Linha ${index + 1} inválida em ${path}: ${error.message}`);
    }
  });
}

function sourceAstuciaCategory(record, manifest) {
  const [firstCosmicName, lastCosmicName] = manifest.astuciaCosmicRange ?? [];
  const names = manifest.expectedSourceNames;
  const firstIndex = names.indexOf(firstCosmicName);
  const lastIndex = names.indexOf(lastCosmicName);
  const recordIndex = names.indexOf(record.name);
  if (firstIndex < 0 || lastIndex < firstIndex || recordIndex < 0) {
    throw new Error("O intervalo cósmico de Astúcia está ausente ou inválido no manifesto.");
  }
  return recordIndex >= firstIndex && recordIndex <= lastIndex ? "cosmico" : "social";
}

function expectedCategory(record, manifest) {
  if (record.categoryLabel === "Astúcia") return sourceAstuciaCategory(record, manifest);
  const category = categoryBySourceLabel.get(record.categoryLabel);
  if (!category) throw new Error(`Categoria de origem não reconhecida em ${record.name}: ${record.categoryLabel}`);
  return category;
}

function folderId(tree) {
  return createHash("sha256").update(`ability-tree:${tree}`).digest("hex").slice(0, 16);
}

function activationTypeFor(typeText) {
  const value = String(typeText ?? "").trim();
  if (/^passiva\s+e\s+ativa\b/i.test(value)) return "";
  if (/^aprimoramento\s+de\s+habilidade\s+ativa\b/i.test(value)) return "ativa";
  if (/^aprimoramento\s+passivo\b/i.test(value)) return "passiva";
  if (/^passiva\b/i.test(value)) return "passiva";
  if (/^reativa\b/i.test(value)) return "reativa";
  if (/^ativa\b/i.test(value)) return "ativa";
  throw new Error(`Tipo explícito não pode ser classificado com segurança: ${value || "(vazio)"}`);
}

function sourceCostValue(costText, name) {
  const match = String(costText ?? "").match(/^\s*(\d+)\b/);
  if (!match) throw new Error(`Custo não numérico ou ausente em ${name}: ${costText ?? "(vazio)"}`);
  return Number(match[1]);
}

function validateSourceItems(items, manifest) {
  if (!Array.isArray(items) || items.length !== expectedSourceCount) {
    throw new Error(`Esperados ${expectedSourceCount} registros de origem; encontrados ${items?.length ?? 0}.`);
  }
  if (manifest?.sourceRecordCount !== expectedSourceCount || manifest?.packItemCount !== expectedPackCount) {
    throw new Error("As quantidades declaradas no manifesto não correspondem ao contrato de importação.");
  }
  if (JSON.stringify(manifest.expectedTreeCounts) !== JSON.stringify(expectedTreeCounts)) {
    throw new Error("A distribuição de árvores declarada no manifesto não corresponde ao contrato de importação.");
  }
  if (!Array.isArray(manifest.expectedSourceNames) || manifest.expectedSourceNames.length !== expectedSourceCount) {
    throw new Error("O manifesto não contém a lista completa de títulos de origem esperados.");
  }
  const names = items.map(({ name }) => name);
  if (new Set(names).size !== names.length) throw new Error("A fonte contém nomes duplicados.");
  if (JSON.stringify(names) !== JSON.stringify(manifest.expectedSourceNames)) {
    throw new Error("A ordem ou os nomes da fonte não correspondem ao manifesto; há título ausente ou renomeado.");
  }

  const exclusions = manifest.excluded ?? [];
  if (JSON.stringify(exclusions.map(({ name }) => name)) !== JSON.stringify(excludedNames)) {
    throw new Error("O manifesto deve excluir exatamente Tocado pelo cosmo e Iniciado dos Dojos.");
  }
  const allowedCategories = new Set(ABILITY_CATEGORIES.map(({ key }) => key));
  for (const item of items) {
    if (!ABILITY_TREES.includes(item.tree) || item.tree !== item.categoryLabel) {
      throw new Error(`Árvore de origem inválida ou divergente em ${item.name}: ${item.tree ?? "(ausente)"}.`);
    }
    const excluded = excludedNames.includes(item.name);
    if (item.importable === excluded) throw new Error(`Estado de importação incorreto em ${item.name}.`);
    if (excluded) {
      const missingFields = exclusions.find(({ name }) => name === item.name)?.missingFields ?? [];
      if (JSON.stringify(missingFields) !== JSON.stringify(["typeText", "effect"])) {
        throw new Error(`O manifesto deve sinalizar Tipo e Efeito ausentes em ${item.name}.`);
      }
      if (Object.hasOwn(item, "typeText") || Object.hasOwn(item, "effect")) {
        throw new Error(`${item.name} não pode receber Tipo ou Efeito inventado na fonte.`);
      }
      continue;
    }

    for (const field of ["costText", "typeText", "requirements", "description", "effect"]) {
      if (typeof item[field] !== "string" || !item[field].trim()) {
        throw new Error(`${item.name} não possui o campo mecânico explícito ${field}.`);
      }
    }
    if (item.category !== expectedCategory(item, manifest)) {
      throw new Error(`Categoria incorreta em ${item.name}: esperado ${expectedCategory(item, manifest)}, encontrado ${item.category}.`);
    }
    if (!allowedCategories.has(item.category)) throw new Error(`Categoria não aceita pelo modelo em ${item.name}: ${item.category}`);
    if (item.upgradeDefinitions !== undefined) {
      if (!Array.isArray(item.upgradeDefinitions)) throw new Error(`Catálogo de aprimoramentos inválido em ${item.name}.`);
      const upgradeIds = new Set();
      for (const definition of item.upgradeDefinitions) {
        if (!definition || typeof definition.id !== "string" || !definition.id.trim() || upgradeIds.has(definition.id)
          || typeof definition.name !== "string" || !definition.name.trim()) {
          throw new Error(`Definição de aprimoramento inválida ou duplicada em ${item.name}.`);
        }
        upgradeIds.add(definition.id);
      }
    }
    const replacementTargets = new Set();
    for (const resolution of item.manualResolutions ?? []) {
      if (!resolution.replacesOperationId) continue;
      const target = item.manualResolutions.find(({ id }) => id === resolution.replacesOperationId);
      if (typeof resolution.replacesOperationId !== "string" || !target || target === resolution
        || target.type === "manual" || target.type !== resolution.type
        || target.executionGroup !== resolution.executionGroup || !resolution.upgradeId
        || !item.upgradeDefinitions?.some(({ id }) => id === resolution.upgradeId)
        || !resolution.requiresAcquiredUpgrade || replacementTargets.has(resolution.replacesOperationId)) {
        throw new Error(`Substituição de operação de aprimoramento inválida ou ambígua em ${item.name} (${resolution.name}).`);
      }
      replacementTargets.add(resolution.replacesOperationId);
    }
    const expectedPath = item.name.match(/\s+[—–-]\s+aprimoramento de\s+(.+)$/i)?.[1] ?? "";
    if ((item.path ?? "") !== expectedPath) throw new Error(`Árvore/path não preservado em ${item.name}.`);
    sourceCostValue(item.costText, item.name);
    activationTypeFor(item.typeText);
    validateSourceResolutions(item);
  }

  const importable = items.filter(({ importable: isImportable }) => isImportable);
  if (importable.length !== expectedPackCount) {
    throw new Error(`Esperados ${expectedPackCount} itens importáveis; encontrados ${importable.length}.`);
  }
  const actualCategories = Object.fromEntries([...new Set(importable.map(({ category }) => category))]
    .sort()
    .map((category) => [category, importable.filter((item) => item.category === category).length]));
  const expectedCategories = Object.fromEntries(Object.entries(manifest.expectedCategoryCounts ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  if (JSON.stringify(actualCategories) !== JSON.stringify(expectedCategories)) {
    throw new Error(`Distribuição de categorias inválida: ${JSON.stringify(actualCategories)}.`);
  }
  const actualTreeCounts = Object.fromEntries(ABILITY_TREES.map((tree) => [tree, importable.filter((item) => item.tree === tree).length]));
  if (JSON.stringify(actualTreeCounts) !== JSON.stringify(expectedTreeCounts)) {
    throw new Error(`Distribuição de árvores inválida: ${JSON.stringify(actualTreeCounts)}.`);
  }
  return importable;
}

function validSimpleFormula(value) {
  const formula = String(value ?? "").replaceAll(" ", "");
  return /^\d+$/.test(formula) || /^(?:\d+)?d\d+(?:[+-]\d+)?$/i.test(formula);
}

function validateTargetFields(item, resolution, allowedModes = targetModeKeys) {
  const mode = resolution.targetMode ?? "self";
  const relation = resolution.targetRelation ?? "any";
  const range = Number(resolution.targetRange ?? 0);
  const count = Number(resolution.targetCount ?? 0);
  const areaRadius = Number(resolution.areaRadius ?? 0);
  const areaOrigin = resolution.areaOrigin ?? "user";
  if (!allowedModes.has(mode)) throw new Error(`Modo de alvo inválido em ${item.name} (${resolution.name}): ${mode}.`);
  if (!relationKeys.has(relation)) throw new Error(`Relação de alvo inválida em ${item.name} (${resolution.name}): ${relation}.`);
  if (!Number.isInteger(range) || range < 0) throw new Error(`Alcance de alvo inválido em ${item.name} (${resolution.name}).`);
  if (!Number.isInteger(count) || count < 0) throw new Error(`Quantidade de alvos inválida em ${item.name} (${resolution.name}).`);
  if (typeof (resolution.targetActorTypes ?? "") !== "string") throw new Error(`Filtro de tipo de Actor inválido em ${item.name} (${resolution.name}).`);
  if (typeof (resolution.targetExcludeSelf ?? false) !== "boolean") throw new Error(`Filtro de autoalvo inválido em ${item.name} (${resolution.name}).`);
  if (!Number.isInteger(areaRadius) || areaRadius < 0 || !areaOriginKeys.has(areaOrigin)) throw new Error(`Configuração de área inválida em ${item.name} (${resolution.name}).`);
  if (mode === "area" && areaRadius <= 0) throw new Error(`Raio de área ausente em ${item.name} (${resolution.name}).`);
}

function validateStructuredResolution(item, resolution) {
  const fail = (field, detail = "ausente ou inválido") => {
    throw new Error(`${field} ${detail} em ${item.name} (${resolution.name}).`);
  };
  const type = resolution.type;
  if (["defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost"].includes(resolution.trigger)
    && !(type === "resource" && resolution.targetMode === "self")
    && !(type === "modifier" && resolution.targetMode === "self" && resolution.modifierExpiry)
    && !(type === "movement" && resolution.trigger === "defenseBlockWon" && resolution.targetMode === "self" && resolution.movementDirection === "away")) {
    fail("Gatilho de defesa", "exige uma operação de recurso, modificador compatível ou recuo próprio após Bloqueio vencido");
  }
  if (resolution.targetMode === "eventTargets") {
    if (!["attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved"].includes(resolution.trigger)) fail("Gatilho de alvo do evento", "não fornece alvos elegíveis");
    if (!["damage", "damageReduction", "modifier", "conditionAdd", "conditionRemove"].includes(type)) {
      fail("Operação compatível com alvos do evento");
    }
  }
  if (resolution.upgradeId && !(item.upgradeDefinitions ?? []).some((definition) => definition.id === resolution.upgradeId)) {
    fail("Aprimoramento", "sem definição correspondente");
  }
  if (type === "effectRoll") {
    if (!validSimpleFormula(resolution.formula)) fail("Fórmula de rolagem");
    return;
  }
  if (["damage", "resource", "damageReduction", "modifier", "attack", "conditionAdd", "conditionRemove"].includes(type)) {
    validateTargetFields(item, resolution);
  }
  if (type === "damage") {
    if (!validSimpleFormula(resolution.formula)) fail("Fórmula de dano");
    if (!damageNatureKeys.has(resolution.nature)) fail("Natureza do dano");
    if (!damageTypeKeys.has(resolution.damageType)) fail("Tipo de dano");
    return;
  }
  if (type === "resource") {
    if (!resourceKeys.has(resolution.resourceKey)) fail("Recurso");
    if (!resourceDirectionKeys.has(resolution.direction)) fail("Direção do recurso");
    const hasFormula = String(resolution.formula ?? "").trim().length > 0;
    if (hasFormula ? !validSimpleFormula(resolution.formula) : !(Number.isInteger(Number(resolution.amount)) && Number(resolution.amount) > 0)) fail("Quantidade do recurso");
    return;
  }
  if (type === "damageReduction") {
    const definition = ARMOR_REDUCTION_RULES[resolution.reductionCharacteristic];
    if (!definition) fail("Característica de redução");
    if (!Number.isInteger(Number(resolution.reductionValue)) || Number(resolution.reductionValue) <= 0) fail("Valor de redução");
    if (definition.targetRequired && !armorElementKeys.has(resolution.reductionTarget)) fail("Alvo de redução");
    const persistentPassive = item.typeText && activationTypeFor(item.typeText) === "passiva"
      && (resolution.trigger ?? "activation") === "activation"
      && [undefined, "", "self"].includes(resolution.targetMode)
      && !(Number(resolution.maxUses) > 0);
    if (!persistentPassive) {
      const duration = Number(resolution.durationValue ?? resolution.durationTurns);
      if (!Number.isInteger(duration) || duration <= 0 || !durationUnitKeys.has(resolution.durationUnit ?? "turns")) fail("Duração da redução");
    }
    return;
  }
  if (type === "modifier") {
    if (!skillKeys.has(resolution.modifierSkill)) fail("Perícia do modificador");
    if (!modifierModeKeys.has(resolution.modifierMode ?? "add")) fail("Modo do modificador");
    if (!modifierContextKeys.has(resolution.modifierContext ?? "all")) fail("Contexto do modificador");
    if (resolution.modifierExpiry) {
      if (!modifierExpiryKeys.has(resolution.modifierExpiry)) fail("Expiração do modificador temporário");
      if (!String(resolution.modifierSourceId ?? "").trim()) fail("ID de origem do modificador temporário");
      if (!Number.isInteger(Number(resolution.modifierIncrement)) || Number(resolution.modifierIncrement) <= 0) fail("Incremento do modificador temporário");
      if (!Number.isInteger(Number(resolution.modifierCap)) || Number(resolution.modifierCap) < Number(resolution.modifierIncrement)) fail("Teto do modificador temporário");
      if (resolution.modifierMode !== "add" || resolution.targetMode !== "self") fail("Modo e alvo do modificador temporário");
      if (["activation", "reaction"].includes(resolution.trigger ?? "activation")) fail("Evento que concede o modificador temporário");
      return;
    }
    if ((resolution.modifierMode ?? "add") === "add" && (!Number.isInteger(Number(resolution.modifierValue)) || Number(resolution.modifierValue) === 0)) fail("Valor do modificador");
    const persistentPassive = item.typeText && activationTypeFor(item.typeText) === "passiva"
      && (resolution.trigger ?? "activation") === "activation"
      && [undefined, "", "self"].includes(resolution.targetMode)
      && !(Number(resolution.maxUses) > 0);
    if (!persistentPassive) {
      const duration = Number(resolution.durationValue ?? resolution.durationTurns);
      if (!Number.isInteger(duration) || duration <= 0 || !durationUnitKeys.has(resolution.durationUnit ?? "turns")) fail("Duração do modificador");
    }
    return;
  }
  if (type === "attack") {
    if (!attackTypeKeys.has(resolution.attackType)) fail("Tipo de ataque");
    if (!attackModeKeys.has(resolution.attackMode ?? "normal")) fail("Modo de ataque");
    if (resolution.attackType === "natural") {
      if (!weaponSkillKeys.has(resolution.attackSkill)) fail("Perícia do ataque natural");
      if (!validSimpleFormula(resolution.attackDamageFormula)) fail("Fórmula do ataque natural");
    } else if (typeof resolution.attackItemId !== "string" || !resolution.attackItemId.trim()) fail("ID da arma");
    return;
  }
  if (type === "movement") {
    validateTargetFields(item, resolution, movementTargetModeKeys);
    if (!movementDirectionKeys.has(resolution.movementDirection ?? "manual")) fail("Direção do movimento");
    if (!movementKindKeys.has(resolution.movementKind ?? "voluntary")) fail("Tipo de movimento");
    const hasFormula = String(resolution.formula ?? "").trim().length > 0;
    if (hasFormula ? !validSimpleFormula(resolution.formula) : !(Number.isInteger(Number(resolution.movementSpaces)) && Number(resolution.movementSpaces) > 0)) fail("Distância do movimento");
    return;
  }
  if (type === "conditionAdd" || type === "conditionRemove") {
    const definition = conditionByKey.get(resolution.conditionKey);
    if (!definition) fail("Condição");
    if (type === "conditionAdd") {
      if (definition.automated !== true || definition.manual === true) fail("Condição sem serviço de efeito automático");
      for (const field of definition.parameters ?? []) {
        if (field === "uses" && !(Number(resolution.uses) > 0)) fail("Quantidade de usos da condição");
        if (field === "stage" && !resolution.stage) fail("Estágio da condição");
        if (field === "region" && !resolution.region) fail("Região da condição");
        if (field === "origin" && !resolution.fearOrigin) fail("Origem da condição");
        if (field === "grappler" && !resolution.grappler) fail("Agarrador da condição");
      }
      if (!Number.isInteger(Number(resolution.durationTurns ?? 0)) || Number(resolution.durationTurns ?? 0) < 0) fail("Duração da condição");
    } else {
      const matchingSourceCondition = (item.manualResolutions ?? []).some((entry) => entry.type === "conditionAdd" && entry.conditionKey === resolution.conditionKey);
      if (!matchingSourceCondition) fail("Origem da condição removida não corresponde a uma aplicação desta habilidade");
    }
  }
}

function validateSourceResolutions(item) {
  const resolutions = item.manualResolutions;
  if (!Array.isArray(resolutions) || !resolutions.length) {
    throw new Error(`${item.name} precisa de ao menos uma resolução útil.`);
  }
  const ids = new Set();
  const names = new Set();
  const mechanicalSignatures = new Set();
  for (const resolution of resolutions) {
    if (!resolution || typeof resolution !== "object") throw new Error(`Resolução inválida em ${item.name}.`);
    if (typeof resolution.id !== "string" || !resolution.id.trim() || ids.has(resolution.id)) {
      throw new Error(`ID de resolução ausente ou duplicado em ${item.name}.`);
    }
    ids.add(resolution.id);
    if (typeof resolution.name !== "string" || !resolution.name.trim() || names.has(resolution.name.trim())) {
      throw new Error(`Nome de resolução ausente ou duplicado em ${item.name}.`);
    }
    names.add(resolution.name.trim());
    if (!operationTypeKeys.has(resolution.type)) throw new Error(`Tipo de resolução inválido em ${item.name}: ${resolution.type ?? "(ausente)"}.`);
    if (typeof resolution.executionGroup !== "string" || !resolution.executionGroup.trim()) {
      throw new Error(`Grupo de execução ausente em ${item.name} (${resolution.name}).`);
    }
    if (!triggerKeys.has(resolution.trigger ?? "activation")) {
      throw new Error(`Gatilho inválido em ${item.name} (${resolution.name}).`);
    }
    if (resolution.targetMode === "eventTargets"
      && (!["attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved"].includes(resolution.trigger)
        || !["damage", "damageReduction", "modifier", "conditionAdd", "conditionRemove"].includes(resolution.type))) {
      throw new Error(`Alvos de evento incompatíveis com o gatilho ou operação em ${item.name} (${resolution.name}).`);
    }
    const maxUses = Number(resolution.maxUses ?? 0);
    if (!Number.isInteger(maxUses) || maxUses < 0 || !useResetKeys.has(resolution.usesReset ?? "never")) {
      throw new Error(`Limite de usos ou restauração inválidos em ${item.name} (${resolution.name}).`);
    }
    if (resolution.type === "manual" && (typeof resolution.description !== "string" || !resolution.description.trim())) {
      throw new Error(`Instruções manuais vazias em ${item.name} (${resolution.name}).`);
    }
    if (resolution.confirmBeforeExecution !== undefined && typeof resolution.confirmBeforeExecution !== "boolean") {
      throw new Error(`Confirmação manual inválida em ${item.name} (${resolution.name}).`);
    }
    if (resolution.type !== "manual") {
      validateStructuredResolution(item, resolution);
      const { id: _id, name: _name, executionGroup: _group, description: _description, maxUses: _maxUses, usesReset: _usesReset, ...effect } = resolution;
      const signature = JSON.stringify(effect);
      if (mechanicalSignatures.has(signature)) throw new Error(`Efeito estruturado duplicado em ${item.name}.`);
      mechanicalSignatures.add(signature);
    }
    if (activationTypeFor(item.typeText) === "passiva" && resolution.type !== "manual") {
      const checkmarkSynchronized = ["modifier", "damageReduction"].includes(resolution.type)
        && (resolution.trigger ?? "activation") === "activation"
        && [undefined, "", "self"].includes(resolution.targetMode)
        && !(Number(resolution.maxUses) > 0);
      const eventTriggered = ["attackHit", "attackMiss", "tokenMoved", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost"].includes(resolution.trigger)
        && resolution.targetMode === "eventTargets"
        && ["damage", "damageReduction", "modifier", "conditionAdd", "conditionRemove"].includes(resolution.type);
      const resolvedDefense = ["defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost"].includes(resolution.trigger)
        && resolution.targetMode === "self"
        && (resolution.type === "resource" || resolution.type === "modifier" && resolution.modifierExpiry === "ownerTurnStart"
          || resolution.type === "movement" && resolution.trigger === "defenseBlockWon" && resolution.movementDirection === "away");
      if (!checkmarkSynchronized && !eventTriggered && !resolvedDefense) throw new Error(`A resolução passiva de ${item.name} (${resolution.name}) não é sincronizada pelo checkmark nem vinculada a um evento compatível.`);
    }
  }

  const test = item.testConfig;
  if (Array.isArray(item.testSteps) && item.testSteps.length) {
    const ids = new Set();
    const sequences = new Set();
    const groupNames = new Set(resolutions.map(({ executionGroup }) => executionGroup));
    for (const step of [...item.testSteps].sort((a, b) => Number(a.sequence) - Number(b.sequence))) {
      if (!step.id || ids.has(step.id)) throw new Error(`ID de etapa ausente ou duplicado em ${item.name}.`);
      const stepTrigger = step.trigger ?? "activation";
      const sequenceKey = `${stepTrigger}:${Number(step.sequence)}`;
      if (!triggerKeys.has(stepTrigger)) throw new Error(`Gatilho de etapa inválido em ${item.name}.`);
      if (!Number.isInteger(Number(step.sequence)) || Number(step.sequence) < 1 || sequences.has(sequenceKey)) throw new Error(`Ordem de etapas inválida ou duplicada em ${item.name}.`);
      if (!["skill", "resistance", "opposed", "attribute"].includes(step.type)) throw new Error(`Tipo de etapa inválido em ${item.name}.`);
      if (!["user", "target", "eachTarget"].includes(step.actorMode)) throw new Error(`Responsável pela etapa inválido em ${item.name}.`);
      if (step.type === "attribute") {
        if (!ATTRIBUTE_DEFINITIONS.some(({ key }) => key === step.attributeKey)) throw new Error(`Atributo de etapa inválido em ${item.name}.`);
      } else if (!skillKeys.has(step.skillKey)) throw new Error(`Perícia de etapa inválida em ${item.name}.`);
      if (step.type === "opposed" && !skillKeys.has(step.opposedSkill)) throw new Error(`Oposição inválida em ${item.name}.`);
      if (!Number.isInteger(Number(step.modifier ?? 0))) throw new Error(`Modificador de etapa inválido em ${item.name}.`);
      if (step.conditionStepId && ![...item.testSteps].some((prior) => prior.id === step.conditionStepId && (prior.trigger ?? "activation") === stepTrigger && Number(prior.sequence) < Number(step.sequence))) throw new Error(`A condição de etapa deve referenciar uma etapa anterior no mesmo gatilho em ${item.name}.`);
      if (!["success", "failure"].includes(step.conditionResult ?? "success") || !["success", "failure"].includes(step.resultMode ?? "success")) throw new Error(`Resultado de etapa inválido em ${item.name}.`);
      for (const group of [step.successGroup, step.failureGroup].filter(Boolean)) if (!groupNames.has(group)) throw new Error(`Grupo de etapa ausente em ${item.name}: ${group}.`);
      ids.add(step.id);
      sequences.add(sequenceKey);
    }
  }
  if (test) {
    if (!testTypeKeys.has(test.testType) || test.testType === "manual") throw new Error(`Tipo de teste inválido em ${item.name}.`);
    if (!skillKeys.has(test.rollSkill)) throw new Error(`Perícia de teste inválida em ${item.name}: ${test.rollSkill ?? "(ausente)"}.`);
    if (!testActorKeys.has(test.testActorMode)) throw new Error(`Ator do teste inválido em ${item.name}.`);
    if (!testMethodKeys.has(test.testResolutionMode)) throw new Error(`Método do teste inválido em ${item.name}.`);
    if (test.testType === "opposed" && (!skillKeys.has(test.testOpposedSkill) || test.testResolutionMode !== "opposed")) {
      throw new Error(`Teste oposto sem perícia ou método válido em ${item.name}.`);
    }
    if (test.testType !== "opposed" && test.testResolutionMode === "opposed" && !skillKeys.has(test.testOpposedSkill)) {
      throw new Error(`Resistência oposta sem perícia válida em ${item.name}.`);
    }
    if (test.testActionCost !== undefined && (!Number.isInteger(Number(test.testActionCost)) || Number(test.testActionCost) < 0)) {
      throw new Error(`Custo de ações do teste inválido em ${item.name}.`);
    }
    if (test.testActionCostMode !== undefined && !["current", "reserved"].includes(test.testActionCostMode)) {
      throw new Error(`Origem do custo de ações inválida em ${item.name}.`);
    }
    const groups = new Set(resolutions.map(({ executionGroup }) => executionGroup));
    for (const groupName of [test.testSuccessGroup, test.testFailureGroup].filter(Boolean)) {
      if (!groups.has(groupName)) throw new Error(`Grupo de resultado de teste ausente em ${item.name}: ${groupName}.`);
    }
  }
  if (Array.isArray(item.testSteps) && item.testSteps.length) {
    if (!Number.isInteger(Number(item.testActionCost ?? 0)) || Number(item.testActionCost ?? 0) < 0) throw new Error(`Custo de ações da sequência inválido em ${item.name}.`);
    if (![undefined, "current", "reserved"].includes(item.testActionCostMode)) throw new Error(`Origem do custo de ações da sequência inválida em ${item.name}.`);
  }

  if (resolutions.some(({ type }) => type === "manual")
    && (!item.resolutionReview || !Array.isArray(item.resolutionReview.manualOperations))) {
    throw new Error(`${item.name} tem resolução manual sem motivo por operação.`);
  }
  const manualOperations = resolutions.filter(({ type }) => type === "manual");
  const reviewedManual = item.resolutionReview?.manualOperations ?? [];
  if (manualOperations.length !== reviewedManual.length
    || manualOperations.some((operation) => !reviewedManual.some((entry) => entry.id === operation.id
      && typeof entry.reason === "string"
      && entry.reason.trim().length >= 50
      && !/efeito complexo|precisa ser resolvido manualmente/i.test(entry.reason)))) {
    throw new Error(`${item.name} precisa de um motivo específico para cada resolução manual.`);
  }
  const expectedStatus = manualOperations.length === 0
    ? "structured"
    : manualOperations.length === resolutions.length ? "manual" : "mixed";
  if (item.resolutionReview?.status !== expectedStatus) {
    throw new Error(`Classificação de automação incompatível em ${item.name}: esperado ${expectedStatus}.`);
  }
  if (manualOperations.length > 0 && (!Array.isArray(item.resolutionReview?.reasons)
    || item.resolutionReview.reasons.length !== manualOperations.length
    || item.resolutionReview.manualOperations.some(({ reason }) => !item.resolutionReview.reasons.includes(reason)))) {
    throw new Error(`${item.name} precisa preservar todos os motivos manuais no resumo de revisão.`);
  }
}

export function readCommonAbilitySource() {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const items = parseJsonLines(readFileSync(sourcePath, "utf8"), sourcePath);
  validateSourceItems(items, manifest);
  return { items, manifest };
}

export function createCommonAbilityPackItems(items, manifest) {
  const importable = validateSourceItems(items, manifest);
  return importable.map((item, index) => ({
    _id: createHash("sha256").update(item.name).digest("hex").slice(0, 16),
    name: item.name,
    type: "habilidade",
    img: "icons/svg/book.svg",
    folder: folderId(item.tree),
    sort: index,
    system: {
      category: item.category,
      activationType: activationTypeFor(item.typeText),
      active: false,
      ...(item.upgradeDefinitions?.length ? { upgradeDefinitions: item.upgradeDefinitions } : {}),
      manualResolutions: item.manualResolutions.map((resolution) => resolution.requiresAcquiredUpgrade === true
        ? { ...resolution, requiresAcquiredUpgrade: true }
        : resolution),
      rollSkill: item.testConfig?.rollSkill ?? "",
      testType: item.testConfig?.testType ?? "manual",
      testActorMode: item.testConfig?.testActorMode ?? "user",
      testResolutionMode: item.testConfig?.testResolutionMode ?? "fixed",
      testModifier: item.testConfig?.testModifier ?? 0,
      testActionCost: item.testConfig?.testActionCost ?? item.testActionCost ?? 0,
      testActionCostMode: item.testConfig?.testActionCostMode ?? item.testActionCostMode ?? "current",
      testOpposedSkill: item.testConfig?.testOpposedSkill ?? "",
      testSuccessGroup: item.testConfig?.testSuccessGroup ?? "",
      testFailureGroup: item.testConfig?.testFailureGroup ?? "",
      testSteps: item.testSteps ?? [],
      path: item.path ?? "",
      cost: sourceCostValue(item.costText, item.name),
      requirements: item.requirements,
      description: item.description,
      effect: item.effect,
      upgrade: item.upgrade ?? ""
    },
    ownership: { default: 0 },
    flags: item.resolutionReview
      ? { [SYSTEM_ID]: { commonAbilityResolutionReview: item.resolutionReview } }
      : {}
  }));
}

export function createCommonAbilityPackFolders() {
  return ABILITY_TREES.map((name, index) => ({
    _id: folderId(name),
    name,
    sorting: "a",
    folder: null,
    type: "Item",
    sort: index,
    color: null,
    flags: {},
    _stats: {
      systemId: null,
      systemVersion: null,
      coreVersion: null,
      createdTime: null,
      modifiedTime: null,
      lastModifiedBy: null
    }
  }));
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function generateHabilidadesComunsPack({ output = outputPath, replaceExisting = false } = {}) {
  const { items, manifest } = readCommonAbilitySource();
  const packItems = createCommonAbilityPackItems(items, manifest);
  const packFolders = createCommonAbilityPackFolders();
  const stagingPath = resolve(dirname(output), `.${basename(output)}.generated`);
  if (await pathExists(output) && !replaceExisting) {
    throw new Error(`O diretório ${output} já existe. Faça backup e execute novamente com --replace.`);
  }

  await rm(stagingPath, { recursive: true, force: true });
  await mkdir(dirname(stagingPath), { recursive: true });
  const db = new Level(stagingPath, { keyEncoding: "utf8", valueEncoding: "utf8" });
  try {
    for (const folder of packFolders) await db.put(`!folders!${folder._id}`, JSON.stringify(folder));
    for (const item of packItems) await db.put(`!items!${item._id}`, JSON.stringify(item));
    await db.compactRange("", "\uffff");
  } catch (error) {
    await db.close();
    await rm(stagingPath, { recursive: true, force: true });
    throw error;
  }
  await db.close();

  if (replaceExisting) await rm(output, { recursive: true, force: true });
  await rename(stagingPath, output);
  console.log(`Compêndio de habilidades comuns gerado: ${packItems.length} Items e ${packFolders.length} pastas em ${output}`);
  return packItems.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generateHabilidadesComunsPack({ replaceExisting: process.argv.includes("--replace") }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
