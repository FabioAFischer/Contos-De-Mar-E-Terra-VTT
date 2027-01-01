import test from "node:test";
import assert from "node:assert/strict";

const listeners = new Map();
globalThis.game = {
  user: { id: "owner", isGM: false },
  users: [{ id: "owner", active: true, isGM: false }],
  system: { id: "contos-de-mar-e-terra" },
  combat: null
};
globalThis.Hooks = {
  on(name, callback) {
    const handlers = listeners.get(name) ?? [];
    handlers.push(callback);
    listeners.set(name, handlers);
  },
  callAll(name, ...args) {
    for (const callback of listeners.get(name) ?? []) callback(...args);
  }
};

const {
  normalizeAttackTriggerContext,
  normalizeDefenseTriggerContext,
  normalizeMovementTriggerContext,
  normalizeTargetSelectionContext,
  registerAbilityTriggerContextHooks
} = await import("../module/services/ability-trigger-context-service.mjs");
const { DA_TRIGGER_EVENTS } = await import("../module/config/ability-da-config.mjs");

function actor(id) {
  return { id, uuid: `Actor.${id}`, testUserPermission: () => true };
}

function token(id, owner) {
  return { id, uuid: `Scene.scene.Token.${id}`, actor: owner };
}

test("ataque normaliza acerto e falha com ID e alvos separados", () => {
  const attacker = actor("attacker");
  const first = token("first", actor("first-actor"));
  const second = token("second", actor("second-actor"));
  const hit = normalizeAttackTriggerContext({ attackId: "attack-1", actor: attacker, attackerToken: token("source", attacker), attack: { success: true }, targetTokens: [first, second], effectiveHitTargets: [first] });
  assert.equal(hit.trigger, "attackHit");
  assert.equal(hit.eventId, "attack-1");
  assert.deepEqual(hit.targetTokens, [first]);
  assert.deepEqual(hit.targetActors, [first.actor]);

  const miss = normalizeAttackTriggerContext({ attackId: "attack-2", actor: attacker, attack: { success: false }, targetTokens: [first, second], effectiveHitTargets: [] });
  assert.equal(miss.trigger, "attackMiss");
  assert.deepEqual(miss.targetTokens, [first, second]);
});

test("defesa usa o resultado final da disputa para distinguir vitória e derrota", () => {
  const defender = actor("defender");
  const attacker = actor("attacker");
  const defenderToken = token("defender-token", defender);
  const attackerToken = token("attacker-token", attacker);
  const base = { eventType: "attackDefenseResolved", phase: "afterDamage", eventId: "attack-3:defender", defenderActor: defender, defenderToken, attackerToken, attackRoll: { success: true }, defenseRoll: { success: true } };
  assert.equal(normalizeDefenseTriggerContext({ ...base, defenseType: "block", comparisonResult: { winner: "defense" } }).trigger, "defenseBlockWon");
  assert.equal(normalizeDefenseTriggerContext({ ...base, defenseType: "block", comparisonResult: { winner: "attack" } }).trigger, "defenseBlockLost");
  assert.equal(normalizeDefenseTriggerContext({ ...base, defenseType: "dodge", comparisonResult: { winner: "defense" } }).trigger, "defenseDodgeWon");
  assert.equal(normalizeDefenseTriggerContext({ ...base, defenseType: "dodge", comparisonResult: { winner: "attack" } }).trigger, "defenseDodgeLost");
  assert.equal(normalizeDefenseTriggerContext({ ...base, defenseType: "dodge", comparisonResult: { winner: "tie" } }), null);
});

test("movimento possui ID estável e seleção de alvo não dispara sem correlação de ação", () => {
  const mover = actor("mover");
  const moverToken = token("mover-token", mover);
  const movement = normalizeMovementTriggerContext(moverToken, { id: "movement-4", origin: { x: 0, y: 0 }, destination: { x: 1, y: 0 } }, { type: "move" }, "owner", { voluntary: true });
  assert.equal(movement.trigger, "tokenMoved");
  assert.equal(movement.eventId, `${moverToken.uuid}:movement-4`);
  assert.equal(movement.result.voluntary, true);

  const selected = normalizeTargetSelectionContext({ id: "owner" }, moverToken, true);
  assert.equal(selected.trigger, "targetSelected");
  assert.equal(selected.dispatchable, false);
  assert.equal(selected.eventId, null);
});

