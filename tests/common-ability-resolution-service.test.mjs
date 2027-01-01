import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

class FakeRoll {
  constructor(formula) {
    if (!/^\d+d\d+(?:[+-]\d+)?$/.test(String(formula))) throw new Error("invalid formula");
    this.formula = String(formula);
    this.total = this.formula === "1d8" ? 5 : this.formula === "1d6" ? 3 : this.formula === "1d100" ? 10 : 7;
    this.dice = this.formula === "1d100" ? [{ results: [{ result: this.total, active: true }] }] : [];
  }

  async evaluate() { return this; }
  toJSON() { return { formula: this.formula, total: this.total }; }
  async toMessage(data) { return { ...data, roll: this.toJSON() }; }
}

globalThis.Roll = FakeRoll;
globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "gm", isGM: true, targets: new Set() },
  users: [{ id: "gm", active: true, isGM: true }],
  i18n: {
    localize: (key) => key,
    format: (key, data = {}) => key === "CMET.Ability.Resolutions.DurationSummary"
      ? `${data.duration} ${data.unit}`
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

const { executeCommonAbilityGroup, executeCommonAbilityOperation, executeCommonAbilityTrigger, getCommonAbilityGroups, getCommonAbilityPassiveUnsupportedOperations, getCommonAbilityResolutions, removeCommonAbilityReductionSources, resolveCommonAbilityTargets, syncCommonAbilityPassiveEffects, syncCommonAbilityPassiveReductions, validateCommonAbilityFormula } = await import("../module/services/common-ability-resolution-service.mjs");
const { SpellModifierService } = await import("../module/services/spell-modifier-service.mjs");
const { rollSkill } = await import("../module/services/skill-roll-service.mjs");
const { isForcedPullMovement } = await import("../module/services/weapon-pull-service.mjs");
const { collectReductionSources, resolveDamageGroup } = await import("../module/services/damage-reduction-service.mjs");
const { getCommonAbilityExecutionResolutions } = await import("../module/services/common-ability-upgrade-service.mjs");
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

test("resoluções gated ficam visíveis na configuração e só entram na execução após aquisição", () => {
  const ability = {
    system: {
      upgradeDefinitions: [{ id: "u1", name: "Escolha" }],
      acquiredUpgradeIds: [],
      manualResolutions: [
        { id: "base", name: "Base", type: "manual", executionGroup: "same", description: "Base" },
        { id: "locked", name: "Aprimoramento", type: "manual", executionGroup: "same", requiresAcquiredUpgrade: true, upgradeId: "u1", description: "Escolha" }
      ]
    }
  };
  assert.equal(getCommonAbilityResolutions(ability).length, 2);
  assert.deepEqual(getCommonAbilityGroups(ability).map(({ operations }) => operations.length), [2]);
  assert.deepEqual(getCommonAbilityResolutions(ability, { availableOnly: true }).map(({ id }) => id), ["base"]);
  assert.deepEqual(getCommonAbilityGroups(ability, { availableOnly: true }).map(({ operations }) => operations.length), [1]);
  ability.system.acquiredUpgradeIds = ["u1"];
  assert.deepEqual(getCommonAbilityResolutions(ability, { availableOnly: true }).map(({ id }) => id), ["base", "locked"]);
});

test("gatilho executa o grupo uma vez, ignora repetição, passiva desligada e aprimoramento não adquirido", async () => {
  const source = actor(4);
  const base = ability(source, [
    { id: "base-a", name: "Recuperação A", type: "resource", resourceKey: "vida", direction: "recover", amount: 1, targetMode: "self", trigger: "attackHit", executionGroup: "combo" },
    { id: "base-b", name: "Recuperação B", type: "resource", resourceKey: "vida", direction: "recover", amount: 1, targetMode: "self", trigger: "attackHit", executionGroup: "combo" },
    { id: "upgrade", name: "Opção bloqueada", type: "resource", resourceKey: "vida", direction: "recover", amount: 5, targetMode: "self", trigger: "attackHit", executionGroup: "combo", requiresAcquiredUpgrade: true, upgradeId: "upgrade-1" }
  ]);
  base.system.acquiredUpgradeIds = [];
  const passive = ability(source, [
    { id: "passive", name: "Passiva desligada", type: "resource", resourceKey: "vida", direction: "recover", amount: 4, targetMode: "self", trigger: "attackHit" }
  ]);
  passive.system.activationType = "passiva";
  passive.system.active = false;
  source.items = [base, passive];
  globalThis.ChatMessage = { getSpeaker: () => ({}), create: async () => ({}) };

  const first = await executeCommonAbilityTrigger({ actor: source, trigger: "attackHit", eventId: "attack-unique", context: { eventId: "attack-unique", targetTokens: [] } });
  assert.equal(source.system.resources.vida.value, 6);
  assert.equal(first.length, 1);
  assert.equal(first[0].status, "completed");

  const repeated = await executeCommonAbilityTrigger({ actor: source, trigger: "attackHit", eventId: "attack-unique", context: { eventId: "attack-unique", targetTokens: [] } });
  assert.deepEqual(repeated, []);
  assert.equal(source.system.resources.vida.value, 6);
});

test("gatilho com alvos do evento preserva resultados separados para cada alvo", async () => {
  const source = actor(10);
  const firstTarget = actor(10);
  const secondTarget = actor(10);
  firstTarget.id = "target-actor-1";
  firstTarget.uuid = "Actor.target-actor-1";
  secondTarget.id = "target-actor-2";
  secondTarget.uuid = "Actor.target-actor-2";
  const firstToken = { id: "target-1", actor: firstTarget };
  const secondToken = { id: "target-2", actor: secondTarget };
  const item = ability(source, [{
    id: "condition-event", name: "Condição nos atingidos", type: "conditionAdd", conditionKey: "queimado",
    targetMode: "eventTargets", trigger: "attackHit", executionGroup: "impacto"
  }]);
  source.items = [item];
  globalThis.ChatMessage = { getSpeaker: () => ({}), create: async () => ({}) };
  const result = await executeCommonAbilityTrigger({ actor: source, trigger: "attackHit", eventId: "multi-target-1", context: { eventId: "multi-target-1", targetTokens: [firstToken, secondToken] } });
  assert.equal(result.length, 1);
  assert.equal(firstTarget.getFlag(game.system.id, "conditions").queimado.active, true);
  assert.equal(secondTarget.getFlag(game.system.id, "conditions").queimado.active, true);
});

test("recuo de passiva usa atacante do Bloqueio como referência e move o dono para longe", async () => {
  const source = actor(10);
  const attacker = actor(10);
  const sourceToken = movementToken("retreat-owner", source, 400, 100);
  const attackerToken = movementToken("retreat-attacker", attacker, 700, 100);
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, attackerToken] } };
  const item = ability(source, [{
    id: "retreat", name: "Recuo", type: "movement", targetMode: "self", trigger: "defenseBlockWon", executionGroup: "recuo",
    movementDirection: "away", movementKind: "voluntary", movementSpaces: 2
  }]);
  item.system.activationType = "passiva";
  item.system.active = true;
  source.items = [item];
  globalThis.ChatMessage = { getSpeaker: () => ({}), create: async () => ({}) };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const result = await executeCommonAbilityTrigger({ actor: source, trigger: "defenseBlockWon", eventId: "block-retreat-1", context: { eventId: "block-retreat-1", targetTokens: [attackerToken] } });
  assert.equal(result.length, 1);
  assert.equal(result[0].applied[0].result.result.moved, true);
  assert.equal(sourceToken.document.x, 200);
  assert.equal(attackerToken.document.x, 700);
});

