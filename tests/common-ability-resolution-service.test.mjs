import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

class FakeRoll {
  constructor(formula) {
    if (!/^\d+d\d+(?:[+-]\d+)?$/.test(String(formula))) throw new Error("invalid formula");
    this.formula = String(formula);
    this.total = this.formula === "1d8" ? 5 : this.formula === "1d6" ? 3 : 7;
  }

  async evaluate() { return this; }
  toJSON() { return { formula: this.formula, total: this.total }; }
}

globalThis.Roll = FakeRoll;
globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "gm", isGM: true, targets: new Set() },
  users: [{ id: "gm", active: true, isGM: true }],
  i18n: {
    localize: (key) => key,
    format: (key, data = {}) => key === "CMET.Ability.Resolutions.DurationSummary"
      ? `${data.turns} turno(s)`
      : String(key).replace(/\{\{(\w+)\}\}/g, (_match, name) => data[name] ?? "")
  },
  combat: null
};
globalThis.CONFIG = { statusEffects: { core: { id: "core", name: "Core", img: "icons/svg/star.svg" } } };
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
let modifierCounter = 0;
globalThis.foundry = {
  utils: {
    escapeHTML: (value) => String(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    randomID: () => `generated-id-${++modifierCounter}`,
    deepClone: (value) => structuredClone(value)
  },
  applications: {
    api: {
      DialogV2: {
        confirm: async () => true,
        wait: async () => true
      }
    },
    handlebars: { renderTemplate: async (_path, context) => JSON.stringify(context) }
  }
};
globalThis.ui = { notifications: { warn() {} } };

const { executeCommonAbilityOperation, removeCommonAbilityReductionSources, resolveCommonAbilityTargets, syncCommonAbilityPassiveReductions, validateCommonAbilityFormula } = await import("../module/services/common-ability-resolution-service.mjs");
const { SpellModifierService } = await import("../module/services/spell-modifier-service.mjs");
const { collectReductionSources, resolveDamageGroup } = await import("../module/services/damage-reduction-service.mjs");
const habilidadeData = fs.readFileSync(new URL("../module/data-models/item/habilidade-data.mjs", import.meta.url), "utf8");

function actor(initialHealth = 10) {
  const flags = {};
  const effects = [];
  const document = {
    id: "actor-1",
    uuid: "Actor.actor-1",
    name: "Alvo",
    isOwner: true,
    system: {
      attributes: { fisico: { value: 0 }, mental: { value: 0 }, magia: { value: 0 }, social: { value: 0 }, combate: { value: 0 } },
      resources: { vida: { value: initialHealth }, mana: { value: 4 }, sanidade: { value: 6 } }
    },
    effects,
    testUserPermission: () => true,
    getFlag(_scope, key) { return flags[key] ?? null; },
    async setFlag(_scope, key, value) { flags[key] = structuredClone(value); },
    async unsetFlag(_scope, path) { const [root, key] = path.split("."); if (key) delete flags[root]?.[key]; else delete flags[root]; },
    async update(updates) {
      for (const [path, value] of Object.entries(updates)) {
        const [, group, key] = path.split(".");
        if (group === "resources") this.system.resources[key].value = value;
      }
      return this;
    },
    async createEmbeddedDocuments(_type, entries) {
      const effect = { id: `effect-${effects.length + 1}`, ...entries[0] };
      effects.push(effect);
      return [effect];
    },
    async deleteEmbeddedDocuments(_type, ids) {
      for (let index = effects.length - 1; index >= 0; index--) if (ids.includes(effects[index].id)) effects.splice(index, 1);
    }
  };
  return document;
}

function ability(parent, resolutions) {
  return { id: "ability-1", uuid: "Item.ability-1", name: "Investida", type: "habilidade", parent, system: { manualResolutions: resolutions } };
}

test("o modelo comum adiciona resoluções sem alterar o custo legado", () => {
  assert.match(habilidadeData, /manualResolutions: new ArrayField/);
  assert.match(habilidadeData, /cost: new NumberField/);
  assert.match(habilidadeData, /type: new StringField\(\{ initial: "manual"/);
  assert.match(habilidadeData, /reductionCharacteristic: new StringField/);
  assert.match(habilidadeData, /reductionValue: new NumberField/);
  assert.match(habilidadeData, /reductionTarget: new StringField/);
});

test("valida fórmula e exige exatamente um alvo selecionado", () => {
  assert.equal(validateCommonAbilityFormula("1d8", { RollClass: FakeRoll }), true);
  assert.equal(validateCommonAbilityFormula("1d", { RollClass: FakeRoll }), false);
  const source = actor();
  game.user.targets = new Set();
  assert.equal(resolveCommonAbilityTargets(source, { targetMode: "selected" }).reason, "missing");
  game.user.targets = new Set([{ actor: actor() }, { actor: actor() }]);
  assert.equal(resolveCommonAbilityTargets(source, { targetMode: "selected" }).reason, "multiple");
  game.user.targets = new Set();
});

test("rolagem de efeito publica fórmula e resultado associados à habilidade", async () => {
  const source = actor();
  const item = ability(source, []);
  let message;
  globalThis.ChatMessage = {
    getSpeaker: () => ({ actor: source.id }),
    create: async (data) => { message = data; return data; }
  };
  const result = await executeCommonAbilityOperation({ actor: source, item, operation: { id: "roll", type: "effectRoll", name: "Dado do efeito", formula: "1d8", targetMode: "self" } });
  assert.equal(result.total, 5);
  assert.match(message.content, /Dado do efeito/);
  assert.match(message.content, /5/);
});

test("dano reutiliza rolagem, redução e aplicação, preservando bruto e final", async () => {
  const target = actor(10);
  const source = actor();
  const item = ability(source, []);
  let messageCount = 0;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => { messageCount++; return {}; } };
  const result = await executeCommonAbilityOperation({ actor: source, item, operation: { id: "damage", type: "damage", name: "Golpe", formula: "1d8", nature: "physical", damageType: "impacto", targetMode: "self" } });
  assert.equal(result.resolved.totalRawDamage, 5);
  assert.equal(result.resolved.totalFinalDamage, 5);
  assert.equal(result.application.damageFinal, 5);
  assert.equal(source.system.resources.vida.value, 5);
  assert.ok(messageCount >= 1);
});

test("cura e gasto de recurso respeitam direção, limite e confirmação", async () => {
  const target = actor(5);
  const item = ability(target, []);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: target.id }), create: async () => ({}) };
  await executeCommonAbilityOperation({ actor: target, item, operation: { id: "heal", type: "resource", name: "Cura", resourceKey: "vida", direction: "recover", amount: 3, targetMode: "self" } });
  assert.equal(target.system.resources.vida.value, 8);
  await executeCommonAbilityOperation({ actor: target, item, operation: { id: "spend", type: "resource", name: "Gasto", resourceKey: "vida", direction: "spend", formula: "1d6", targetMode: "self" } });
  assert.equal(target.system.resources.vida.value, 5);
});

