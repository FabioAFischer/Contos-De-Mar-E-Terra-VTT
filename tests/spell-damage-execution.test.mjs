import test from "node:test";
import assert from "node:assert/strict";

const rollFormulas = [];
const rollTotals = [];
const chatMessages = [];
const rendered = [];
let id = 0;

globalThis.Roll = class {
  constructor(formula) { this.formula = formula; }
  async evaluate() {
    rollFormulas.push(this.formula);
    this.total = this.formula === "5" ? 5 : (rollTotals.shift() ?? 9);
    return this;
  }
  toJSON() { return { formula: this.formula, total: this.total, terms: [{ total: this.total }] }; }
};
globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "player" },
  users: [{ id: "player", active: true, isGM: false }],
  i18n: { localize: (key) => key, format: (key) => key }
};
globalThis.foundry = {
  utils: {
    randomID: () => `spell-${++id}`,
    deepClone: (value) => structuredClone(value),
    escapeHTML: (value) => String(value)
  },
  applications: { handlebars: { renderTemplate: async (path, context) => { rendered.push({ path, context }); return "rendered"; } } }
};
globalThis.ui = { notifications: { warn() {} } };
globalThis.Hooks = { callAll() {} };
globalThis.ChatMessage = {
  getSpeaker: ({ actor }) => ({ actor: actor?.id ?? null }),
  create: async (data) => { chatMessages.push(data); return data; }
};

const { resolveSpellCast, resolveDefenseConsequence, handleSpellTurnStart } = await import("../module/services/spell-casting-service.mjs");
const { applyNamedCondition } = await import("../module/services/combat-condition-service.mjs");

function actor({ id: actorId, hp = 30, armor = [], name = actorId, fortitude = 50 } = {}) {
  return {
    id: actorId, uuid: `Actor.${actorId}`, name, type: "npc",
    items: { contents: armor },
    effects: [],
    system: { resources: { vida: { value: hp } }, fortitude },
    flags: {},
    getFlag(scope, key) { return this.flags[key] ?? null; },
    async setFlag(scope, key, value) { this.flags[key] = value; },
    async unsetFlag(scope, key) { delete this.flags[key]; },
    async createEmbeddedDocuments(_type, entries) {
      const effect = { id: `${actorId}-condition`, ...entries[0], async update(data) { Object.assign(this, data); } };
      this.effects.push(effect);
      return [effect];
    },
    async deleteEmbeddedDocuments(_type, ids) {
      this.effects = this.effects.filter((effect) => !ids.includes(effect.id));
    },
    testUserPermission() { return true; },
    async update(data) {
      if (data["system.resources.vida.value"] !== undefined) this.system.resources.vida.value = data["system.resources.vida.value"];
    }
  };
}

function spell(effects, upgrades = []) {
  return {
    id: "spell", name: "Bola de Fogo", type: "magia", system: {
      duration: "", mechanics: {
        targeting: { type: "area", range: 6, areaShape: "radius", areaSize: 3 },
        defense: { type: "none", skillKey: "", successOutcome: "avoid", instructions: "" },
        concentration: { required: false, turns: 0 },
        durationTurns: 0, effects, upgrades
      }
    }
  };
}

function reset() {
  rollFormulas.length = 0;
  rollTotals.length = 0;
  chatMessages.length = 0;
  rendered.length = 0;
}

test("conjuração falha sem rolar dano; sucesso publica uma Roll nativa", async () => {
  reset();
  const target = actor({ id: "target" });
  const item = spell([{ id: "base", type: "damage", formula: "2d6", nature: "magical", damageType: "fogo" }]);
  const failed = await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: false } });
  assert.equal(failed.success, false);
  assert.equal(rollFormulas.length, 0);
  assert.equal(chatMessages.length, 0);

  reset();
  await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true, degree: "normalSuccess" } });
  assert.deepEqual(rollFormulas, ["(2d6)"]);
  const damageMessage = chatMessages.find((message) => message.rolls?.length);
  assert.equal(damageMessage.rolls.length, 1);
  assert.equal(damageMessage.rolls[0].formula, "(2d6)");
  assert.equal(target.system.resources.vida.value, 21);
});

