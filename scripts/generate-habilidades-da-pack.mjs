import { readFileSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "packs/habilidades-da.db");
const outputPath = resolve(root, "packs/habilidades-da");
const stagingPath = resolve(root, "packs/.habilidades-da.generated");
const replaceExisting = process.argv.includes("--replace");

const expectedNames = [
  "Empunhadura do Mais Forte",
  "Investida Brutal",
  "Postura de Jotun",
  "Queda do Predador",
  "Rugido dos Jotun",
  "Vitória do Mais Forte",
  "Filho de Hel",
  "Manifestação de Hel",
  "Conversão Profana",
  "Última Centelha"
  ,"Ás na Manga"
  ,"Redistribuição de Magia"
  ,"Sifão de Mana"
  ,"Truque de Mestre"
  ,"Frenesi do Lutador"
  ,"Punhos Abrasivos"
  ,"Chutes em Meia Lua"
  ,"Plumagem de um Pugilista"
  ,"Peso Pesado"
  ,"Armar Guarda"
];
const targetRelations = new Set(["any", "self", "ally", "enemy"]);
const targetAreaOrigins = new Set(["user", "selected", "eventTarget"]);

export function readSourceItems() {
  const lines = readFileSync(sourcePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const items = lines.map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`Linha ${index + 1} inválida em ${sourcePath}: ${error.message}`);
    }
  });

  if (items.length !== expectedNames.length) {
    throw new Error(`Esperados ${expectedNames.length} Items; encontrados ${items.length}.`);
  }
  if (items.some((item) => item.type !== "habilidadeDa")) {
    throw new Error("A fonte contém um registro que não é do tipo habilidadeDa.");
  }
  if (items.some((item) => !/^[A-Za-z0-9]{16}$/.test(item._id ?? "") || !item.name)) {
    throw new Error("Todo Item precisa de _id Foundry de 16 caracteres alfanuméricos e name.");
  }
  if (JSON.stringify(items.map(({ name }) => name)) !== JSON.stringify(expectedNames)) {
    throw new Error("A ordem ou os nomes dos Items não correspondem ao compêndio esperado.");
  }
  for (const item of items) for (const effect of item.system?.effects ?? []) {
    const targets = effect.targets ?? {};
    const targetCount = Number(targets.count ?? 0);
    const targetRange = Number(targets.range ?? 0);
    const areaRadius = Number(targets.areaRadius ?? 0);
    if (!targetRelations.has(targets.relation ?? "self")) throw new Error(`Relação de alvos inválida em ${item.name} — ${effect.name}.`);
    if (!Number.isInteger(targetCount) || targetCount < 0 || !Number.isInteger(targetRange) || targetRange < 0) throw new Error(`Quantidade ou alcance de alvos inválido em ${item.name} — ${effect.name}.`);
    if (typeof (targets.actorTypes ?? "") !== "string" || typeof (targets.excludeSelf ?? false) !== "boolean" || typeof (targets.requiresSelection ?? false) !== "boolean") throw new Error(`Filtros de alvos inválidos em ${item.name} — ${effect.name}.`);
    if (!Number.isInteger(areaRadius) || areaRadius < 0 || !targetAreaOrigins.has(targets.areaOrigin ?? "user")) throw new Error(`Área de alvos inválida em ${item.name} — ${effect.name}.`);
    if (areaRadius > 0 && (targets.areaOrigin ?? "user") === "eventTarget" && effect.trigger?.event === "manual") throw new Error(`Origem de área por evento sem gatilho em ${item.name} — ${effect.name}.`);
    const rollIds = new Set();
    for (const roll of effect.rolls ?? []) {
      if (!roll.id || rollIds.has(roll.id) || !Number.isInteger(Number(roll.sequence ?? 1)) || Number(roll.sequence ?? 1) < 1) throw new Error(`Etapa de teste inválida em ${item.name} — ${effect.name}.`);
      if (roll.conditionRollId && !rollIds.has(roll.conditionRollId)) throw new Error(`Condição deve referenciar rolagem anterior em ${item.name} — ${effect.name}.`);
      rollIds.add(roll.id);
      if (roll.type === "attribute") {
        if (!['fisico', 'combate', 'magia', 'mental', 'social'].includes(roll.attributeKey)) throw new Error(`Atributo inválido em ${item.name} — ${effect.name}.`);
      } else if (["skill", "resistance"].includes(roll.type) && !roll.skillKey) throw new Error(`Perícia ausente em ${item.name} — ${effect.name}.`);
    }
  }
  return items;
}

export async function generateHabilidadesDaPack() {
  const items = readSourceItems();
  try {
    await stat(outputPath);
    if (!replaceExisting) {
      throw new Error(`O diretório ${outputPath} já existe. Faça backup e execute novamente com --replace.`);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await rm(stagingPath, { recursive: true, force: true });
  await mkdir(dirname(stagingPath), { recursive: true });

  const db = new Level(stagingPath, { keyEncoding: "utf8", valueEncoding: "utf8" });
  try {
    for (const item of items) {
      const normalized = { ...item, folder: null };
      await db.put(`!items!${item._id}`, JSON.stringify(normalized));
    }
  } finally {
    await db.close();
  }

  if (replaceExisting) await rm(outputPath, { recursive: true, force: true });
  await rename(stagingPath, outputPath);
  console.log(`Compêndio gerado: ${items.length} Items em ${outputPath}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generateHabilidadesDaPack().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