function ability(parent, resolutions) {
  return { id: "ability-1", uuid: "Item.ability-1", name: "Investida", type: "habilidade", parent, system: { manualResolutions: resolutions } };
}

function movementToken(id, actorDocument, x, y, { collision = () => false } = {}) {
  const document = {
    id, x, y, width: 1, height: 1, parent: { id: "scene-movement" },
    getSnappedPosition: (position) => ({ x: Math.round(position.x / 100) * 100, y: Math.round(position.y / 100) * 100 }),
    measureMovementPath: ([origin, destination]) => ({ spaces: Math.max(Math.abs(destination.x - origin.x), Math.abs(destination.y - origin.y)) / 100 }),
    async move(waypoints) {
      const destination = waypoints.at(-1);
      this.x = destination.x;
      this.y = destination.y;
      return true;
    }
  };
  const token = { id, name: actorDocument.name, actor: actorDocument, document, checkCollision: (_point, options) => collision(options) };
  actorDocument.token = token;
  return token;
}

test("o modelo comum adiciona resoluções sem alterar o custo legado", () => {
  assert.match(habilidadeData, /manualResolutions: new ArrayField/);
  assert.match(habilidadeData, /cost: new NumberField/);
  assert.match(habilidadeData, /type: new StringField\(\{ initial: "manual"/);
  assert.match(habilidadeData, /reductionCharacteristic: new StringField/);
  assert.match(habilidadeData, /reductionValue: new NumberField/);
  assert.match(habilidadeData, /reductionTarget: new StringField/);
  assert.match(habilidadeData, /movementSpaces: new NumberField/);
  assert.match(habilidadeData, /movementDirection: new StringField/);
  assert.match(habilidadeData, /movementKind: new StringField/);
  assert.match(habilidadeData, /testType: new StringField/);
  assert.match(habilidadeData, /executionGroup: text\(\)/);
  assert.match(habilidadeData, /maxUses: new NumberField/);
  assert.match(habilidadeData, /modifierSkill: new StringField/);
  assert.match(habilidadeData, /attackItemId: text\(\)/);
  assert.match(habilidadeData, /replacesOperationId: text\(\)/);
  assert.match(habilidadeData, /confirmBeforeExecution: new BooleanField/);
});

test("grupos executam em ordem e param no primeiro erro sem continuar efeitos", async () => {
  const source = actor();
  const item = ability(source, [
    { id: "first", name: "Primeiro", type: "effectRoll", formula: "1d8", executionGroup: "combo" },
    { id: "broken", name: "Inválido", type: "effectRoll", formula: "1d", executionGroup: "combo" },
    { id: "last", name: "Último", type: "effectRoll", formula: "1d8", executionGroup: "combo" }
  ]);
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async (data) => { messages.push(data); return data; } };
  assert.deepEqual(getCommonAbilityGroups(item).map(({ name }) => name), ["combo"]);
  const result = await executeCommonAbilityGroup({ actor: source, item, groupName: "combo" });
  assert.equal(result.status, "failed");
  assert.equal(result.applied.length, 1);
  assert.deepEqual(result.pending.map(({ id }) => id), ["last"]);
  assert.equal(messages.length, 2);
  assert.match(messages.at(-1).content, /GroupStopped/);
});

test("uma confirmação manual pode cancelar ou liberar somente as operações seguintes do grupo", async () => {
  const source = actor(4);
  const item = ability(source, [
    { id: "precondition", name: "Confirmar pré-condições", type: "manual", executionGroup: "cura", confirmBeforeExecution: true, description: "Confirme que a ação foi paga e o material foi consumido." },
    { id: "heal", name: "Recuperar Vida", type: "resource", executionGroup: "cura", resourceKey: "vida", direction: "recover", amount: 3, targetMode: "self" }
  ]);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };
  let answer = false;
  let confirmationCount = 0;
  globalThis.foundry.applications.api.DialogV2.confirm = async (config) => {
    confirmationCount++;
    assert.match(config.content, /ação foi paga/);
    return answer;
  };

  const cancelled = await executeCommonAbilityGroup({ actor: source, item, groupName: "cura" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(source.system.resources.vida.value, 4);

  answer = true;
  const completed = await executeCommonAbilityGroup({ actor: source, item, groupName: "cura" });
  assert.equal(completed.status, "completed");
  assert.equal(source.system.resources.vida.value, 7);
  assert.equal(confirmationCount, 2);
});

test("cargas por operação são persistidas e a segunda execução é impedida", async () => {
  const source = actor();
  const item = ability(source, []);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };
  const operation = { id: "charge", type: "effectRoll", formula: "1d8", maxUses: 1 };
  assert.ok(await executeCommonAbilityOperation({ actor: source, item, operation }));
  assert.equal(source.getFlag(game.system.id, "commonAbilityUses")["common-ability:Item.ability-1:charge"].remaining, 0);
  assert.equal(await executeCommonAbilityOperation({ actor: source, item, operation }), null);
});

test("Golpe de Retaguarda entrega os dois alvos selecionados ao serviço de combate", async () => {
  const source = actor();
  const first = actor();
  const second = actor();
  first.id = "rear-first-actor";
  first.uuid = "Actor.rear-first-actor";
  second.id = "rear-second-actor";
  second.uuid = "Actor.rear-second-actor";
  const weapon = { id: "weapon-1", type: "arma", name: "Lança", system: {} };
  source.items = { contents: [weapon] };
  const item = ability(source, []);
  game.user.targets = new Set([
    movementToken("rear-front", first, 100, 0),
    movementToken("rear-back", second, -100, 0)
  ]);
  const notifications = [];
  globalThis.ui.notifications.warn = (message) => notifications.push(message);
  const result = await executeCommonAbilityOperation({
    actor: source,
    item,
    operation: { id: "rear", type: "attack", attackType: "weapon", attackItemId: weapon.id, attackMode: "golpeDeRetaguarda", targetMode: "selected" }
  });
  assert.equal(result, null);
  assert.ok(notifications.includes("CMET.CombatAttack.Notifications.CombatRequired"));
  game.user.targets = new Set();
});

test("operação aplicada a múltiplos alvos usa o alvo selecionado em cada atualização", async () => {
  const source = actor();
  const first = actor(2);
  const second = actor(3);
  first.id = "first-actor";
  first.uuid = "Actor.first-actor";
  second.id = "second-actor";
  second.uuid = "Actor.second-actor";
  const item = ability(source, []);
  game.user.targets = new Set([
    { id: "first-token", actor: first },
    { id: "second-token", actor: second }
  ]);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };
  const result = await executeCommonAbilityOperation({ actor: source, item, confirmOtherActors: false, operation: { id: "multi", type: "resource", resourceKey: "vida", direction: "recover", amount: 1, targetMode: "multiple" } });
  assert.equal(result.results.length, 2);
  assert.equal(first.system.resources.vida.value, 3);
  assert.equal(second.system.resources.vida.value, 4);
  game.user.targets = new Set();
});

