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
    this.total = rollTotals.shift() ?? 9;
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

const { resolveSpellCast, resolveDefenseConsequence } = await import("../module/services/spell-casting-service.mjs");

function actor({ id: actorId, hp = 30, armor = [], name = actorId, fortitude = 50 } = {}) {
  return {
    id: actorId, uuid: `Actor.${actorId}`, name, type: "npc",
    items: { contents: armor },
    system: { resources: { vida: { value: hp } }, fortitude },
    getFlag() { return null; },
    async setFlag() {},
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
