import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { isVoluntaryMovement } from "./combat-attack-service.mjs";

let registered = false;

function idOfToken(token) {
  return token?.document?.uuid ?? token?.uuid ?? token?.document?.id ?? token?.id ?? null;
}
function actorOfToken(token) {
  return token?.actor ?? token?.document?.actor ?? null;
}

function list(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (Array.isArray(value.contents)) return value.contents;
  if (typeof value.values === "function") return [...value.values()];
  try { return [...value]; } catch { return []; }
}

function normalized({ eventId, trigger, phase, actor, token = null, targetTokens = [], result = null, source, combat = globalThis.game?.combat, details = {} }) {
  const affectedTokens = [...new Map(targetTokens.filter(Boolean).map((entry) => [idOfToken(entry), entry])).values()];
  return {
    eventId: eventId ? String(eventId) : null,
    dispatchable: Boolean(eventId && actor),
    trigger,
    phase,
    actor,
    token,
    targetTokens: affectedTokens,
    targetActors: affectedTokens.map(actorOfToken).filter(Boolean),
    result,
    source,
    combat,
    authorityId: getActorUpdateAuthority(actor)?.id ?? null,
    ...details
  };
}

export function normalizeAttackTriggerContext(payload = {}) {
  const targets = list(payload.effectiveHitTargets);
  const attack = payload.attack ?? payload.attackRoll ?? null;
  const successfulAttackRoll = attack?.success === true;
  const trigger = targets.length ? "attackHit" : successfulAttackRoll ? null : "attackMiss";
  if (!trigger) return null;
  return normalized({
    eventId: payload.attackId,
    trigger,
    phase: payload.phase ?? "afterResolution",
    actor: payload.actor,
    token: payload.attackerToken ?? null,
    targetTokens: trigger === "attackHit" ? targets : list(payload.targetTokens),
    result: { hit: trigger === "attackHit", attackRoll: attack, hitTargets: targets },
    source: "cmetAttackConfirmed",
    details: {
      item: payload.item ?? null,
      attackItem: payload.item ?? null,
      attackItemUuid: payload.item?.uuid ?? payload.item?.id ?? null,
      attackerTokenUuid: idOfToken(payload.attackerToken),
      targetTokenUuids: list(payload.targetTokens).map(idOfToken).filter(Boolean),
      hitTokenUuids: targets.map(idOfToken).filter(Boolean),
      attackerAuthorityId: payload.attackerAuthorityId ?? getActorUpdateAuthority(payload.actor)?.id ?? null,
      attackId: payload.attackId,
      attackMode: payload.attackMode ?? "normal",
      physicalProjectile: payload.physicalProjectile === true,
      reaction: payload.reaction === true,
      phase: payload.phase ?? "afterResolution"
    }
  });
}

export function normalizeDefenseTriggerContext(event = {}) {
  if (event.eventType !== "attackDefenseResolved" || event.phase !== "afterDamage") return null;
  const winner = event.comparisonResult?.winner;
  const trigger = event.defenseType === "block"
    ? winner === "defense" ? "defenseBlockWon" : winner === "attack" ? "defenseBlockLost" : null
    : event.defenseType === "dodge"
      ? winner === "defense" ? "defenseDodgeWon" : winner === "attack" ? "defenseDodgeLost" : null
      : null;
  if (!trigger) return null;
  return normalized({
    eventId: event.eventId,
    trigger,
    phase: event.phase,
    actor: event.defenderActor ?? null,
    token: event.defenderToken ?? null,
    targetTokens: [event.attackerToken].filter(Boolean),
    result: { winner, defenseType: event.defenseType, attackRoll: event.attackRoll ?? null, defenseRoll: event.defenseRoll ?? null, attackDegree: event.attackDegree ?? null, defenseDegree: event.defenseDegree ?? null, damageApplied: event.damageApplied === true },
    source: "cmetCombatDefenseResolved",
    details: { rawEvent: event, attackId: event.attackId, attackItem: event.attackItem ?? null, actionType: event.actionType ?? "", reaction: event.reaction === true }
  });
}