test("Inspiração Compartilhada aplica Inspirado a até dois aliados depois da aquisição", async () => {
  const source = actor();
  source.id = "inspiration-source";
  source.uuid = "Actor.inspiration-source";
  const first = actor();
  first.id = "inspiration-first";
  first.uuid = "Actor.inspiration-first";
  const second = actor();
  second.id = "inspiration-second";
  second.uuid = "Actor.inspiration-second";
  const sourceToken = movementToken("inspiration-source-token", source, 0, 0);
  sourceToken.document.disposition = 1;
  const firstToken = movementToken("inspiration-first-token", first, 100, 0);
  firstToken.document.disposition = 1;
  const secondToken = movementToken("inspiration-second-token", second, 200, 0);
  secondToken.document.disposition = 1;
  const item = {
    id: "inspiration-ability",
    uuid: "Item.inspiration-ability",
    name: "Discurso Inspirador",
    type: "habilidade",
    parent: source,
    system: {
      upgradeDefinitions: [{ id: "shared", name: "Inspiração Compartilhada" }],
      acquiredUpgradeIds: ["shared"],
      upgradeChoices: [],
      manualResolutions: [
        { id: "inspired", type: "conditionAdd", executionGroup: "success", conditionKey: "inspirado", uses: 3, targetMode: "manual", targetRelation: "any" },
        { id: "shared", type: "conditionAdd", executionGroup: "success", conditionKey: "inspirado", uses: 3, targetMode: "multiple", targetRelation: "ally", targetCount: 2, requiresAcquiredUpgrade: true, upgradeId: "shared", replacesOperationId: "inspired" }
      ]
    }
  };
  const [operation] = getCommonAbilityExecutionResolutions(item).filter(({ id }) => id === "inspired");
  globalThis.canvas = { tokens: { placeables: [sourceToken, firstToken, secondToken] }, grid: { size: 100 } };
  globalThis.ChatMessage = { getSpeaker: () => ({}), create: async () => ({}) };
  game.user.targets = new Set([firstToken, secondToken]);
  const result = await executeCommonAbilityOperation({ actor: source, item, operation, confirmOtherActors: false });
  assert.equal(result.results.length, 2);
  assert.equal(first.getFlag(game.system.id, "conditions").inspirado.remainingUses, 3);
  assert.equal(second.getFlag(game.system.id, "conditions").inspirado.remainingUses, 3);
  game.user.targets = new Set();
  globalThis.canvas = null;
});

