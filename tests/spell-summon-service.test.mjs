import test from "node:test";
import assert from "node:assert/strict";

const previousGlobals = {
  game: globalThis.game,
  canvas: globalThis.canvas,
  foundry: globalThis.foundry,
  fromUuid: globalThis.fromUuid,
  Roll: globalThis.Roll
};

let sequence = 0;
const model = {
  id: "model",
  uuid: "Actor.model",
  documentName: "Actor",
  type: "npc",
  name: "Espírito de Fogo",
  async getTokenDocument(data) {
    return {
      ...data,
      width: 1,
      height: 1,
      toObject() { return { x: this.x, y: this.y, width: 1, height: 1, actorLink: false, flags: this.flags ?? {} }; }
    };
  }
};

const scene = {
  id: "scene",
  uuid: "Scene.scene",
  dimensions: { rect: { x: 0, y: 0, width: 1000, height: 1000 } },
  tokens: { contents: [], get(id) { return this.contents.find((token) => token.id === id); } },
  async createEmbeddedDocuments(type, data) {
    if (type !== "Token") return [];
    const created = data.map((entry) => ({ id: `token-${++sequence}`, uuid: `Scene.scene.Token.token-${sequence}`, ...entry, document: null }));
    for (const token of created) token.document = token;
    this.tokens.contents.push(...created);
    return created;
  },
  async deleteEmbeddedDocuments(type, ids) {
    if (type === "Token") this.tokens.contents = this.tokens.contents.filter((token) => !ids.includes(token.id));
  }
};

const combat = {
  id: "combat",
  started: true,
  scene,
  combatants: [],
  async createEmbeddedDocuments(type, entries) {
    if (type !== "Combatant") return [];
    const created = entries.map((entry) => ({ id: `combatant-${++sequence}`, ...entry, combat: this }));
    this.combatants.push(...created);
    return created;
  },
  async deleteEmbeddedDocuments(type, ids) {
    if (type === "Combatant") this.combatants = this.combatants.filter((entry) => !ids.includes(entry.id));
  }
};

function actor() {
  const caster = {
    id: "caster",
    uuid: "Actor.caster",
    name: "Conjurador",
    type: "personagem",
    flags: {},
    token: { document: { x: 100, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 150, y: 150 } },
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = value; }
  };
  caster.token.document.parent = scene;
  return caster;
}

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  actors: { contents: [], get(id) { return this.contents.find((entry) => entry.id === id) ?? null; } },
  scenes: { get: (id) => id === scene.id ? scene : null },
  combat
};
globalThis.canvas = {
  scene,
  grid: {
    size: 100,
    getSnappedPosition: (x, y) => ({ x: Math.round(x / 100) * 100, y: Math.round(y / 100) * 100 }),
    measurePath: ([source, target]) => ({ distance: Math.hypot(target.x - source.x, target.y - source.y) / 100 })
  },
  tokens: { placeables: [] }
};
globalThis.foundry = { utils: { randomID: () => `id-${++sequence}`, deepClone: (value) => structuredClone(value) } };
globalThis.fromUuid = async (uuid) => uuid === model.uuid ? model : null;
globalThis.Roll = class {
  constructor(formula) { this.formula = formula; this.total = formula === "1d6" ? 6 : 4; }
  async evaluate() { return this; }
};

const {
  normalizeSummonConfig,
  resolveSummonEffects,
  validateSummonModel,
  validateSummonPosition,
  createSummons,
  getActiveSummons,
  endSummonInvocation,
  reconcileDeletedToken,
  reconcileSummonsForCombat,
  processSummonTurnEnd,
  processSummonTurnStart
} = await import("../module/services/spell-summon-service.mjs");

