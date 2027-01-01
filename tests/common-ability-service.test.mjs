import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "user-1", isGM: false },
  i18n: { localize: (key) => key }
};
globalThis.foundry = {
  utils: { escapeHTML: (value) => String(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;"), deepClone: (value) => structuredClone(value), randomID: () => "generated-choice" },
  applications: { api: { DialogV2: class { constructor(options) { this.options = options; } render() { return this; } } } }
};
globalThis.ui = { notifications: { warn() {} } };
const testHookListeners = new Map();
globalThis.Hooks = {
  on(event, callback) {
    const handlers = testHookListeners.get(event) ?? [];
    handlers.push(callback);
    testHookListeners.set(event, handlers);
  }
};
let nextDialogResult = "__auto__";
let nextUpgradeChoice = "1d8";
let lastDialogOptions = null;
let lastAbilityUser = null;
let lastTargetUser = null;
let lastDefenseEventDispatch = null;
globalThis.foundry.applications.api.DialogV2.wait = async (options) => {
  lastDialogOptions = options;
  if (nextDialogResult !== "__auto__") {
    const result = nextDialogResult;
    nextDialogResult = "__auto__";
    return result;
  }
  const elements = { abilityGroup: { value: "" }, abilityTarget: { value: "" }, upgradeChoice0: { value: nextUpgradeChoice } };
  const button = { form: { elements } };
  return options.buttons.find(({ action }) => action === "confirm").callback(null, button);
};

const {
  canUseCommonAbility,
  executeCommonAbility,
  executeCommonAbilityPassiveManual,
  handleCommonAbilityTriggerContext,
  executeCommonAbilityReaction,
  getCommonAbilityReactionAvailability,
  getCommonAbilityActivationType,
  getCommonAbilityRollContext,
  isCommonAbilityPassive,
  isCommonAbilityTestConfigured,
  reconcileCommonAbilityPassiveEffects,
  registerCommonAbilityHooks,
  handleCommonAbilityDefenseEvent,
  publishCommonAbilityResolution,
  toggleCommonAbility
} = await import("../module/services/common-ability-service.mjs");
const { rollItemSkill } = await import("../module/services/item-roll-service.mjs");
const { executeCommonAbilityOperation, getCommonAbilityOperationUseState } = await import("../module/services/common-ability-resolution-service.mjs");
const habilidadeData = fs.readFileSync(new URL("../module/data-models/item/habilidade-data.mjs", import.meta.url), "utf8");
const habilidadeSheet = fs.readFileSync(new URL("../module/sheets/item/habilidade-sheet.mjs", import.meta.url), "utf8");

function commonAbility(overrides = {}) {
  const updates = [];
  const actor = {
    id: "actor-1",
    uuid: "Actor.actor-1",
    name: "Aventureiro",
    isOwner: true,
    testUserPermission: () => true,
    flags: {},
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = structuredClone(value); }
  };
  const item = {
    id: "item-1",
    name: "Investida",
    type: "habilidade",
    parent: actor,
    system: {
      activationType: "ativa",
      active: false,
      rollSkill: "corpoACorpo",
      requirements: "Uma arma em mãos",
      description: "Avance contra o alvo.",
      effect: "Resolução manual.",
      upgrade: "Nenhum",
      ...overrides
    },
    async update(data) {
      updates.push(data);
      for (const [path, value] of Object.entries(data)) this.system[path.replace("system.", "")] = value;
      return this;
    }
  };
  return { actor, item, updates };
}

test("habilidades antigas usam ativa como tipo seguro e geram contexto da perícia", () => {
  const { actor, item } = commonAbility({ activationType: undefined });
  assert.equal(getCommonAbilityActivationType(item), "ativa");
  assert.equal(isCommonAbilityPassive(item), false);
  assert.deepEqual(getCommonAbilityRollContext(actor, item), {
    type: "ability",
    actorName: "Aventureiro",
    itemName: "Investida",
    activationType: "ativa",
    activationLabel: "CMET.Ability.Activation.Active",
    effect: "Resolução manual."
  });
});

test("tipo ausente explícito permanece não definido e não pode ser executado", async () => {
  const { actor, item } = commonAbility({ activationType: "" });
  assert.equal(getCommonAbilityActivationType(item), "");
  assert.equal(isCommonAbilityPassive(item), false);
  assert.equal(await executeCommonAbility({ actor, item }), null);
});

test("o modelo comum persiste tipo de ativação e estado sem transformar custo de aquisição em custo de uso", () => {
  assert.match(habilidadeData, /activationType: new StringField\(\{ initial: "ativa"/);
  assert.match(habilidadeData, /active: new BooleanField\(\{ initial: false \}\)/);
  assert.doesNotMatch(habilidadeData, /activationCost|resourceCost/);
  assert.match(habilidadeData, /testActionCost: new NumberField/);
  assert.match(habilidadeData, /upgradeDefinitions: new ArrayField/);
  assert.match(habilidadeData, /acquiredUpgradeIds: new ArrayField/);
  assert.match(habilidadeData, /upgradeChoices: new ArrayField/);
  assert.match(habilidadeSheet, /system\.testActionCost/);
  assert.match(habilidadeSheet, /system\.activationType/);
  assert.match(habilidadeSheet, /system\.upgradeDefinitions/);
  assert.match(habilidadeSheet, /system\.upgradeChoices/);
  assert.equal((fs.readFileSync(new URL("../templates/item/habilidade-sheet.hbs", import.meta.url), "utf8").match(/name="system\.rollSkill"/g) ?? []).length, 1);
  assert.match(habilidadeData, /testResolutionMode: new StringField/);
});

test("teste configurado exige e consome o custo explícito de ações atuais", async () => {
  globalThis.Roll = class ActionCostRoll {
    constructor(formula) { this.formula = formula; this.total = 10; this.dice = [{ results: [{ result: 10, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    testType: "skill", rollSkill: "fortitude", testActionCost: 1, testActionCostMode: "current"
  });
  actor.system = { actions: { max: 2 }, attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  let actions = { current: 2, reserved: 0, turnKey: null };
  const combatant = {
    id: "combatant-1", actor,
    getFlag: () => actions,
    async setFlag(_scope, _key, value) { actions = structuredClone(value); }
  };
  game.combat = { combatants: { contents: [combatant] } };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.configured, true);
  assert.equal(actions.current, 1);
  assert.equal(actions.reserved, 0);
  delete game.combat;
});

test("habilidade adquirida pergunta uma escolha ausente uma vez, salva na cópia e usa o valor na operação", async () => {
  const messages = [];
  globalThis.Roll = class UpgradeChoiceRoll {
    constructor(formula) { this.formula = formula; this.total = 5; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor.id }), create: async (message) => { messages.push(message); return message; } };
  globalThis.foundry.applications.handlebars = { renderTemplate: async (_path, context) => JSON.stringify(context) };
  nextUpgradeChoice = "1d8";
  nextDialogResult = { groupName: "operation:upgrade-roll", targetId: "" };
  const { actor, item } = commonAbility({
    upgradeDefinitions: [{ id: "upgrade-1", name: "Efeito escolhido", description: "", costText: "", requirements: "" }],
    acquiredUpgradeIds: ["upgrade-1"],
    upgradeChoices: [],
    manualResolutions: [{ id: "upgrade-roll", name: "Rolar efeito escolhido", type: "effectRoll", formula: "1d6", executionGroup: "", requiresAcquiredUpgrade: true, upgradeId: "upgrade-1", choiceKey: "formula", choiceField: "formula" }]
  });
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.operation.formula, "1d8");
  assert.equal(item.system.upgradeChoices[0].value, "1d8");
  assert.match(messages[0].content, /1d8/);
});

test("teste reativo consome ações reservadas, não ações atuais", async () => {
  globalThis.Roll = class ReservedActionRoll {
    constructor(formula) { this.formula = formula; this.total = 10; this.dice = [{ results: [{ result: 10, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    activationType: "reativa", testType: "skill", rollSkill: "fortitude", testActionCost: 1, testActionCostMode: "reserved",
    testSuccessGroup: "reação",
    manualResolutions: [{ id: "reaction", type: "manual", trigger: "reaction", description: "Reagir." }]
  });
  item.system.manualResolutions[0].executionGroup = "reação";
  actor.system = { actions: { max: 2 }, attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  let actions = { current: 1, reserved: 1, turnKey: null };
  const combatant = { id: "combatant-1", actor, getFlag: () => actions, async setFlag(_scope, _key, value) { actions = structuredClone(value); } };
  game.combat = { combatants: { contents: [combatant] } };
  const result = await executeCommonAbilityReaction({ actor, item });
  assert.equal(result.configured, true);
  assert.equal(actions.current, 1);
  assert.equal(actions.reserved, 0);
  delete game.combat;
});

test("custo explícito sem ação disponível bloqueia a rolagem", async () => {
  const { actor, item } = commonAbility({ testType: "skill", rollSkill: "fortitude", testActionCost: 1 });
  actor.system = { actions: { max: 1 }, attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  const combatant = {
    id: "combatant-1", actor,
    getFlag: () => ({ current: 0, reserved: 0, turnKey: null }),
    async setFlag() { assert.fail("não deve consumir ação"); }
  };
  game.combat = { combatants: { contents: [combatant] } };
  globalThis.Roll = class NoRoll {
    constructor() { assert.fail("não deve rolar sem ação disponível"); }
  };
  assert.equal(await executeCommonAbility({ actor, item }), null);
  delete game.combat;
});

test("passiva persiste somente na cópia embedded e pode ser ligada/desligada", async () => {
  const original = { active: false };
  const { item, updates } = commonAbility({ activationType: "passiva", active: false });
  await toggleCommonAbility({ item, active: true });
  assert.equal(item.system.active, true);
  assert.deepEqual(updates, [{ "system.active": true }]);
  assert.equal(original.active, false);
  assert.equal(await toggleCommonAbility({ item, active: false }), false);
  assert.equal(item.system.active, false);
});

test("reconciliação após recarga preserva uma única fonte persistente da passiva", async () => {
  const { actor, item } = commonAbility({ activationType: "passiva", active: true, manualResolutions: [
    { id: "reload-bonus", type: "modifier", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 4 }
  ] });
  actor.items = { contents: [item] };
  game.users = [{ id: game.user.id, active: true, isGM: false }];
  const first = await reconcileCommonAbilityPassiveEffects([actor]);
  const second = await reconcileCommonAbilityPassiveEffects([actor]);
  const modifiers = actor.getFlag(game.system.id, "spellModifiers");
  assert.equal(first.length, 1);
  assert.equal(second[0].result.unchanged, true);
  assert.equal(modifiers.filter((entry) => entry.sourceKind === "commonAbility").length, 1);
  delete game.users;
});

test("passiva mantém efeitos incompatíveis para execução manual e só os executa após confirmação", async () => {
  const { actor, item } = commonAbility({ activationType: "passiva", manualResolutions: [
    { id: "passive-manual", type: "manual", description: "Aplicar depois de avaliar a situação." },
    { id: "passive-bonus", type: "modifier", trigger: "activation", modifierSkill: "fortitude", modifierMode: "advantage" }
  ] });
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  nextDialogResult = null;
  assert.equal(await executeCommonAbilityPassiveManual({ actor, item }), null);
  assert.equal(messages.length, 0);
  nextDialogResult = { groupName: "operation:passive-manual", targetId: "" };
  const result = await executeCommonAbilityPassiveManual({ actor, item });
  assert.equal(result.manual, true);
  assert.equal(messages.length, 1);
  assert.match(messages[0].content, /Aplicar depois de avaliar a situação/);
});

test("reações disponíveis são confirmadas antes de executar e cancelar não consome usos", async () => {
  const { actor, item } = commonAbility({ activationType: "ativa", manualResolutions: [
    { id: "reaction-effect", type: "manual", trigger: "reaction", maxUses: 1, description: "Bloquear a passagem." }
  ] });
  let messageCount = 0;
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async () => { messageCount++; return {}; } };
  assert.equal(getCommonAbilityReactionAvailability({ actor, item }).available, true);
  nextDialogResult = null;
  assert.equal(await executeCommonAbilityReaction({ actor, item }), null);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses"), null);
  assert.equal(messageCount, 0);

  nextDialogResult = { groupName: "operation:reaction-effect", targetId: "" };
  const result = await executeCommonAbilityReaction({ actor, item });
  assert.equal(result.manual, true);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses")["common-ability:item-1:reaction-effect"].remaining, 0);
  assert.equal(messageCount, 1);
  assert.equal(getCommonAbilityReactionAvailability({ actor, item }).available, false);
});

test("reação confirmada executa o grupo configurado e respeita os usos de cada etapa", async () => {
  const { actor, item } = commonAbility({ activationType: "reativa", manualResolutions: [
    { id: "reaction-first", type: "manual", maxUses: 1, executionGroup: "defesa", description: "Interpor-se." },
    { id: "reaction-second", type: "manual", maxUses: 1, executionGroup: "defesa", description: "Proteger o aliado." }
  ] });
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  nextDialogResult = { groupName: "group:defesa", targetId: "" };
  const result = await executeCommonAbilityReaction({ actor, item });
  assert.equal(result.status, "completed");
  assert.equal(result.applied.length, 2);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses")["common-ability:item-1:reaction-first"].remaining, 0);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses")["common-ability:item-1:reaction-second"].remaining, 0);
  assert.equal(messages.length, 3);
  assert.equal(getCommonAbilityReactionAvailability({ actor, item }).available, false);
});

test("reação respeita permissão e não repete a mesma resolução para o mesmo evento", async () => {
  const { actor, item } = commonAbility({ activationType: "reativa", manualResolutions: [
    { id: "reaction-event", type: "manual", trigger: "activation", maxUses: 2, description: "Esperar a abertura." }
  ] });
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  const eventId = "attack-event-42";
  assert.equal(getCommonAbilityReactionAvailability({ actor, item, eventId }).available, true);
  actor.testUserPermission = () => false;
  assert.equal(getCommonAbilityReactionAvailability({ actor, item, eventId }).reason, "permission");
  nextDialogResult = { groupName: "operation:reaction-event", targetId: "" };
  assert.equal(await executeCommonAbilityReaction({ actor, item, context: { eventId } }), null);
  assert.equal(messages.length, 0);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses"), null);

  actor.testUserPermission = () => true;
  nextDialogResult = { groupName: "operation:reaction-event", targetId: "" };
  assert.equal((await executeCommonAbilityReaction({ actor, item, context: { eventId } })).manual, true);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityReactionEvents").length, 1);
  assert.equal(getCommonAbilityReactionAvailability({ actor, item, eventId }).reason, "alreadyUsed");
  assert.equal(await executeCommonAbilityReaction({ actor, item, context: { eventId } }), null);
  assert.equal(messages.length, 1);
  assert.equal(actor.getFlag(game.system.id, "commonAbilityUses")["common-ability:item-1:reaction-event"].remaining, 1);
});

test("habilidade sem permissão não executa nem altera o Item", async () => {
  const { actor, item, updates } = commonAbility({ activationType: "passiva" });
  actor.testUserPermission = () => false;
  assert.equal(canUseCommonAbility(item), false);
  assert.equal(await toggleCommonAbility({ item, active: true }), false);
  assert.equal(updates.length, 0);
});

test("resolução manual publica um card sem aplicar efeito mecânico", async () => {
  const { actor, item } = commonAbility({ rollSkill: "" });
  let created;
  globalThis.ChatMessage = {
    getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }),
    create: async (data) => { created = data; return data; }
  };
  await publishCommonAbilityResolution({ actor, item });
  assert.equal(created.speaker.actor, "actor-1");
  assert.match(created.content, /Investida/);
  assert.match(created.content, /CMET\.Ability\.Chat\.NoAutomaticEffects/);
});

test("execução abre um modal de confirmação com teste e cancelamento", async () => {
  const { actor, item } = commonAbility();
  nextDialogResult = null;
  assert.equal(await executeCommonAbility({ actor, item }), null);
  assert.deepEqual(lastDialogOptions.buttons.map(({ action }) => action), ["cancel", "confirm"]);
  assert.match(lastDialogOptions.content, /CMET\.Ability\.Fields\.AcquisitionCost/);
  assert.match(lastDialogOptions.content, /CMET\.Ability\.Tests\.Types\.Manual/);
});

test("execução mostra grupo estruturado no modal único", async () => {
  const { actor, item } = commonAbility({
    rollSkill: "",
    manualResolutions: [{ id: "damage-1", name: "Golpe estruturado", type: "damage" }]
  });
  nextDialogResult = null;
  await executeCommonAbility({ actor, item });
  assert.deepEqual(lastDialogOptions.buttons.map(({ action }) => action), ["cancel", "confirm"]);
  assert.match(lastDialogOptions.content, /name="abilityGroup"/);
  assert.match(lastDialogOptions.content, /damage-1|Golpe estruturado/);
});

test("teste configurado rola e executa o grupo de sucesso na mesma ativação sem abrir diálogo", async () => {
  globalThis.Roll = class ConfiguredRoll {
    constructor(formula) {
      this.formula = formula;
      this.total = 12;
      this.dice = [{ results: [{ result: 12, active: true }] }];
    }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = {
    getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }),
    create: async (data) => { messages.push(data); return data; }
  };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude",
    testType: "skill",
    testActorMode: "user",
    testModifier: 3,
    testSuccessGroup: "success",
    testFailureGroup: "",
    manualResolutions: [{ id: "heal", name: "Cura de sucesso", type: "resource", executionGroup: "success", resourceKey: "vida", direction: "recover", amount: 2, targetMode: "self" }]
  });
  actor.system = {
    attributes: { fisico: { value: 0, skills: { fortitude: 40 } }, mental: { value: 0 }, magia: { value: 0 }, social: { value: 0 }, combate: { value: 0 } },
    resources: { vida: { value: 4 }, mana: { value: 2 }, sanidade: { value: 2 } }
  };
  actor.update = async (changes) => {
    for (const [path, value] of Object.entries(changes)) {
      const segments = path.replace(/^system\./, "").split(".");
      let target = actor.system;
      for (const segment of segments.slice(0, -1)) target = target[segment];
      target[segments.at(-1)] = value;
    }
    return actor;
  };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(actor.system.resources.vida.value, 6);
  assert.equal(result.configured, true);
  assert.equal(result.success, true);
  assert.equal(result.groupResult.status, "completed");
  assert.ok(messages.some(({ content }) => String(content).includes("CMET.Ability.Tests.Result")));
  assert.ok(messages.some(({ content }) => String(content).includes("CMET.Ability.Resolutions.GroupCompleted")));
});

test("gatilho com teste sequencial resolve uma vez por evento antes de liberar o grupo", async () => {
  let rollCount = 0;
  globalThis.Roll = class EventConfiguredRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { rollCount++; return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.game.user = { id: "event-owner", isGM: false };
  globalThis.game.users = [{ id: "event-owner", active: true, isGM: false }];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    testSteps: [{ id: "event-test", name: "Teste do evento", sequence: 1, trigger: "attackHit", type: "skill", actorMode: "user", skillKey: "fortitude", successGroup: "event-success", failureGroup: "event-failure" }],
    manualResolutions: [
      { id: "event-success-heal", name: "Efeito após sucesso", type: "resource", executionGroup: "event-success", trigger: "attackHit", resourceKey: "vida", direction: "recover", amount: 1, targetMode: "self" },
      { id: "event-failure", name: "Efeito após falha", type: "manual", executionGroup: "event-failure", trigger: "attackHit", description: "Aplique somente a consequência definida para a falha." }
    ]
  });
  actor.system = {
    attributes: { fisico: { value: 0, skills: { fortitude: 40 } }, mental: { value: 0 }, magia: { value: 0 }, social: { value: 0 }, combate: { value: 0 } },
    resources: { vida: { value: 4 }, mana: { value: 2 }, sanidade: { value: 2 } }
  };
  actor.items = [item];
  actor.update = async (changes) => {
    for (const [path, value] of Object.entries(changes)) actor.system.resources.vida.value = value;
    return actor;
  };
  const event = { dispatchable: true, trigger: "attackHit", eventId: "event-sequence-once", actor, phase: "afterDamage", targetTokens: [] };
  await handleCommonAbilityTriggerContext(event);
  assert.equal(actor.system.resources.vida.value, 5);
  assert.equal(rollCount, 1);
  await handleCommonAbilityTriggerContext(event);
  assert.equal(actor.system.resources.vida.value, 5);
  assert.equal(rollCount, 1, "evento repetido não repete teste nem consequência");
});

test("efeito configurado contra alvo não pede confirmação redundante após o teste", async () => {
  globalThis.Roll = class ConfiguredRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  let confirmations = 0;
  globalThis.foundry.applications.api.DialogV2.confirm = async () => { confirmations++; return true; };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude", testType: "skill", testActorMode: "user", testSuccessGroup: "success",
    manualResolutions: [{ id: "heal-target", type: "resource", targetMode: "selected", resourceKey: "vida", direction: "recover", amount: 1, executionGroup: "success" }]
  });
  actor.system = { attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  const target = {
    id: "target-1", name: "Alvo", isOwner: true,
    system: { resources: { vida: { value: 2, max: 10 } } },
    update: async (changes) => { target.system.resources.vida.value = changes["system.resources.vida.value"]; return target; }
  };
  game.user.targets = new Set([{ actor: target }]);
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.groupResult.status, "completed");
  assert.equal(target.system.resources.vida.value, 3);
  assert.equal(confirmations, 0);
  delete game.user.targets;
  delete globalThis.foundry.applications.api.DialogV2.confirm;
});