test("mudança de turno emite contexto normalizado do combatente atual", () => {
  registerAbilityTriggerContextHooks();
  const received = [];
  Hooks.on("cmetAbilityTriggerContext", (event) => received.push(event));
  const currentActor = actor("turn-owner");
  const currentToken = token("turn-token", currentActor);
  const combatant = { id: "combatant-1", actor: currentActor, token: currentToken };
  const combat = { id: "combat-1", combatants: { get: (id) => id === combatant.id ? combatant : null } };
  Hooks.callAll("combatTurnChange", combat, { round: 1, turn: 0, combatantId: null }, { round: 1, turn: 0, combatantId: combatant.id });
  const event = received.find((entry) => entry.trigger === "combatStart");
  assert.ok(event);
  assert.equal(event.actor, currentActor);
  assert.equal(event.token, currentToken);
  assert.ok(event.eventId);
  assert.equal(event.dispatchable, true);
});

test("bridge publica ataque, defesa, movimento voluntário e todos os gatilhos de turno", () => {
  const received = [];
  Hooks.on("cmetAbilityTriggerContext", (event) => received.push(event));
  registerAbilityTriggerContextHooks();
  const attacker = actor("bridge-attacker");
  const defender = actor("bridge-defender");
  const attackerToken = token("bridge-attacker-token", attacker);
  const defenderToken = token("bridge-defender-token", defender);
  Hooks.callAll("cmetAttackConfirmed", { attackId: "bridge-hit", actor: attacker, attackerToken, attack: { success: true }, targetTokens: [defenderToken], effectiveHitTargets: [defenderToken] });
  Hooks.callAll("cmetAttackConfirmed", { attackId: "bridge-miss", actor: attacker, attackerToken, attack: { success: false }, targetTokens: [defenderToken], effectiveHitTargets: [] });
  Hooks.callAll("cmetCombatDefenseResolved", { eventType: "attackDefenseResolved", eventId: "bridge-defense", phase: "afterDamage", defenderActor: defender, defenderToken, attackerToken, defenseType: "dodge", comparisonResult: { winner: "defense" }, attackRoll: { success: true }, defenseRoll: { success: true } });
  Hooks.callAll("moveToken", defenderToken, { id: "forced-move", forced: true });
  Hooks.callAll("moveToken", defenderToken, { id: "voluntary-move", origin: { x: 0, y: 0 }, destination: { x: 1, y: 0 } });

  const combatants = new Map([
    ["first", { id: "first", actor: attacker, token: attackerToken }],
    ["second", { id: "second", actor: defender, token: defenderToken }]
  ]);
  const combat = { id: "bridge-combat", combatants };
  Hooks.callAll("combatTurnChange", combat, { round: 1, turn: 0, combatantId: "first" }, { round: 1, turn: 1, combatantId: "second" });
  Hooks.callAll("combatTurnChange", combat, { round: 1, turn: 1, combatantId: "second" }, { round: 2, turn: 0, combatantId: "first" });

  const triggers = received.map(({ trigger }) => trigger);
  for (const trigger of ["attackHit", "attackMiss", "defenseDodgeWon", "tokenMoved", "turnEnd", "turnStart", "roundStart"]) assert.ok(triggers.includes(trigger), trigger);
  assert.equal(received.filter(({ trigger }) => trigger === "tokenMoved").length, 1, "movimento forçado não é despachado");
});

test("ficha DA oferece os gatilhos normalizados e omite seleção sem evento executável", () => {
  const available = new Set(DA_TRIGGER_EVENTS.map(({ key }) => key));
  for (const key of ["attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved", "turnStart", "turnEnd", "combatStart", "roundStart"]) assert.ok(available.has(key), key);
  assert.equal(available.has("targetSelected"), false);
});