test("bônus persistente de habilidade modifica a próxima rolagem e respeita duração", async () => {
  const target = actor();
  target.system.attributes.fisico.skills = { fortitude: 40 };
  const item = ability(target, []);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: target.id }), create: async () => ({}) };
  const operation = { id: "bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 5, durationUnit: "turns", durationValue: 2, targetMode: "self" };
  const applied = await executeCommonAbilityOperation({ actor: target, item, operation });
  assert.equal(applied.created, true);
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "fortitude")[0].amount, 5);
  const roll = await rollSkill({ actor: target, skillKey: "fortitude" });
  assert.equal(roll.effectiveTarget, 45);
  await SpellModifierService.advanceSpellModifierDurations(target, "skill-turn-1");
  await SpellModifierService.advanceSpellModifierDurations(target, "skill-turn-2");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "fortitude").length, 0);
});

test("Shiseikan acumula somente Bloqueios vencidos, respeita passiva ativa e altera a rolagem posterior de Esquivar", async () => {
  const target = actor();
  target.system.attributes.combate.skills = { esquivar: 40 };
  target.items = { contents: [] };
  const item = ability(target, [{
    id: "shiseikan-yokei",
    name: "Yokei — bônus temporário de Esquivar",
    type: "modifier",
    executionGroup: "Yokei",
    trigger: "defenseBlockWon",
    targetMode: "self",
    modifierSkill: "esquivar",
    modifierMode: "add",
    modifierSourceId: "common-ability:shiseikan:yokei-esquivar",
    modifierIncrement: 3,
    modifierCap: 9,
    modifierExpiry: "ownerTurnStart"
  }]);
  item.system.activationType = "passiva";
  item.system.active = false;
  target.items.contents.push(item);
  game.user = { id: "shiseikan-gm", isGM: true };
  game.users = [{ id: game.user.id, active: true, isGM: true }];
  game.combat = {
    id: "shiseikan-combat", round: 1, turn: 2,
    combatants: { contents: [{ id: "target-combatant", actor: target }] }
  };

  const trigger = (eventId, defenseType = "block", winner = "defense") => executeCommonAbilityTrigger({
    actor: target,
    trigger: "defenseBlockWon",
    eventId,
    context: { eventId, defenseType, comparisonResult: { winner }, defenseRoll: { success: true } }
  });
  await trigger("inactive-block");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").length, 0);
  target.items.contents = [];
  await trigger("ability-not-acquired");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").length, 0);
  target.items.contents.push(item);
  item.system.active = true;

  await executeCommonAbilityTrigger({ actor: target, trigger: "defenseDodgeWon", eventId: "dodge", context: { defenseType: "dodge", comparisonResult: { winner: "defense" }, defenseRoll: { success: true } } });
  await trigger("lost-block", "block", "attacker");
  await trigger("wrong-defense", "dodge", "defense");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar").length, 0);

  await trigger("block-1");
  await trigger("block-1");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar")[0].amount, 3);
  await trigger("block-2");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar")[0].amount, 6);
  await trigger("block-3");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar")[0].amount, 9);
  await trigger("block-4");
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "esquivar")[0].amount, 9);

  const roll = await rollSkill({ actor: target, skillKey: "esquivar" });
  assert.equal(roll.effectiveTarget, 49);
  game.combat = null;
});

