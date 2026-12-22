import { SYSTEM_ID } from "../config/constants.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { createSpellDuration, advanceSpellDuration, currentWorldTime, isSpellDurationExpired } from "./spell-effect-duration-service.mjs";
import { SpellRegionService } from "./spell-region-service.mjs";

const BARRIER_FLAG = "spellBarriers";
const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const pendingBarrierRequests = new Map();
let barrierHooksRegistered = false;
const areaBarrierLocks = new Map();

function scope() {
  return globalThis.game?.system?.id ?? SYSTEM_ID;
}

function amount(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function barriersFrom(actor) {
  const value = actor?.getFlag?.(scope(), BARRIER_FLAG);
  return Array.isArray(value) ? value : [];
}

function randomId() {
  return globalThis.foundry?.utils?.randomID?.() ?? `barrier-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function effectCollection(actor) {
  return actor?.effects?.contents ?? actor?.effects ?? [];
}

function shouldRemoveOnZero(barrier) {
  return barrier?.removeOnZero !== false;
}

async function deleteBarrierEffect(actor, effectId) {
  if (!effectId || !actor?.deleteEmbeddedDocuments) return;
  const effect = effectCollection(actor).find((entry) => entry.id === effectId);
  if (effect) await actor.deleteEmbeddedDocuments("ActiveEffect", [effectId]);
}

function barrierIncoming(barrier, incoming, damageGroups = []) {
  const total = Math.max(0, amount(incoming));
  const absorption = barrier?.absorption;
  if (!absorption?.channel || !absorption?.target) return { barrierIncoming: total, bypassed: 0, multiplier: 1 };
  const groups = Array.isArray(damageGroups) ? damageGroups : [];
  const eligible = groups.filter((group) => group?.[absorption.channel] === absorption.target);
  if (!eligible.length) return { barrierIncoming: 0, bypassed: total, multiplier: 1 };
  const eligibleAmount = Math.min(total, eligible.reduce((sum, group) => sum + Math.max(0, amount(group.finalDamage ?? group.rawDamage)), 0));
  const multiplier = Math.max(0, Math.min(1, amount(absorption.multiplier, 1)));
  // Barrier PV are whole points. Halved magical damage rounds up so that a
  // non-zero magical hit always consumes at least one barrier point and the
  // same value is used both for the barrier and the remaining damage.
  const reducedAmount = Math.ceil(eligibleAmount * multiplier);
  return {
    barrierIncoming: Math.min(total, reducedAmount),
    bypassed: Math.max(0, total - eligibleAmount),
    multiplier
  };
}

export function resolveBarrierAbsorption(current, maximum, incoming) {
  const currentValue = Math.max(0, amount(current));
  const maximumValue = Math.max(0, amount(maximum));
  const incomingValue = Math.max(0, amount(incoming));
  const absorbed = Math.min(currentValue, incomingValue);
  const remainingDamage = incomingValue - absorbed;
  const next = Math.max(0, currentValue - absorbed);
  return {
    current: currentValue,
    maximum: maximumValue,
    incoming: incomingValue,
    absorbed,
    remainingDamage,
    next,
    destroyed: next <= 0
  };
}

export function getActiveBarriers(actor, { now = currentWorldTime() } = {}) {
  return barriersFrom(actor).filter((barrier) => barrier?.active !== false && Number(barrier.current) > 0 && !isSpellDurationExpired(barrier.duration, { now }));
}

export async function expireBarriers(actor, { now = currentWorldTime() } = {}) {
  const stored = barriersFrom(actor);
  const expired = stored.filter((barrier) => barrier?.active !== false && isSpellDurationExpired(barrier.duration, { now }));
  if (!expired.length) return { expired: [], barriers: stored };
  const remaining = stored.filter((barrier) => !expired.some(({ id }) => id === barrier.id));
  if (actor?.setFlag) await actor.setFlag(scope(), BARRIER_FLAG, remaining);
  for (const barrier of expired) await deleteBarrierEffect(actor, barrier.activeEffectId);
  return { expired, barriers: remaining };
}

async function createBarrierDirect({ targetActor, sourceActor, sourceItem, spellInstanceId, effect = {}, mechanics = {}, turnKey = null } = {}) {
  if (!targetActor?.setFlag) throw new Error("CMET | O Actor protegido não suporta barreiras persistentes.");
  const current = barriersFrom(targetActor);
  const sourceKey = sourceItem?.uuid ?? sourceItem?.id ?? null;
  const existing = current.find((entry) => entry.active !== false
    && sourceKey
    && (entry.sourceItemUuid === sourceKey || entry.sourceItemId === sourceKey)
    && effect.barrierStacking !== "stack");
  if (existing) return { barrier: existing, created: false, alreadyActive: true };

  const maximum = Math.max(0, amount(effect.amount));
  if (maximum <= 0) return { barrier: null, created: false, code: "invalidBarrierAmount" };
  const barrier = {
    id: randomId(),
    spellInstanceId,
    sourceItemId: sourceItem?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    sourceItemName: sourceItem?.name ?? "",
    casterUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    targetUuid: targetActor.uuid ?? targetActor.id ?? null,
    maximum,
    current: maximum,
    createdAt: currentWorldTime(),
    duration: createSpellDuration(mechanics, { turnKey }),
    absorption: effect.absorption ?? null,
    barrierStacking: effect.barrierStacking ?? "preserve",
    removeOnZero: effect.removeOnZero !== false,
    active: true,
    destroyed: false,
    activeEffectId: null
  };
  await targetActor.setFlag(scope(), BARRIER_FLAG, [...current, barrier]);

  if (targetActor.createEmbeddedDocuments) {
    try {
      const created = await targetActor.createEmbeddedDocuments("ActiveEffect", [{
        name: sourceItem?.name ?? "CMET Barrier",
        label: sourceItem?.name ?? "CMET Barrier",
        icon: sourceItem?.img ?? "icons/svg/shield.svg",
        origin: sourceItem?.uuid ?? null,
        disabled: false,
        flags: {
          [scope()]: {
            cmetType: "barrier",
            barrierId: barrier.id,
            spellInstanceId,
            sourceItemUuid: sourceItem?.uuid ?? null
          }
        }
      }]);
      const activeEffectId = created?.[0]?.id ?? null;
      if (activeEffectId) {
        barrier.activeEffectId = activeEffectId;
        await targetActor.setFlag(scope(), BARRIER_FLAG, [...current, barrier]);
      }
    } catch (error) {
      // The barrier remains mechanically active if a visual Active Effect
      // cannot be created; callers can surface the error without losing PV.
      console.warn("CMET | Não foi possível criar o Active Effect visual da barreira.", error);
    }
  }
  return { barrier, created: true };
}

function createAreaBarrierRecord({ sourceActor, sourceItem, targetScene, spellInstanceId, effect = {}, mechanics = {} } = {}) {
  const maximum = Math.max(0, amount(effect.amount));
  return {
    id: randomId(),
    spellInstanceId,
    sourceItemId: sourceItem?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    sourceItemName: sourceItem?.name ?? "",
    casterUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    sceneUuid: targetScene?.uuid ?? null,
    maximum,
    current: maximum,
    createdAt: currentWorldTime(),
    duration: createSpellDuration(mechanics),
    absorption: effect.absorption ?? null,
    barrierStacking: effect.barrierStacking ?? "preserve",
    removeOnZero: effect.removeOnZero !== false,
    active: maximum > 0,
    destroyed: false,
    regionId: null,
    regionUuid: null
  };
}

export async function createAreaBarrier({ actor, sourceActor = actor, sourceItem, spellInstanceId, effect = {}, mechanics = {}, center } = {}) {
  const scene = globalThis.canvas?.scene ?? actor?.token?.document?.parent ?? null;
  const existing = SpellRegionService.getActiveSpellRegions({ scene, instanceId: spellInstanceId })[0];
  if (existing) {
    const flag = SpellRegionService.getSpellRegionFlag(existing);
    if (flag?.barrier) return { region: existing, barrier: flag.barrier, created: false };
  }
  const barrier = createAreaBarrierRecord({ sourceActor, sourceItem, targetScene: scene, spellInstanceId, effect, mechanics });
  if (!barrier.active) return { region: null, barrier: null, created: false, code: "invalidBarrierAmount" };
  const created = await SpellRegionService.createSpellRegion({ actor, item: sourceItem, mechanics, instanceId: spellInstanceId, center, barrier });
  const region = created.region;
  const regionFlag = SpellRegionService.getSpellRegionFlag(region);
  const persistedBarrier = { ...barrier, regionId: region.id ?? null, regionUuid: region.uuid ?? null };
  if (regionFlag && (regionFlag.barrier?.regionId !== persistedBarrier.regionId || regionFlag.barrier?.regionUuid !== persistedBarrier.regionUuid)) {
    await SpellRegionService.updateSpellRegionFlag(region, { ...regionFlag, barrier: persistedBarrier });
  }
  return { region, barrier: persistedBarrier, created: created.created };
}

export function getActiveAreaBarriers({ token = null, actor = null, scene = globalThis.canvas?.scene } = {}) {
  const candidate = token ?? SpellRegionService.getActorToken(actor);
  if (!candidate) return [];
  return SpellRegionService.getActiveSpellRegions({ scene }).flatMap((region) => {
    const flag = SpellRegionService.getSpellRegionFlag(region);
    if (!flag?.barrier?.active || Number(flag.barrier.current) <= 0 || !SpellRegionService.isTokenInRegion(region, candidate)) return [];
    return [{ region, barrier: flag.barrier }];
  });
}

export async function expireAreaBarriers({ scene = globalThis.canvas?.scene, now = currentWorldTime() } = {}) {
  const expired = [];
  for (const region of SpellRegionService.getActiveSpellRegions({ scene })) {
    const flag = SpellRegionService.getSpellRegionFlag(region);
    const barrier = flag?.barrier;
    if (!barrier || barrier.active === false || !isSpellDurationExpired(barrier.duration, { now })) continue;
    expired.push({ region, barrier });
    await SpellRegionService.deleteSpellRegion(region, { reason: "duration-expired" });
  }
  return expired;
}

async function absorbAreaDamageDirect(candidate, incoming, { damageGroups = [] } = {}) {
  const { region, barrier } = candidate;
  const input = barrierIncoming(barrier, incoming, damageGroups);
  if (input.barrierIncoming <= 0) return { incoming, absorbed: 0, remainingDamage: input.bypassed, destroyed: [], barrier: null, barrierScope: "area", area: true, bypassed: input.bypassed };
  const resolution = resolveBarrierAbsorption(barrier.current, barrier.maximum, input.barrierIncoming);
  // The multiplier changes the damage entering the shared barrier. Any part
  // that exceeds its remaining PV continues as already-reduced damage.
  const remainingDamage = input.bypassed + resolution.remainingDamage;
  const updated = { ...barrier, current: resolution.next };
  if (resolution.destroyed) {
    updated.active = shouldRemoveOnZero(barrier) ? false : true;
    updated.destroyed = true;
    updated.destroyedAt = currentWorldTime();
    if (shouldRemoveOnZero(barrier)) await SpellRegionService.deleteSpellRegion(region, { reason: "destroyed" });
    else {
      const flag = SpellRegionService.getSpellRegionFlag(region);
      await SpellRegionService.updateSpellRegionFlag(region, { ...flag, barrier: updated });
    }
  } else {
    const flag = SpellRegionService.getSpellRegionFlag(region);
    await SpellRegionService.updateSpellRegionFlag(region, { ...flag, barrier: updated });
  }
  return {
    ...resolution,
    incoming,
    barrierIncoming: input.barrierIncoming,
    absorbed: resolution.absorbed,
    remainingDamage,
    barrier: updated,
    barrierScope: "area",
    destroyed: resolution.destroyed ? [updated] : [],
    area: true,
    bypassed: input.bypassed
  };
}

async function absorbAreaDamage(candidate, incoming, options = {}) {
  const key = candidate.region?.uuid ?? candidate.region?.id;
  const previous = areaBarrierLocks.get(key) ?? Promise.resolve();
  const operation = previous.then(() => absorbAreaDamageDirect(candidate, incoming, options));
  const tracked = operation.catch(() => undefined);
  areaBarrierLocks.set(key, tracked);
  return operation.finally(() => {
    if (areaBarrierLocks.get(key) === tracked) areaBarrierLocks.delete(key);
  });
}

async function resolveActor(message) {
  const resolved = typeof globalThis.fromUuid === "function" && message.targetUuid ? await fromUuid(message.targetUuid) : null;
  return resolved
    ?? game.actors?.get?.(message.targetId)
    ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].map((token) => token.actor).find((actor) => actor?.id === message.targetId);
}

function requestRemoteBarrierCreation(args, authority) {
  const requestId = randomId();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.type !== "spell-barrier-response" || message.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetSpellBarrierResponse", handler);
      pendingBarrierRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    };
    pendingBarrierRequests.set(requestId, handler);
    Hooks.on("cmetSpellBarrierResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "spell-barrier-create",
      requestId,
      requesterId: game.user.id,
      authorityId: authority.id,
      targetId: args.targetActor?.id ?? null,
      targetUuid: args.targetActor?.uuid ?? null,
      sourceActor: { uuid: args.sourceActor?.uuid ?? args.sourceActor?.id ?? null },
      sourceItem: { id: args.sourceItem?.id ?? null, uuid: args.sourceItem?.uuid ?? null, name: args.sourceItem?.name ?? "", img: args.sourceItem?.img ?? null },
      spellInstanceId: args.spellInstanceId,
      effect: args.effect,
      mechanics: args.mechanics,
      turnKey: args.turnKey ?? null
    });
    setTimeout(() => {
      if (!pendingBarrierRequests.has(requestId)) return;
      pendingBarrierRequests.delete(requestId);
      Hooks.off("cmetSpellBarrierResponse", handler);
      reject(new Error("CMET | A autoridade do alvo não respondeu à barreira."));
    }, 30000);
  });
}

export async function createBarrier(args = {}) {
  const authority = getActorUpdateAuthority(args.targetActor);
  if (authority && authority.id !== game.user?.id) return requestRemoteBarrierCreation(args, authority);
  return createBarrierDirect(args);
}

export function registerSpellBarrierSocket() {
  if (!barrierHooksRegistered && globalThis.Hooks) {
    barrierHooksRegistered = true;
    Hooks.on("deleteActiveEffect", async (effect) => {
      const actor = effect?.parent;
      const flags = effect?.flags?.[scope()] ?? {};
      const barrierId = flags.cmetType === "barrier" ? flags.barrierId : null;
      if (!actor || !barrierId || getActorUpdateAuthority(actor)?.id !== game.user?.id) return;
      const current = barriersFrom(actor);
      if (!current.some((barrier) => barrier.id === barrierId)) return;
      await actor.setFlag(scope(), BARRIER_FLAG, current.filter((barrier) => barrier.id !== barrierId));
    });
  }
  if (!globalThis.game?.socket) return;
  game.socket.on(SOCKET_CHANNEL, async (message) => {
    if (message?.type !== "spell-barrier-create" || message.requesterId === game.user?.id || message.authorityId !== game.user?.id) return;
    let result;
    let error;
    try {
      const targetActor = await resolveActor(message);
      if (!targetActor || getActorUpdateAuthority(targetActor)?.id !== game.user.id) throw new Error("CMET | Autoridade inválida para criar a barreira.");
      result = await createBarrierDirect({ targetActor, sourceActor: message.sourceActor, sourceItem: message.sourceItem, spellInstanceId: message.spellInstanceId, effect: message.effect, mechanics: message.mechanics, turnKey: message.turnKey });
    } catch (cause) { error = { message: cause.message }; }
    game.socket.emit(SOCKET_CHANNEL, { type: "spell-barrier-response", requesterId: message.requesterId, requestId: message.requestId, result, error });
  });
  Hooks.on("cmetSpellBarrierResponse", (message) => pendingBarrierRequests.get(message?.requestId)?.(message));
}

export async function removeBarrier(actor, barrierId, { reason = "removed" } = {}) {
  const stored = barriersFrom(actor);
  const barrier = stored.find((entry) => entry.id === barrierId);
  if (!barrier) return { removed: false, barrier: null, reason };
  const remaining = stored.filter((entry) => entry.id !== barrierId);
  if (actor?.setFlag) await actor.setFlag(scope(), BARRIER_FLAG, remaining);
  await deleteBarrierEffect(actor, barrier.activeEffectId);
  return { removed: true, barrier: { ...barrier, active: false, endReason: reason }, reason };
}

export async function removeBarriersBySpellInstance(actor, spellInstanceId, options = {}) {
  const matches = barriersFrom(actor).filter((entry) => entry.spellInstanceId === spellInstanceId);
  const removed = [];
  for (const barrier of matches) {
    const result = await removeBarrier(actor, barrier.id, options);
    if (result.removed) removed.push(result.barrier);
  }
  return removed;
}

export async function advanceBarrierDurations(actor, turnKey, { now = currentWorldTime() } = {}) {
  await expireBarriers(actor, { now });
  const stored = barriersFrom(actor);
  let changed = false;
  const next = stored.map((barrier) => {
    if (barrier.active === false || !["turns", "rounds"].includes(barrier.duration?.unit)) return barrier;
    const duration = advanceSpellDuration(barrier.duration, turnKey);
    changed ||= duration !== barrier.duration;
    return { ...barrier, duration };
  });
  const expired = next.filter((barrier) => barrier.active !== false && isSpellDurationExpired(barrier.duration, { now }));
  if (changed && actor?.setFlag) await actor.setFlag(scope(), BARRIER_FLAG, next);
  if (expired.length) return expireBarriers(actor, { now });
  return { expired: [], barriers: next };
}

export async function absorbDamage(actor, incoming, { barrierId = null, token = null, damageGroups = [] } = {}) {
  const amountIncoming = Math.max(0, amount(incoming));
  await expireBarriers(actor);
  const active = getActiveBarriers(actor);
  const area = getActiveAreaBarriers({ token, actor });
  const candidates = [
    ...active.map((barrier) => ({ scope: "actor", barrier })),
    ...area.map((candidate) => ({ scope: "area", ...candidate }))
  ];
  if (!candidates.length || amountIncoming <= 0) return { incoming: amountIncoming, absorbed: 0, remainingDamage: amountIncoming, destroyed: [], barrier: null };
  // When the caller does not choose a barrier, consume the oldest personal
  // barrier first, then the oldest area barrier. This keeps protection
  // deterministic without merging independent barrier pools.
  const ordered = [...candidates].sort((left, right) => {
    const scopeOrder = Number(left.scope === "area") - Number(right.scope === "area");
    if (scopeOrder) return scopeOrder;
    const createdOrder = Number(left.barrier.createdAt ?? 0) - Number(right.barrier.createdAt ?? 0);
    if (createdOrder) return createdOrder;
    return String(left.barrier.id ?? "").localeCompare(String(right.barrier.id ?? ""));
  });
  const selected = candidates.find(({ barrier }) => barrier.id === barrierId) ?? ordered[0] ?? null;
  if (!selected) return { incoming: amountIncoming, absorbed: 0, remainingDamage: amountIncoming, destroyed: [], barrier: null, unresolvedMultiple: true, barriers: candidates.map(({ barrier: entry }) => entry) };
  if (selected.scope === "area") return absorbAreaDamage(selected, amountIncoming, { damageGroups });
  const barrier = selected.barrier;
  const resolution = resolveBarrierAbsorption(barrier.current, barrier.maximum, amountIncoming);
  const updated = { ...barrier, current: resolution.next };
  const stored = barriersFrom(actor);
  if (resolution.destroyed) {
    updated.active = shouldRemoveOnZero(barrier) ? false : true;
    updated.destroyed = true;
    updated.destroyedAt = currentWorldTime();
    if (shouldRemoveOnZero(barrier)) {
      if (actor?.setFlag) await actor.setFlag(scope(), BARRIER_FLAG, stored.filter((entry) => entry.id !== barrier.id));
      await deleteBarrierEffect(actor, barrier.activeEffectId);
    } else if (actor?.setFlag) await actor.setFlag(scope(), BARRIER_FLAG, stored.map((entry) => entry.id === barrier.id ? updated : entry));
  } else if (actor?.setFlag) {
    await actor.setFlag(scope(), BARRIER_FLAG, stored.map((entry) => entry.id === barrier.id ? updated : entry));
  }
  return { ...resolution, barrier: updated, barrierScope: "actor", destroyed: resolution.destroyed ? [updated] : [] };
}

export function getBarrierFlagKey() { return BARRIER_FLAG; }

export const SpellBarrierService = Object.freeze({
  resolveBarrierAbsorption,
  getActiveBarriers,
  expireBarriers,
  expireAreaBarriers,
  createBarrier,
  removeBarrier,
  removeBarriersBySpellInstance,
  advanceBarrierDurations,
  absorbDamage,
  createAreaBarrier,
  getActiveAreaBarriers,
  registerSpellBarrierSocket,
  getBarrierFlagKey
});