test("condição usa o serviço compartilhado e conserva a origem da operação", async () => {
  const target = actor();
  const item = ability(target, []);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: target.id }), create: async () => ({}) };
  const operation = { id: "condition", type: "conditionAdd", name: "Queimar", conditionKey: "queimado", targetMode: "self" };
  const applied = await executeCommonAbilityOperation({ actor: target, item, operation });
  assert.equal(applied.result, true);
  assert.equal(target.getFlag(game.system.id, "conditions").queimado.sources[0].id, "common-ability:Item.ability-1:condition");
  const removed = await executeCommonAbilityOperation({ actor: target, item, operation: { ...operation, type: "conditionRemove" } });
  assert.equal(removed.result, true);
});

test("redução ativa persiste, entra no cálculo e expira por turno", async () => {
  const target = actor();
  target.items = { contents: [{ id: "armor-1", type: "armadura", name: "Traje", system: { equipped: true, characteristics: { encouracado: { enabled: true, reduction: 2 } } } }] };
  const item = { ...ability(target, []), name: "Postura Defensiva" };
  let message;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: target.id }), create: async (data) => { message = data; return data; } };
  const operation = { id: "reduction", type: "damageReduction", name: "Couraça", reductionCharacteristic: "encouracado", reductionValue: 4, durationTurns: 2, targetMode: "self" };
  const result = await executeCommonAbilityOperation({ actor: target, item, operation });
  assert.equal(result.created, true);
  assert.equal(result.modifier.sourceKind, "commonAbility");
  assert.equal(SpellModifierService.collectSpellReductionSources(target)[0].amount, 4);
  const sources = collectReductionSources(target);
  assert.equal(sources.length, 2);
  assert.equal(resolveDamageGroup({ nature: "physical", type: "cortante", rawDamage: 10 }, sources).finalDamage, 4);
  assert.match(message.content, /Postura Defensiva/);
  assert.match(message.content, /Alvo/);
  assert.match(message.content, /CMET\.Armor\.Characteristics\.Encouracado/);
  assert.match(message.content, /4/);
  assert.match(message.content, /2 turno/);
  await SpellModifierService.advanceSpellModifierDurations(target, "turn-1");
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 1);
  await SpellModifierService.advanceSpellModifierDurations(target, "turn-2");
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 0);
  assert.equal(resolveDamageGroup({ nature: "physical", type: "cortante", rawDamage: 10 }, collectReductionSources(target)).finalDamage, 8);
});