test("efeitos de passiva são sincronizados sem duplicar e removidos da origem correta", async () => {
  const target = actor();
  const item = { ...ability(target, [{ id: "passive-bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "advantage" }]), system: { activationType: "passiva", active: true, manualResolutions: [{ id: "passive-bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "advantage" }] } };
  await syncCommonAbilityPassiveReductions({ actor: target, item, active: true });
  await syncCommonAbilityPassiveReductions({ actor: target, item, active: true });
  const sources = SpellModifierService.collectSpellSkillModifiers(target, "fortitude");
  assert.equal(sources.length, 1);
  assert.equal(sources[0].operation, "advantage");
  await syncCommonAbilityPassiveReductions({ actor: target, item, active: false });
  assert.equal(SpellModifierService.collectSpellSkillModifiers(target, "fortitude").length, 0);
});

test("checkbox de passiva não aplica antes do tempo um modificador com gatilho de turno", async () => {
  const source = actor();
  const item = { ...ability(source, [{ id: "turn-bonus", type: "modifier", trigger: "turnStart", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 4 }]), system: { activationType: "passiva", active: true, manualResolutions: [{ id: "turn-bonus", type: "modifier", trigger: "turnStart", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 4 }] } };
  const result = await syncCommonAbilityPassiveReductions({ actor: source, item, active: true });
  assert.equal(result.applied.length, 0);
  assert.equal(SpellModifierService.getActiveSpellModifiers(source).length, 0);
  source.items = { contents: [item] };
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };
  item.system.manualResolutions[0].durationUnit = "turns";
  item.system.manualResolutions[0].durationValue = 2;
  const triggered = await executeCommonAbilityTrigger({ actor: source, trigger: "turnStart" });
  assert.equal(triggered.length, 1);
  assert.equal(SpellModifierService.getActiveSpellModifiers(source)[0].duration.unit, "turns");
});

test("gatilho de fim de turno executa somente operações com esse gatilho", async () => {
  const source = actor();
  const item = { ...ability(source, [
    { id: "end", type: "effectRoll", formula: "1d8", trigger: "turnEnd" },
    { id: "start", type: "effectRoll", formula: "1d8", trigger: "turnStart" }
  ]), system: { activationType: "reativa", manualResolutions: [
    { id: "end", type: "effectRoll", formula: "1d8", trigger: "turnEnd" },
    { id: "start", type: "effectRoll", formula: "1d8", trigger: "turnStart" }
  ] } };
  source.items = { contents: [item] };
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async (data) => { messages.push(data); return data; } };
  const results = await executeCommonAbilityTrigger({ actor: source, trigger: "turnEnd" });
  assert.equal(results.length, 1);
  assert.equal(results[0].operation.id, "end");
});

test("ataque bem-sucedido usa os alvos reais do evento e não repete o mesmo evento", async () => {
  const source = actor();
  const target = actor(10);
  target.id = "target-actor";
  target.uuid = "Actor.target-actor";
  const targetToken = { id: "target-token", actor: target, document: { id: "target-token", disposition: -1 } };
  const item = ability(source, [{
    id: "hit-resource",
    name: "Efeito após acerto",
    type: "modifier",
    trigger: "attackHit",
    targetMode: "eventTargets",
    targetRelation: "any",
    modifierSkill: "fortitude",
    modifierMode: "advantage",
    modifierValue: 0,
    durationUnit: "turns",
    durationValue: 1
  }, {
    id: "locked-hit-resource",
    name: "Aprimoramento não adquirido",
    type: "modifier",
    trigger: "attackHit",
    targetMode: "eventTargets",
    modifierSkill: "fortitude",
    modifierMode: "add",
    modifierValue: 5,
    durationUnit: "turns",
    durationValue: 1,
    requiresAcquiredUpgrade: true,
    upgradeId: "unbought"
  }]);
  item.system.activationType = "passiva";
  item.system.active = true;
  item.system.upgradeDefinitions = [{ id: "unbought", name: "Aprimoramento" }];
  item.system.acquiredUpgradeIds = [];
  source.items = { contents: [item] };
  globalThis.ChatMessage = { getSpeaker: ({ actor: document }) => ({ actor: document.id }), create: async (data) => data };

  const first = await executeCommonAbilityTrigger({
    actor: source,
    trigger: "attackHit",
    eventId: "attack-once",
    context: { effectiveHitTargets: [targetToken] }
  });
  const duplicate = await executeCommonAbilityTrigger({
    actor: source,
    trigger: "attackHit",
    eventId: "attack-once",
    context: { effectiveHitTargets: [targetToken] }
  });

  assert.equal(first.length, 1);
  assert.equal(first[0].target, target);
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 1);
  assert.deepEqual(duplicate, []);
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 1);
});

