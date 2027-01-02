import test from "node:test";
import assert from "node:assert/strict";

import {
  beginSpellAttempt,
  buildSpellDamageParts,
  calculateSpellManaCost,
  normalizeSpellMechanics,
  resolveDefenseConsequence,
  spellDefenseTestSuccess,
  resolveSpellCastingSkill,
  validateSpellTargets,
  validateSpellConditionKeys,
  validateSpellCast
} from "../module/services/spell-casting-service.mjs";
import { requestSpellDefense } from "../module/services/combat-attack-service.mjs";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  i18n: { localize: (key) => key, format: (key) => key }
};

function actor({ mana = 20, school = "evocacao", skill = 50 } = {}) {
  return {
    id: "caster",
    uuid: "Actor.caster",
    type: "personagem",
    name: "Conjurador",
    system: {
      attributes: {
        magia: { skills: { [school]: skill } },
        fisico: { value: 0, skills: { fortitude: 10 } },
        mental: { value: 0, skills: {} },
        social: { value: 0, skills: {} },
        combate: { value: 0, skills: {} }
      },
      resources: { mana: { value: mana } },
      actions: { max: 1 }
    },
    async update(data) { this.system.resources.mana.value = data["system.resources.mana.value"]; },
    testUserPermission() { return true; }
  };
}

function spell({ manaCost = 6, concentration = false, upgrades = [] } = {}) {
  return {
    id: "spell",
    uuid: "Item.spell",
    type: "magia",
    name: "Bola de Fogo",
    system: {
      school: "evocacao",
      manaCost,
      mechanics: {
        targeting: { type: "area", range: 6, areaSize: 3 },
        defense: { type: "esquivar", successOutcome: "halfDamage" },
        concentration: { required: concentration, turns: concentration ? 4 : 0 },
        effects: [{ type: "damage", formula: "2d6", nature: "magical", damageType: "fogo" }],
        upgrades
      }
    }
  };
}

test("custo de Mana inclui aplicações limitadas de aprimoramentos", () => {
  const item = spell({ upgrades: [{ id: "alcance", manaCost: 5, maxApplications: 2, effects: [] }] });
  assert.equal(calculateSpellManaCost(item, [{ id: "alcance", applications: 2 }]), 16);
  assert.equal(calculateSpellManaCost(item, [{ id: "alcance", applications: 4 }]), 16);
});

test("validação aplica Eficiência somente ao foco embutido equipado nas duas mãos", () => {
  const caster = actor({ mana: 4 });
  const staff = {
    id: "staff",
    type: "focoConjuracao",
    system: { equipped: true, characteristics: { eficiencia: { enabled: true, manaReduction: 2 } } }
  };
  caster.items = { contents: [staff] };
  caster.system.hands = { mainHand: staff.id, offHand: staff.id };
  const result = validateSpellCast({ actor: caster, item: spell(), validateTargets: false });
  assert.equal(result.valid, true);
  assert.equal(result.cost, 4);
  assert.equal(spell().system.manaCost, 6);
  caster.system.hands.offHand = "weapon";
  assert.equal(validateSpellCast({ actor: caster, item: spell(), validateTargets: false }).code, "insufficientMana");
});

test("a conjuração exige seleção explícita quando há vários focos e aplica somente o selecionado", () => {
  const caster = actor();
  const first = { id: "first", type: "focoConjuracao", system: { equipped: true, characteristics: { eficiencia: { enabled: true, manaReduction: 1 } } } };
  const second = { id: "second", type: "focoConjuracao", system: { equipped: true, characteristics: { eficiencia: { enabled: true, manaReduction: 2 } } } };
  caster.items = { contents: [first, second] };
  caster.system.hands = { mainHand: second.id, offHand: second.id };

  assert.equal(validateSpellCast({ actor: caster, item: spell(), validateTargets: false }).code, "multipleEquippedFoci");
  assert.equal(validateSpellCast({ actor: caster, item: spell(), selectedFocusId: first.id, validateTargets: false }).cost, 6);
  const selected = validateSpellCast({ actor: caster, item: spell(), selectedFocusId: second.id, validateTargets: false });
  assert.equal(selected.valid, true);
  assert.equal(selected.cost, 4);
  assert.equal(selected.focusId, second.id);
});

test("Persistência chega ao resolver como duração derivada sem gravar no Item de magia", () => {
  const caster = actor();
  const focus = {
    id: "ring",
    type: "focoConjuracao",
    system: { equipped: true, characteristics: { persistencia: { enabled: true, durationTurns: 1 } } }
  };
  caster.items = { contents: [focus] };
  const item = spell();
  item.system.mechanics.durationUnit = "turns";
  item.system.mechanics.durationTurns = 2;
  const validation = validateSpellCast({ actor: caster, item, validateTargets: false });
  assert.equal(validation.mechanics.durationTurns, 3);
  assert.equal(item.system.mechanics.durationTurns, 2);
});