test.after(() => {
  for (const [key, value] of Object.entries(previousGlobals)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

function config(overrides = {}) {
  return normalizeSummonConfig({ id: "orb", type: "summon", summon: { modelUuid: model.uuid, modelName: model.name, placement: "point", ...overrides } });
}

function mechanics(overrides = {}) {
  return { targeting: { rangeMode: "distance", range: 3, ...overrides } };
}

test("configuração de invocação usa defaults e combina aprimoramento por chave", () => {
  assert.equal(config().quantity, 1);
  assert.equal(config().mobility, "mobile");
  assert.equal(config().summonDurationTurns, 10);
  assert.equal(normalizeSummonConfig({ name: "Orbe Vital", summon: {} }).summonDurationTurns, 6);
  assert.equal(normalizeSummonConfig({ name: "Invocar Pesadelo", summon: {} }).summonDurationTurns, 10);
  const aura = config({ aura: { formula: "1d4" } }).aura;
  assert.equal(aura.trigger, "turnStart");
  assert.equal(aura.effectType, "heal");
  assert.equal(aura.oncePerTurn, true);
  const resolved = resolveSummonEffects([
    { id: "orb", type: "summon", summon: { key: "orb", modelUuid: model.uuid, quantity: 1, aura: { formula: "1d4" } } },
    { id: "upgrade", type: "summon", summon: { key: "orb", quantityIncrease: 1, aura: { formula: "1d6" } } }
  ]);
  assert.equal(resolved[0].quantity, 2);
  assert.equal(resolved[0].aura.formula, "1d6");
});

test("modelo precisa ser um Actor compatível", () => {
  assert.equal(validateSummonModel(null).code, "summonModelRequired");
  assert.equal(validateSummonModel({ documentName: "Item", type: "arma" }).code, "summonModelInvalid");
  assert.equal(validateSummonModel(model).valid, true);
});

test("posição respeita grade, espaço ocupado, alcance e toque", () => {
  const caster = actor();
  const point = validateSummonPosition({ actor: caster, mechanics: mechanics(), config: config(), point: { x: 400, y: 100 }, tokenData: { width: 1, height: 1 }, scene });
  assert.equal(point.valid, true);
  assert.equal(point.point.x, 400);
  assert.equal(validateSummonPosition({ actor: caster, mechanics: mechanics(), config: config(), point: { x: 100, y: 100 }, tokenData: { width: 1, height: 1 }, scene }).code, "summonPositionOccupied");
  assert.equal(validateSummonPosition({ actor: caster, mechanics: mechanics({ range: 2 }), config: config(), point: { x: 600, y: 100 }, tokenData: { width: 1, height: 1 }, scene }).code, "summonRangeExceeded");
  assert.equal(validateSummonPosition({ actor: caster, mechanics: mechanics({ rangeMode: "touch", range: 0 }), config: config(), point: { x: 400, y: 100 }, tokenData: { width: 1, height: 1 }, scene }).code, "summonRangeExceeded");
});

test("cria tokens nativos não vinculados, combatants e registro persistente sem alterar o modelo", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  const caster = actor();
  game.actors.contents = [caster];
  const sourceBefore = { id: model.id, uuid: model.uuid, name: model.name, type: model.type };
  const result = await createSummons({
    actor: caster,
    item: { id: "spell", uuid: "Item.orbe" },
    mechanics: mechanics(),
    effects: [{ id: "orb", type: "summon", summon: { ...config({ participateInCombat: true }), placement: "point" } }],
    instanceId: "spell-instance",
    duration: { unit: "turns", value: 6, remainingTurns: 6 },
    placement: { point: { x: 400, y: 100 } },
    scene,
    combat
  });
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].actorLink, false);
  assert.equal(result.combatants.length, 1);
  assert.equal(result.summons[0].durationRemaining, 6);
  assert.equal(getActiveSummons({ actor: caster })[0].spellUuid, "Item.orbe");
  assert.deepEqual({ id: model.id, uuid: model.uuid, name: model.name, type: model.type }, sourceBefore);
});

test("não cria Combatant quando Participa do combate está desmarcado", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  game.combat = combat;
  const caster = actor();
  game.actors.contents = [caster];
  const result = await createSummons({
    actor: caster,
    item: { id: "spell-no-combat" },
    mechanics: mechanics(),
    effects: [{ id: "orb", type: "summon", summon: config({ participateInCombat: false }) }],
    instanceId: "spell-no-combat",
    placement: { point: { x: 400, y: 100 } },
    scene,
    combat
  });
  assert.equal(result.tokens.length, 1);
  assert.equal(result.combatants.length, 0);
  assert.equal(combat.combatants.length, 0);
  assert.equal(result.summons[0].configuration.participateInCombat, false);
});

