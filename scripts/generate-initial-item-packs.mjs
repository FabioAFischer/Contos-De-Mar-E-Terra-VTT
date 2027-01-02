import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import { ARMOR_CATEGORIES, ARMOR_CHARACTERISTICS } from "../module/config/armor-config.mjs";
import { SYSTEM_ID } from "../module/config/constants.mjs";
import { DAMAGE_TYPES, WEAPON_CHARACTERISTICS, WEAPON_COMBAT_SKILLS } from "../module/config/weapon-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const weaponSourcePath = resolve(root, "packs/armas-iniciais-source.json");
const armorSourcePath = resolve(root, "packs/armaduras-iniciais-source.json");
const weaponOutputPath = resolve(root, "packs/armas-iniciais");
const armorOutputPath = resolve(root, "packs/armaduras-iniciais");
const weaponManifestPath = resolve(root, "packs/armas-iniciais-manifest.json");
const armorManifestPath = resolve(root, "packs/armaduras-iniciais-manifest.json");

function stableId(namespace, value) {
  return createHash("sha256").update(`${namespace}:${value}`).digest("hex").slice(0, 16);
}

async function readSource(path) {
  const data = JSON.parse(await readFile(path, "utf8"));
  if (!data.source?.title || !data.source?.url) throw new Error(`Fonte ausente em ${path}.`);
  return data;
}

function createCharacteristics(definitions, overrides = {}) {
  const allowed = new Set(definitions.map(({ key }) => key));
  for (const key of Object.keys(overrides)) {
    if (!allowed.has(key)) throw new Error(`Característica sem suporte estruturado: ${key}`);
  }
  return Object.fromEntries(definitions.map(({ key, parameters = [] }) => {
    const configured = overrides[key] ?? {};
    const supportedParameters = new Set(parameters.map(({ key: parameterKey }) => parameterKey));
    for (const parameter of Object.keys(configured)) {
      if (parameter !== "enabled" && !supportedParameters.has(parameter)) throw new Error(`${key}: parâmetro sem suporte (${parameter}).`);
    }
    return [key, {
      enabled: overrides[key] !== undefined,
      ...Object.fromEntries(parameters.map(({ key: parameterKey, field }) => [
        parameterKey,
        Object.hasOwn(configured, parameterKey)
          ? configured[parameterKey]
          : field === "number" || field === "select" && parameterKey === "damagePartIndex" ? 0 : ""
      ])),
      ...configured
    }];
  }));
}

function weaponReviewNotes(record) {
  const notes = [...(record.manualCharacteristics ?? [])];
  if (record.sourceCategory === "A distancia" && !record.combatSkill) {
    notes.push("Categoria da fonte ‘A distancia’ não corresponde a uma perícia de arma definida; associação deixada vazia.");
  }
  if (record.characteristics?.armaDeHaste && !Object.hasOwn(record.characteristics.armaDeHaste, "spaces")) {
    notes.push("A fonte informa a fórmula de Arma de Haste, mas não informa espaços; o parâmetro permanece 0.");
  }
  if (record.characteristics?.puxar && !Object.hasOwn(record.characteristics.puxar, "spaces")) {
    notes.push("A fonte não informa quantidade de espaços para Puxar; o parâmetro permanece 0.");
  }
  if (record.damageTypes?.length > 1 && !record.characteristics?.versatil) {
    notes.push("A fonte lista tipos alternativos de dano sem marcar Versátil; os tipos ficam em availableTypes, sem virar parcelas acumuladas.");
  }
  return notes;
}

