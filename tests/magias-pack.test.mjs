import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Level } from "level";
import {
  createSpellPackFolders,
  createSpellPackItems,
  generateSpellPack,
  readSpellSource,
  summarizeSpellCoverage,
  validatePack
} from "../scripts/generate-magias-pack.mjs";

const { source, manifest } = readSpellSource();
const items = createSpellPackItems(source);
const folders = createSpellPackFolders(source);

function byName(name) { return items.find((item) => item.name === name); }

test("a fonte mantém 155 magias únicas e contabiliza modelo vazio e blocos repetidos", () => {
  assert.equal(manifest.sourceHeaderBlocks, 160);
  assert.equal(manifest.completeSourceBlocks, 159);
  assert.equal(manifest.emptyTemplateBlocksExcluded, 1);
  assert.equal(manifest.duplicateBlocksExcluded.length, 4);
  assert.equal(source.length, 155);
  assert.equal(new Set(source.map(({ name }) => name)).size, 155);
  assert.equal(new Set(source.map(({ school }) => school)).size, 10);
  assert.equal(validatePack(source, items, folders), true);
});

test("a importação preserva textos, campos independentes e pertence à pasta escolar correta", () => {
  for (const record of source) {
    const item = byName(record.name);
    assert.equal(item.type, "magia");
    assert.equal(item.system.school, record.school);
    assert.equal(item.system.manaCost, record.manaCost);
    assert.equal(item.system.casting.details, record.castingText);
    assert.equal(item.system.casting.materialDescription, record.materialText || "");
    assert.equal(item.system.target, record.targetText || "");
    assert.equal(item.system.range, record.rangeText || "");
    assert.equal(item.system.concentration, record.concentrationText);
    assert.equal(item.system.duration, record.durationText);
    assert.equal(item.system.description, record.description);
    assert.equal(item.system.effect, record.effect);
    assert.equal(item.system.upgrade, record.upgrade);
    assert.ok(folders.some(({ _id, name }) => _id === item.folder && name === record.schoolText));
  }
  const threshold = byName("Limiar de Fogo e Gelo");
  assert.equal(threshold.system.target, "Raio de 4 espaços");
  assert.equal(threshold.system.range, "");
  assert.equal(byName("Escudo arcano").system.range, "Toque (Usuário)");
});