test("falha executa só o grupo de falha configurado na mesma ativação", async () => {
  globalThis.Roll = class ConfiguredRoll {
    constructor(formula) {
      this.formula = formula;
      this.total = 80;
      this.dice = [{ results: [{ result: 80, active: true }] }];
    }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = {
    getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }),
    create: async (data) => { messages.push(data); return data; }
  };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude",
    testType: "skill",
    testActorMode: "user",
    testSuccessGroup: "success",
    testFailureGroup: "failure",
    manualResolutions: [
      { id: "success-only", name: "Só sucesso", type: "effectRoll", formula: "1d8", executionGroup: "success" },
      { id: "failure-only", name: "Só falha", type: "effectRoll", formula: "1d8", executionGroup: "failure" }
    ]
  });
  actor.system = {
    attributes: { fisico: { value: 0, skills: { fortitude: 40 } }, mental: { value: 0 }, magia: { value: 0 }, social: { value: 0 }, combate: { value: 0 } },
    resources: { vida: { value: 4 }, mana: { value: 2 }, sanidade: { value: 2 } }
  };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.configured, true);
  assert.equal(result.success, false);
  assert.equal(result.groupResult.status, "completed");
  assert.equal(result.groupResult.applied.length, 1);
  assert.equal(result.groupResult.applied[0].operation.id, "failure-only");
  assert.ok(messages.some(({ content }) => String(content).includes("Só falha")));
  assert.ok(!messages.some(({ content }) => String(content).includes("Só sucesso")));
});