test("valida fórmula e exige exatamente um alvo selecionado", () => {
  assert.equal(validateCommonAbilityFormula("1d8", { RollClass: FakeRoll }), true);
  assert.equal(validateCommonAbilityFormula("1d", { RollClass: FakeRoll }), false);
  const source = actor();
  game.user.targets = new Set();
  assert.equal(resolveCommonAbilityTargets(source, { targetMode: "selected" }).reason, "missing");
  const first = actor();
  const second = actor();
  first.id = "first-target";
  first.uuid = "Actor.first-target";
  second.id = "second-target";
  second.uuid = "Actor.second-target";
  game.user.targets = new Set([{ id: "first-token", actor: first }, { id: "second-token", actor: second }]);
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
  assert.match(message.content, /2 CMET\.Spell\.DurationUnits\.Turns/);
  await SpellModifierService.advanceSpellModifierDurations(target, "turn-1");
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 1);
  await SpellModifierService.advanceSpellModifierDurations(target, "turn-2");
  assert.equal(SpellModifierService.getActiveSpellModifiers(target).length, 0);
  assert.equal(resolveDamageGroup({ nature: "physical", type: "cortante", rawDamage: 10 }, collectReductionSources(target)).finalDamage, 8);
});

test("redução em minutos persiste, valida e registra a unidade configurada", async () => {
  const target = actor();
  const item = { ...ability(target, []), name: "Defesa breve" };
  let message;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: target.id }), create: async (data) => { message = data; return data; } };
  const result = await executeCommonAbilityOperation({ actor: target, item, operation: {
    id: "reduction-minutes", type: "damageReduction", reductionCharacteristic: "encouracado",
    reductionValue: 3, durationUnit: "minutes", durationValue: 1, targetMode: "self"
  } });
  assert.equal(result.created, true);
  assert.equal(result.modifier.duration.unit, "minutes");
  assert.equal(result.modifier.duration.value, 1);
  assert.match(message.content, /1 CMET\.Spell\.DurationUnits\.Minutes/);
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