test("Evocação de alvo único aplica dano ao Actor selecionado e publica defesa e resultado", async () => {
  reset();
  const caster = actor({ id: "evoker" });
  const target = actor({ id: "single-target", name: "Alvo único" });
  const item = spell([{ id: "evocation-damage", type: "damage", formula: "1d10+2", nature: "magical", damageType: "raio" }]);
  item.name = "Raio de Evocação";
  item.system.school = "evocacao";
  item.system.mechanics.targeting = { type: "single", relation: "enemy", rangeMode: "distance", range: 5 };
  item.system.mechanics.defense = { type: "none", successOutcome: "avoid" };

  const result = await resolveSpellCast({
    actor: caster,
    item,
    targetTokens: [{ actor: target, name: target.name }],
    castingResult: { success: true, degree: "normalSuccess" }
  });

  assert.equal(result.success, true);
  assert.equal(target.system.resources.vida.value, 21);
  const damageMessage = chatMessages.find((message) => message.rolls?.length);
  assert.equal(damageMessage.rolls[0].formula, "(1d10+2)");
  const card = rendered.find(({ path }) => path.endsWith("damage-card.hbs"));
  assert.equal(card.context.spellName, "Raio de Evocação");
  assert.equal(card.context.targets[0].defenderName, "Alvo único");
  assert.equal(card.context.targets[0].defenseLabel, "CMET.Spell.Chat.NoDefense");
  assert.equal(card.context.targets[0].damage.totalFinalDamage, 9);
});

test("efeito de aprimoramento soma fórmula antes de rolar e a explosão é compartilhada", async () => {
  reset();
  rollTotals.push(12);
  const targets = [actor({ id: "a" }), actor({ id: "b" })];
  const item = spell(
    [{ id: "base", type: "damage", formula: "2d6", nature: "magical", damageType: "fogo" }],
    [{ id: "upgrade", maxApplications: 2, effects: [{ id: "extra", type: "damage", formula: "1d6", nature: "magical", damageType: "fogo" }] }]
  );
  await resolveSpellCast({
    actor: actor({ id: "caster" }), item, selectedUpgrades: [{ id: "upgrade", applications: 2 }],
    targetTokens: targets.map((target) => ({ actor: target, name: target.name })),
    castingResult: { success: true, degree: "goodSuccess" }
  });
  assert.deepEqual(rollFormulas, ["(2d6)+(1d6)+(1d6)"]);
  assert.equal(targets[0].system.resources.vida.value, 18);
  assert.equal(targets[1].system.resources.vida.value, 18);
  const damageMessage = chatMessages.find((message) => message.rolls?.length);
  assert.equal(damageMessage.rolls.length, 1);
  const card = rendered.find(({ path }) => path.endsWith("damage-card.hbs"));
  assert.equal(card.context.targets.length, 2);
  assert.equal(card.context.targets[0].damage.totalFinalDamage, 12);
  assert.equal(chatMessages.filter((message) => message.rolls?.length).length, 1);
});

test("mitigação do alvo reduz o dano aplicado após a rolagem compartilhada", async () => {
  reset();
  rollTotals.push(9);
  const armored = actor({
    id: "armored",
    armor: [{ id: "coat", type: "armadura", name: "Manto", system: { equipped: true, characteristics: { revestimento: { enabled: true, element: "fogo", reduction: 2 } } } }]
  });
  const item = spell([{ id: "fire", type: "damage", formula: "2d6", nature: "magical", damageType: "fogo" }]);
  const result = await resolveSpellCast({
    actor: actor({ id: "caster" }), item, targetTokens: [{ actor: armored }],
    castingResult: { success: true, degree: "normalSuccess" }
  });
  assert.equal(armored.system.resources.vida.value, 23);
  assert.equal(result.effects[0].effects[0].totalAppliedReduction, 2);
  assert.equal(result.effects[0].effects[0].application.appliedDamage, 7);
});

test("defesa manual impede aplicação automática e metade usa o multiplicador defensivo", async () => {
  reset();
  const target = actor({ id: "manual-target" });
  const item = spell([{ id: "fire", type: "damage", formula: "2d6", nature: "magical", damageType: "fogo" }]);
  item.system.mechanics.defense.type = "manual";
  item.system.mechanics.defense.instructions = "Resistência especial";
  await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 30);
  assert.equal(chatMessages.some((message) => message.rolls?.length), true);
  assert.equal(resolveDefenseConsequence({
    defenseResult: { success: true, skillKey: "fortitude" },
    castingResult: { success: true },
    outcome: "halfDamage"
  }).multiplier, 0.5);
});

test("magia de cura publica resultado sem criar cartão de dano", async () => {
  reset();
  const target = actor({ id: "healed", hp: 20 });
  target.system.resources.vida.max = 40;
  const item = spell([{ id: "heal", type: "heal", amount: 5 }]);
  await resolveSpellCast({
    actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }],
    castingResult: { success: true, degree: "normalSuccess" }
  });
  assert.equal(target.system.resources.vida.value, 25);
  assert.equal(rendered.some(({ path }) => path.endsWith("damage-card.hbs")), false);
  assert.equal(chatMessages.length, 1);
  assert.equal(chatMessages[0].content.includes("cmet-roll-card"), true);
});

