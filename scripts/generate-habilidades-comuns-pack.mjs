import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import { ABILITY_CATEGORIES } from "../module/config/ability-config.mjs";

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
      manualResolutions: [],
      path: item.path ?? "",
      cost: sourceCostValue(item.costText, item.name),
      requirements: item.requirements,
      description: item.description,
      effect: item.effect,
      upgrade: item.upgrade ?? ""
    },
    ownership: { default: 0 },
    flags: {}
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
