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
  COMMON_ABILITY_USE_RESETS
} from "../module/config/ability-config.mjs";
import { ATTRIBUTE_DEFINITIONS, SYSTEM_ID } from "../module/config/constants.mjs";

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
    const maxUses = Number(resolution.maxUses ?? 0);
    if (!Number.isInteger(maxUses) || maxUses < 0 || !useResetKeys.has(resolution.usesReset ?? "never")) {
      throw new Error(`Limite de usos ou restauração inválidos em ${item.name} (${resolution.name}).`);
    }
    if (resolution.type === "manual" && (typeof resolution.description !== "string" || !resolution.description.trim())) {
      throw new Error(`Instruções manuais vazias em ${item.name} (${resolution.name}).`);
    }
    if (resolution.type !== "manual") {
      const { id: _id, name: _name, executionGroup: _group, description: _description, maxUses: _maxUses, usesReset: _usesReset, ...effect } = resolution;
      const signature = JSON.stringify(effect);
      if (mechanicalSignatures.has(signature)) throw new Error(`Efeito estruturado duplicado em ${item.name}.`);
      mechanicalSignatures.add(signature);
    }
    if (activationTypeFor(item.typeText) === "passiva" && resolution.type !== "manual") {
      const supported = ["modifier", "damageReduction"].includes(resolution.type)
        && (resolution.trigger ?? "activation") === "activation"
        && [undefined, "", "self"].includes(resolution.targetMode)
        && !(Number(resolution.maxUses) > 0);
      if (!supported) throw new Error(`O checkmark passivo não sincroniza ${item.name} (${resolution.name}).`);
    }
  }

  const test = item.testConfig;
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
    const groups = new Set(resolutions.map(({ executionGroup }) => executionGroup));
    for (const groupName of [test.testSuccessGroup, test.testFailureGroup].filter(Boolean)) {
      if (!groups.has(groupName)) throw new Error(`Grupo de resultado de teste ausente em ${item.name}: ${groupName}.`);
    }
  }

  if (resolutions.some(({ type }) => type === "manual")
    && (!item.resolutionReview || !Array.isArray(item.resolutionReview.reasons) || !item.resolutionReview.reasons.some((reason) => String(reason).trim()))) {
    throw new Error(`${item.name} tem resolução manual sem sinalização para revisão.`);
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
      manualResolutions: item.manualResolutions,
      rollSkill: item.testConfig?.rollSkill ?? "",
      testType: item.testConfig?.testType ?? "manual",
      testActorMode: item.testConfig?.testActorMode ?? "user",
      testResolutionMode: item.testConfig?.testResolutionMode ?? "fixed",
      testModifier: item.testConfig?.testModifier ?? 0,
      testOpposedSkill: item.testConfig?.testOpposedSkill ?? "",
      testSuccessGroup: item.testConfig?.testSuccessGroup ?? "",
      testFailureGroup: item.testConfig?.testFailureGroup ?? "",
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
