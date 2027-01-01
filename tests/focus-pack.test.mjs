import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFocusPackFolders, createFocusPackItems, generateFocusPack } from "../scripts/generate-focos-pack.mjs";

test("compêndio de focos contém os seis modelos documentados e seus parâmetros", () => {
  const items = createFocusPackItems();
  assert.deepEqual(items.map(({ name }) => name), ["Cajado", "Orbe", "Varinha", "Anéis", "Amuletos", "Grimório"]);
  assert.equal(new Set(items.map(({ _id }) => _id)).size, 6);
  assert.equal(items.every(({ type, system }) => type === "focoConjuracao" && system.core === "imaculado" && system.equipped === false), true);
  assert.equal(items[0].system.characteristics.eficiencia.manaReduction, 2);
  assert.equal(items[0].system.characteristics.trajetoria.damageFormula, "+1");
  assert.equal(items[1].system.characteristics.projecao.spaces, 3);
  assert.equal(items[1].system.characteristics.ancora.enabled, true);
  assert.equal(items[3].system.characteristics.persistencia.durationTurns, 1);
  assert.equal(items[5].system.characteristics.truque.spellId, "");
  assert.equal(createFocusPackFolders().length, 1);
  assert.ok(items.every(({ folder }) => folder === createFocusPackFolders()[0]._id));
});

test("gerador recusa destino existente e conserva os arquivos encontrados", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmet-focos-"));
  const output = join(directory, "focos");
  const manifest = join(directory, "focos-manifest.json");
  await mkdir(output);
  await writeFile(join(output, "preserve.txt"), "runtime data", "utf8");
  await assert.rejects(generateFocusPack({ output, manifest }), /não o substituirá/);
  assert.equal(await readFile(join(output, "preserve.txt"), "utf8"), "runtime data");
  await rm(directory, { recursive: true, force: true });
});