test("usa o TokenDocument recém-criado, evita duplicidade e mantém invocações independentes", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  game.combat = combat;
  const caster = actor();
  game.actors.contents = [caster];
  const first = await createSummons({ actor: caster, item: { id: "spell-a" }, mechanics: mechanics(), effects: [{ id: "a", type: "summon", summon: config({ participateInCombat: true }) }], instanceId: "a", placement: { point: { x: 400, y: 100 } }, scene, combat });
  const second = await createSummons({ actor: caster, item: { id: "spell-b" }, mechanics: mechanics(), effects: [{ id: "b", type: "summon", summon: config({ participateInCombat: true }) }], instanceId: "b", placement: { point: { x: 300, y: 100 } }, scene, combat });
  await reconcileSummonsForCombat(combat, { actors: [caster] });
  assert.equal(combat.combatants.length, 2);
  assert.deepEqual(new Set(combat.combatants.map((combatant) => combatant.tokenId)), new Set([first.tokens[0].id, second.tokens[0].id]));
  assert.equal(first.summons[0].combatantIds.length, 1);
  assert.equal(second.summons[0].combatantIds.length, 1);
});

test("preserva a participação sem combate e adiciona uma única vez quando ele é criado", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  game.combat = null;
  const caster = actor();
  game.actors.contents = [caster];
  const result = await createSummons({
    actor: caster,
    item: { id: "spell-pending" },
    mechanics: mechanics(),
    effects: [{ id: "pending", type: "summon", summon: config({ participateInCombat: true }) }],
    instanceId: "spell-pending",
    placement: { point: { x: 400, y: 100 } },
    scene
  });
  assert.equal(result.tokens.length, 1);
  assert.equal(result.combatants.length, 0);
  assert.equal(result.summons[0].configuration.participateInCombat, true);
  combat.scene = scene;
  game.combat = combat;
  await reconcileSummonsForCombat(combat, { actors: [caster] });
  await reconcileSummonsForCombat(combat, { actors: [caster] });
  assert.equal(combat.combatants.length, 1);
  assert.equal(combat.combatants[0].tokenId, result.tokens[0].id);
  assert.equal(getActiveSummons({ actor: caster })[0].combatantIds.length, 1);
});

test("inicia a duração pendente no combate e encerra a invocação ao completar os turnos", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  combat.round = 1;
  combat.turn = 0;
  game.combat = null;
  const caster = actor();
  game.actors.contents = [caster];
  const result = await createSummons({
    actor: caster,
    item: { id: "spell-duration" },
    mechanics: mechanics(),
    effects: [{ id: "duration", type: "summon", summon: config({ participateInCombat: true, summonDurationTurns: 2 }) }],
    instanceId: "spell-duration",
    placement: { point: { x: 400, y: 100 } },
    scene,
    combat: null
  });
  assert.equal(result.summons[0].summonDurationCombatId, null);
  combat.started = true;
  game.combat = combat;
  await reconcileSummonsForCombat(combat, { actors: [caster] });
  let record = getActiveSummons({ actor: caster })[0];
  assert.equal(record.summonDurationCombatId, combat.id);
  assert.equal(record.summonDurationRound, 1);
  assert.equal(record.summonDurationTurn, 0);
  assert.equal(combat.combatants.length, 1);

  const combatant = { id: "turn-0", combat };
  assert.equal(await processSummonTurnEnd({ combatant, turnKey: "combat:1:0:turn-0" }), false);
  combat.turn = 1;
  assert.equal(await processSummonTurnEnd({ combatant, turnKey: "combat:1:1:turn-1" }), true);
  record = getActiveSummons({ actor: caster })[0];
  assert.equal(record.summonDurationRemaining, 1);
  assert.equal(scene.tokens.contents.length, 1);
  combat.turn = 2;
  assert.equal(await processSummonTurnEnd({ combatant, turnKey: "combat:1:2:turn-2" }), true);
  assert.equal(getActiveSummons({ actor: caster }).length, 0);
  assert.equal(scene.tokens.contents.length, 0);
  assert.equal(combat.combatants.length, 0);
});