test("passiva aplica uma fonte estável sem duplicar e remove apenas sua própria redução", async () => {
  const target = actor();
  const otherItem = { uuid: "Item.spell", id: "spell", name: "Proteção externa" };
  await SpellModifierService.createSpellModifier({
    targetActor: target,
    sourceItem: otherItem,
    spellInstanceId: "spell-instance",
    effect: { propertyKey: "damageReduction.absorcao", modifierValue: 2 },
    mechanics: { durationUnit: "special" }
  });
  const item = {
    ...ability(target, [
      { id: "passive-reduction", type: "damageReduction", reductionCharacteristic: "encouracado", reductionValue: 5, durationTurns: 0 },
      { id: "passive-resource", type: "resource", resourceKey: "vida", direction: "recover", amount: 2 }
    ]),
    uuid: "Actor.actor-1.Item.passive",
    system: { activationType: "passiva", active: true, manualResolutions: [
      { id: "passive-reduction", type: "damageReduction", reductionCharacteristic: "encouracado", reductionValue: 5, durationTurns: 0 },
      { id: "passive-resource", type: "resource", resourceKey: "vida", direction: "recover", amount: 2 }
    ] }
  };
  await syncCommonAbilityPassiveReductions({ actor: target, item, active: true });
  const passiveModifierId = target.getFlag(game.system.id, "spellModifiers").find((entry) => entry.sourceKind === "commonAbility").id;
  assert.equal(target.system.resources.vida.value, 10);
  const repeated = await Promise.all([
    syncCommonAbilityPassiveReductions({ actor: target, item, active: true }),
    syncCommonAbilityPassiveReductions({ actor: target, item, active: true })
  ]);
  const stored = target.getFlag(game.system.id, "spellModifiers");
  assert.equal(stored.filter((entry) => entry.sourceKind === "commonAbility").length, 1);
  assert.equal(stored.find((entry) => entry.sourceKind === "commonAbility").id, passiveModifierId);
  assert.ok(repeated.every((result) => result.unchanged));
  assert.equal(target.effects.length, 2);
  assert.equal(SpellModifierService.collectSpellReductionSources(target).length, 2);
  const reloaded = actor();
  await reloaded.setFlag(game.system.id, "spellModifiers", stored);
  const afterReload = await syncCommonAbilityPassiveReductions({ actor: reloaded, item, active: true });
  assert.equal(afterReload.unchanged, true);
  assert.equal(SpellModifierService.collectSpellReductionSources(reloaded).length, 2);
  await syncCommonAbilityPassiveReductions({ actor: reloaded, item, active: false });
  assert.equal(reloaded.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility").length, 0);
  assert.equal(SpellModifierService.collectSpellReductionSources(reloaded).length, 1);
  await removeCommonAbilityReductionSources(reloaded, item);
  assert.equal(reloaded.getFlag(game.system.id, "spellModifiers").length, 1);
});

test("redução rejeita valor inválido e característica elemental sem alvo", async () => {
  const target = actor();
  const item = ability(target, []);
  const invalidValue = await executeCommonAbilityOperation({ actor: target, item, operation: { id: "invalid-value", type: "damageReduction", reductionCharacteristic: "encouracado", reductionValue: 0, durationTurns: 1, targetMode: "self" } });
  const invalidTarget = await executeCommonAbilityOperation({ actor: target, item, operation: { id: "invalid-target", type: "damageReduction", reductionCharacteristic: "revestimento", reductionValue: 2, reductionTarget: "", durationTurns: 1, targetMode: "self" } });
  const fractionalDuration = await executeCommonAbilityOperation({ actor: target, item, operation: { id: "fractional-duration", type: "damageReduction", reductionCharacteristic: "encouracado", reductionValue: 2, durationTurns: 1.5, targetMode: "self" } });
  assert.equal(invalidValue, null);
  assert.equal(invalidTarget, null);
  assert.equal(fractionalDuration, null);
});