test("operações cobertas correspondem a serviços existentes e o restante tem motivo manual", () => {
  const counts = Object.fromEntries(["structured", "mixed", "manual"].map((key) => [key, items.filter((item) => item.flags["contos-de-mar-e-terra"].spellAutomationReview.status === key).length]));
  assert.deepEqual(counts, { structured: 11, mixed: 4, manual: 140 });
  assert.deepEqual(summarizeSpellCoverage(items), {
    structured: 11, mixed: 4, manual: 140,
    operations: { barrier: 4, evasion: 1, armorReduction: 2, guardian: 1, counterspell: 2, silentVeil: 1, damage: 8, modifier: 2, heal: 4, manual: 142 },
    tests: {
      spells: 58, effectTests: 58,
      timing: { movementAttempt: 3, onCast: 32, turnStart: 9, otherEvent: 10, attack: 3, observation: 1 },
      kinds: { skill: 55, fixedThreshold: 1, unmapped: 2 },
      immediateDefense: 32, scheduledTurnStart: 8
    },
    rolls: {
      configured: 144,
      execution: { manual: 71, automatic: 61, effect: 12 },
      timing: { attack: 14, movementAttempt: 7, onCast: 88, turnStart: 35 }
    }
  });
  for (const item of items) {
    const review = item.flags["contos-de-mar-e-terra"].spellAutomationReview;
    if (review.status !== "structured") assert.ok(review.reasons.length > 0 && review.reasons.every((reason) => reason.length >= 50));
    assert.ok(review.baseReasonClass);
    assert.ok(review.upgradeReasonClass);
    assert.ok(item.system.mechanics.effects.length > 0);
  }
  assert.equal(byName("Manto de dissipação").system.mechanics.effects[0].type, "evasion");
  assert.equal(byName("Contra-Feitiço").system.mechanics.effects[0].type, "counterspell");
  assert.equal(byName("Contra-Feitiço").system.mechanics.upgrades[0].effects[0].type, "counterspell");
  const lightning = byName("Descarga de Raios");
  assert.equal(lightning.system.mechanics.effects[0].type, "damage");
  assert.equal(lightning.system.mechanics.defense.type, "esquivar");
  assert.equal(lightning.system.mechanics.defense.successOutcome, "halfDamage");
  assert.equal(lightning.system.mechanics.upgrades[0].effects[0].formula, "1d6");
  assert.equal(byName("Eletrocutar").system.mechanics.effects[0].formula, "1d12");
  assert.equal(byName("Eletrocutar").system.mechanics.defense.type, "none");
  assert.equal(byName("Estilhaçamento Terrestre").system.mechanics.defense.successOutcome, "halfDamage");
  assert.equal(byName("Toque restaurador").system.mechanics.effects[0].type, "heal");
  assert.equal(byName("Onda de cura").system.mechanics.effects[0].periodic, true);
  assert.equal(byName("Onda de cura").system.mechanics.durationTurns, 3);
  assert.equal(byName("Incendiar").system.mechanics.effects[0].testSkillKey, "fortitude");
  assert.equal(byName("Incendiar").system.mechanics.upgrades.length, 1);
  assert.deepEqual(byName("Incendiar").system.mechanics.upgrades[0].effects, []);
  assert.equal(byName("Incendiar").system.mechanics.upgrades[0].durationTurnsIncrease, 1);
  assert.equal(byName("Fogo indomável").flags["contos-de-mar-e-terra"].spellAutomationReview.status, "mixed");
  assert.equal(byName("Bola de fogo").flags["contos-de-mar-e-terra"].spellAutomationReview.status, "manual");
  assert.match(byName("Bola de fogo").flags["contos-de-mar-e-terra"].spellAutomationReview.reasons[0], /percurso/);
  assert.equal(byName("Bolha ácida").system.mechanics.effects[0].type, "manual", "ácido não é convertido para outro tipo de dano");
  assert.equal(byName("Palavra reconfortante").system.mechanics.effects[0].type, "modifier");
  assert.equal(byName("Palavra reconfortante").system.mechanics.upgrades[0].effects[0].modifierValue, 1);
  assert.equal(byName("Escudo arcano").system.mechanics.upgrades[0].maxApplications, 0);
  assert.equal(byName("Globo de energia").system.mechanics.upgrades[0].maxApplications, 0);
  assert.equal(byName("Limiar de Fogo e Gelo").system.mechanics.effects[0].type, "manual");
});

test("testes e rolagens explícitos são transferidos para cada Item sem regex de execução", () => {
  for (const record of source) {
    const item = byName(record.name);
    assert.deepEqual(item.system.mechanics.rollTests, record.mechanicalMapping.rollTests, record.name);
    assert.deepEqual(item.system.mechanics.rolls, record.mechanicalMapping.rolls, record.name);
    assert.equal(record.mechanicalReview.rollsReviewed, true, record.name);
    for (const testConfig of item.system.mechanics.rollTests) {
      assert.ok(testConfig.id);
      assert.ok(testConfig.timing);
      if (testConfig.handledByDefense) assert.equal(item.system.mechanics.defense.testId, testConfig.id);
    }
  }
  assert.equal(byName("Incendiar").system.mechanics.rollTests.find(({ handledByPeriodicEffect }) => handledByPeriodicEffect).skillKey, "fortitude");
  assert.equal(byName("Duplicata imperfeita").system.mechanics.rollTests[0].threshold, 30);
  assert.ok(byName("Duplicata imperfeita").system.mechanics.rollTests[0].manualReason);
  for (const item of items) {
    for (const roll of item.system.mechanics.rolls) {
      if (roll.sourcePart === "upgrade" && !roll.upgradeId) assert.equal(roll.execution, "manual", `${item.name}: não rolar aprimoramento sem seleção vinculada`);
    }
  }
});

test("gerar novamente produz os mesmos documentos e pastas sem duplicação", async () => {
  const parent = await mkdtemp(join(tmpdir(), "cmet-spell-pack-"));
  const output = join(parent, "magias");
  try {
    await generateSpellPack({ output });
    const read = async () => {
      const db = new Level(output, { keyEncoding: "utf8", valueEncoding: "utf8" });
      const records = [];
      try { for await (const [key, value] of db.iterator()) records.push([key, JSON.parse(value)]); }
      finally { await db.close(); }
      return records;
    };
    const first = await read();
    await generateSpellPack({ output, replaceExisting: true });
    const second = await read();
    assert.equal(first.length, 165);
    assert.deepEqual(second, first);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
