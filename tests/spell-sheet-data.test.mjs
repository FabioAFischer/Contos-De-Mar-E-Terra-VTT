import test from "node:test";
import assert from "node:assert/strict";

globalThis.foundry ??= { utils: {} };
globalThis.foundry.utils.randomID ??= (() => {
  let sequence = 0;
  return () => `generated-${++sequence}`;
})();

const { assignSpellArrayField, ensureSpellEffectIds, spellLegacyMigration } = await import("../module/services/spell-sheet-data.mjs");

function mechanics() {
  return {
    effects: [
      { id: "first", type: "damage", formula: "1d6", amount: 0 },
      {
        id: "summon-effect",
        type: "summon",
        formula: "",
        summon: {
          modelUuid: "Actor.creature",
          modelName: "Criatura",
          placement: "casterAdjacent",
          mobility: "mobile",
          participateInCombat: true,
          endOnCombat: true,
          endOnDestroyed: true,
          dismissible: true,
          aura: { formula: "1d4" }
        }
      }
    ],
    upgrades: [{ id: "upgrade", effects: [{ id: "nested", type: "summon", summon: { participateInCombat: true, quantityIncrease: 0 } }] }]
  };
}

test("edição de efeito aninhado substitui o array correto sem apagar irmãos", () => {
  const data = {
    effects: [{ id: "a", name: "Primeiro", type: "manual" }, { id: "b", name: "Segundo", type: "damage", formula: "1d6" }],
    upgrades: [{ id: "u", name: "A", effects: [{ id: "e", name: "", type: "manual", formula: "" }] }]
  };
  assert.equal(assignSpellArrayField(data, "system.mechanics.effects.1.formula", "2d6"), "effects");
  assert.equal(data.effects[0].name, "Primeiro");
  assert.equal(data.effects[1].formula, "2d6");
  assert.equal(assignSpellArrayField(data, "system.mechanics.upgrades.0.effects.0.type", "damage"), "upgrades");
  assert.equal(data.upgrades[0].effects[0].type, "damage");
  assert.equal(assignSpellArrayField(data, "system.mechanics.effects.99.name", "inválido"), null);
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

test("atualiza o efeito pelo ID estável e preserva os demais efeitos", () => {
  const data = mechanics();
  const result = assignSpellArrayField(data, "system.mechanics.effects.0.formula", "2d8", { effectId: "summon-effect" });
  assert.equal(result, "effects");
  assert.equal(data.effects[0].formula, "1d6");
  assert.equal(data.effects[1].formula, "2d8");
  assert.equal(data.effects[0].id, "first");
  assert.equal(data.effects[1].id, "summon-effect");
});

test("atualiza campos aninhados de invocação sem descartar false, zero ou vazio", () => {
  const data = mechanics();
  assert.equal(assignSpellArrayField(data, "system.mechanics.effects.1.summon.participateInCombat", false, { effectId: "summon-effect" }), "effects");
  assert.equal(assignSpellArrayField(data, "system.mechanics.effects.1.summon.aura.formula", "", { effectId: "summon-effect" }), "effects");
  assert.equal(assignSpellArrayField(data, "system.mechanics.upgrades.0.effects.0.summon.quantityIncrease", 0, { upgradeId: "upgrade", effectId: "nested" }), "upgrades");
  assert.equal(data.effects[1].summon.participateInCombat, false);
  assert.equal(data.effects[1].summon.aura.formula, "");
  assert.equal(data.upgrades[0].effects[0].summon.quantityIncrease, 0);
});

test("gera IDs estáveis para efeitos antigos sem substituir IDs existentes", () => {
  const data = ensureSpellEffectIds({
    effects: [{ type: "manual" }, { id: "kept", type: "heal" }],
    upgrades: [{ effects: [{ type: "damage" }] }]
  });
  assert.ok(data.effects[0].id);
  assert.equal(data.effects[1].id, "kept");
  assert.ok(data.upgrades[0].id);
  assert.ok(data.upgrades[0].effects[0].id);
});
