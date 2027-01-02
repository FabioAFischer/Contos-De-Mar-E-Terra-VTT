import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Level } from "level";
import { ARMOR_CHARACTERISTICS } from "../module/config/armor-config.mjs";
import { DAMAGE_TYPES, WEAPON_CHARACTERISTICS, WEAPON_COMBAT_SKILLS } from "../module/config/weapon-config.mjs";
import { createArmorPackItems, createWeaponPackItems, generateInitialItemPacks } from "../scripts/generate-initial-item-packs.mjs";

const weaponSource = JSON.parse(await readFile(new URL("../packs/armas-iniciais-source.json", import.meta.url), "utf8"));
const armorSource = JSON.parse(await readFile(new URL("../packs/armaduras-iniciais-source.json", import.meta.url), "utf8"));

async function readItems(path) {
  const db = new Level(path, { keyEncoding: "utf8", valueEncoding: "utf8" });
  const items = [];
  for await (const [key, value] of db.iterator()) {
    if (key.startsWith("!items!")) items.push(JSON.parse(value));
  }
  await db.close();
  return items;
}

test("as 27 armas usam schema existente, qualidade inicial, ficam desequipadas e mantêm IDs determinísticos", () => {
  const first = createWeaponPackItems(weaponSource);
  const second = createWeaponPackItems(weaponSource);
  const skillKeys = new Set(WEAPON_COMBAT_SKILLS.map(({ key }) => key));
  const damageKeys = new Set(DAMAGE_TYPES.map(({ key }) => key));
  assert.equal(first.items.length, 27);
  assert.deepEqual(first.items.map(({ name }) => name), [
    "Espada Bastarda", "Claymore", "Cimitarra", "Katana", "Florete", "Lança", "Alabarda", "Naginata", "Tridente", "Bastão", "Martelo de guerra", "Picareta", "Maça", "Nunchaku", "Machado de guerra", "Machadinha", "Adaga", "Punhal", "Katar", "Foice", "Açoite", "Kusarigama", "Kusarifundo", "Arco curto", "Arco longo", "Besta de mão", "Besta pesada"
  ]);
  assert.deepEqual(first.items.map(({ _id }) => _id), second.items.map(({ _id }) => _id));
  assert.equal(new Set(first.items.map(({ _id }) => _id)).size, 27);
  for (const item of first.items) {
    assert.equal(item.type, "arma");
    assert.equal(item.system.quality, "inicial");
    assert.equal(item.system.equipped, false);
    assert.equal(item.system.damage.length, 1);
    assert.ok(damageKeys.has(item.system.damage[0].type));
    assert.ok(!item.system.combatSkill || skillKeys.has(item.system.combatSkill));
    assert.deepEqual(Object.keys(item.system.characteristics).sort(), WEAPON_CHARACTERISTICS.map(({ key }) => key).sort());
  }
  const bow = first.items.find(({ name }) => name === "Arco curto");
  assert.equal(bow.system.combatSkill, "");
  assert.deepEqual(bow.system.damage[0].availableTypes, []);
  const bastarda = first.items.find(({ name }) => name === "Espada Bastarda");
  assert.deepEqual(bastarda.system.damage[0].availableTypes, ["cortante", "perfurante"]);
  assert.equal(bastarda.system.characteristics.versatil.enabled, true);
  const whip = first.items.find(({ name }) => name === "Açoite");
  assert.equal(whip.system.characteristics.alcance.spaces, 2);
  assert.match(whip.system.description, /Prender/);
  assert.equal(whip.flags["contos-de-mar-e-terra"].initialEquipment.manualCharacteristics.includes("Prender"), true);
  const longBow = first.items.find(({ name }) => name === "Arco longo");
  assert.match(longBow.system.description, /Pancada/);
  assert.equal(longBow.system.characteristics.alcance.spaces, 10);
  assert.equal(first.items.find(({ name }) => name === "Lança").system.characteristics.armaDeHaste.spaces, 0);
});

test("as sete linhas de armaduras da tabela usam características existentes e mantêm nome e valores", () => {
  const { items } = createArmorPackItems(armorSource);
  assert.equal(items.length, 7);
  assert.equal(new Set(items.map(({ _id }) => _id)).size, 7);
  assert.deepEqual(items.map(({ name }) => name), ["Túnica", "Jaqueta de Couro", "Hobbie arcano", "Gibão", "Cota acolchoada", "Placas", "Lorinca de guerra"]);
  for (const item of items) {
    assert.equal(item.type, "armadura");
    assert.equal(item.system.quality, "inicial");
    assert.equal(item.system.equipped, false);
    assert.deepEqual(Object.keys(item.system.characteristics).sort(), ARMOR_CHARACTERISTICS.map(({ key }) => key).sort());
  }
  assert.equal(items[0].system.characteristics.discreto.bonus, 5);
  assert.equal(items[0].system.characteristics.revestimento.element, "");
  assert.equal(items[1].system.characteristics.carapaca.reduction, 5);
  assert.equal(items[2].system.characteristics.selo.reduction, 4);
  assert.equal(items[4].system.characteristics.absorcao.reduction, 2);
  assert.equal(items[4].system.characteristics.carapaca.reduction, 3);
  assert.equal(items[6].system.characteristics.encouracado.reduction, 2);
});