export function createWeaponPackItems(source) {
  if (!Array.isArray(source.weapons) || source.weapons.length !== 27) throw new Error(`Esperadas 27 armas; recebidas ${source.weapons?.length ?? 0}.`);
  const skillKeys = new Set(WEAPON_COMBAT_SKILLS.map(({ key }) => key));
  const damageTypeKeys = new Set(DAMAGE_TYPES.map(({ key }) => key));
  const categoryIds = new Map([...new Set(source.weapons.map(({ sourceCategory }) => sourceCategory))]
    .map((category) => [category, stableId("initial-weapon-category", category)]));
  const names = new Set();
  const items = source.weapons.map((record, sort) => {
    if (!record.name || names.has(record.name)) throw new Error(`Nome de arma ausente ou duplicado: ${record.name ?? "(vazio)"}.`);
    names.add(record.name);
    if (record.combatSkill && !skillKeys.has(record.combatSkill)) throw new Error(`${record.name}: perícia de combate não registrada (${record.combatSkill}).`);
    if (!Array.isArray(record.damageTypes) || !record.damageTypes.length || record.damageTypes.some((key) => !damageTypeKeys.has(key))) {
      throw new Error(`${record.name}: tipo de dano não registrado.`);
    }
    if (!/^\d+d\d+(?:[+-]\d+)?$/i.test(record.damageFormula)) throw new Error(`${record.name}: fórmula de dano inválida (${record.damageFormula}).`);
    const notes = weaponReviewNotes(record);
    const availableTypes = record.damageTypes.length > 1 ? [...record.damageTypes] : [];
    return {
      _id: stableId("initial-weapon", record.name), name: record.name, type: "arma", img: "icons/svg/sword.svg",
      folder: categoryIds.get(record.sourceCategory), sort,
      system: {
        quality: "inicial", combatSkill: record.combatSkill,
        damage: [{ formula: record.damageFormula, nature: "physical", type: record.damageTypes[0], availableTypes }],
        characteristics: createCharacteristics(WEAPON_CHARACTERISTICS, record.characteristics),
        equipped: false,
        description: notes.length ? `Informação de origem para revisão manual:\n${notes.join("\n")}` : ""
      },
      ownership: { default: 0 },
      flags: { [SYSTEM_ID]: { initialEquipment: { sourceCategory: record.sourceCategory, manualCharacteristics: record.manualCharacteristics ?? [], reviewNotes: notes } } }
    };
  });
  const folders = [...categoryIds.entries()].map(([name, id], sort) => ({
    _id: id, name, sorting: "a", folder: null, type: "Item", sort, color: null, flags: {}
  }));
  return { items, folders };
}

export function createArmorPackItems(source) {
  if (!Array.isArray(source.armors) || source.armors.length !== 7) throw new Error(`Esperadas 7 linhas de armadura na tabela; recebidas ${source.armors?.length ?? 0}.`);
  const categoryKeys = new Set(ARMOR_CATEGORIES.map(({ key }) => key));
  const known = new Set(ARMOR_CHARACTERISTICS.map(({ key }) => key));
  const names = new Set();
  const folderId = stableId("initial-armor-category", "initial");
  const items = source.armors.map((record, sort) => {
    if (!record.name || names.has(record.name)) throw new Error(`Nome de armadura ausente ou duplicado: ${record.name ?? "(vazio)"}.`);
    names.add(record.name);
    if (!categoryKeys.has(record.category)) throw new Error(`${record.name}: categoria de armadura não registrada (${record.category}).`);
    const unknown = Object.keys(record.characteristics ?? {}).find((key) => !known.has(key));
    if (unknown) throw new Error(`${record.name}: característica sem suporte estruturado (${unknown}).`);
    for (const [key, values] of Object.entries(record.characteristics ?? {})) {
      const definition = ARMOR_CHARACTERISTICS.find((entry) => entry.key === key);
      for (const parameter of definition.parameters) {
        const value = values[parameter.key];
        if (!Number.isInteger(value) || value < 0) throw new Error(`${record.name}: valor inválido em ${key}.${parameter.key}.`);
      }
    }
    return {
      _id: stableId("initial-armor", record.name), name: record.name, type: "armadura", img: "icons/svg/shield.svg",
      folder: folderId, sort,
      system: {
        category: record.category, quality: "inicial", equipped: false,
        characteristics: createCharacteristics(ARMOR_CHARACTERISTICS, record.characteristics), description: ""
      },
      ownership: { default: 0 }, flags: { [SYSTEM_ID]: { initialEquipment: { sourceCharacteristics: record.characteristics } } }
    };
  });
  return {
    items,
    folders: [{ _id: folderId, name: "Modelos iniciais", sorting: "a", folder: null, type: "Item", sort: 0, color: null, flags: {} }]
  };
}

