import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";

test("o LevelDB do compêndio contém Hrodnar, Marco, Draumma e Noris", async () => {
  const sourcePath = fileURLToPath(new URL("../packs/habilidades-da", import.meta.url));
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cmet-habilidades-da-"));
  const temporaryPath = join(temporaryRoot, "habilidades-da");
  await cp(sourcePath, temporaryPath, { recursive: true });
  const database = new Level(temporaryPath, {
    keyEncoding: "utf8",
    valueEncoding: "utf8"
  });
  const items = [];
  const ids = [];

  try {
    await database.open();
    for await (const [key, value] of database.iterator({ gte: "!items!", lt: "!items!~" })) {
      const item = JSON.parse(value);
      if (item.type !== "habilidadeDa") continue;
      ids.push(key.slice("!items!".length));
      items.push(item);
    }
  } finally {
    await database.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }

  assert.equal(items.length, 20);
  assert.ok(ids.every((id) => /^[A-Za-z0-9]{16}$/.test(id)));
  assert.equal(new Set(ids).size, 20);
  assert.equal(items.filter((item) => item._id && item.system.associatedCharacter === "Hrodnar").length, 6);
  assert.equal(items.filter((item) => item._id && item.system.associatedCharacter === "Marco").length, 4);
  assert.equal(items.filter((item) => item._id && item.system.associatedCharacter === "Draumma").length, 4);
  assert.equal(items.filter((item) => item._id && item.system.associatedCharacter === "Noris").length, 6);
  assert.deepEqual(
    items.filter((item) => item._id && item.system.associatedCharacter === "Marco").map(({ name }) => name).sort(),
    ["Conversão Profana", "Filho de Hel", "Manifestação de Hel", "Última Centelha"].sort()
  );
  const sifao = items.find(({ name }) => name === "Sifão de Mana").system.effects[0];
  assert.deepEqual(sifao.rolls.map(({ type, attributeKey, skillKey, sequence, conditionRollId }) => ({ type, attributeKey, skillKey, sequence, conditionRollId })), [
    { type: "attribute", attributeKey: "magia", skillKey: undefined, sequence: 1, conditionRollId: undefined },
    { type: "resistance", attributeKey: undefined, skillKey: "fortitude", sequence: 2, conditionRollId: "draumma-sifao-magia" }
  ]);
});
