import test from "node:test";
import assert from "node:assert/strict";
import { assignSpellArrayField, spellLegacyMigration } from "../module/services/spell-sheet-data.mjs";

test("edição de efeito aninhado substitui o array correto sem apagar irmãos", () => {
  const mechanics = {
    effects: [{ id: "a", name: "Primeiro", type: "manual" }, { id: "b", name: "Segundo", type: "damage", formula: "1d6" }],
    upgrades: [{ id: "u", name: "A", effects: [{ id: "e", name: "", type: "manual", formula: "" }] }]
  };
  assert.equal(assignSpellArrayField(mechanics, "system.mechanics.effects.1.formula", "2d6"), "effects");
  assert.equal(mechanics.effects[0].name, "Primeiro");
  assert.equal(mechanics.effects[1].formula, "2d6");
  assert.equal(assignSpellArrayField(mechanics, "system.mechanics.upgrades.0.effects.0.type", "damage"), "upgrades");
  assert.equal(mechanics.upgrades[0].effects[0].type, "damage");
  assert.equal(assignSpellArrayField(mechanics, "system.mechanics.effects.99.name", "inválido"), null);
});

test("conversão de textos antigos reconhecidos preserva dados mecânicos", () => {
  const update = spellLegacyMigration({
    target: "Vários alvos", range: "6", duration: "4 turnos", concentration: "Instantânea",
    mechanics: { targeting: {}, concentration: {} }
  });
  assert.equal(update["system.mechanics.targeting.type"], "multiple");
  assert.equal(update["system.mechanics.targeting.range"], 6);
  assert.equal(update["system.mechanics.durationTurns"], 4);
  assert.equal(update["system.mechanics.durationUnit"], "turns");
  assert.equal(update["system.mechanics.concentration.required"], false);
});

test("conversão não sobrescreve estrutura nova e não inventa significado para texto ambíguo", () => {
  const update = spellLegacyMigration({
    target: "criaturas próximas", range: "até a praia", duration: "uma cena",
    mechanics: { targeting: { type: "area", range: 12, rangeMode: "distance" }, durationUnit: "special" }
  });
  assert.deepEqual(update, {});
});

test("duração em turnos já estruturada ganha unidade sem perder valor", () => {
  assert.deepEqual(spellLegacyMigration({ mechanics: { durationTurns: 3 } }), {
    "system.mechanics.durationUnit": "turns",
    "system.mechanics.durationValue": 3
  });
});
