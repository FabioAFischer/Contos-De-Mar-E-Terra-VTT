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

const {
  canUseCommonAbility,
  executeCommonAbility,
  getCommonAbilityActivationType,
  getCommonAbilityRollContext,
  isCommonAbilityPassive,
  publishCommonAbilityResolution,
  toggleCommonAbility
} = await import("../module/services/common-ability-service.mjs");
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

test("execução oferece rolagem associada e resolução manual", async () => {
  const { actor, item } = commonAbility();
  const dialog = await executeCommonAbility({ actor, item });
  const actions = dialog.options.buttons.map(({ action }) => action);
  assert.deepEqual(actions, ["roll-skill", "resolve-manually", "cancel"]);
});

test("execução oferece cada resolução configurada pelo tipo", async () => {
  const { actor, item } = commonAbility({
    rollSkill: "",
    manualResolutions: [{ id: "damage-1", name: "Golpe estruturado", type: "damage" }]
  });
  const dialog = await executeCommonAbility({ actor, item });
  assert.deepEqual(dialog.options.buttons.map(({ action }) => action), ["resolution-damage-1", "resolve-manually", "cancel"]);
  assert.match(dialog.options.buttons[0].label, /Golpe estruturado/);
  assert.match(dialog.options.buttons[0].label, /CMET\.Ability\.Resolutions\.Types\.Damage/);
});