test("alcance não numérico não herda distância antiga e duração manual não conta turnos", () => {
  const item = spell();
  item.system.mechanics.targeting.rangeMode = "touch";
  item.system.mechanics.durationUnit = "minutes";
  item.system.mechanics.durationTurns = 4;
  const mechanics = normalizeSpellMechanics(item);
  assert.equal(mechanics.targeting.range, 0);
  assert.equal(mechanics.durationTurns, 0);
});

test("magia antiga mantém duração em turnos mesmo antes da migração do GM", () => {
  const item = spell();
  item._source = { system: { mechanics: { durationTurns: 4 } } };
  item.system.mechanics.durationUnit = "instant";
  item.system.mechanics.durationTurns = 4;
  assert.equal(normalizeSpellMechanics(item).durationTurns, 4);
});

test("validação bloqueia segunda concentração antes dos recursos", () => {
  const caster = actor();
  caster.getFlag = () => ({ active: true, instanceId: "old" });
  const result = validateSpellCast({ actor: caster, item: spell({ concentration: true }) });
  assert.equal(result.valid, false);
  assert.equal(result.code, "alreadyConcentrating");
});

test("validação aceita magia sem concentração durante outra concentração", () => {
  const caster = actor();
  caster.getFlag = () => ({ active: true, instanceId: "old" });
  const result = validateSpellCast({ actor: caster, item: spell(), targetTokens: [{ actor: { id: "target" } }] });
  assert.equal(result.valid, true);
});

test("condição desconhecida bloqueia a tentativa antes de Mana e ação", async () => {
  const caster = actor({ mana: 20 });
  const item = spell();
  item.system.mechanics.effects = [{ id: "unknown-condition", type: "conditionAdd", conditionKey: "Queimada" }];
  const validation = validateSpellCast({ actor: caster, item, targetTokens: [{ actor: { id: "target" } }] });
  assert.equal(validation.valid, false);
  assert.equal(validation.code, "invalidCondition");
  assert.equal(validation.invalidConditions[0].conditionKey, "Queimada");
  await assert.rejects(() => beginSpellAttempt({ actor: caster, item, targetTokens: [{ actor: { id: "target" } }] }), (error) => error.code === "invalidCondition");
  assert.equal(caster.system.resources.mana.value, 20);
});

test("IDs legados e labels localizados viram o mesmo ID canônico", () => {
  const previous = game.i18n.localize;
  game.i18n.localize = (key) => key === "CMET.Conditions.Burning" ? "Queimado" : key;
  try {
    const mechanics = { effects: [{ type: "conditionAdd", conditionKey: "Queimadura" }, { type: "conditionRemove", conditionKey: "QUEIMADO" }], upgrades: [] };
    assert.deepEqual(validateSpellConditionKeys(mechanics), { valid: true, invalid: [] });
  } finally {
    game.i18n.localize = previous;
  }
});

test("teste de personagem usa a perícia da escola", () => {
  const result = resolveSpellCastingSkill(actor(), spell());
  assert.deepEqual({ kind: result.kind, skillKey: result.skillKey, baseValue: result.baseValue }, { kind: "skill", skillKey: "evocacao", baseValue: 50 });
});

test("Evocação usa a operação de dano configurada sem valores fixos", () => {
  const item = spell();
  item.system.mechanics.targeting = { type: "single", relation: "enemy", rangeMode: "distance", range: 5 };
  item.system.mechanics.defense = { type: "fortitude", successOutcome: "avoid" };
  item.system.mechanics.effects = [{ id: "evocacao-dano", type: "damage", formula: "3d4+1", nature: "magical", damageType: "raio" }];

  assert.equal(item.system.school, "evocacao");
  assert.deepEqual(buildSpellDamageParts(item.system.mechanics.effects), [{
    name: "",
    nature: "magical",
    type: "raio",
    formula: "(3d4+1)"
  }]);
  assert.equal(validateSpellCast({ actor: actor(), item, targetTokens: [{ actor: actor({ id: "target" }) }] }).valid, true);
});

test("alvo único exige um Actor válido, respeita a relação e rejeita o conjurador", () => {
  const caster = actor();
  const mechanics = { targeting: { type: "single", relation: "enemy", range: 0 } };
  const target = { actor: actor({ id: "target" }) };

  assert.equal(validateSpellTargets({ actor: caster, mechanics, targetTokens: [target] }).valid, true);
  assert.equal(validateSpellTargets({ actor: caster, mechanics, targetTokens: [] }).code, "invalidTargets");
  assert.equal(validateSpellTargets({ actor: caster, mechanics, targetTokens: [{ actor: caster }] }).code, "invalidTargets");
  assert.equal(validateSpellTargets({ actor: caster, mechanics, targetTokens: [{ id: "without-actor" }] }).code, "invalidTargets");
});

