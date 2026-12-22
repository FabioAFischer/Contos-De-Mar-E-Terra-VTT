import { SYSTEM_ID } from "../config/constants.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { createSpellDuration, advanceSpellDuration, currentWorldTime, isSpellDurationExpired } from "./spell-effect-duration-service.mjs";
import { executePullMovement } from "./weapon-pull-service.mjs";

const EVASION_FLAG = "spellEvasions";
const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const pendingEvasionRequests = new Map();

function scope() { return globalThis.game?.system?.id ?? SYSTEM_ID; }
function number(value, fallback = 0) { const result = Number(value); return Number.isFinite(result) ? result : fallback; }
function randomId() { return globalThis.foundry?.utils?.randomID?.() ?? `evasion-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function stored(actor) { const value = actor?.getFlag?.(scope(), EVASION_FLAG); return Array.isArray(value) ? value : []; }
function effects(actor) { return actor?.effects?.contents ?? actor?.effects ?? []; }
function attackerKey(attacker) { return attacker?.uuid ?? attacker?.id ?? attacker?.document?.id ?? null; }

async function deleteVisualEffect(actor, effectId) {
  if (!effectId || !actor?.deleteEmbeddedDocuments) return;
  if (effects(actor).some((effect) => effect.id === effectId)) await actor.deleteEmbeddedDocuments("ActiveEffect", [effectId]);
}

export function getActiveSpellEvasions(actor, { now = currentWorldTime() } = {}) {
  return stored(actor).filter((entry) => entry?.active !== false && !isSpellDurationExpired(entry.duration, { now }));
}

export async function createSpellEvasion({ targetActor, sourceActor, sourceItem, spellInstanceId, effect = {}, mechanics = {}, turnKey = null } = {}) {
  if (!targetActor?.setFlag) throw new Error("CMET | O Actor protegido não suporta evasão persistente.");
  const current = stored(targetActor);
  const existing = current.find((entry) => entry.active !== false && entry.sourceItemUuid === (sourceItem?.uuid ?? null));
  if (existing) return { evasion: existing, created: false, alreadyActive: true };
  const evasion = {
    id: randomId(),
    spellInstanceId,
    sourceItemId: sourceItem?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    sourceItemName: sourceItem?.name ?? "",
    casterUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    targetUuid: targetActor.uuid ?? targetActor.id ?? null,
    maxDistance: Math.max(0, Math.trunc(number(effect.evasion?.maxDistance, 2))),
    usedAttackerIds: [],
    duration: createSpellDuration(mechanics, { turnKey }),
    active: true,
    activeEffectId: null
  };
  await targetActor.setFlag(scope(), EVASION_FLAG, [...current, evasion]);
  try {
    const created = await targetActor.createEmbeddedDocuments?.("ActiveEffect", [{
      name: sourceItem?.name ?? "CMET Evasion",
      label: sourceItem?.name ?? "CMET Evasion",
      icon: sourceItem?.img ?? "icons/svg/invisible.svg",
      origin: sourceItem?.uuid ?? null,
      disabled: false,
      flags: { [scope()]: { cmetType: "spellEvasion", evasionId: evasion.id, spellInstanceId, sourceItemUuid: sourceItem?.uuid ?? null } }
    }]);
    if (created?.[0]?.id) {
      evasion.activeEffectId = created[0].id;
      await targetActor.setFlag(scope(), EVASION_FLAG, [...current, evasion]);
    }
  } catch (error) {
    console.warn("CMET | Não foi possível criar o Active Effect visual do Manto de Dissipação.", error);
  }
  return { evasion, created: true };
}

export async function removeSpellEvasion(actor, evasionId, { reason = "removed" } = {}) {
  const current = stored(actor);
  const entry = current.find((candidate) => candidate.id === evasionId);
  if (!entry) return { removed: false, evasion: null };
  await actor.setFlag?.(scope(), EVASION_FLAG, current.filter((candidate) => candidate.id !== evasionId));
  await deleteVisualEffect(actor, entry.activeEffectId);
  return { removed: true, evasion: { ...entry, active: false, endReason: reason } };
}

export async function removeSpellEvasionsByInstance(actor, spellInstanceId, options = {}) {
  const removed = [];
  for (const entry of stored(actor).filter((candidate) => candidate.spellInstanceId === spellInstanceId)) {
    const result = await removeSpellEvasion(actor, entry.id, options);
    if (result.removed) removed.push(result.evasion);
  }
  return removed;
}

export async function expireSpellEvasions(actor, { now = currentWorldTime() } = {}) {
  const expired = stored(actor).filter((entry) => entry.active !== false && isSpellDurationExpired(entry.duration, { now }));
  for (const entry of expired) await removeSpellEvasion(actor, entry.id, { reason: "duration-expired" });
  return expired;
}

export async function advanceSpellEvasionDurations(actor, turnKey, { now = currentWorldTime() } = {}) {
  await expireSpellEvasions(actor, { now });
  const current = stored(actor);
  let changed = false;
  const next = current.map((entry) => {
    if (entry.active === false || !["turns", "rounds"].includes(entry.duration?.unit) || entry.duration.lastTurnKey === turnKey) return entry;
    changed = true;
    return { ...entry, duration: advanceSpellDuration(entry.duration, turnKey) };
  });
  if (changed) await actor.setFlag?.(scope(), EVASION_FLAG, next);
  return expireSpellEvasions(actor, { now });
}

function sendDissipationMessage({ attacker, targetActor, teleport } = {}) {
  if (!globalThis.ChatMessage) return;
  const attackerName = attacker?.name ?? attacker?.actor?.name ?? "—";
  const targetName = targetActor?.name ?? "—";
  const destination = teleport?.moved && teleport.confirmedDestination
    ? `${Math.round(teleport.confirmedDestination.x)}, ${Math.round(teleport.confirmedDestination.y)}`
    : "nenhum espaço válido";
  const content = `<article class="cmet-roll-card cmet-roll-card--success cmet-spell-effect-card"><h3 class="cmet-roll-context">Manto de Dissipação</h3><p>${foundry.utils.escapeHTML(attackerName)} — o primeiro ataque contra ${foundry.utils.escapeHTML(targetName)} foi desviado.</p><p>Teletransporte: ${foundry.utils.escapeHTML(destination)}.</p></article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: targetActor }), content });
}

