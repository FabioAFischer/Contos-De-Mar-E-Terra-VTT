import { SYSTEM_ID } from "../config/constants.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../config/armor-config.mjs";
import { SPELL_MODIFIER_PROPERTIES } from "../config/spell-config.mjs";
import { createSpellDuration, advanceSpellDuration, currentWorldTime, isSpellDurationExpired } from "./spell-effect-duration-service.mjs";

const MODIFIER_FLAG = "spellModifiers";
const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const pendingModifierRequests = new Map();
const triggeredModifierLocks = new Map();
let modifierHooksRegistered = false;

function scope() { return globalThis.game?.system?.id ?? SYSTEM_ID; }
function number(value, fallback = 0) { const result = Number(value); return Number.isFinite(result) ? result : fallback; }
function randomId() { return globalThis.foundry?.utils?.randomID?.() ?? `modifier-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function storedModifiers(actor) {
  const value = actor?.getFlag?.(scope(), MODIFIER_FLAG);
  return Array.isArray(value) ? value : [];
}
function effectCollection(actor) { return actor?.effects?.contents ?? actor?.effects ?? []; }
function propertyDefinition(propertyKey) { return SPELL_MODIFIER_PROPERTIES.find((entry) => entry.key === propertyKey) ?? null; }

async function withTriggeredModifierLock(key, callback) {
  const previous = triggeredModifierLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  triggeredModifierLocks.set(key, current);
  await previous;
  try { return await callback(); }
  finally {
    release();
    if (triggeredModifierLocks.get(key) === current) triggeredModifierLocks.delete(key);
  }
}

export function normalizeModifierProperty(propertyKey, modifierTarget = "") {
  const key = String(propertyKey ?? "").trim();
  const definition = propertyDefinition(key);
  if (!definition) return null;
  if (definition.targetRequired && !modifierTarget) return null;
  if (definition.characteristic === "revestimento"
    && !ARMOR_ELEMENTS.some((element) => element.key === modifierTarget)) return null;
  return {
    ...definition,
    propertyKey: key,
    target: modifierTarget || ARMOR_REDUCTION_RULES[definition.characteristic]?.target || null
  };
}

export function getActiveSpellModifiers(actor, { now = currentWorldTime() } = {}) {
  return storedModifiers(actor).filter((modifier) => modifier?.active !== false && !isSpellDurationExpired(modifier.duration, { now }));
}

async function deleteModifierEffect(actor, effectId) {
  if (!effectId || !actor?.deleteEmbeddedDocuments) return;
  if (effectCollection(actor).some((effect) => effect.id === effectId)) await actor.deleteEmbeddedDocuments("ActiveEffect", [effectId]);
}

export async function expireSpellModifiers(actor, { now = currentWorldTime() } = {}) {
  const stored = storedModifiers(actor);
  const expired = stored.filter((modifier) => modifier?.active !== false && isSpellDurationExpired(modifier.duration, { now }));
  if (!expired.length) return { expired: [], modifiers: stored };
  const remaining = stored.filter((modifier) => !expired.some(({ id }) => id === modifier.id));
  if (actor?.setFlag) await actor.setFlag(scope(), MODIFIER_FLAG, remaining);
  for (const modifier of expired) await deleteModifierEffect(actor, modifier.activeEffectId);
  return { expired, modifiers: remaining };
}

async function createSpellModifierDirect({ targetActor, sourceActor, sourceItem, spellInstanceId, sourceEffectId, sourceKind = "spell", effect = {}, mechanics = {}, turnKey = null } = {}) {
  if (!targetActor?.setFlag) throw new Error("CMET | O Actor alvo não suporta modificadores persistentes.");
  const property = normalizeModifierProperty(effect.propertyKey, effect.modifierTarget);
  if (!property) return { modifier: null, created: false, code: "unsupportedModifierProperty" };
  const value = number(effect.modifierValue);
  if (!value) return { modifier: null, created: false, code: "emptyModifierValue" };
  const current = storedModifiers(targetActor);
  const existing = current.find((entry) => entry.active !== false
    && entry.spellInstanceId === spellInstanceId
    && entry.propertyKey === property.propertyKey
    && (entry.sourceKind ?? "spell") === sourceKind);
  if (existing) return { modifier: existing, created: false };
  const modifier = {
    id: randomId(),
    spellInstanceId,
    sourceKind,
    sourceEffectId: sourceEffectId ?? effect.id ?? null,
    sourceItemId: sourceItem?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    sourceItemName: sourceItem?.name ?? "",
    casterUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    targetUuid: targetActor.uuid ?? targetActor.id ?? null,
    propertyKey: property.propertyKey,
    characteristic: property.characteristic,
    operation: effect.modifierOperation || "add",
    modifierContext: effect.modifierContext === "attack" ? "attack" : "all",
    value,
    target: property.target,
    duration: createSpellDuration(mechanics, { turnKey }),
    active: true,
    activeEffectId: null
  };
  await targetActor.setFlag(scope(), MODIFIER_FLAG, [...current, modifier]);
  if (targetActor.createEmbeddedDocuments) {
    try {
      const created = await targetActor.createEmbeddedDocuments("ActiveEffect", [{
        name: sourceItem?.name ?? "CMET Modifier",
        label: sourceItem?.name ?? "CMET Modifier",
        icon: sourceItem?.img ?? "icons/svg/shield.svg",
        origin: sourceItem?.uuid ?? null,
        disabled: false,
        changes: [],
        flags: { [scope()]: { cmetType: "spellModifier", modifierId: modifier.id, spellInstanceId, sourceKind, sourceItemUuid: sourceItem?.uuid ?? null } }
      }]);
      const activeEffectId = created?.[0]?.id ?? null;
      if (activeEffectId) {
        modifier.activeEffectId = activeEffectId;
        await targetActor.setFlag(scope(), MODIFIER_FLAG, [...current, modifier]);
      }
    } catch (error) {
      console.warn("CMET | Não foi possível criar o Active Effect visual do modificador.", error);
    }
  }
  return { modifier, created: true };
}

async function incrementTemporarySkillModifierDirect({
  targetActor, sourceActor, sourceItem, modifierSourceId, skillKey, increment, cap, eventId,
  sourceKind = "commonAbility", expiryType = "ownerTurnStart", grantedTurnKey = null
} = {}) {
  const sourceId = String(modifierSourceId ?? "").trim();
  const key = String(skillKey ?? "").trim();
  const amount = number(increment, NaN);
  const maximum = number(cap, NaN);
  const eventKey = String(eventId ?? "").trim();
  const property = normalizeModifierProperty(`skill.${key}`);
  if (!targetActor?.setFlag || !property || property.characteristic !== "skill" || !sourceId || !eventKey
    || !Number.isInteger(amount) || amount <= 0 || !Number.isInteger(maximum) || maximum < amount
    || expiryType !== "ownerTurnStart" || !String(grantedTurnKey ?? "").trim()) {
    return { modifier: null, created: false, incremented: 0, code: "invalidTriggeredModifier" };
  }

  const lockKey = `${targetActor.uuid ?? targetActor.id}:${sourceKind}:${sourceItem?.uuid ?? sourceItem?.id ?? ""}:${sourceId}`;
  return withTriggeredModifierLock(lockKey, async () => {
    const current = storedModifiers(targetActor);
    const itemUuid = sourceItem?.uuid ?? null;
    const itemId = sourceItem?.id ?? null;
    const existing = current.find((entry) => entry.active !== false
      && entry.sourceKind === sourceKind
      && entry.modifierSourceId === sourceId
      && entry.propertyKey === property.propertyKey
      && ((itemUuid && entry.sourceItemUuid === itemUuid) || (!itemUuid && itemId && entry.sourceItemId === itemId)));
    const eventIds = Array.isArray(existing?.appliedEventIds) ? existing.appliedEventIds : [];
    if (eventIds.includes(eventKey)) return { modifier: existing, created: false, incremented: 0, duplicate: true };

    const previousValue = existing ? Math.max(0, number(existing.value)) : 0;
    const value = Math.min(maximum, previousValue + amount);
    const modifier = existing
      ? { ...existing, value, appliedEventIds: [...eventIds, eventKey].slice(-200) }
      : {
          id: randomId(),
          spellInstanceId: `${itemUuid ?? itemId ?? "common-ability"}:${sourceId}`,
          sourceKind,
          modifierSourceId: sourceId,
          appliedEventIds: [eventKey],
          sourceEffectId: sourceId,
          sourceItemId: itemId,
          sourceItemUuid: itemUuid,
          sourceItemName: sourceItem?.name ?? "",
          casterUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
          targetUuid: targetActor.uuid ?? targetActor.id ?? null,
          propertyKey: property.propertyKey,
          characteristic: property.characteristic,
          operation: "add",
          value,
          target: property.target,
          duration: { unit: "special", value: 0, createdAt: currentWorldTime(), expiresAt: null, remainingTurns: null, lastTurnKey: null },
          eventExpiry: { type: expiryType, ownerActorUuid: targetActor.uuid ?? targetActor.id, grantedTurnKey: String(grantedTurnKey) },
          active: true,
          activeEffectId: null
        };
    const next = existing
      ? current.map((entry) => entry.id === existing.id ? modifier : entry)
      : [...current, modifier];
    await targetActor.setFlag(scope(), MODIFIER_FLAG, next);

    if (!modifier.activeEffectId && targetActor.createEmbeddedDocuments) {
      try {
        const created = await targetActor.createEmbeddedDocuments("ActiveEffect", [{
          name: sourceItem?.name ?? "CMET Modifier",
          label: sourceItem?.name ?? "CMET Modifier",
          icon: sourceItem?.img ?? "icons/svg/shield.svg",
          origin: sourceItem?.uuid ?? null,
          disabled: false,
          changes: [],
          flags: { [scope()]: { cmetType: "spellModifier", modifierId: modifier.id, spellInstanceId: modifier.spellInstanceId, sourceKind, sourceItemUuid: itemUuid, modifierSourceId: sourceId } }
        }]);
        const activeEffectId = created?.[0]?.id ?? null;
        if (activeEffectId) {
          modifier.activeEffectId = activeEffectId;
          await targetActor.setFlag(scope(), MODIFIER_FLAG, next.map((entry) => entry.id === modifier.id ? modifier : entry));
        }
      } catch (error) {
        console.warn("CMET | Não foi possível criar o Active Effect visual do modificador temporário.", error);
      }
    }
    return { modifier, created: !existing, incremented: value - previousValue, capped: value === maximum };
  });
}

async function resolveActor(message) {
  const resolved = typeof globalThis.fromUuid === "function" && message.targetUuid ? await fromUuid(message.targetUuid) : null;
  return resolved
    ?? game.actors?.get?.(message.targetId)
    ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].map((token) => token.actor).find((actor) => actor?.id === message.targetId);
}

function requestRemoteModifierCreation(args, authority) {
  const requestId = randomId();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "spell-modifier-response" || message.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetSpellModifierResponse", handler);
      pendingModifierRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    };
    pendingModifierRequests.set(requestId, handler);
    Hooks.on("cmetSpellModifierResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "spell-modifier-create",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      targetId: args.targetActor?.id ?? null,
      targetUuid: args.targetActor?.uuid ?? null,
      sourceActor: { uuid: args.sourceActor?.uuid ?? args.sourceActor?.id ?? null },
      sourceItem: { id: args.sourceItem?.id ?? null, uuid: args.sourceItem?.uuid ?? null, name: args.sourceItem?.name ?? "", img: args.sourceItem?.img ?? null },
      spellInstanceId: args.spellInstanceId,
      sourceEffectId: args.sourceEffectId ?? null,
      sourceKind: args.sourceKind ?? "spell",
      effect: args.effect,
      mechanics: args.mechanics,
      turnKey: args.turnKey ?? null
    });
    setTimeout(() => {
      if (!pendingModifierRequests.has(requestId)) return;
      pendingModifierRequests.delete(requestId);
      Hooks.off("cmetSpellModifierResponse", handler);
      reject(new Error("CMET | A autoridade do alvo não respondeu ao modificador."));
    }, 30000);
  });
}

function requestRemoteModifierRemoval({ actor, sourceItem, sourceKind, reason }, authority) {
  const requestId = randomId();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "spell-modifier-response" || message.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetSpellModifierResponse", handler);
      pendingModifierRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    };
    pendingModifierRequests.set(requestId, handler);
    Hooks.on("cmetSpellModifierResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "spell-modifier-remove-by-source",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      targetId: actor?.id ?? null,
      targetUuid: actor?.uuid ?? null,
      sourceItemId: sourceItem?.id ?? (typeof sourceItem === "string" ? sourceItem : null),
      sourceItemUuid: sourceItem?.uuid ?? null,
      sourceKind,
      reason
    });
    setTimeout(() => {
      if (!pendingModifierRequests.has(requestId)) return;
      pendingModifierRequests.delete(requestId);
      Hooks.off("cmetSpellModifierResponse", handler);
      reject(new Error("CMET | A autoridade do alvo não respondeu à remoção do modificador."));
    }, 30000);
  });
}

function requestRemoteTriggeredModifierIncrement(args, authority) {
  const requestId = randomId();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "spell-modifier-response" || message.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetSpellModifierResponse", handler);
      pendingModifierRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    };
    pendingModifierRequests.set(requestId, handler);
    Hooks.on("cmetSpellModifierResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "spell-modifier-triggered-increment",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      targetId: args.targetActor?.id ?? null,
      targetUuid: args.targetActor?.uuid ?? null,
      sourceActor: { uuid: args.sourceActor?.uuid ?? args.sourceActor?.id ?? null },
      sourceItem: { id: args.sourceItem?.id ?? null, uuid: args.sourceItem?.uuid ?? null, name: args.sourceItem?.name ?? "", img: args.sourceItem?.img ?? null },
      modifierSourceId: args.modifierSourceId,
      skillKey: args.skillKey,
      increment: args.increment,
      cap: args.cap,
      eventId: args.eventId,
      sourceKind: args.sourceKind ?? "commonAbility",
      expiryType: args.expiryType ?? "ownerTurnStart",
      grantedTurnKey: args.grantedTurnKey ?? null
    });
    setTimeout(() => {
      if (!pendingModifierRequests.has(requestId)) return;
      pendingModifierRequests.delete(requestId);
      Hooks.off("cmetSpellModifierResponse", handler);
      reject(new Error("CMET | A autoridade do Actor não respondeu ao modificador temporário."));
    }, 30000);
  });
}

export async function createSpellModifier(args = {}) {
  const authority = getActorUpdateAuthority(args.targetActor);
  if (authority && authority.id !== game.user?.id) return requestRemoteModifierCreation(args, authority);
  return createSpellModifierDirect(args);
}

export async function incrementTemporarySkillModifier(args = {}) {
  const authority = getActorUpdateAuthority(args.targetActor);
  if (authority && authority.id !== game.user?.id) return requestRemoteTriggeredModifierIncrement(args, authority);
  return incrementTemporarySkillModifierDirect(args);
}

export async function expireTemporaryModifiersAtOwnerTurnStart(actor, turnKey) {
  if (!actor || !String(turnKey ?? "").trim() || getActorUpdateAuthority(actor)?.id !== game.user?.id) return [];
  const ownerUuid = actor.uuid ?? actor.id;
  const expired = storedModifiers(actor).filter((modifier) => modifier.active !== false
    && modifier.eventExpiry?.type === "ownerTurnStart"
    && modifier.eventExpiry.ownerActorUuid === ownerUuid
    && modifier.eventExpiry.grantedTurnKey !== String(turnKey));
  const removed = [];
  for (const modifier of expired) {
    const result = await removeSpellModifier(actor, modifier.id, { reason: "owner-turn-start" });
    if (result.removed) removed.push(result.modifier);
  }
  return removed;
}

export function registerSpellModifierSocket() {
  if (!modifierHooksRegistered && globalThis.Hooks) {
    modifierHooksRegistered = true;
    Hooks.on("deleteActiveEffect", async (effect) => {
      const actor = effect?.parent;
      const flags = effect?.flags?.[scope()] ?? {};
      const modifierId = flags.cmetType === "spellModifier" ? flags.modifierId : null;
      if (!actor || !modifierId || getActorUpdateAuthority(actor)?.id !== game.user?.id) return;
      const current = storedModifiers(actor);
      if (!current.some((modifier) => modifier.id === modifierId)) return;
      await actor.setFlag(scope(), MODIFIER_FLAG, current.filter((modifier) => modifier.id !== modifierId));
    });
    Hooks.on("updateWorldTime", async (worldTime) => {
      for (const actor of globalThis.game?.actors?.contents ?? []) {
        if (getActorUpdateAuthority(actor)?.id !== globalThis.game?.user?.id) continue;
        try { await expireSpellModifiers(actor, { now: Number(worldTime) }); }
        catch (error) { console.warn("CMET | Falha ao expirar um modificador por tempo de mundo.", error); }
      }
    });
  }
  if (!globalThis.game?.socket) return;
  game.socket.on(SOCKET_CHANNEL, async (message) => {
    if (!["spell-modifier-create", "spell-modifier-remove-by-source", "spell-modifier-triggered-increment"].includes(message?.type) || message.requesterId === game.user?.id || message.authorityId !== game.user?.id) return;
    let result;
    let error;
    try {
      const targetActor = await resolveActor(message);
      if (!targetActor || getActorUpdateAuthority(targetActor)?.id !== game.user.id) throw new Error("CMET | Autoridade inválida para criar o modificador.");
      if (message.type === "spell-modifier-remove-by-source") {
        result = await removeSpellModifiersBySourceItemDirect(targetActor, { id: message.sourceItemId, uuid: message.sourceItemUuid }, { sourceKind: message.sourceKind ?? null, reason: message.reason ?? "source-removed" });
      } else if (message.type === "spell-modifier-triggered-increment") {
        result = await incrementTemporarySkillModifierDirect({ targetActor, sourceActor: message.sourceActor, sourceItem: message.sourceItem, modifierSourceId: message.modifierSourceId, skillKey: message.skillKey, increment: message.increment, cap: message.cap, eventId: message.eventId, sourceKind: message.sourceKind ?? "commonAbility", expiryType: message.expiryType ?? "ownerTurnStart", grantedTurnKey: message.grantedTurnKey });
      } else {
        result = await createSpellModifierDirect({ targetActor, sourceActor: message.sourceActor, sourceItem: message.sourceItem, spellInstanceId: message.spellInstanceId, sourceEffectId: message.sourceEffectId, sourceKind: message.sourceKind ?? "spell", effect: message.effect, mechanics: message.mechanics, turnKey: message.turnKey });
      }
    } catch (cause) { error = { message: cause.message }; }
    game.socket.emit(SOCKET_CHANNEL, { type: "spell-modifier-response", requesterId: message.requesterId, requestId: message.requestId, result, error });
  });
  Hooks.on("cmetSpellModifierResponse", (message) => pendingModifierRequests.get(message?.requestId)?.(message));
}

export async function removeSpellModifier(actor, modifierId, { reason = "removed" } = {}) {
  const current = storedModifiers(actor);
  const modifier = current.find((entry) => entry.id === modifierId);
  if (!modifier) return { removed: false, modifier: null };
  if (actor?.setFlag) await actor.setFlag(scope(), MODIFIER_FLAG, current.filter((entry) => entry.id !== modifierId));
  await deleteModifierEffect(actor, modifier.activeEffectId);
  return { removed: true, modifier: { ...modifier, active: false, endReason: reason } };
}

export async function removeSpellModifiersByInstance(actor, spellInstanceId, options = {}) {
  const matches = storedModifiers(actor).filter((entry) => entry.spellInstanceId === spellInstanceId);
  const removed = [];
  for (const modifier of matches) {
    const result = await removeSpellModifier(actor, modifier.id, options);
    if (result.removed) removed.push(result.modifier);
  }
  return removed;
}

async function removeSpellModifiersBySourceItemDirect(actor, sourceItem, { sourceKind = null, reason = "source-removed" } = {}) {
  const sourceId = sourceItem?.uuid ?? sourceItem?.id ?? sourceItem ?? null;
  if (!sourceId) return [];
  const sourceUuid = sourceItem?.uuid ?? null;
  const sourceDocumentId = sourceItem?.id ?? (typeof sourceItem === "string" && !sourceItem.includes(".") ? sourceItem : null);
  const matches = storedModifiers(actor).filter((entry) => {
    if (sourceKind && (entry.sourceKind ?? "spell") !== sourceKind) return false;
    return (sourceUuid && entry.sourceItemUuid === sourceUuid)
      || (sourceDocumentId && entry.sourceItemId === sourceDocumentId)
      || entry.spellInstanceId?.startsWith?.(`${sourceId}:`);
  });
  const removed = [];
  for (const modifier of matches) {
    const result = await removeSpellModifier(actor, modifier.id, { reason });
    if (result.removed) removed.push(result.modifier);
  }
  return removed;
}

export async function removeSpellModifiersBySourceItem(actor, sourceItem, { sourceKind = null, reason = "source-removed", localOnly = false } = {}) {
  const authority = getActorUpdateAuthority(actor);
  if (!localOnly && authority && authority.id !== game.user?.id) {
    return requestRemoteModifierRemoval({ actor, sourceItem, sourceKind, reason }, authority);
  }
  return removeSpellModifiersBySourceItemDirect(actor, sourceItem, { sourceKind, reason });
}

export async function advanceSpellModifierDurations(actor, turnKey, { now = currentWorldTime() } = {}) {
  await expireSpellModifiers(actor, { now });
  const current = storedModifiers(actor);
  let changed = false;
  const next = current.map((modifier) => {
    if (modifier.active === false || !["turns", "rounds"].includes(modifier.duration?.unit)) return modifier;
    const duration = advanceSpellDuration(modifier.duration, turnKey);
    changed ||= duration !== modifier.duration;
    return { ...modifier, duration };
  });
  if (changed && actor?.setFlag) await actor.setFlag(scope(), MODIFIER_FLAG, next);
  return expireSpellModifiers(actor, { now });
}

export function collectSpellReductionSources(actor) {
  return getActiveSpellModifiers(actor).flatMap((modifier) => {
    const property = normalizeModifierProperty(modifier.propertyKey, modifier.target);
    if (!property || modifier.operation !== "add" || number(modifier.value) <= 0) return [];
    const rule = ARMOR_REDUCTION_RULES[property.characteristic];
    if (!rule) return [];
    return [{
      sourceItemId: modifier.sourceItemId ?? modifier.id,
      sourceItemName: modifier.sourceItemName,
      key: property.characteristic,
      label: rule.label,
      channel: property.channel,
      target: property.target,
      amount: number(modifier.value),
      sourceKind: modifier.sourceKind ?? "spell",
      sourceModifierId: modifier.id
    }];
  });
}

export function collectSpellSkillModifiers(actor, skillKey, { context = "generic" } = {}) {
  const propertyKey = `skill.${String(skillKey ?? "").trim()}`;
  return getActiveSpellModifiers(actor).flatMap((modifier) => {
    if (modifier.propertyKey !== propertyKey || !["add", "advantage", "disadvantage"].includes(modifier.operation)) return [];
    if (modifier.modifierContext === "attack" && context !== "attack") return [];
    return [{
      source: modifier.sourceItemName || modifier.sourceItemUuid || modifier.id,
      sourceItemId: modifier.sourceItemId ?? modifier.id,
      operation: modifier.operation,
      modifierContext: modifier.modifierContext ?? "all",
      amount: number(modifier.value),
      sourceKind: modifier.sourceKind ?? "spell",
      sourceModifierId: modifier.id
    }];
  });
}

export function getSpellModifierFlagKey() { return MODIFIER_FLAG; }

export const SpellModifierService = Object.freeze({
  normalizeModifierProperty,
  getActiveSpellModifiers,
  expireSpellModifiers,
  createSpellModifier,
  incrementTemporarySkillModifier,
  expireTemporaryModifiersAtOwnerTurnStart,
  removeSpellModifier,
  removeSpellModifiersByInstance,
  removeSpellModifiersBySourceItem,
  advanceSpellModifierDurations,
  collectSpellReductionSources,
  collectSpellSkillModifiers,
  registerSpellModifierSocket,
  getSpellModifierFlagKey
});
