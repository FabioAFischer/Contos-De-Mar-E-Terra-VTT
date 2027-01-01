import { createHash } from "node:crypto";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import { createFocusCharacteristics, FOCUS_CHARACTERISTICS, FOCUS_CORES, FOCUS_MODELS } from "../module/config/focus-config.mjs";
import { SYSTEM_ID } from "../module/config/constants.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(root, "packs/focos");
const manifestPath = resolve(root, "packs/focos-manifest.json");
const folderId = createHash("sha256").update("focus-models:documented").digest("hex").slice(0, 16);

function idFor(name) {
  return createHash("sha256").update(`focus:${name}`).digest("hex").slice(0, 16);
}

export function createFocusPackFolders() {
  return [{ _id: folderId, name: "Modelos documentados", type: "Item", sorting: "a", sort: 0, color: null, flags: {} }];
}

export function createFocusPackItems(models = FOCUS_MODELS) {
  const validCores = new Set(FOCUS_CORES.map(({ key }) => key));
  const validCharacteristics = new Set(FOCUS_CHARACTERISTICS.map(({ key }) => key));
  if (!Array.isArray(models) || models.length !== 6) throw new Error("O compêndio de focos precisa conter os seis modelos documentados.");
  const names = models.map(({ name }) => name);
  if (new Set(names).size !== names.length) throw new Error("Há modelos de foco com nomes duplicados.");
  for (const model of models) {
    if (!validCores.has(model.core)) throw new Error(`${model.name}: núcleo inválido.`);
    const unknown = Object.keys(model.characteristics ?? {}).find((key) => !validCharacteristics.has(key));
    if (unknown) throw new Error(`${model.name}: característica inválida (${unknown}).`);
  }
  return models.map((model, sort) => ({
    _id: idFor(model.key),
    name: model.name,
    type: "focoConjuracao",
    img: "icons/svg/book.svg",
    folder: folderId,
    sort,
    system: {
      core: model.core,
      gemAffinity: "",
      equipped: false,
      characteristics: createFocusCharacteristics(model.characteristics)
    },
    ownership: { default: 0 },
    flags: { [SYSTEM_ID]: { focusModelKey: model.key } }
  }));
}

async function pathExists(path) {
  try { await stat(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

/** Create only a new pack. Existing pack directories and manifests are never replaced. */
export async function generateFocusPack({ output = outputPath, manifest = manifestPath } = {}) {
  if (await pathExists(output)) throw new Error(`O compêndio ${output} já existe; a geração não o substituirá.`);
  if (await pathExists(manifest)) throw new Error(`O manifesto ${manifest} já existe; a geração não o substituirá.`);
  const staging = resolve(dirname(output), `.${basename(output)}.generated`);
  if (await pathExists(staging)) throw new Error(`O diretório temporário ${staging} já existe; verifique a geração anterior antes de continuar.`);
  const folders = createFocusPackFolders();
  const items = createFocusPackItems();
  await mkdir(dirname(staging), { recursive: true });
  const db = new Level(staging, { keyEncoding: "utf8", valueEncoding: "utf8" });
  try {
    for (const folder of folders) await db.put(`!folders!${folder._id}`, JSON.stringify(folder));
    for (const item of items) await db.put(`!items!${item._id}`, JSON.stringify(item));
    await db.compactRange("", "\uffff");
  } catch (error) {
    await db.close();
    throw error;
  }
  await db.close();
  await rename(staging, output);
  const manifestData = {
    source: "Regras Universais — Livro V2",
    models: items.map(({ _id, name, system }) => ({ id: _id, name, core: system.core, characteristics: system.characteristics }))
  };
  await writeFile(manifest, `${JSON.stringify(manifestData, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return { count: items.length, folders: folders.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generateFocusPack()
    .then(({ count, folders }) => console.log(`Compêndio de focos criado: ${count} modelos em ${folders} pasta.`))
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