test("efeito de condição só confirma no chat após criar o ActiveEffect nativo", async () => {
  reset();
  const target = actor({ id: "condition-target" });
  const item = spell([{ id: "burn", type: "conditionAdd", conditionKey: "queimado" }]);
  item.uuid = "Item.burn";
  const result = await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.flags.conditions.queimado.active, true);
  assert.equal(target.effects.length, 1);
  assert.deepEqual(target.effects[0].statuses, ["queimado"]);
  assert.equal(target.effects[0].origin, "Item.burn");
  assert.equal(target.effects[0].flags["contos-de-mar-e-terra"].sourceIds[0], result.instanceId);
  assert.deepEqual(target.effects[0].flags["contos-de-mar-e-terra"].sourceItemUuids, ["Item.burn"]);
  assert.equal(target.effects[0].flags["contos-de-mar-e-terra"].durationTurns, 3);
  assert.equal(chatMessages[0].content.includes("EffectApplied"), true);
});

test("a magia aplica a condição no Actor sintético recebido pelo Token", async () => {
  reset();
  const base = actor({ id: "synthetic-target" });
  const synthetic = actor({ id: "synthetic-target" });
  synthetic.uuid = "Scene.scene.Token.token.Actor.synthetic-target";
  const previousActors = game.actors;
  game.actors = { get: () => base };
  try {
    const item = spell([{ id: "burn", type: "conditionAdd", conditionKey: "Queimadura" }]);
    await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: synthetic }], castingResult: { success: true } });
    assert.equal(synthetic.flags.conditions.queimado.active, true);
    assert.equal(base.flags.conditions, undefined);
  } finally {
    if (previousActors === undefined) delete game.actors;
    else game.actors = previousActors;
  }
});

test("falha do ActiveEffect não confirma condição no chat nem interrompe a resolução", async () => {
  reset();
  const target = actor({ id: "condition-failure-target" });
  target.createEmbeddedDocuments = async () => { throw new Error("persistência recusada"); };
  const item = spell([{ id: "burn", type: "conditionAdd", conditionKey: "queimado" }]);

  const result = await resolveSpellCast({ actor: actor({ id: "caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  const effectResult = result.effects[0].effects[0];
  assert.equal(effectResult.failed, true);
  assert.equal(target.flags.conditions.queimado, undefined);
  assert.equal(chatMessages.length, 1);
  assert.equal(chatMessages[0].content.includes("EffectApplyFailed"), true);
  assert.equal(chatMessages[0].content.includes("EffectApplied"), false);
});

test("dano periódico fica persistido, começa no turno do alvo e não repete no mesmo turno", async () => {
  reset();
  const target = actor({ id: "burning-target", hp: 30 });
  const caster = actor({ id: "caster" });
  const item = spell([{ id: "ignite", type: "damage", formula: "1d8", nature: "magical", damageType: "fogo", periodic: true }]);
  item.system.mechanics.durationTurns = 3;
  await resolveSpellCast({ actor: caster, item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 30, "não aplica dano periódico no evento de conjuração");
  assert.equal(target.flags.spellPeriodicEffects[0].remainingTurns, 3);

  const combat = { id: "combat", round: 1, turn: 1 };
  const combatant = { id: "target-combatant", actor: target, combat };
  await handleSpellTurnStart(combatant, { turnKey: "combat:1:1:target-combatant" });
  assert.equal(target.system.resources.vida.value, 21);
  assert.equal(target.flags.spellPeriodicEffects[0].remainingTurns, 2);
  const rollsAfterFirstTick = rollFormulas.length;

  await handleSpellTurnStart(combatant, { turnKey: "combat:1:1:target-combatant" });
  assert.equal(target.system.resources.vida.value, 21);
  assert.equal(rollFormulas.length, rollsAfterFirstTick, "a chave persistida impede repetir a rolagem e o dano");
});

test("Queimado aplica cinco de dano por três turnos sem empilhar uma segunda origem", async () => {
  reset();
  const target = actor({ id: "burned-target", hp: 30 });
  await applyNamedCondition(target, "queimado", { source: "source-a", appliedTurnKey: "combat:1:0:burned-target" });
  await applyNamedCondition(target, "queimadura", { source: "source-b", appliedTurnKey: "combat:1:0:burned-target" });
  const combat = { id: "combat", round: 1, turn: 1 };
  const combatant = { id: "burned-target", actor: target, combat };
  await handleSpellTurnStart(combatant, { turnKey: "combat:1:1:burned-target" });
  assert.equal(target.system.resources.vida.value, 25);
  assert.equal(target.flags.conditions.queimado.durationTurns, 2);
  assert.equal(rollFormulas.filter((formula) => formula === "5").length, 1);
});