test("a geração em diretório temporário cria os dois LevelDB e manifestos sem tocar nos packs canônicos", async () => {
  const temp = await mkdtemp(join(tmpdir(), "cmet-initial-items-"));
  try {
    const weaponsOutput = join(temp, "armas-iniciais");
    const armorsOutput = join(temp, "armaduras-iniciais");
    const weaponsManifest = join(temp, "armas-iniciais-manifest.json");
    const armorsManifest = join(temp, "armaduras-iniciais-manifest.json");
    assert.deepEqual(await generateInitialItemPacks({ weaponsOutput, armorsOutput, weaponsManifest, armorsManifest }), { weapons: 27, armors: 7 });
    const weapons = await readItems(weaponsOutput);
    const armors = await readItems(armorsOutput);
    assert.equal(weapons.length, 27);
    assert.equal(armors.length, 7);
    const weaponManifest = JSON.parse(await readFile(weaponsManifest, "utf8"));
    const armorManifest = JSON.parse(await readFile(armorsManifest, "utf8"));
    assert.equal(weaponManifest.generatedItems.length, 27);
    assert.equal(weaponManifest.source.url, weaponSource.source.url);
    assert.ok(weaponManifest.reviewNotes.some((note) => note.includes("A distancia")));
    assert.equal(armorManifest.generatedItems.length, 7);
    assert.ok(armorManifest.reviewNotes.some((note) => note.includes("sete linhas")));
    assert.deepEqual((await readdir(temp)).filter((name) => name.endsWith(".generated")), []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("o gerador falha claramente em destino existente e não substitui o arquivo", async () => {
  const temp = await mkdtemp(join(tmpdir(), "cmet-initial-items-existing-"));
  try {
    const weaponsOutput = join(temp, "armas-iniciais");
    await mkdir(weaponsOutput);
    const marker = join(weaponsOutput, "runtime-marker.txt");
    await writeFile(marker, "preservar");
    await assert.rejects(
      generateInitialItemPacks({
        weaponsOutput,
        armorsOutput: join(temp, "armaduras-iniciais"),
        weaponsManifest: join(temp, "armas-manifest.json"),
        armorsManifest: join(temp, "armaduras-manifest.json")
      }),
      /já existe; nenhum pack será substituído/
    );
    assert.equal(await readFile(marker, "utf8"), "preservar");
    await assert.rejects(readFile(join(temp, "armaduras-iniciais-manifest.json")), { code: "ENOENT" });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("a configuração mantém focos existente uma vez, com seis modelos e sem pack duplicado", async () => {
  const system = JSON.parse(await readFile(new URL("../system.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../packs/focos-manifest.json", import.meta.url), "utf8"));
  const temp = await mkdtemp(join(tmpdir(), "cmet-focos-readonly-"));
  try {
    const focusPackCopy = join(temp, "focos");
    await cp(new URL("../packs/focos", import.meta.url), focusPackCopy, { recursive: true });
    const focusItems = await readItems(focusPackCopy);
    assert.equal(focusItems.length, 6);
    for (const model of manifest.models) {
      const item = focusItems.find(({ _id }) => _id === model.id);
      assert.ok(item, `ID de foco existente ausente: ${model.id}`);
      assert.equal(item.name, model.name);
      assert.equal(item.type, "focoConjuracao");
      assert.deepEqual(item.system.characteristics, model.characteristics);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  const packs = system.packs.filter(({ name }) => name === "focos");
  assert.equal(packs.length, 1);
  assert.equal(packs[0].path, "packs/focos");
  assert.equal(manifest.models.length, 6);
  assert.deepEqual(manifest.models.map(({ name }) => name), ["Cajado", "Orbe", "Varinha", "Anéis", "Amuletos", "Grimório"]);
  assert.equal(new Set(manifest.models.map(({ id }) => id)).size, 6);
  assert.equal(system.packs.filter(({ name }) => name === "armas-iniciais").length, 1);
  assert.equal(system.packs.filter(({ name }) => name === "armaduras-iniciais").length, 1);
});
