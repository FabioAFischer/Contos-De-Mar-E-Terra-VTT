import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  time: { worldTime: 1000 },
  user: { id: "gm", isGM: true },
  users: [{ id: "gm", active: true, isGM: true }],
  i18n: { localize: (key) => key }
};
let modifierCounter = 0;
globalThis.foundry = { utils: { randomID: () => `modifier-${++modifierCounter}` } };

const { SpellModifierService } = await import("../module/services/spell-modifier-service.mjs");
const { resolveDamageGroup } = await import("../module/services/damage-reduction-service.mjs");

function actor() {
  return {
    id: "target", uuid: "Actor.target", flags: {}, effects: [],
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = value; },
    async createEmbeddedDocuments(_type, entries) { const effect = { id: "effect-1", ...entries[0] }; this.effects.push(effect); return [effect]; },
    async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter((effect) => !ids.includes(effect.id)); }
  };
}

test("modificador de Armadura Arcana vira redução real do tipo escolhido", async () => {
  const target = actor();
  const result = await SpellModifierService.createSpellModifier({
    targetActor: target,
    sourceActor: { uuid: "Actor.caster" },
    sourceItem: { uuid: "Item.armor", name: "Armadura Arcana" },
    spellInstanceId: "instance-armor",
    effect: { id: "protection", propertyKey: "damageReduction.encouracado", modifierValue: 6, modifierOperation: "add" },
    mechanics: { durationUnit: "rounds", durationValue: 5 }
  });
  const source = SpellModifierService.collectSpellReductionSources(target);
  const damage = resolveDamageGroup({ nature: "physical", type: "cortante", rawDamage: 12 }, source);
  assert.equal(result.created, true);
  assert.equal(damage.finalDamage, 6);
  assert.equal(source[0].amount, 6);
});

test("modificador expira sem remover proteção de outra origem", async () => {
  const target = actor();
  await SpellModifierService.createSpellModifier({ targetActor: target, sourceItem: { uuid: "Item.armor", name: "Armadura Arcana" }, spellInstanceId: "instance-armor", effect: { propertyKey: "damageReduction.encouracado", modifierValue: 6 }, mechanics: { durationUnit: "minutes", durationValue: 1 } });
  await target.setFlag(game.system.id, "spellModifiers", [...target.getFlag(game.system.id, "spellModifiers"), { id: "other", active: true, propertyKey: "damageReduction.absorcao", characteristic: "absorcao", operation: "add", value: 2, target: "impacto", duration: { unit: "instant" } }]);
  await SpellModifierService.expireSpellModifiers(target, { now: 1060 });
  const remaining = SpellModifierService.getActiveSpellModifiers(target);
  assert.deepEqual(remaining.map(({ id }) => id), ["other"]);
});

test("Armadura Arcana mantém as duas características e aplica somente a redução do canal atingido", async () => {
  const target = actor();
  await SpellModifierService.createSpellModifier({ targetActor: target, sourceItem: { uuid: "Item.armor", name: "Armadura Arcana" }, spellInstanceId: "instance-armor-dual", sourceEffectId: "armor:first", effect: { propertyKey: "damageReduction.encouracado", modifierValue: 6 }, mechanics: { durationUnit: "rounds", durationValue: 5 } });
  await SpellModifierService.createSpellModifier({ targetActor: target, sourceItem: { uuid: "Item.armor", name: "Armadura Arcana" }, spellInstanceId: "instance-armor-dual", sourceEffectId: "armor:second", effect: { propertyKey: "damageReduction.absorcao", modifierValue: 5 }, mechanics: { durationUnit: "rounds", durationValue: 5 } });
  const sources = SpellModifierService.collectSpellReductionSources(target);
  assert.deepEqual(sources.map(({ amount, target }) => ({ amount, target })), [{ amount: 6, target: "cortante" }, { amount: 5, target: "impacto" }]);
  assert.equal(resolveDamageGroup({ nature: "physical", type: "cortante", rawDamage: 10 }, sources).finalDamage, 4);
  assert.equal(resolveDamageGroup({ nature: "physical", type: "impacto", rawDamage: 10 }, sources).finalDamage, 5);
});

test("modificador temporário acumula por origem até o teto, deduplica eventos e expira só no próximo turno do dono", async () => {
  const target = actor();
  const sourceItem = { id: "shiseikan-copy", uuid: "Actor.target.Item.shiseikan-copy", name: "Shiseikan" };
  const grant = (eventId) => SpellModifierService.incrementTemporarySkillModifier({
    targetActor: target,
    sourceActor: target,
    sourceItem,
    modifierSourceId: "common-ability:shiseikan:yokei-esquivar",
    skillKey: "esquivar",
    increment: 3,
    cap: 9,
    eventId,
    expiryType: "ownerTurnStart",
    grantedTurnKey: "combat:1:2:target-combatant"
  });

  assert.equal((await grant("block-1")).modifier.value, 3);
  assert.equal((await grant("block-2")).modifier.value, 6);
  assert.equal((await grant("block-3")).modifier.value, 9);
  assert.equal((await grant("block-4")).incremented, 0);
  assert.equal((await grant("block-4")).duplicate, true);

  await SpellModifierService.createSpellModifier({
    targetActor: target,
    sourceItem: { uuid: "Item.other-spell", name: "Outra origem" },
    spellInstanceId: "other-origin",
    effect: { propertyKey: "skill.esquivar", modifierValue: 2, modifierOperation: "add" },
    mechanics: { durationUnit: "special", durationValue: 0 }
  });
  assert.deepEqual(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").map(({ amount }) => amount).sort((a, b) => a - b), [2, 9]);

  const otherActor = actor();
  otherActor.uuid = "Actor.other";
  await SpellModifierService.expireTemporaryModifiersAtOwnerTurnStart(otherActor, "combat:1:3:other-combatant");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").length, 2);
  await SpellModifierService.expireTemporaryModifiersAtOwnerTurnStart(target, "combat:1:3:target-combatant");
  assert.deepEqual(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").map(({ amount }) => amount), [2]);
});