test("edição, desativação e exclusão reconciliam apenas as fontes persistentes da passiva", async () => {
  const target = actor();
  const item = {
    ...ability(target, []),
    uuid: "Actor.actor-1.Item.passive-edit",
    system: { activationType: "passiva", active: true, manualResolutions: [
      { id: "old-bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 3 },
      { id: "old-reduction", type: "damageReduction", reductionCharacteristic: "encouracado", reductionValue: 2 }
    ] }
  };
  await syncCommonAbilityPassiveEffects({ actor: target, item, active: true });
  assert.equal(target.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility").length, 2);

  item.system.manualResolutions = [{ id: "new-bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "disadvantage" }];
  await syncCommonAbilityPassiveEffects({ actor: target, item, active: true });
  const updated = target.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility");
  assert.equal(updated.length, 1);
  assert.equal(updated[0].sourceEffectId, "new-bonus");
  assert.equal(updated[0].operation, "disadvantage");

  item.system.activationType = "ativa";
  await syncCommonAbilityPassiveEffects({ actor: target, item, active: true });
  assert.equal(target.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility").length, 0);
  await removeCommonAbilityReductionSources(target, item);
  assert.equal(target.getFlag(game.system.id, "spellModifiers").length, 0);
});

test("passiva ignora resoluções que não são persistentes e avisa sem executá-las em atualizações", async () => {
  const target = actor(5);
  const item = {
    ...ability(target, []),
    uuid: "Actor.actor-1.Item.passive-unsupported",
    system: { activationType: "passiva", active: true, manualResolutions: [
      { id: "heal-once", type: "resource", resourceKey: "vida", direction: "recover", amount: 4 },
      { id: "manual-note", type: "manual", description: "Escolher a consequência depois." }
    ] }
  };
  const warnings = [];
  const originalWarn = ui.notifications.warn;
  ui.notifications.warn = (message) => warnings.push(message);
  const first = await syncCommonAbilityPassiveEffects({ actor: target, item, active: true });
  const second = await syncCommonAbilityPassiveEffects({ actor: target, item, active: true });
  ui.notifications.warn = originalWarn;
  assert.equal(first.applied.length, 0);
  assert.equal(first.unsupported.length, 2);
  assert.equal(second.unchanged, true);
  assert.equal(getCommonAbilityPassiveUnsupportedOperations(item).length, 2);
  assert.equal(target.system.resources.vida.value, 5);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /PassiveUnsupported/);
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

test("movimento usa distância fixa e executa deslocamento forçado confirmado pela cena", async () => {
  const source = actor();
  const target = actor();
  target.uuid = "Actor.target-1";
  const sourceToken = movementToken("source-token", source, 100, 100);
  const targetToken = movementToken("target-token", target, 400, 100);
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  game.user.targets = new Set([targetToken]);
  let forcedDuringMove = false;
  const move = targetToken.document.move;
  targetToken.document.move = async function (waypoints, options) {
    forcedDuringMove = isForcedPullMovement(targetToken, { method: options.method });
    return move.call(this, waypoints, options);
  };
  let message;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async (data) => { message = data; return data; } };
  let confirmation;
  globalThis.foundry.applications.api.DialogV2.confirm = async function (config) {
    assert.equal(this, globalThis.foundry.applications.api.DialogV2);
    confirmation = config;
    assert.equal(typeof config.yes, "object");
    assert.equal(typeof config.no, "object");
    assert.ok(config.yes.label);
    assert.ok(config.no.label);
    return true;
  };

  const result = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "push", type: "movement", name: "Empurrar", targetMode: "selected", movementDirection: "away", movementKind: "forced", movementSpaces: 3, formula: "1d6", description: "Confirmar manualmente qualquer efeito de colisão." }
  });

  assert.equal(result.result.moved, true);
  assert.equal(result.result.movedSpaces, 3);
  assert.equal(result.roll.formula, "1d6");
  assert.equal(targetToken.document.x, 700);
  assert.equal(forcedDuringMove, true);
  assert.ok(confirmation);
  assert.match(message.content, /Movement\.Completed/);
  assert.match(message.content, /Confirmar manualmente/);
});

test("Amplitude Sagrada só amplia o alcance do movimento executável depois da aquisição", async () => {
  const source = actor();
  const target = actor();
  target.uuid = "Actor.clamor-target";
  const sourceToken = movementToken("clamor-source", source, 100, 100);
  const targetToken = movementToken("clamor-target", target, 500, 100);
  globalThis.canvas = { scene: { id: "scene-clamor", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  game.user.targets = new Set([targetToken]);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };
  globalThis.foundry.applications.api.DialogV2.confirm = async () => true;
  const item = ability(source, [
    { id: "confirm-call", name: "Confirmar falha e percurso", type: "manual", executionGroup: "Convocação", trigger: "activation", confirmBeforeExecution: true, description: "Confirmar falha e espaço livre." },
    { id: "call", name: "Convocação", type: "movement", executionGroup: "Convocação", trigger: "activation", targetMode: "selected", targetRange: 2, movementDirection: "toward", movementKind: "forced", movementSpaces: 1 },
    { id: "area-call", name: "Amplitude Sagrada — Convocação", type: "movement", executionGroup: "Convocação", trigger: "activation", targetMode: "selected", targetRange: 3, movementDirection: "toward", movementKind: "forced", movementSpaces: 1, requiresAcquiredUpgrade: true, upgradeId: "clamor-area", replacesOperationId: "call" }
  ]);
  item.system.upgradeDefinitions = [{ id: "clamor-area", name: "Amplitude Sagrada" }];
  item.system.acquiredUpgradeIds = [];

  const baseResult = await executeCommonAbilityGroup({ actor: source, item, groupName: "Convocação", confirmOtherActors: false });
  assert.equal(baseResult.status, "failed");
  assert.equal(targetToken.document.x, 500);

  item.system.acquiredUpgradeIds = ["clamor-area"];
  const upgradedResult = await executeCommonAbilityGroup({ actor: source, item, groupName: "Convocação", confirmOtherActors: false });
  assert.equal(upgradedResult.status, "completed");
  assert.equal(upgradedResult.applied.length, 2);
  assert.equal(upgradedResult.applied[1].operation.id, "call");
  assert.equal(upgradedResult.applied[1].operation.targetRange, 3);
  assert.equal(targetToken.document.x, 400);
});

test("fórmula de movimento usa a rolagem suportada e movimento voluntário não é marcado como forçado", async () => {
  const source = actor();
  const target = actor();
  const sourceToken = movementToken("source-token", source, 100, 100);
  const targetToken = movementToken("target-token", target, 500, 100);
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  game.user.targets = new Set([targetToken]);
  let forcedDuringMove = null;
  const move = targetToken.document.move;
  targetToken.document.move = async function (waypoints, options) {
    forcedDuringMove = isForcedPullMovement(targetToken, { method: options.method });
    return move.call(this, waypoints, options);
  };
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => ({}) };

  const result = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "walk", type: "movement", name: "Mover", targetMode: "selected", movementDirection: "toward", movementKind: "voluntary", movementSpaces: 4, formula: "1d6" }
  });

  assert.equal(result.result.movedSpaces, 3);
  assert.equal(targetToken.document.x, 200);
  assert.equal(forcedDuringMove, false);
});

