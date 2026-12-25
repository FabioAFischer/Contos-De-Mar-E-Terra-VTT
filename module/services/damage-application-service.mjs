import { SYSTEM_ID } from "../config/constants.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { absorbDamage } from "./spell-barrier-service.mjs";
import { SpellAbjurationService } from "./spell-abjuration-service.mjs";

const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const processedRequests = new Map();
const actorDamageLocks = new Map();

function validateAmount(totalFinalDamage) {
  const amount = Number(totalFinalDamage);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new TypeError("CMET | O dano final precisa ser um número finito não negativo.");
  }
  return amount;
}

export function calculateDamageApplication({ hpBefore, amount }) {
  const normalizedHpBefore = Number(hpBefore);
  const normalizedAmount = validateAmount(amount);
  if (!Number.isFinite(normalizedHpBefore) || normalizedHpBefore < 0) {
    throw new TypeError("CMET | A Vida atual precisa ser um número finito não negativo.");
  }

  const hpAfter = Math.max(0, normalizedHpBefore - normalizedAmount);
  return {
    amount: normalizedAmount,
    hpBefore: normalizedHpBefore,
    hpAfter,
    appliedDamage: normalizedHpBefore - hpAfter,
    reachedZero: hpAfter === 0
  };
}

async function applyDamageDirectUnlocked(actor, amount, options = {}) {
  const boundary = SpellAbjurationService.filterBoundaryDamage({ amount, damageGroups: options.damageGroups, sourceToken: options.sourceToken, targetToken: options.token });
  const guardian = await SpellAbjurationService.absorbGuardianDamage(actor, boundary.remainingDamage, options);
  const barrier = await absorbDamage(actor, guardian.remainingDamage, options);
  const hpBefore = Number(actor.system.resources.vida.value);
  const result = calculateDamageApplication({ hpBefore, amount: barrier.remainingDamage });
  const combined = {
    ...result,
    damageGross: amount,
    boundaryBlocked: boundary.blocked,
    damageAbsorbed: guardian.absorbed + barrier.absorbed,
    damageFinal: result.amount,
    reductionApplied: guardian.absorbed + barrier.absorbed,
    barrierHpBefore: barrier.barrier ? (barrier.current ?? barrier.barrier.current + barrier.absorbed) : null,
    barrierHpRemaining: barrier.barrier?.current ?? null,
    barrierDestroyed: barrier.destroyed.length > 0,
    damageAfterBarriers: barrier.remainingDamage,
    guardianAbsorbed: guardian.absorbed,
    guardian,
    barrier,
    barrierAbsorbed: barrier.absorbed,
    barrierRemaining: barrier.barrier?.current ?? null,
    barrierScope: barrier.barrierScope ?? (barrier.area ? "area" : null),
    barrierId: barrier.barrier?.id ?? null
  };
  if (combined.hpAfter !== combined.hpBefore) {
    await actor.update({ "system.resources.vida.value": combined.hpAfter });
    // A fully absorbed hit deliberately does not emit this event: it is not
    // loss of Health and must not trigger concentration checks.
    globalThis.Hooks?.callAll?.("cmetSpellDamageTaken", actor, combined);
  }
  return combined;
}

function applyDamageDirect(actor, amount, options = {}) {
  const key = actor?.uuid ?? actor?.id;
  const previous = actorDamageLocks.get(key) ?? Promise.resolve();
  const operation = previous.then(() => applyDamageDirectUnlocked(actor, amount, options));
  const tracked = operation.catch(() => undefined);
  actorDamageLocks.set(key, tracked);
  return operation.finally(() => {
    if (actorDamageLocks.get(key) === tracked) actorDamageLocks.delete(key);
  });
}

function rememberRequest(requestId, operation) {
  processedRequests.set(requestId, operation);
  if (processedRequests.size > 100) processedRequests.delete(processedRequests.keys().next().value);
  return operation;
}

function requestRemoteApplication({ actor, combatant, amount, authority, barrierId = null, damageGroups = [], sourceTokenUuid = null }) {
  if (!combatant?.id) throw new Error("CMET | Não foi possível identificar o Combatant defensor.");

  const requestId = foundry.utils.randomID();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "combat-damage-application-response"
        || message.requestId !== requestId
        || message.requesterId !== game.user.id) return;
      Hooks.off("cmetCombatDamageApplicationResponse", handler);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    };
    Hooks.on("cmetCombatDamageApplicationResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "combat-damage-application-request",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      combatantId: combatant.id,
      amount,
      barrierId,
      damageGroups,
      sourceTokenUuid,
      actorId: actor.id
    });
    setTimeout(() => {
      Hooks.off("cmetCombatDamageApplicationResponse", handler);
      reject(new Error("CMET | A autoridade do defensor não respondeu à aplicação de dano."));
    }, 30000);
  });
}

export async function applyDamage({ actor, combatant = null, token = null, sourceToken = null, amount: totalFinalDamage, barrierId = null, damageGroups = [] }) {
  const amount = validateAmount(totalFinalDamage);
  if (!actor) throw new Error("CMET | Não foi fornecido o Actor defensor.");

  const authority = getActorUpdateAuthority(actor);
  if (!authority) throw new Error("CMET | Não foi encontrada autoridade para atualizar o Actor defensor.");
  const resolvedToken = token ?? combatant?.token?.object ?? combatant?.token ?? actor.token?.object ?? actor.token ?? null;
  if (authority.id === game.user.id) return applyDamageDirect(actor, amount, { barrierId, token: resolvedToken, sourceToken, damageGroups });
  return requestRemoteApplication({ actor, combatant, amount, authority, barrierId, damageGroups, sourceTokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null });
}

export function registerDamageApplicationSocket() {
  game.socket.on(SOCKET_CHANNEL, async (message) => {
    if (message?.type !== "combat-damage-application-request"
      || message.requesterId === game.user.id
      || message.authorityId !== game.user.id) return;

    const combatant = game.combat?.combatants.get(message.combatantId);
    const actor = combatant?.actor;
    const authority = getActorUpdateAuthority(actor);
    if (!combatant || !actor || authority?.id !== game.user.id) return;

    let operation = processedRequests.get(message.requestId);
    const token = combatant?.token?.object ?? combatant?.token ?? actor.token?.object ?? actor.token ?? null;
    const sourceToken = message.sourceTokenUuid && globalThis.fromUuid ? await fromUuid(message.sourceTokenUuid) : null;
    if (!operation) operation = rememberRequest(message.requestId, applyDamageDirect(actor, message.amount, { barrierId: message.barrierId ?? null, token, sourceToken, damageGroups: message.damageGroups ?? [] }));

    try {
      const result = await operation;
      game.socket.emit(SOCKET_CHANNEL, {
        type: "combat-damage-application-response",
        requesterId: message.requesterId,
        requestId: message.requestId,
        result
      });
    } catch (error) {
      game.socket.emit(SOCKET_CHANNEL, {
        type: "combat-damage-application-response",
        requesterId: message.requesterId,
        requestId: message.requestId,
        error: { message: error.message }
      });
    }
  });
}

export const DamageApplicationService = Object.freeze({ applyDamage, calculateDamageApplication });