function createManifest(source, items, section, notes = []) {
  return {
    source: source.source,
    section,
    generatedItems: items.map(({ _id, name, type, system, flags }) => ({
      id: _id,
      name,
      type,
      quality: system.quality,
      equipped: system.equipped,
      sourceCategory: flags[SYSTEM_ID]?.initialEquipment?.sourceCategory ?? system.category ?? null,
      damage: system.damage ?? null,
      characteristics: system.characteristics,
      manualCharacteristics: flags[SYSTEM_ID]?.initialEquipment?.manualCharacteristics ?? [],
      reviewNotes: flags[SYSTEM_ID]?.initialEquipment?.reviewNotes ?? []
    })),
    reviewNotes: notes
  };
}

async function pathExists(path) {
  try { await stat(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

async function writeLevelPack(output, manifestPath, items, folders, manifest) {
  const staging = resolve(dirname(output), `.${basename(output)}.generated`);
  const manifestStaging = resolve(dirname(manifestPath), `.${basename(manifestPath)}.generated`);
  if (await pathExists(output)) throw new Error(`O destino ${output} já existe; o pack não será sobrescrito.`);
  if (await pathExists(manifestPath)) throw new Error(`O manifesto ${manifestPath} já existe; ele não será sobrescrito.`);
  if (await pathExists(staging)) throw new Error(`O temporário ${staging} já existe; verifique a geração anterior.`);
  if (await pathExists(manifestStaging)) throw new Error(`O temporário ${manifestStaging} já existe; verifique a geração anterior.`);
  await mkdir(dirname(staging), { recursive: true });
  const db = new Level(staging, { keyEncoding: "utf8", valueEncoding: "utf8" });
  try {
    for (const folder of folders) await db.put(`!folders!${folder._id}`, JSON.stringify(folder));
    for (const item of items) await db.put(`!items!${item._id}`, JSON.stringify(item));
    await db.compactRange("", "\uffff");
  } catch (error) {
    await db.close();
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  await db.close();
  await writeFile(manifestStaging, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  await rename(staging, output);
  await rename(manifestStaging, manifestPath);
}

export async function generateInitialItemPacks({
  weaponsOutput = weaponOutputPath,
  armorsOutput = armorOutputPath,
  weaponsManifest = weaponManifestPath,
  armorsManifest = armorManifestPath
} = {}) {
  const weaponsSource = await readSource(weaponSourcePath);
  const armorsSource = await readSource(armorSourcePath);
  const weaponPack = createWeaponPackItems(weaponsSource);
  const armorPack = createArmorPackItems(armorsSource);
  const outputPairs = [[weaponsOutput, weaponsManifest], [armorsOutput, armorsManifest]];
  for (const [output, manifest] of outputPairs) {
    const staging = resolve(dirname(output), `.${basename(output)}.generated`);
    const manifestStaging = resolve(dirname(manifest), `.${basename(manifest)}.generated`);
    for (const path of [output, manifest, staging, manifestStaging]) {
      if (await pathExists(path)) throw new Error(`O destino ${path} já existe; nenhum pack será substituído.`);
    }
  }
  const weaponManifestData = createManifest(weaponsSource, weaponPack.items, "Tabela de Dano das armas iniciais", [
    "A fonte lista a categoria ‘A distancia’, sem perícia correspondente; combatSkill ficou vazio nos quatro itens.",
    "A tabela contém tipos múltiplos de dano em Arco longo sem marcar Versátil; foram preservados como availableTypes, sem criar dano acumulativo.",
    "‘Armas de Haste’ e ‘Puxar’ aparecem sem espaços configurados em algumas armas; os parâmetros ausentes permanecem 0.",
    "Prender e Pancada permanecem texto manual na descrição e em flags do Item."
  ]);
  const armorManifestData = createManifest(armorsSource, armorPack.items, "Armaduras e Trajes", [
    "O pedido informa seis armaduras, mas a tabela-fonte contém sete linhas; as sete foram importadas.",
    "‘Hobbie arcano’ e ‘Lorinca de guerra’ foram preservados literalmente como aparecem na fonte."
  ]);
  await writeLevelPack(weaponsOutput, weaponsManifest, weaponPack.items, weaponPack.folders, weaponManifestData);
  await writeLevelPack(armorsOutput, armorsManifest, armorPack.items, armorPack.folders, armorManifestData);
  return { weapons: weaponPack.items.length, armors: armorPack.items.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generateInitialItemPacks()
    .then(({ weapons, armors }) => console.log(`Compêndios iniciais criados: ${weapons} armas e ${armors} armaduras.`))
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
