import { SYSTEM_ID } from "../config/constants.mjs";
import { SpellRegionService } from "./spell-region-service.mjs";

const FLAG_SCOPE = () => globalThis.game?.system?.id ?? SYSTEM_ID;
const FLAG = "abjurationEffects";
const REGION_FLAG = "abjuration";

function id() {
  return globalThis.foundry?.utils?.randomID?.() ?? `abjuration-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function records(actor) {
  const value = actor?.getFlag?.(FLAG_SCOPE(), FLAG);
  return Array.isArray(value) ? value : [];
}

async function save(actor, entries) {
  if (actor?.setFlag) await actor.setFlag(FLAG_SCOPE(), FLAG, entries);
  return entries;
}

function operationData(effect) {
  return { ...(effect?.[effect?.type] ?? {}) };
}

export function getActiveAbjurationEffects(actor, kind = null) {
  return records(actor).filter((entry) => entry.active !== false && (!kind || entry.kind === kind));
}

export async function createGuardian({ targetActor, sourceActor, sourceItem, spellInstanceId, effect, duration }) {
  const configured = operationData(effect);
  const current = records(targetActor);
  const existing = current.find((entry) => entry.kind === "guardian" && entry.spellInstanceId === spellInstanceId);
  if (existing) return { guardian: existing, created: false };
  const guardian = {
    id: id(), kind: "guardian", active: true, spellInstanceId,
    sourceActorUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    targetActorUuid: targetActor?.uuid ?? targetActor?.id ?? null,
    remaining: Math.max(0, Number(configured.absorption ?? 25)),
    maximum: Math.max(0, Number(configured.absorption ?? 25)),
    attackFormula: String(configured.attackFormula || "2d6"),
    attackDamageType: configured.attackDamageType || "radiante",
    attackNature: configured.attackNature || "magical",
    usedAttacks: [], duration: duration ?? null
  };
  await save(targetActor, [...current, guardian]);

  // A configured Actor is optional for the protection itself. When supplied,
  // use the existing summon pipeline so the Guardian remains a real token.
  if (configured.modelUuid) {
    try {
      const { SpellSummonService } = await import("./spell-summon-service.mjs");
      const result = await SpellSummonService.createSummons({
        actor: sourceActor, item: sourceItem, mechanics: { targeting: { type: "single", relation: "ally" } },
        effects: [{ type: "summon", id: `${effect.id ?? "guardian"}:summon`, summon: {
          modelUuid: configured.modelUuid, modelName: configured.modelName, quantity: 1,
          placement: "casterAdjacent", mobility: "mobile", participateInCombat: false,
          endOnCombat: false, endOnDestroyed: true, dismissible: true, summonDurationTurns: 0
        } }], spellInstanceId, duration, placement: null
      });
      guardian.summons = result.summons ?? [];
      await save(targetActor, records(targetActor).map((entry) => entry.id === guardian.id ? guardian : entry));
    } catch (error) {
      console.error("CMET | Não foi possível criar o token do Guardião do entre-mundos; a proteção continuará ativa.", error);
    }
  }
  return { guardian, created: true };
}

export async function absorbGuardianDamage(actor, amount) {
  const entries = records(actor);
  let remaining = Math.max(0, Number(amount) || 0);
  let absorbed = 0;
  let changed = false;
  const updated = entries.map((entry) => {
    if (entry.kind !== "guardian" || entry.active === false || remaining <= 0) return entry;
    const shield = Math.max(0, Number(entry.remaining) || 0);
    const used = Math.min(shield, remaining);
    if (!used) return entry;
    remaining -= used; absorbed += used; changed = true;
    const next = { ...entry, remaining: shield - used, active: shield - used > 0 };
    return next;
  });
  if (changed) await save(actor, updated);
  return { remainingDamage: remaining, absorbed, changed };
}

export async function consumeSilentVeil(actor, school) {
  const current = records(actor);
  const veil = current.find((entry) => entry.kind === "silentVeil" && entry.active !== false && (entry.mentalTypes ?? ["encantamento", "ilusao"]).includes(school));
  if (!veil) return { canceled: false, advantage: false };
  const remainingCharges = Math.max(0, Number(veil.remainingCharges ?? 1) - 1);
  await save(actor, current.map((entry) => entry.id === veil.id ? { ...entry, remainingCharges, active: remainingCharges > 0, advantageNextWill: true } : entry));
  return { canceled: true, advantage: true, veilId: veil.id };
}

async function updateRegion(region, data) {
  if (!region?.setFlag) return region;
  await region.setFlag(FLAG_SCOPE(), REGION_FLAG, data);
  return region;
}

export async function registerRegionEffect({ region, effect, spellInstanceId, sourceActor, sourceItem, duration }) {
  if (!region) return null;
  const data = {
    id: id(), kind: effect.type, spellInstanceId,
    sourceActorUuid: sourceActor?.uuid ?? sourceActor?.id ?? null,
    sourceItemUuid: sourceItem?.uuid ?? null,
    duration: duration ?? null, configuration: operationData(effect), active: true
  };
  await updateRegion(region, data);
  return data;
}

export async function applyEffect({ effect, targetActor, sourceActor, sourceItem, spellInstanceId, areaRegion = null, duration = null }) {
  if (effect.type === "guardian") return { type: "guardian", ...(await createGuardian({ targetActor, sourceActor, sourceItem, spellInstanceId, effect, duration })) };
  if (["threshold", "redirectRift", "inertiaSphere"].includes(effect.type)) {
    const regionEffect = await registerRegionEffect({ region: areaRegion, effect, spellInstanceId, sourceActor, sourceItem, duration });
    if (!regionEffect) {
      console.warn("CMET | O efeito de abjuração exige uma Region de área, mas nenhuma foi criada.", { effectType: effect.type, spellInstanceId });
      return { type: effect.type, failed: true, errorCode: "abjurationRegionRequired" };
    }
    return { type: effect.type, regionId: areaRegion.id, created: true };
  }
  if (effect.type === "silentVeil") {
    const configured = operationData(effect);
    const current = records(targetActor);
    const existing = current.find((entry) => entry.kind === "silentVeil" && entry.spellInstanceId === spellInstanceId);
    if (existing) return { type: effect.type, veilId: existing.id, created: false };
    const veil = { id: id(), kind: "silentVeil", active: true, spellInstanceId, remainingCharges: Math.max(1, Number(configured.charges ?? 1)), advantageSkill: configured.advantageSkill || "vontade", mentalTypes: configured.mentalTypes ?? ["encantamento", "ilusao"], sourceActorUuid: sourceActor?.uuid ?? sourceActor?.id ?? null, sourceItemUuid: sourceItem?.uuid ?? null, duration: duration ?? null };
    await save(targetActor, [...current, veil]);
    return { type: effect.type, veilId: veil.id, charges: veil.remainingCharges, created: true };
  }
  return { type: effect.type, manual: true };
}

export async function removeEffectsBySpellInstance(spellInstanceId, actors = []) {
  let changed = false;
  for (const actor of actors) {
    const current = records(actor);
    const next = current.filter((entry) => entry.spellInstanceId !== spellInstanceId);
    if (next.length !== current.length) { await save(actor, next); changed = true; }
  }
  for (const region of SpellRegionService.getActiveSpellRegions()) {
    if (SpellRegionService.getSpellRegionFlag(region)?.spellInstanceId !== spellInstanceId) continue;
    if (region.delete) await region.delete();
  }
  return changed;
}

export async function advanceDurations(actor, turnKey) {
  const current = records(actor);
  if (!current.length) return false;
  const next = current.map((entry) => {
    const duration = entry.duration;
    if (!duration || !["turns", "rounds"].includes(duration.unit) || duration.lastTurnKey === turnKey) return entry;
    return { ...entry, duration: { ...duration, remainingTurns: Math.max(0, Number(duration.remainingTurns ?? duration.value) - 1), lastTurnKey: turnKey }, active: Number(duration.remainingTurns ?? duration.value) - 1 > 0 };
  }).filter((entry) => entry.active !== false);
  if (next.length !== current.length || next.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(current[index]))) await save(actor, next);
  return next.length !== current.length;
}

export function projectileBlocked({ attackerToken, targetToken } = {}) {
  if (!attackerToken || !targetToken) return false;
  return SpellRegionService.getActiveSpellRegions().some((region) => {
    const flag = SpellRegionService.getSpellRegionFlag(region);
    const abjuration = region?.getFlag?.(FLAG_SCOPE(), REGION_FLAG) ?? null;
    if (abjuration?.kind !== "redirectRift" || abjuration.active === false) return false;
    return SpellRegionService.isTokenInRegion(region, targetToken);
  });
}

export function filterBoundaryDamage({ amount, damageGroups = [], sourceToken = null, targetToken = null } = {}) {
  if (!sourceToken || !targetToken) return { remainingDamage: amount, blocked: 0 };
  let blocked = 0;
  for (const region of SpellRegionService.getActiveSpellRegions()) {
    const effect = region?.getFlag?.(FLAG_SCOPE(), REGION_FLAG);
    if (effect?.kind !== "threshold" || effect.active === false) continue;
    if (SpellRegionService.isTokenInRegion(region, sourceToken) === SpellRegionService.isTokenInRegion(region, targetToken)) continue;
    const types = new Set(effect.configuration?.blockedDamageTypes ?? ["fogo", "frio"]);
    blocked += damageGroups.filter((group) => types.has(group.type)).reduce((total, group) => total + Math.max(0, Number(group.rawDamage ?? group.amount ?? 0)), 0);
  }
  return { remainingDamage: Math.max(0, Number(amount) - blocked), blocked };
}

function pointInsideRegion(region, point) {
  if (!region || !point) return false;
  if (typeof region.testPoint === "function") return Boolean(region.testPoint({ x: point.x, y: point.y, elevation: 0 }));
  const area = SpellRegionService.getSpellRegionFlag(region)?.area;
  if (area?.center && area?.size != null) {
    const radius = SpellRegionService.areaRadiusPixels(area.size);
    return Math.hypot(point.x - Number(area.center.x), point.y - Number(area.center.y)) <= radius;
  }
  return false;
}

function dodgeValue(actor) {
  const direct = actor?.system?.esquivar ?? actor?.system?.attributes?.combate?.skills?.esquivar ?? actor?.system?.attributes?.agilidade?.value;
  const value = Number(direct);
  return Number.isFinite(value) ? value : null;
}

export async function handleMovement(tokenDocument, movement, _operation, user = null) {
  const userId = typeof user === "string" ? user : user?.id;
  if (userId && userId !== globalThis.game?.user?.id) return;
  const path = movement?.waypoints ?? [movement?.origin, movement?.destination];
  const origin = path?.[0];
  const destination = path?.[path.length - 1];
  const token = tokenDocument?.object ?? tokenDocument;
  const actor = token?.actor ?? tokenDocument?.actor;
  if (!origin || !destination || !actor) return;
  for (const region of SpellRegionService.getActiveSpellRegions()) {
    const effect = region?.getFlag?.(FLAG_SCOPE(), REGION_FLAG);
    if (!effect?.active || !["threshold", "inertiaSphere"].includes(effect.kind)) continue;
    const fromInside = pointInsideRegion(region, origin);
    const toInside = pointInsideRegion(region, destination);
    if (fromInside === toInside) continue;
    try {
      const effectKind = effect.kind;
      const roll = new Roll(effectKind === "inertiaSphere" ? "1d100" : (effect.configuration?.crossingFormula || "1d6"));
      if (effectKind === "threshold") {
        await roll.evaluate();
        const type = toInside ? (effect.configuration?.crossingDamageTypeEntering || "fogo") : (effect.configuration?.crossingDamageTypeLeaving || "frio");
        const { DamageApplicationService } = await import("./damage-application-service.mjs");
        await DamageApplicationService.applyDamage({ actor, token, amount: Number(roll.total), damageGroups: [{ rawDamage: Number(roll.total), nature: "magical", type }] });
      } else if (effectKind === "inertiaSphere" && !toInside) {
        const target = dodgeValue(actor);
        await roll.evaluate();
        const success = target != null && Number(roll.total) <= target;
        if (!success && tokenDocument?.update) {
          // Foundry has already completed the movement when this hook runs;
          // restoring the last waypoint is the v14-safe equivalent of the
          // sphere pulling the creature one space back inside.
          await tokenDocument.update({ x: Number(origin.x), y: Number(origin.y) });
        }
      }
    } catch (error) {
      console.error("CMET | Falha ao aplicar o dano de travessia do Limiar de Fogo e Gelo.", error);
    }
  }
}

export function registerSpellAbjurationHooks() {
  Hooks.on("moveToken", handleMovement);
  Hooks.on("cmetAttackConfirmed", async (payload) => {
    const actor = payload?.actor;
    if (!actor) return;
    const guardians = getActiveAbjurationEffects(actor, "guardian");
    if (!guardians.length || !payload.effectiveHitTargets?.length) return;
    for (const guardian of guardians) {
      if (guardian.usedAttacks?.includes(payload.attackId)) continue;
      const usedAttacks = [...(guardian.usedAttacks ?? []), payload.attackId].slice(-20);
      await save(actor, records(actor).map((entry) => entry.id === guardian.id ? { ...entry, usedAttacks } : entry));
      for (const targetToken of payload.effectiveHitTargets) {
        const targetActor = targetToken?.actor;
        if (!targetActor) continue;
        try {
          const roll = new Roll(guardian.attackFormula || "2d6");
          await roll.evaluate();
          const { DamageApplicationService } = await import("./damage-application-service.mjs");
          await DamageApplicationService.applyDamage({ actor: targetActor, token: targetToken, amount: Number(roll.total), damageGroups: [{ rawDamage: Number(roll.total), nature: guardian.attackNature, type: guardian.attackDamageType }] });
        } catch (error) { console.error("CMET | Falha no dano do Guardião do entre-mundos.", error); }
      }
    }
  });
}

export const SpellAbjurationService = Object.freeze({
  getActiveAbjurationEffects, createGuardian, absorbGuardianDamage, applyEffect,
  consumeSilentVeil, projectileBlocked, filterBoundaryDamage, handleMovement,
  removeEffectsBySpellInstance, advanceDurations, registerSpellAbjurationHooks
});