test("resultado de sucesso não rotula uma etapa que falhou como consequência de falha", async () => {
  globalThis.Roll = class SuccessfulRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude", testType: "skill", testActorMode: "user", testSuccessGroup: "success",
    manualResolutions: [{ id: "bad-stage", type: "resource", executionGroup: "success", targetMode: "self", resourceKey: "vida", direction: "recover", amount: 1 }]
  });
  actor.system = { attributes: { fisico: { value: 0, skills: { fortitude: 40 } } }, resources: {} };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.success, true);
  assert.equal(result.groupResult.status, "failed");
  const resultCard = messages.find(({ content }) => String(content).includes("CMET.Ability.Tests.Result"));
  assert.match(resultCard.content, /CMET\.Ability\.Tests\.ConsequenceFailed/);
  assert.doesNotMatch(resultCard.content, /Success \(failed\)/);
});

test("falha sem consequência encerra a ativação sem mostrar resolução manual", async () => {
  globalThis.Roll = class FailedConfiguredRoll {
    constructor(formula) { this.formula = formula; this.total = 80; this.dice = [{ results: [{ result: 80, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({ rollSkill: "fortitude", testType: "skill", testSuccessGroup: "", testFailureGroup: "" });
  actor.system = { attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.configured, true);
  assert.equal(result.success, false);
  assert.equal(result.groupResult, null);
  assert.equal(isCommonAbilityTestConfigured(item), true);
});

test("resistência fixa rola a perícia do alvo e usa apenas o resultado dele", async () => {
  globalThis.Roll = class TargetResistanceRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude", testType: "resistance", testActorMode: "target", testResolutionMode: "fixed",
    testModifier: -5, testSuccessGroup: "", testFailureGroup: ""
  });
  const target = { id: "target-1", name: "Alvo", isOwner: true, system: { attributes: { fisico: { value: 0, skills: { fortitude: 55 } } } } };
  const token = { actor: target };
  game.user.targets = new Set([token]);
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.testerRoll.result.actorId, "target-1");
  assert.equal(result.testerRoll.result.baseValue, 55);
  assert.equal(result.testerRoll.result.effectiveTarget, 50);
  assert.equal(result.success, true);
  assert.ok(messages.some(({ content }) => String(content).includes("Alvo")));
  delete game.user.targets;
});

test("resistência oposta compara a perícia configurada com a do oponente", async () => {
  globalThis.Roll = class OpposedResistanceRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    rollSkill: "fortitude", testType: "resistance", testActorMode: "user", testResolutionMode: "opposed",
    testOpposedSkill: "esquivar", testSuccessGroup: "", testFailureGroup: ""
  });
  actor.system = { attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } };
  const target = { id: "opponent-1", name: "Oponente", isOwner: true, system: { attributes: { combate: { value: 0, skills: { esquivar: 50 } } } } };
  game.user.targets = new Set([{ actor: target }]);
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.opponentRoll.result.actorId, target.id);
  assert.equal(result.opponentRoll.result.skillKey, "esquivar");
  assert.equal(result.success, false);
  delete game.user.targets;
});