export function normalizeMovementTriggerContext(tokenDocument, movement, operation, user, { voluntary = true } = {}) {
  const token = tokenDocument?.object ?? tokenDocument;
  const actor = actorOfToken(token);
  if (!movement?.id || !actor) return normalized({ trigger: "tokenMoved", phase: "movement", actor, token, source: "moveToken", details: { dispatchable: false } });
  return normalized({
    eventId: `${idOfToken(token) ?? actor.uuid}:${movement.id}`,
    trigger: "tokenMoved",
    phase: "afterMovement",
    actor,
    token,
    targetTokens: [token],
    result: { voluntary: voluntary === true, origin: movement.origin ?? null, destination: movement.destination ?? null, movementId: movement.id },
    source: "moveToken",
    details: { movement, operation: operation ?? null, userId: typeof user === "string" ? user : user?.id ?? null }
  });
}

export function normalizeTargetSelectionContext(user, token, targeted) {
  const actor = actorOfToken(token);
  return normalized({
    eventId: null,
    trigger: "targetSelected",
    phase: "selection",
    actor,
    token,
    targetTokens: [token],
    result: { targeted: targeted === true },
    source: "targetToken",
    details: { dispatchable: false, selectionUserId: user?.id ?? null, unavailableReason: "targetToken does not provide a stable action id or an attack result" }
  });
}

function emit(context) {
  if (context) globalThis.Hooks?.callAll?.("cmetAbilityTriggerContext", context);
  return context;
}

function emitTurn(combat, combatant, trigger, round, turn, suffix) {
  if (!combatant?.actor) return;
  emit(normalized({
    eventId: `${combat?.id ?? "combat"}:${round ?? "?"}:${turn ?? "?"}:${combatant.id}:${suffix}`,
    trigger,
    phase: trigger,
    actor: combatant.actor,
    token: combatant.token?.object ?? combatant.token ?? null,
    source: "combatTurnChange",
    combat,
    result: { round: Number(round), turn: Number(turn), combatantId: combatant.id }
  }));
}

export function registerAbilityTriggerContextHooks() {
  if (registered || !globalThis.Hooks) return;
  registered = true;
  Hooks.on("cmetAttackConfirmed", (payload) => emit(normalizeAttackTriggerContext(payload)));
  Hooks.on("cmetCombatDefenseResolved", (payload) => emit(normalizeDefenseTriggerContext(payload)));
  Hooks.on("moveToken", (token, movement, operation, user) => {
    const voluntary = isVoluntaryMovement(movement, token);
    // The current trigger model has no voluntary/forced condition field, so
    // only voluntary movement is eligible for automatic dispatch.
    if (voluntary) emit(normalizeMovementTriggerContext(token, movement, operation, user, { voluntary }));
  });
  Hooks.on("targetToken", (user, token, targeted) => emit(normalizeTargetSelectionContext(user, token, targeted)));
  Hooks.on("combatTurnChange", (combat, prior, current) => {
    const combatants = combat?.combatants;
    const getCombatant = (id) => combatants?.get?.(id) ?? list(combatants).find((entry) => entry.id === id) ?? null;
    const priorCombatant = getCombatant(prior?.combatantId);
    const currentCombatant = getCombatant(current?.combatantId);
    const changed = prior?.combatantId !== current?.combatantId || prior?.round !== current?.round;
    if (!prior?.combatantId && current?.combatantId) emitTurn(combat, currentCombatant, "combatStart", current.round, current.turn, "combatStart");
    if (prior?.combatantId && changed) emitTurn(combat, priorCombatant, "turnEnd", prior.round, prior.turn, "turnEnd");
    if (current?.combatantId && changed) emitTurn(combat, currentCombatant, "turnStart", current.round, current.turn, "turnStart");
    if (Number.isInteger(current?.round) && current.round > Number(prior?.round ?? 0)) {
      for (const combatant of list(combatants)) emitTurn(combat, combatant, "roundStart", current.round, current.turn, "roundStart");
    }
  });
}
