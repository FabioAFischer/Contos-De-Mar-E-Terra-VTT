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
  async toMessage(data) { return { ...data, rolls: [this], roll: this.toJSON() }; }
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

const { resolveSpellCast, resolveDefenseConsequence, handleSpellTurnStart, handleSpellTurnEnd, calculateSpellManaCost } = await import("../module/services/spell-casting-service.mjs");
const { applyNamedCondition } = await import("../module/services/combat-condition-service.mjs");
const { readSpellSource, createSpellPackItems } = await import("../scripts/generate-magias-pack.mjs");
const importedSpells = createSpellPackItems(readSpellSource().source);
const importedSpell = (name) => structuredClone(importedSpells.find((item) => item.name === name));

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

function arcaneShieldSpell(upgrades = []) {
  return {
    id: "arcane-shield",
    uuid: "Item.arcane-shield",
    name: "Escudo Arcano",
    type: "magia",
    system: {
      school: "abjuracao",
      manaCost: 6,
      duration: "1 hora",
      mechanics: {
        targeting: { type: "self", rangeMode: "touch", range: 0 },
        defense: { type: "none" },
        concentration: { required: false, turns: 0 },
        durationUnit: "hours",
        durationValue: 1,
        durationTurns: 0,
        effects: [{ id: "shield-base", type: "barrier", amount: 30, barrierStacking: "preserve", removeOnZero: true }],
        upgrades
      }
    }
  };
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

test("Escudo Arcano usa 30 PV e soma +10 por aprimoramento de 4 Mana", async () => {
  reset();
  const upgrade = { id: "shield-upgrade", manaCost: 4, maxApplications: 0, effects: [{ id: "shield-extra", type: "barrier", amount: 10 }] };
  const item = arcaneShieldSpell([upgrade]);
  assert.equal(calculateSpellManaCost(item), 6);
  assert.equal(calculateSpellManaCost(item, [{ id: upgrade.id }]), 10);
  assert.equal(calculateSpellManaCost(item, [{ id: upgrade.id, applications: 2 }]), 14);
  assert.equal(calculateSpellManaCost(item, [{ id: upgrade.id, applications: 3 }]), 18, "zero represents no application cap");

  const base = actor({ id: "shield-base-target" });
  await resolveSpellCast({ actor: base, item, targetTokens: [{ actor: base }], castingResult: { success: true } });
  assert.equal(base.getFlag(game.system.id, "spellBarriers")[0].maximum, 30);

  const oneUpgrade = actor({ id: "shield-one-upgrade" });
  await resolveSpellCast({ actor: oneUpgrade, item, selectedUpgrades: [{ id: upgrade.id, applications: 1 }], targetTokens: [{ actor: oneUpgrade }], castingResult: { success: true } });
  assert.equal(oneUpgrade.getFlag(game.system.id, "spellBarriers")[0].maximum, 40);

  const twoUpgrades = actor({ id: "shield-two-upgrades" });
  await resolveSpellCast({ actor: twoUpgrades, item, selectedUpgrades: [{ id: upgrade.id, applications: 2 }], targetTokens: [{ actor: twoUpgrades }], castingResult: { success: true } });
  assert.equal(twoUpgrades.getFlag(game.system.id, "spellBarriers")[0].maximum, 50);

  const imported = importedSpell("Escudo arcano");
  assert.equal(imported.system.mechanics.upgrades[0].maxApplications, 0);
  const importedShield = actor({ id: "imported-shield-two-upgrades" });
  await resolveSpellCast({ actor: importedShield, item: imported, selectedUpgrades: [{ id: imported.system.mechanics.upgrades[0].id, applications: 2 }], targetTokens: [{ actor: importedShield }], castingResult: { success: true } });
  assert.equal(importedShield.getFlag(game.system.id, "spellBarriers")[0].maximum, 50, "o pack aplica duas melhorias importadas na barreira real");
});

test("Globo de Energia cobra 7 Mana e cada aprimoramento custa +5", () => {
  const item = {
    type: "magia",
    system: {
      manaCost: 7,
      mechanics: {
        targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" },
        upgrades: [{ id: "globe-upgrade", manaCost: 5, maxApplications: 0 }]
      }
    }
  };
  assert.equal(calculateSpellManaCost(item), 7);
  assert.equal(calculateSpellManaCost(item, [{ id: "globe-upgrade" }]), 12);
  assert.equal(calculateSpellManaCost(item, [{ id: "globe-upgrade", applications: 2 }]), 17);
  assert.equal(calculateSpellManaCost(item, [{ id: "globe-upgrade", applications: 5 }]), 32);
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

test("Eletrocutar importada aplica dano de toque e a operação de dano mantém sua execução real", async () => {
  reset();
  const target = actor({ id: "eletrocutar-target", hp: 30 });
  const item = importedSpell("Eletrocutar");
  rollTotals.push(9);
  await resolveSpellCast({ actor: actor({ id: "eletrocutar-caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(rollFormulas.includes("(1d12)"), true);
  assert.equal(target.system.resources.vida.value, 21);
  assert.equal(chatMessages.some(({ rolls }) => rolls?.length), true);
});

test("Trajetória acrescenta a fórmula escalada só quando o fluxo fornece espaços percorridos", async () => {
  reset();
  rollTotals.push(9, 3);
  const caster = actor({ id: "trajectory-caster" });
  const focus = {
    id: "trajectory-wand",
    type: "focoConjuracao",
    system: { equipped: true, characteristics: { trajetoria: { enabled: true, damageFormula: "+1" } } }
  };
  caster.items.contents.push(focus);
  const target = actor({ id: "trajectory-target" });
  const item = spell([{ id: "trajectory-fire", type: "damage", formula: "1d10", nature: "magical", damageType: "fogo" }]);
  item.system.mechanics.targeting = { type: "single", relation: "enemy", range: 0 };
  const targetToken = { id: "target-token", actor: target };
  const result = await resolveSpellCast({
    actor: caster,
    item,
    targetTokens: [targetToken],
    trajectoryDistances: { "target-token": 3 },
    castingResult: { success: true }
  });
  assert.deepEqual(rollFormulas, ["(1d10)", "+3"]);
  assert.equal(target.system.resources.vida.value, 18);
  assert.equal(result.effects[0].effects[0].trajectoryDistance, 3);
  assert.equal(chatMessages.some((message) => message.rolls?.length === 2), true);
});

test("Trajetória não infere distância a partir dos tokens no fluxo de conjuração", async () => {
  reset();
  rollTotals.push(9);
  const caster = actor({ id: "trajectory-caster-no-distance" });
  caster.items.contents.push({
    id: "trajectory-wand-no-distance",
    type: "focoConjuracao",
    system: { equipped: true, characteristics: { trajetoria: { enabled: true, damageFormula: "+1" } } }
  });
  const target = actor({ id: "trajectory-target-no-distance" });
  const item = spell([{ id: "trajectory-fire", type: "damage", formula: "1d10", nature: "magical", damageType: "fogo" }]);
  item.system.mechanics.targeting = { type: "single", relation: "enemy", range: 0 };
  await resolveSpellCast({ actor: caster, item, targetTokens: [{ id: "target-token", actor: target }], castingResult: { success: true } });
  assert.deepEqual(rollFormulas, ["(1d10)"]);
  assert.equal(target.system.resources.vida.value, 21);
});

test("Toque restaurador importada aplica cura e mantém o aprimoramento como dado selecionável", async () => {
  reset();
  const target = actor({ id: "restaurador-target", hp: 10 });
  target.system.resources.vida.max = 40;
  const item = importedSpell("Toque restaurador");
  rollTotals.push(9);
  await resolveSpellCast({ actor: actor({ id: "restaurador-caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 19);
  assert.equal(item.system.mechanics.upgrades[0].effects[0].formula, "1d4");
  assert.equal(chatMessages[0].content.includes("HealApplied"), true);
});

test("Estilhaçamento Terrestre importada aplica dano em área e mantém Esquiva pela metade", async () => {
  reset();
  const target = actor({ id: "estilhacamento-target", hp: 30 });
  const item = importedSpell("Estilhaçamento Terrestre");
  rollTotals.push(8);
  await resolveSpellCast({ actor: actor({ id: "estilhacamento-caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 22);
  assert.equal(rollFormulas.includes("(1d8)"), true);
});

test("Palavra reconfortante importada aplica bônus persistente e exibe a parte manual", async () => {
  reset();
  const caster = actor({ id: "palavra-caster" });
  const target = actor({ id: "palavra-target" });
  const item = importedSpell("Palavra reconfortante");
  const { SpellModifierService } = await import("../module/services/spell-modifier-service.mjs");
  await resolveSpellCast({ actor: caster, item, selectedUpgrades: [{ id: item.system.mechanics.upgrades[0].id }], targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.deepEqual(SpellModifierService.collectSpellSkillModifiers(target, "vontade").map(({ amount }) => amount), [2]);
  assert.ok(chatMessages.some(({ content }) => content.includes("ManualResolution") && content.includes("efeitos leves de medo")));
});

test("subefeito manual da Fogo indomável aparece no chat junto do dano executado", async () => {
  reset();
  const target = actor({ id: "fogo-indomavel-target", hp: 30 });
  const item = importedSpell("Fogo indomável");
  rollTotals.push(9);
  await resolveSpellCast({ actor: actor({ id: "fogo-indomavel-caster" }), item, targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 21);
  const manual = chatMessages.find(({ content }) => content.includes("ManualResolution"));
  assert.ok(manual);
  assert.match(manual.content, /avance mais 6 espaços/);
});

test("Incendiar importada executa dano periódico, resistência e condição no início do turno do alvo", async () => {
  reset();
  const target = actor({ id: "incendiar-target", hp: 30, fortitude: 50 });
  const item = importedSpell("Incendiar");
  const caster = actor({ id: "incendiar-caster" });
  await resolveSpellCast({ actor: caster, item, selectedUpgrades: [{ id: item.system.mechanics.upgrades[0].id }], targetTokens: [{ actor: target }], castingResult: { success: true } });
  assert.equal(target.system.resources.vida.value, 30, "não aplica o dano periódico no momento da conjuração");
  assert.equal(target.flags.spellPeriodicEffects[0].remainingTurns, 4, "o aprimoramento estruturado estende a duração do efeito periódico no alvo");
  rollTotals.push(99, 9);
  const combat = { id: "incendiar-combat", round: 1, turn: 1 };
  const combatant = { id: "incendiar-target-turn", actor: target, combat };
  await handleSpellTurnStart(combatant, { turnKey: "incendiar-combat:1:1:incendiar-target-turn" });
  assert.equal(target.system.resources.vida.value, 21);
  assert.equal(target.flags.conditions.queimado.active, true);
  assert.equal(calculateSpellManaCost(item, [{ id: item.system.mechanics.upgrades[0].id }]), item.system.manaCost + 4);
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

test("Onda de cura mantém a área móvel, cura cada aliado uma vez por turno e encerra após três turnos", async () => {
  reset();
  const previousCanvas = globalThis.canvas;
  const previousActors = game.actors;
  const caster = actor({ id: "onda-caster", hp: 30, name: "Curandeiro" });
  const ally = actor({ id: "onda-ally", hp: 10, name: "Aliado" });
  const enemy = actor({ id: "onda-enemy", hp: 10, name: "Inimigo" });
  const casterToken = { id: "onda-caster-token", actor: caster, document: { id: "onda-caster-token", x: 100, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 150, y: 150 } };
  const allyToken = { id: "onda-ally-token", actor: ally, document: { id: "onda-ally-token", x: 300, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 350, y: 150 } };
  const enemyToken = { id: "onda-enemy-token", actor: enemy, document: { id: "onda-enemy-token", x: 300, y: 100, width: 1, height: 1, disposition: -1 }, center: { x: 350, y: 150 } };
  caster.token = casterToken;
  const regions = { contents: [] };
  const scene = {
    uuid: "Scene.onda",
    regions,
    async createEmbeddedDocuments(type, entries) {
      assert.equal(type, "Region");
      const source = entries[0];
      const region = {
        id: "onda-region",
        uuid: "Scene.onda.Region.onda-region",
        flags: source.flags,
        shapes: source.shapes,
        active: true,
        getFlag(scope, key) { return this.flags[scope]?.[key] ?? null; },
        testPoint(point) {
          return Math.hypot(point.x - casterToken.center.x, point.y - casterToken.center.y) <= 300;
        },
        async delete() { regions.contents = regions.contents.filter((entry) => entry !== this); }
      };
      regions.contents.push(region);
      return [region];
    }
  };
  globalThis.canvas = {
    scene,
    grid: { size: 100, measurePath: ([first, second]) => ({ distance: Math.hypot(second.x - first.x, second.y - first.y) / 100 }) },
    dimensions: { distancePixels: 100 },
    tokens: { placeables: [casterToken, allyToken, enemyToken] }
  };
  game.actors = { contents: [caster, ally, enemy], get(id) { return this.contents.find((entry) => entry.id === id) ?? null; } };
  try {
    const item = importedSpell("Onda de cura");
    const result = await resolveSpellCast({
      actor: caster,
      item,
      selectedUpgrades: [{ id: item.system.mechanics.upgrades[0].id }],
      castingResult: { success: true, degree: "normalSuccess" }
    });
    const active = caster.flags.spellEffects[0];
    assert.equal(result.success, true);
    assert.equal(ally.system.resources.vida.value, 10, "a cura só ocorre no início do turno");
    assert.equal(enemy.system.resources.vida.value, 10, "inimigos não são curados");
    assert.equal(active.periodicEffects[0].formula, "(1d6)+(1d6)");
    assert.equal(active.durationRemaining, 3);

    const combat = { id: "onda-combat", round: 1, turn: 1, scene };
    const allyCombatant = { id: "onda-ally-combatant", actor: ally, token: { object: allyToken }, combat };
    await handleSpellTurnStart(allyCombatant, { turnKey: "onda-combat:1:1:onda-ally-combatant" });
    assert.equal(ally.system.resources.vida.value, 19);
    const rollsAfterFirstTurn = rollFormulas.length;
    await handleSpellTurnStart(allyCombatant, { turnKey: "onda-combat:1:1:onda-ally-combatant" });
    assert.equal(ally.system.resources.vida.value, 19);
    assert.equal(rollFormulas.length, rollsAfterFirstTurn, "a mesma chave não repete a cura");

    combat.turn = 2;
    await handleSpellTurnStart(allyCombatant, { turnKey: "onda-combat:1:2:onda-ally-combatant" });
    assert.equal(ally.system.resources.vida.value, 28);
    casterToken.document.x = 500;
    casterToken.center = { x: 550, y: 150 };
    allyToken.document.x = 700;
    allyToken.center = { x: 750, y: 150 };
    combat.turn = 3;
    await handleSpellTurnStart(allyCombatant, { turnKey: "onda-combat:1:3:onda-ally-combatant" });
    assert.equal(ally.system.resources.vida.value, 37, "a região acompanha o token do conjurador");

    const casterCombatant = { id: "onda-caster-combatant", actor: caster, token: { object: casterToken }, combat };
    for (const turn of [1, 2, 3]) await handleSpellTurnEnd(casterCombatant, { turnKey: `onda-combat:1:${turn}:onda-caster-combatant` });
    assert.equal(caster.flags.spellEffects.length, 0, "a instância é removida após três turnos");
    assert.equal(regions.contents.length, 0, "a região é removida junto com a magia");
  } finally {
    if (previousCanvas === undefined) delete globalThis.canvas;
    else globalThis.canvas = previousCanvas;
    if (previousActors === undefined) delete game.actors;
    else game.actors = previousActors;
  }
});