test("sequência comum rola atributo e resistência na ordem e só libera a consequência no resultado combinado", async () => {
  const rolls = [12, 80];
  let rollIndex = 0;
  globalThis.Roll = class SequenceRoll {
    constructor(formula) { this.formula = formula; this.total = rolls[rollIndex++]; this.dice = [{ results: [{ result: this.total, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => { messages.push(data); return data; } };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({
    testSteps: [
      { id: "magia", name: "Magia", sequence: 1, type: "attribute", actorMode: "user", attributeKey: "magia", resultMode: "success" },
      { id: "fortitude", name: "Fortitude", sequence: 2, type: "resistance", actorMode: "target", skillKey: "fortitude", conditionStepId: "magia", conditionResult: "success", resultMode: "failure", successGroup: "Efeito" }
    ],
    manualResolutions: [{ id: "manual-effect", name: "Efeito manual", type: "manual", executionGroup: "Efeito", trigger: "activation", description: "Aplique apenas após a sequência." }]
  });
  actor.system = { attributes: { magia: { value: 40, skills: {} } } };
  const target = { id: "sequence-target", name: "Alvo", isOwner: true, system: { attributes: { fisico: { value: 0, skills: { fortitude: 40 } } } } };
  game.user.targets = new Set([{ actor: target }]);
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.sequence.length, 2);
  assert.equal(result.outcome, "success");
  assert.equal(result.outcomeGroup, "Efeito");
  assert.equal(result.sequence[0].roll.result.attributeKey, "magia");
  assert.equal(result.sequence[1].actor, target);
  assert.equal(messages.length, 4);
  delete game.user.targets;
});

test("falha na primeira etapa comum não rola a etapa condicional nem aplica grupo", async () => {
  let rollCount = 0;
  globalThis.Roll = class FailedSequenceRoll {
    constructor(formula) { this.formula = formula; this.total = 90; this.dice = [{ results: [{ result: 90, active: true }] }]; rollCount += 1; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => data };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({ testSteps: [
    { id: "magia", sequence: 1, type: "attribute", actorMode: "user", attributeKey: "magia", resultMode: "success" },
    { id: "fortitude", sequence: 2, type: "resistance", actorMode: "target", skillKey: "fortitude", conditionStepId: "magia", conditionResult: "success", resultMode: "failure", successGroup: "Efeito" }
  ] });
  actor.system = { attributes: { magia: { value: 40, skills: {} } } };
  game.user.targets = new Set([{ actor: { id: "unused-target", isOwner: true, system: { attributes: { fisico: { skills: { fortitude: 50 } } } } } }]);
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.sequence.length, 1);
  assert.equal(result.outcome, "failure");
  assert.equal(result.outcomeGroup, "");
  assert.equal(rollCount, 1);
  delete game.user.targets;
});

test("etapa por cada alvo mantém resultados independentes", async () => {
  const values = [12, 90];
  let index = 0;
  globalThis.Roll = class PerTargetSequenceRoll {
    constructor(formula) { this.formula = formula; this.total = values[index++]; this.dice = [{ results: [{ result: this.total, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  globalThis.ChatMessage = { getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }), create: async (data) => data };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  const { actor, item } = commonAbility({ testSteps: [{ id: "por-alvo", sequence: 1, type: "resistance", actorMode: "eachTarget", skillKey: "fortitude", resultMode: "success" }] });
  const first = { id: "target-one", name: "Alvo um", isOwner: true, system: { attributes: { fisico: { skills: { fortitude: 40 } } } } };
  const second = { id: "target-two", name: "Alvo dois", isOwner: true, system: { attributes: { fisico: { skills: { fortitude: 40 } } } } };
  game.user.targets = new Set([{ actor: first }, { actor: second }]);
  const result = await executeCommonAbility({ actor, item });
  assert.deepEqual(result.sequence.map(({ actor: testedActor, passed }) => ({ actor: testedActor.id, passed })), [
    { actor: "target-one", passed: true },
    { actor: "target-two", passed: false }
  ]);
  delete game.user.targets;
});

test("rolagem avulsa não repete um teste que já é automático na ativação", () => {
  const { actor, item } = commonAbility({ rollSkill: "fortitude", testType: "resistance" });
  assert.equal(rollItemSkill({ actor, item }), null);
  item.system.testType = "manual";
  item.system.testSteps = [{ id: "sequence-step", type: "attribute", attributeKey: "magia" }];
  assert.equal(isCommonAbilityTestConfigured(item), true);
  assert.equal(rollItemSkill({ actor, item }), null);
});

test("resistência do alvo delega a rolagem ao usuário responsável pelo Actor", async () => {
  const abilityUser = { id: "ability-user", isGM: false, active: true };
  const targetUser = { id: "target-owner", isGM: false, active: true };
  lastAbilityUser = abilityUser;
  lastTargetUser = targetUser;
  const users = [abilityUser, targetUser];
  users.get = (id) => users.find((entry) => entry.id === id);
  const sourceActor = {
    id: "source-actor", name: "Conjurador", isOwner: true,
    testUserPermission: (user) => user.id === abilityUser.id
  };
  const targetActor = {
    id: "target-actor", uuid: "Actor.target-actor", name: "Alvo", isOwner: false,
    testUserPermission: (user) => user.id === targetUser.id,
    system: { attributes: { fisico: { value: 0, skills: { fortitude: 55 } } } }
  };
  const { item } = commonAbility({
    rollSkill: "fortitude", testType: "resistance", testActorMode: "target", testResolutionMode: "fixed"
  });
  item.uuid = "Actor.source-actor.Item.item-1";
  item.parent = sourceActor;
  const token = { actor: targetActor };
  let socketHandler;
  globalThis.Hooks = {
    on(event, callback) {
      const handlers = testHookListeners.get(event) ?? [];
      handlers.push(callback);
      testHookListeners.set(event, handlers);
    },
    off() {}
  };
  globalThis.foundry.utils.randomID = () => "request-1";
  globalThis.game.users = users;
  globalThis.game.user = abilityUser;
  globalThis.game.user.targets = new Set([token]);
  globalThis.fromUuid = async (uuid) => uuid === targetActor.uuid ? targetActor : uuid === item.uuid ? item : null;
  globalThis.Roll = class OwnerRoll {
    constructor(formula) { this.formula = formula; this.total = 12; this.dice = [{ results: [{ result: 12, active: true }] }]; }
    async evaluate() { return this; }
    toJSON() { return { formula: this.formula, total: this.total }; }
    async toMessage(data) { return { ...data, roll: this.toJSON() }; }
  };
  const messages = [];
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor.id }), create: async (data) => { messages.push(data); return data; } };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "skill-card" };
  globalThis.game.socket = {
    on(_channel, callback) { socketHandler = callback; },
    emit(_channel, message) {
      if (message.type === "common-ability-test-request") {
        globalThis.game.user = targetUser;
        Promise.resolve(socketHandler(message)).then(() => { globalThis.game.user = abilityUser; });
      } else if (message.type === "common-ability-test-response") {
        globalThis.game.user = abilityUser;
        socketHandler(message);
      } else if (message.type === "common-ability-defense-event") {
        globalThis.game.user = targetUser;
        lastDefenseEventDispatch = Promise.resolve(socketHandler(message)).finally(() => { globalThis.game.user = abilityUser; });
      }
    }
  };
  registerCommonAbilityHooks();
  const result = await executeCommonAbility({ actor: sourceActor, item });
  assert.equal(result.testerRoll.result.actorId, targetActor.id);
  assert.equal(result.testerRoll.result.baseValue, 55);
  assert.ok(messages.some(({ speaker }) => speaker.actor === targetActor.id));
  delete globalThis.game.users;
  delete globalThis.game.user.targets;
});

test("resultado final de Bloqueio executa na autoridade do defensor, uma vez, e usa aquisição persistida", async () => {
  const attackerUser = lastAbilityUser;
  const defenderUser = lastTargetUser;
  assert.ok(attackerUser && defenderUser, "o teste de socket anterior deve registrar os usuários de teste");
  globalThis.game.users = [attackerUser, defenderUser];
  globalThis.game.user = attackerUser;
  const attackerActor = {
    id: "defense-event-attacker", uuid: "Actor.defense-event-attacker", name: "Atacante", isOwner: false,
    testUserPermission: (user) => user.id === attackerUser.id
  };
  const defenderActor = {
    id: "defense-event-defender", uuid: "Actor.defense-event-defender", name: "Defensor", isOwner: false,
    system: { resources: { vida: { value: 5 } }, attributes: { fisico: { value: 0 }, mental: { value: 0 } } },
    items: { contents: [] }, flags: {},
    testUserPermission: (user) => user.id === defenderUser.id,
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = structuredClone(value); },
    async update(data) { this.system.resources.vida.value = data["system.resources.vida.value"]; }
  };
  const { item } = commonAbility({
    activationType: "passiva", active: true,
    upgradeDefinitions: [{ id: "yokei-recovery", name: "Recuperação de Yokei" }],
    acquiredUpgradeIds: [], upgradeChoices: [],
    manualResolutions: [
      { id: "yokei-base", name: "Recuperação base", type: "resource", executionGroup: "Yokei", trigger: "defenseBlockWon", resourceKey: "vida", direction: "recover", amount: 2, targetMode: "self", maxUses: 1, usesReset: "roundStart" },
      { id: "yokei-upgrade", name: "Aprimoramento", type: "resource", executionGroup: "Yokei", trigger: "defenseBlockWon", resourceKey: "vida", direction: "recover", amount: 1, targetMode: "self", maxUses: 1, usesReset: "roundStart", requiresAcquiredUpgrade: true, upgradeId: "yokei-recovery" }
    ]
  });
  item.uuid = `${defenderActor.uuid}.Item.dakyukato-copy`;
  item.parent = defenderActor;
  defenderActor.items.contents.push(item);
  const attackerToken = { uuid: "Scene.scene-1.Token.attack", actor: attackerActor };
  const defenderToken = { uuid: "Scene.scene-1.Token.defend", actor: defenderActor };
  const docs = new Map([
    [attackerActor.uuid, attackerActor], [defenderActor.uuid, defenderActor],
    [attackerToken.uuid, attackerToken], [defenderToken.uuid, defenderToken], [item.uuid, item]
  ]);
  globalThis.fromUuid = async (uuid) => docs.get(uuid) ?? null;
  globalThis.ChatMessage = { getSpeaker: ({ actor }) => ({ actor: actor.id }), create: async () => ({}) };
  const event = {
    eventType: "attackDefenseResolved", eventId: "attack-once:token-defend", attackId: "attack-once", phase: "afterDamage",
    attackerActor, attackerActorUuid: attackerActor.uuid, attackerToken, attackerTokenUuid: attackerToken.uuid,
    defenderActor, defenderActorUuid: defenderActor.uuid, defenderToken, defenderTokenUuid: defenderToken.uuid,
    attackItem: null, attackItemUuid: null, defenseType: "block", attackRoll: { success: true, degree: "normalSuccess" },
    defenseRoll: { success: true, degree: "normalSuccess" }, comparisonResult: { winner: "defense", reason: "absoluteTie" },
    attackerAuthorityId: attackerUser.id, defenderAuthorityId: defenderUser.id, damageApplied: false
  };
  const defenseDispatch = handleCommonAbilityDefenseEvent(event, { requesterId: attackerUser.id });
  await defenseDispatch;
  await lastDefenseEventDispatch;
  assert.equal(defenderActor.system.resources.vida.value, 7);
  assert.equal(defenderActor.flags.commonAbilityUses[`common-ability:${item.uuid}:yokei-base`].remaining, 0);
  assert.equal(defenderActor.flags.commonAbilityUses[`common-ability:${item.uuid}:yokei-upgrade`], undefined);

  await handleCommonAbilityDefenseEvent(event, { requesterId: attackerUser.id });
  assert.equal(defenderActor.system.resources.vida.value, 7, "o mesmo evento não recupera Vida novamente");

  defenderActor.flags.commonAbilityUses = {};
  defenderActor.flags.commonAbilityTriggerEvents = [];
  item.system.acquiredUpgradeIds = ["yokei-recovery"];
  const upgradedEvent = { ...event, eventId: "attack-next:token-defend", attackId: "attack-next" };
  await handleCommonAbilityDefenseEvent(upgradedEvent, { requesterId: attackerUser.id });
  await lastDefenseEventDispatch;
  assert.equal(defenderActor.system.resources.vida.value, 10, "o aprimoramento adquirido acrescenta +1 ao efeito base");

  defenderActor.items.contents = [];
  const notAcquiredEvent = { ...event, eventId: "attack-without-embedded-ability:token-defend", attackId: "attack-without-embedded-ability" };
  await handleCommonAbilityDefenseEvent(notAcquiredEvent, { requesterId: attackerUser.id });
  await lastDefenseEventDispatch;
  assert.equal(defenderActor.system.resources.vida.value, 10, "Item de compêndio fora dos Items do Actor não é executado como adquirido");
});

test("evento de defesa é ignorado quando o solicitante não tem permissão no Actor atacante", async () => {
  const unauthorized = { id: "unauthorized", isGM: false, active: true };
  const attackerActor = { id: "attacker-denied", uuid: "Actor.attacker-denied", testUserPermission: () => false };
  const defenderActor = { id: "defender-denied", uuid: "Actor.defender-denied", isOwner: true, items: { contents: [] }, testUserPermission: () => true };
  globalThis.game.user = unauthorized;
  globalThis.game.users = [unauthorized];
  const event = {
    eventType: "attackDefenseResolved", eventId: "attack-denied:token", phase: "afterDamage", defenseType: "block",
    comparisonResult: { winner: "defense" }, attackerActor, defenderActor
  };
  assert.deepEqual(await handleCommonAbilityDefenseEvent(event), []);
});

test("roundStart restaura usos para todos os Combatants, não apenas quem começa a rodada", async () => {
  const owner = { id: "round-owner", isGM: false, active: true };
  globalThis.game.user = owner;
  globalThis.game.users = [owner];
  const actors = ["first", "second"].map((id) => {
    const actor = {
      id: `round-${id}`, uuid: `Actor.round-${id}`, isOwner: true, flags: {}, items: { contents: [] },
      testUserPermission: () => true,
      getFlag(_scope, key) { return this.flags[key] ?? null; },
      async setFlag(_scope, key, value) { this.flags[key] = structuredClone(value); }
    };
    const item = {
      id: `ability-${id}`, uuid: `${actor.uuid}.Item.ability-${id}`, type: "habilidade", parent: actor,
      system: { manualResolutions: [{ id: "per-round", name: "Por rodada", type: "resource", trigger: "defenseBlockWon", maxUses: 1, usesReset: "roundStart" }] }
    };
    actor.items.contents.push(item);
    actor.flags.commonAbilityUses = { [`common-ability:${item.uuid}:per-round`]: { max: 1, remaining: 0 } };
    return actor;
  });
  for (const [index, actor] of actors.entries()) {
    await handleCommonAbilityTriggerContext({ dispatchable: true, trigger: "roundStart", eventId: `round-2:${index}`, actor, phase: "roundStart", targetTokens: [] });
  }
  for (const actor of actors) {
    const item = actor.items.contents[0];
    assert.equal(actor.flags.commonAbilityUses[`common-ability:${item.uuid}:per-round`].remaining, 1);
  }
});

test("uso por combate bloqueia no combate atual, restaura em outro e não conta fora de combate", async () => {
  const { actor, item } = commonAbility({
    manualResolutions: [{ id: "scene-limit", name: "Uso de cena", type: "manual", trigger: "activation", maxUses: 1, usesReset: "combatStart", description: "Confirmar o uso." }]
  });
  actor.items = { contents: [item] };
  item.uuid = `${actor.uuid}.Item.${item.id}`;
  const operation = item.system.manualResolutions[0];
  globalThis.ChatMessage = { getSpeaker: () => ({ actor: actor.id }), create: async () => ({}) };
  globalThis.game.combat = { id: "combat-one", started: true };

  assert.equal(getCommonAbilityOperationUseState({ actor, item, operation }).remaining, 1);
  const first = await executeCommonAbilityOperation({ actor, item, operation });
  assert.equal(first.manual, true);
  assert.equal(getCommonAbilityOperationUseState({ actor, item, operation }).remaining, 0);
  assert.equal(await executeCommonAbilityOperation({ actor, item, operation }), null);

  globalThis.game.combat = { id: "combat-two", started: true };
  assert.equal(getCommonAbilityOperationUseState({ actor, item, operation }).remaining, 1);
  const second = await executeCommonAbilityOperation({ actor, item, operation });
  assert.equal(second.manual, true);
  assert.equal(actor.flags.commonAbilityUses[`common-ability:${item.uuid}:scene-limit`].combatId, "combat-two");

  actor.flags.commonAbilityUses[`common-ability:${item.uuid}:scene-limit`] = { max: 1, remaining: 0 };
  globalThis.game.combat = { id: "combat-three", started: true };
  assert.equal(getCommonAbilityOperationUseState({ actor, item, operation }).remaining, 1);
  const third = await executeCommonAbilityOperation({ actor, item, operation });
  assert.equal(third.manual, true);
  assert.equal(actor.flags.commonAbilityUses[`common-ability:${item.uuid}:scene-limit`].combatId, "combat-three");

  globalThis.game.combat = { id: "combat-two", started: false };
  assert.equal(getCommonAbilityOperationUseState({ actor, item, operation }).outsideCombat, true);
  const outsideUse = await executeCommonAbilityOperation({ actor, item, operation });
  assert.equal(outsideUse.manual, true);
  assert.equal(actor.flags.commonAbilityUses[`common-ability:${item.uuid}:scene-limit`].remaining, 0);
});

test("turnStart não expira bônus de outro Actor e remove o modificador quando o dono volta a agir", async () => {
  const owner = { id: "turn-expiry-owner", isGM: false, active: true };
  globalThis.game.user = owner;
  globalThis.game.users = [owner];
  const makeActor = (id) => ({
    id,
    uuid: `Actor.${id}`,
    isOwner: true,
    flags: {
      spellModifiers: id === "turn-expiry-owner" ? [{
        id: "shiseikan-modifier", sourceKind: "commonAbility", modifierSourceId: "common-ability:shiseikan:yokei-esquivar",
        propertyKey: "skill.esquivar", operation: "add", value: 6, active: true,
        eventExpiry: { type: "ownerTurnStart", ownerActorUuid: `Actor.${id}`, grantedTurnKey: "turn-expiry-combat:1:0:owner-combatant" }
      }] : []
    },
    items: { contents: [] },
    testUserPermission: () => true,
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = structuredClone(value); },
    async deleteEmbeddedDocuments() {}
  });
  const ownerActor = makeActor("turn-expiry-owner");
  const otherActor = makeActor("turn-expiry-other");
  const combatants = new Map([
    ["owner-combatant", { id: "owner-combatant", actor: ownerActor }],
    ["other-combatant", { id: "other-combatant", actor: otherActor }]
  ]);
  const combat = { id: "turn-expiry-combat", combatants };
  await handleCommonAbilityTriggerContext({ dispatchable: true, trigger: "turnStart", eventId: "turn-other", actor: otherActor, phase: "turnStart", targetTokens: [] });
  assert.equal(ownerActor.flags.spellModifiers.length, 1);
  await handleCommonAbilityTriggerContext({ dispatchable: true, trigger: "turnStart", eventId: "turn-owner", actor: ownerActor, phase: "turnStart", targetTokens: [] });
  assert.equal(ownerActor.flags.spellModifiers.length, 0);
});

test("alvo obrigatório ausente interrompe antes da rolagem e dos efeitos", async () => {
  const { actor, item } = commonAbility({ rollSkill: "fortitude", testType: "resistance", testActorMode: "target" });
  globalThis.game.user.targets = new Set();
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result, null);
  delete game.user.targets;
});

test("um grupo e uma resolução individual não repetem efeitos na mesma ativação", async () => {
  const messages = [];
  globalThis.ChatMessage = {
    getSpeaker: ({ actor: speakerActor }) => ({ actor: speakerActor.id }),
    create: async (data) => { messages.push(data); return data; }
  };
  const { actor, item } = commonAbility({
    manualResolutions: [
      { id: "first", name: "Primeiro", type: "effectRoll", formula: "1d8", executionGroup: "combo" },
      { id: "second", name: "Segundo", type: "effectRoll", formula: "1d8", executionGroup: "combo" }
    ]
  });
  nextDialogResult = { groupName: "group:combo", targetId: "" };
  const result = await executeCommonAbility({ actor, item });
  assert.equal(result.status, "completed");
  assert.equal(result.applied.length, 2);
  assert.equal(messages.length, 3);
});

test("hooks reconciliam alterações da passiva e removem as fontes ao excluir o Item", async () => {
  game.users = [{ id: game.user.id, active: true, isGM: false }];
  registerCommonAbilityHooks();

  const { actor, item } = commonAbility({ activationType: "passiva", active: true, manualResolutions: [
    { id: "hook-old", type: "modifier", modifierSkill: "fortitude", modifierMode: "add", modifierValue: 2 }
  ] });
  item.uuid = "Actor.actor-1.Item.hook-passive";
  actor.items = { contents: [item] };
  await reconcileCommonAbilityPassiveEffects([actor]);
  assert.equal(actor.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility").length, 1);

  item.system.manualResolutions = [
    { id: "hook-new", type: "modifier", modifierSkill: "fortitude", modifierMode: "advantage" }
  ];
  await testHookListeners.get("updateItem")[0](item, { "system.manualResolutions": item.system.manualResolutions });
  const updated = actor.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility");
  assert.equal(updated.length, 1);
  assert.equal(updated[0].sourceEffectId, "hook-new");

  await testHookListeners.get("deleteItem")[0](item);
  assert.equal(actor.getFlag(game.system.id, "spellModifiers").filter((entry) => entry.sourceKind === "commonAbility").length, 0);
  delete game.users;
});
