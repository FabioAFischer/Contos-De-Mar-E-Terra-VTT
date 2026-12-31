import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "user-1", isGM: false },
  i18n: { localize: (key) => key }
};
globalThis.foundry = {
  utils: { escapeHTML: (value) => String(value).replaceAll("<", "&lt;").replaceAll(">", "&gt;") },
  applications: { api: { DialogV2: class { constructor(options) { this.options = options; } render() { return this; } } } }
};
globalThis.ui = { notifications: { warn() {} } };
let nextDialogResult = "__auto__";
let lastDialogOptions = null;
globalThis.foundry.applications.api.DialogV2.wait = async (options) => {
  lastDialogOptions = options;
  if (nextDialogResult !== "__auto__") {
    const result = nextDialogResult;
    nextDialogResult = "__auto__";
    return result;
  }
  const button = { form: { elements: { abilityGroup: { value: "" }, abilityTarget: { value: "" } } } };
  return options.buttons.find(({ action }) => action === "confirm").callback(null, button);
};

const {
  canUseCommonAbility,
  executeCommonAbility,
  getCommonAbilityActivationType,
  getCommonAbilityRollContext,
  isCommonAbilityPassive,
  isCommonAbilityTestConfigured,
  registerCommonAbilityHooks,
  publishCommonAbilityResolution,
  toggleCommonAbility
} = await import("../module/services/common-ability-service.mjs");
const { rollItemSkill } = await import("../module/services/item-roll-service.mjs");
const habilidadeData = fs.readFileSync(new URL("../module/data-models/item/habilidade-data.mjs", import.meta.url), "utf8");
const habilidadeSheet = fs.readFileSync(new URL("../module/sheets/item/habilidade-sheet.mjs", import.meta.url), "utf8");

function commonAbility(overrides = {}) {
  const updates = [];
  const actor = {
    id: "actor-1",
    name: "Aventureiro",
    isOwner: true,
    testUserPermission: () => true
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

test("o modelo comum persiste tipo de ativação e estado sem transformar custo de aquisição em custo de uso", () => {
  assert.match(habilidadeData, /activationType: new StringField\(\{ initial: "ativa"/);
  assert.match(habilidadeData, /active: new BooleanField\(\{ initial: false \}\)/);
  assert.doesNotMatch(habilidadeData, /activationCost|actionCost|resourceCost/);
  assert.match(habilidadeSheet, /system\.activationType/);
  assert.equal((fs.readFileSync(new URL("../templates/item/habilidade-sheet.hbs", import.meta.url), "utf8").match(/name="system\.rollSkill"/g) ?? []).length, 1);
  assert.match(habilidadeData, /testResolutionMode: new StringField/);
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

test("rolagem avulsa não repete um teste que já é automático na ativação", () => {
  const { actor, item } = commonAbility({ rollSkill: "fortitude", testType: "resistance" });
  assert.equal(rollItemSkill({ actor, item }), null);
});

test("resistência do alvo delega a rolagem ao usuário responsável pelo Actor", async () => {
  const abilityUser = { id: "ability-user", isGM: false, active: true };
  const targetUser = { id: "target-owner", isGM: false, active: true };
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
    on() {}, off() {}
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