test("colisão interrompe o movimento e deixa dano e condição para resolução manual", async () => {
  const source = actor();
  const target = actor();
  const sourceToken = movementToken("source-token", source, 100, 100);
  let checks = 0;
  const targetToken = movementToken("target-token", target, 400, 100, { collision: () => ++checks > 1 });
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  game.user.targets = new Set([targetToken]);
  let message;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async (data) => { message = data; return data; } };

  const result = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "collision", type: "movement", name: "Investida", targetMode: "selected", movementDirection: "away", movementKind: "forced", movementSpaces: 3, description: "Teste de Fortitude e condição somente conforme a habilidade." }
  });

  assert.equal(result.result.blocked, true);
  assert.equal(result.result.movedSpaces, 1);
  assert.match(message.content, /Movement\.Completed/);
  assert.match(message.content, /Movement\.StoppedBy/);
  assert.match(message.content, /Teste de Fortitude/);
});

test("movimento sem token em cena não altera posição e teste manual cancelado não desloca", async () => {
  const source = actor();
  const item = ability(source, []);
  globalThis.canvas = { scene: { id: "scene-movement" }, grid: { size: 100 }, tokens: { placeables: [] } };
  const missing = await executeCommonAbilityOperation({ actor: source, item, operation: { id: "missing", type: "movement", targetMode: "self", movementDirection: "manual", movementSpaces: 1 } });
  assert.equal(missing, null);

  const token = movementToken("source-token", source, 100, 100);
  globalThis.canvas.tokens.placeables = [token];
  globalThis.foundry.applications.api.DialogV2.wait = async () => false;
  const cancelled = await executeCommonAbilityOperation({ actor: source, item, operation: { id: "check", type: "movement", targetMode: "self", movementDirection: "manual", movementKind: "voluntary", movementSpaces: 1, movementCheckRequired: true, movementCheckDescription: "Teste exigido pela habilidade." } });
  assert.equal(cancelled.manualCheck, true);
  assert.equal(token.document.x, 100);
  globalThis.foundry.applications.api.DialogV2.wait = async () => true;
});

test("alvo e direção manuais são escolhidos antes de mover; escolha própria requer direção manual", async () => {
  const source = actor();
  const target = actor();
  target.id = "manual-movement-target";
  target.uuid = "Actor.manual-movement-target";
  const sourceToken = movementToken("source-token", source, 100, 100);
  const targetToken = movementToken("target-token", target, 400, 100);
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  let message;
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async (data) => { message = data; return data; } };
  globalThis.foundry.applications.api.DialogV2.wait = async ({ buttons, content }) => {
    if (content?.includes("cmet-ability-target-selection")) {
      return buttons.find(({ action }) => action === "confirm").callback(null, { form: { querySelectorAll: () => [{ value: targetToken.document.id }] } });
    }
    return buttons.find(({ action }) => action === "e").callback();
  };

  const result = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "manual", type: "movement", targetMode: "manual", movementDirection: "manual", movementKind: "voluntary", movementSpaces: 1 }
  });
  assert.equal(result.target, target);
  assert.equal(targetToken.document.x, 500);

  const self = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "self-relative", type: "movement", targetMode: "self", movementDirection: "away", movementKind: "voluntary", movementSpaces: 1 }
  });
  assert.equal(self, null);
  assert.equal(sourceToken.document.x, 100);
  assert.ok(message);
});

test("falha ao publicar o cartão não mascara a confirmação nem a posição do movimento", async () => {
  const source = actor();
  const target = actor();
  const sourceToken = movementToken("source-token", source, 100, 100);
  const targetToken = movementToken("target-token", target, 400, 100);
  globalThis.canvas = { scene: { id: "scene-movement", dimensions: { rect: { left: 0, top: 0, right: 1000, bottom: 1000 } } }, grid: { size: 100 }, tokens: { placeables: [sourceToken, targetToken] } };
  game.user.targets = new Set([targetToken]);
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: source.id }), create: async () => { throw new Error("chat unavailable"); } };
  const warnings = [];
  globalThis.ui.notifications.warn = (message) => warnings.push(message);

  const result = await executeCommonAbilityOperation({
    actor: source,
    item: ability(source, []),
    operation: { id: "chat-failure", type: "movement", targetMode: "selected", movementDirection: "away", movementKind: "forced", movementSpaces: 1 }
  });
  assert.equal(result.result.moved, true);
  assert.equal(result.result.confirmed, true);
  assert.equal(targetToken.document.x, 500);
  assert.ok(warnings.some((message) => String(message).includes("MovementChatFailed")));
});