test("remove o Combatant correspondente ao encerrar ou destruir a invocação", async () => {
  sequence = 0;
  scene.tokens.contents = [];
  combat.combatants = [];
  game.combat = combat;
  const caster = actor();
  game.actors.contents = [caster];
  const ended = await createSummons({ actor: caster, item: { id: "spell-ended" }, mechanics: mechanics(), effects: [{ id: "ended", type: "summon", summon: config({ participateInCombat: true }) }], instanceId: "ended", placement: { point: { x: 400, y: 100 } }, scene, combat });
  await endSummonInvocation({ actor: caster, invocationId: ended.summons[0].id, reason: "dismissed", combat });
  assert.equal(combat.combatants.length, 0);

  const destroyed = await createSummons({ actor: caster, item: { id: "spell-destroyed" }, mechanics: mechanics(), effects: [{ id: "destroyed", type: "summon", summon: config({ participateInCombat: true }) }], instanceId: "destroyed", placement: { point: { x: 400, y: 100 } }, scene, combat });
  assert.equal(combat.combatants.length, 1);
  await reconcileDeletedToken(destroyed.tokens[0]);
  assert.equal(combat.combatants.length, 0);
  assert.equal(getActiveSummons({ actor: caster }).some((record) => record.id === destroyed.summons[0].id), false);
});

test("invocações simultâneas permanecem independentes e o encerramento remove token e combatant", async () => {
  scene.tokens.contents = [];
  const caster = actor();
  game.actors.contents = [caster];
  const first = await createSummons({ actor: caster, item: { id: "spell-a" }, mechanics: mechanics(), effects: [{ id: "a", type: "summon", summon: config() }], instanceId: "a", placement: { point: { x: 400, y: 100 } }, scene, combat: null });
  const second = await createSummons({ actor: caster, item: { id: "spell-b" }, mechanics: mechanics(), effects: [{ id: "b", type: "summon", summon: config() }], instanceId: "b", placement: { point: { x: 300, y: 100 } }, scene, combat: null });
  assert.notEqual(first.summons[0].id, second.summons[0].id);
  await endSummonInvocation({ actor: caster, invocationId: first.summons[0].id, reason: "dismissed", combat: null });
  assert.equal(getActiveSummons({ actor: caster }).length, 1);
  assert.equal(scene.tokens.contents.some((token) => token.id === second.tokens[0].id), true);
});

test("remoção manual reconcilia apenas a instância do token removido", async () => {
  scene.tokens.contents = [];
  const caster = actor();
  game.actors.contents = [caster];
  const result = await createSummons({ actor: caster, item: { id: "spell" }, mechanics: mechanics({ range: 6 }), effects: [{ id: "orb", type: "summon", summon: { ...config(), quantity: 2 } }], instanceId: "multi", placement: { point: { x: 300, y: 100 } }, scene, combat: null });
  const record = await reconcileDeletedToken({ ...scene.tokens.contents.find((token) => token.id === result.summons[0].tokenIds[0]), flags: {} });
  assert.equal(record, false);
  const token = { id: result.summons[0].tokenIds[0], uuid: result.summons[0].tokenUuids[0], flags: { [game.system.id]: { spellSummon: { invocationId: result.summons[0].id, casterUuid: caster.uuid, casterId: caster.id } } } };
  const updated = await reconcileDeletedToken(token);
  assert.equal(updated.tokenIds.length, 1);
  assert.equal(getActiveSummons({ actor: caster }).length, 1);
});