test("alcance de magia de alvo único é medido em espaços", () => {
  const previousCanvas = globalThis.canvas;
  const caster = actor();
  const targetActor = actor({ id: "far-target" });
  caster.token = { document: { x: 0, y: 0, width: 1, height: 1 } };
  const target = { actor: targetActor, document: { x: 500, y: 0, width: 1, height: 1 } };
  globalThis.canvas = { grid: { size: 100 }, tokens: { placeables: [caster.token] } };
  try {
    const result = validateSpellTargets({
      actor: caster,
      mechanics: { targeting: { type: "single", relation: "enemy", range: 3 } },
      targetTokens: [target]
    });
    assert.equal(result.valid, false);
    assert.equal(result.code, "rangeExceeded");
  } finally {
    if (previousCanvas === undefined) delete globalThis.canvas;
    else globalThis.canvas = previousCanvas;
  }
});

test("NPC usa o atributo simplificado ataqueMagico", () => {
  const npc = { ...actor(), type: "npc", system: { ataqueMagico: 65, resources: { mana: { value: 20 } }, actions: { max: 1 } } };
  const result = resolveSpellCastingSkill(npc, spell());
  assert.deepEqual({ kind: result.kind, skillKey: result.skillKey, baseValue: result.baseValue }, { kind: "attribute", skillKey: "ataqueMagico", baseValue: 65 });
});

test("conjuração iniciada consome Mana mesmo antes de um resultado de falha", async () => {
  const caster = actor();
  const result = await beginSpellAttempt({ actor: caster, item: spell(), targetTokens: [{ actor: { id: "target" } }] });
  assert.equal(result.cost, 6);
  assert.equal(caster.system.resources.mana.value, 14);
});

test("invocação sem Actor-modelo válido é bloqueada antes de consumir Mana", async () => {
  const caster = actor();
  const item = spell();
  item.id = "missing-model-spell";
  item.uuid = "Item.missing-model-spell";
  item.system.mechanics.targeting = { type: "point", rangeMode: "distance", range: 3 };
  item.system.mechanics.effects = [{ id: "summon", type: "summon", summon: { modelUuid: "Actor.missing" } }];
  await assert.rejects(
    () => beginSpellAttempt({ actor: caster, item }),
    (error) => error.code === "summonModelRequired"
  );
  assert.equal(caster.system.resources.mana.value, 20);
});

test("defesa configurada como metade reduz somente o multiplicador", () => {
  const result = resolveDefenseConsequence({
    castingResult: { success: true, degree: "normalSuccess", selectedRoll: 40 },
    defenseResult: { success: true, degree: "normalSuccess", selectedRoll: 20, skillKey: "esquivar" },
    outcome: "halfDamage"
  });
  assert.equal(result.prevented, false);
  assert.equal(result.multiplier, 0.5);
});

test("teste de defesa vinculado representa a disputa final, não só uma rolagem individual bem-sucedida", () => {
  assert.equal(spellDefenseTestSuccess({ defenseResult: { success: true }, defenseSucceeded: false }), false);
  assert.equal(spellDefenseTestSuccess({ defenseResult: { success: false }, defenseSucceeded: true }), true);
  assert.equal(spellDefenseTestSuccess({ defenseResult: { success: true } }), true);
  assert.equal(spellDefenseTestSuccess({ defenseResult: null }), null);
});

test("reação mágica sem ação reservada não abre defesa nem consome ação", async () => {
  const target = actor({ id: "defender" });
  const combatant = {
    id: "combatant-defender",
    actor: target,
    getFlag: () => ({ current: 1, reserved: 0, turnKey: "turn" })
  };
  const result = await requestSpellDefense({
    targetCombatant: combatant,
    targetActor: target,
    caster: actor({ id: "caster" }),
    item: spell([]),
    allowedDefenses: ["esquivar"]
  });
  assert.equal(result.reason, "noReserved");
  assert.equal(result.choice, "none");
});

test("diálogo de reação mostra somente as defesas permitidas pela magia", async () => {
  let dialogOptions;
  const previousFoundry = globalThis.foundry;
  const previousUsers = globalThis.game.users;
  const previousUser = globalThis.game.user;
  globalThis.game.users = [{ id: "player", active: true, isGM: false }];
  globalThis.game.user = { id: "player" };
  globalThis.foundry = {
    utils: { escapeHTML: (value) => String(value), randomID: () => "defense-request" },
    applications: { api: { DialogV2: class {
      constructor(options) { dialogOptions = options; }
      addEventListener() {}
      async render() { await dialogOptions.submit("none"); }
    } } }
  };
  try {
    const target = actor({ id: "defender" });
    const combatant = {
      id: "combatant-defender",
      actor: target,
      getFlag: () => ({ current: 0, reserved: 1, turnKey: "turn" })
    };
    const result = await requestSpellDefense({
      targetCombatant: combatant,
      targetActor: target,
      caster: actor({ id: "caster" }),
      item: spell([]),
      allowedDefenses: ["esquivar"]
    });
    assert.deepEqual(dialogOptions.buttons.map(({ action }) => action), ["dodge", "none"]);
    assert.equal(result.reason, "noDefense");
  } finally {
    if (previousUsers === undefined) delete globalThis.game.users;
    else globalThis.game.users = previousUsers;
    if (previousUser === undefined) delete globalThis.game.user;
    else globalThis.game.user = previousUser;
    if (previousFoundry === undefined) delete globalThis.foundry;
    else globalThis.foundry = previousFoundry;
  }
});