async function consumeSpellEvasionDirect({ targetActor, attacker, attackerToken, targetToken } = {}) {
  const entry = getActiveSpellEvasions(targetActor)[0];
  if (!entry) return { evaded: false };
  const id = attackerKey(attacker);
  if (!id || entry.usedAttackerIds.includes(id)) return { evaded: false, alreadyUsed: Boolean(id) };
  const next = { ...entry, usedAttackerIds: [...entry.usedAttackerIds, id] };
  const current = stored(targetActor);
  await targetActor.setFlag?.(scope(), EVASION_FLAG, current.map((candidate) => candidate.id === entry.id ? next : candidate));
  let teleport = { moved: false, confirmedDestination: null, failureReason: "noToken" };
  if (attackerToken && targetToken) {
    teleport = await executePullMovement({ attackerToken, targetToken, spaces: entry.maxDistance });
  }
  await sendDissipationMessage({ attacker, targetActor, teleport });
  return { evaded: true, evasion: next, teleport };
}

async function resolveActor(message) {
  const resolved = typeof globalThis.fromUuid === "function" && message.targetActorUuid
    ? await fromUuid(message.targetActorUuid)
    : null;
  return resolved ?? game.actors?.get?.(message.targetActorId);
}

async function resolveDocument(uuid) {
  return typeof globalThis.fromUuid === "function" && uuid ? fromUuid(uuid) : null;
}

function requestRemoteEvasion({ targetActor, attacker, attackerToken, targetToken }, authority) {
  const requestId = randomId();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "spell-evasion-response" || message.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetSpellEvasionResponse", handler);
      pendingEvasionRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    };
    pendingEvasionRequests.set(requestId, handler);
    Hooks.on("cmetSpellEvasionResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "spell-evasion-consume",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      targetActorId: targetActor?.id ?? null,
      targetActorUuid: targetActor?.uuid ?? null,
      attacker: { id: attacker?.id ?? null, uuid: attacker?.uuid ?? null, name: attacker?.name ?? attacker?.actor?.name ?? "" },
      attackerTokenUuid: attackerToken?.document?.uuid ?? attackerToken?.uuid ?? null,
      targetTokenUuid: targetToken?.document?.uuid ?? targetToken?.uuid ?? null
    });
    setTimeout(() => {
      if (!pendingEvasionRequests.has(requestId)) return;
      pendingEvasionRequests.delete(requestId);
      Hooks.off("cmetSpellEvasionResponse", handler);
      reject(new Error("CMET | A autoridade do alvo não respondeu à evasão."));
    }, 30000);
  });
}

export async function consumeSpellEvasion(args = {}) {
  const authority = getActorUpdateAuthority(args.targetActor);
  if (authority && authority.id !== globalThis.game?.user?.id && globalThis.game?.socket) return requestRemoteEvasion(args, authority);
  return consumeSpellEvasionDirect(args);
}

export function registerSpellEvasionHooks() {
  if (!globalThis.Hooks || registerSpellEvasionHooks.registered) return;
  registerSpellEvasionHooks.registered = true;
  Hooks.on("deleteActiveEffect", async (effect) => {
    const actor = effect?.parent;
    const flags = effect?.flags?.[scope()] ?? {};
    if (!actor || flags.cmetType !== "spellEvasion" || !flags.evasionId) return;
    const current = stored(actor);
    if (current.some((entry) => entry.id === flags.evasionId)) await actor.setFlag(scope(), EVASION_FLAG, current.filter((entry) => entry.id !== flags.evasionId));
  });
  if (!globalThis.game?.socket) return;
  game.socket.on(SOCKET_CHANNEL, async (message) => {
    if (message?.type !== "spell-evasion-consume" || message.requesterId === game.user?.id || message.authorityId !== game.user?.id) return;
    let result;
    let error;
    try {
      const targetActor = await resolveActor(message);
      const attackerToken = await resolveDocument(message.attackerTokenUuid);
      const targetToken = await resolveDocument(message.targetTokenUuid);
      if (!targetActor || getActorUpdateAuthority(targetActor)?.id !== game.user.id) throw new Error("CMET | Autoridade inválida para consumir a evasão.");
      result = await consumeSpellEvasionDirect({ targetActor, attacker: message.attacker, attackerToken, targetToken });
    } catch (cause) {
      error = { message: cause.message };
      console.warn("CMET | Falha ao consumir Manto de Dissipação remotamente.", cause);
    }
    game.socket.emit(SOCKET_CHANNEL, { type: "spell-evasion-response", requesterId: message.requesterId, requestId: message.requestId, result, error });
  });
  Hooks.on("cmetSpellEvasionResponse", (message) => pendingEvasionRequests.get(message?.requestId)?.(message));
}

export function getSpellEvasionFlagKey() { return EVASION_FLAG; }

export const SpellEvasionService = Object.freeze({
  getActiveSpellEvasions,
  createSpellEvasion,
  consumeSpellEvasion,
  removeSpellEvasion,
  removeSpellEvasionsByInstance,
  expireSpellEvasions,
  advanceSpellEvasionDurations,
  registerSpellEvasionHooks,
  getSpellEvasionFlagKey
});