test("aura de cura adjacente aplica uma vez no turno e usa a fórmula configurada", async () => {
  const caster = actor();
  const target = { id: "ally", system: { resources: { vida: { value: 10 } } } };
  const targetToken = { actor: target, document: { x: 300, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 350, y: 150 } };
  const summonToken = { id: "orb-token", actor: model, document: { x: 400, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 450, y: 150 } };
  scene.tokens.contents = [summonToken];
  game.actors.contents = [caster];
  caster.flags.spellSummons = [{ id: "orb-instance", instanceId: "spell", state: "active", sceneId: scene.id, tokenIds: [summonToken.id], configuration: { aura: { trigger: "turnStart", effectType: "heal", formula: "1d6", distance: 1, oncePerTurn: true } }, auraLastTurnKeys: {} }];
  const combatant = { id: "target-combatant", actor: target, token: { object: targetToken }, combat: { id: "combat", round: 1, turn: 1, scene } };
  const healMessages = [];
  const applyHeal = async (actorToHeal, amount) => { actorToHeal.system.resources.vida.value += amount; };
  assert.equal(await processSummonTurnStart({ combatant, applyHeal, sendHeal: (payload) => healMessages.push(payload) }), true);
  assert.equal(target.system.resources.vida.value, 16);
  assert.equal(healMessages[0].formula, "1d6");
  assert.equal(healMessages[0].rolled, 6);
  assert.equal(healMessages[0].healing, undefined);
  assert.equal(await processSummonTurnStart({ combatant, applyHeal }), false);
});

test("aura cura cada aliado adjacente uma vez, ignora inimigos e permite nova cura no turno seguinte", async () => {
  const caster = actor();
  const ally = { id: "ally-2", system: { resources: { vida: { value: 10 } } } };
  const allySecond = { id: "ally-3", system: { resources: { vida: { value: 10 } } } };
  const enemy = { id: "enemy", system: { resources: { vida: { value: 10 } } } };
  const outside = { id: "outside", system: { resources: { vida: { value: 10 } } } };
  const orbToken = { id: "orb-token-2", actor: model, document: { x: 400, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 450, y: 150 } };
  const allyToken = { actor: ally, document: { id: "ally-token", x: 500, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 550, y: 150 } };
  const allySecondToken = { actor: allySecond, document: { id: "ally-second-token", x: 300, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 350, y: 150 } };
  const enemyToken = { actor: enemy, document: { id: "enemy-token", x: 500, y: 100, width: 1, height: 1, disposition: -1 }, center: { x: 550, y: 150 } };
  const outsideToken = { actor: outside, document: { id: "outside-token", x: 200, y: 100, width: 1, height: 1, disposition: 1 }, center: { x: 250, y: 150 } };
  scene.tokens.contents = [orbToken];
  game.actors.contents = [caster];
  caster.flags.spellSummons = [{
    id: "orb-instance-2", instanceId: "spell-2", state: "active", sceneId: scene.id, tokenIds: [orbToken.id],
    configuration: { aura: { trigger: "turnStart", effectType: "heal", formula: "1d4", distance: 1, oncePerTurn: true } },
    auraLastTurnKeys: {}
  }];
  const combat = { id: "combat-2", round: 1, turn: 1, scene };
  const applyHeal = async (actorToHeal, amount) => { actorToHeal.system.resources.vida.value += amount; };
  const allyCombatant = { id: "ally-combatant", actor: ally, token: { object: allyToken }, combat };
  const allySecondCombatant = { id: "ally-second-combatant", actor: allySecond, token: { object: allySecondToken }, combat };
  const enemyCombatant = { id: "enemy-combatant", actor: enemy, token: { object: enemyToken }, combat };
  const outsideCombatant = { id: "outside-combatant", actor: outside, token: { object: outsideToken }, combat };
  assert.equal(await processSummonTurnStart({ combatant: allyCombatant, applyHeal }), true);
  assert.equal(ally.system.resources.vida.value, 14);
  assert.equal(await processSummonTurnStart({ combatant: allySecondCombatant, applyHeal }), true);
  assert.equal(allySecond.system.resources.vida.value, 14);
  assert.equal(await processSummonTurnStart({ combatant: allyCombatant, applyHeal }), false);
  assert.equal(await processSummonTurnStart({ combatant: enemyCombatant, applyHeal }), false);
  assert.equal(enemy.system.resources.vida.value, 10);
  assert.equal(await processSummonTurnStart({ combatant: outsideCombatant, applyHeal }), false);
  assert.equal(outside.system.resources.vida.value, 10);
  combat.turn = 1;
  assert.equal(await processSummonTurnStart({ combatant: allyCombatant, applyHeal }), false);
  assert.equal(ally.system.resources.vida.value, 14);
  combat.turn = 2;
  assert.equal(await processSummonTurnStart({ combatant: allyCombatant, applyHeal }), true);
  assert.equal(ally.system.resources.vida.value, 18);
});
