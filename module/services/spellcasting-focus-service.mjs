import { ITEM_TYPES } from "../config/constants.mjs";
import { multiplyDamageFormula } from "./weapon-characteristics-service.mjs";

function actorItems(actor) {
  const items = actor?.items?.contents ?? actor?.items ?? [];
  return Array.isArray(items) ? items : [...items];
}

export function getEquippedCastingFoci(actor) {
  return actorItems(actor).filter((item) => item?.type === ITEM_TYPES.FOCO_CONJURACAO && item.system?.equipped === true);
}

export function resolveCastingFocus(actor, focusId = null) {
  const equipped = getEquippedCastingFoci(actor);
  if (focusId) {
    const focus = equipped.find((item) => item.id === focusId);
    return focus ? { focus, reason: null } : { focus: null, reason: "invalidFocusSelection", candidates: equipped };
  }
  if (equipped.length === 0) return { focus: null, reason: "noEquippedFocus" };
  if (equipped.length > 1) return { focus: null, reason: "multipleEquippedFoci", candidates: equipped };
  return { focus: equipped[0], reason: null };
}

export function isFocusHeldWithTwoHands(actor, focus) {
  if (!focus?.id) return false;
  const hands = actor?.system?.hands ?? {};
  return hands.mainHand === focus.id && hands.offHand === focus.id;
}

export function calculateFocusManaReduction(actor, focusId = null) {
  const { focus } = resolveCastingFocus(actor, focusId);
  const efficiency = focus?.system?.characteristics?.eficiencia;
  if (!focus || efficiency?.enabled !== true || !isFocusHeldWithTwoHands(actor, focus)) return 0;
  const reduction = Number(efficiency.manaReduction);
  return Number.isInteger(reduction) && reduction > 0 ? reduction : 0;
}

export function calculateFocusAdjustedManaCost(cost, actor, focusId = null) {
  const baseCost = Number(cost);
  if (!Number.isFinite(baseCost)) return cost;
  return Math.max(0, Math.trunc(baseCost) - calculateFocusManaReduction(actor, focusId));
}

export function applyFocusPersistence(mechanics, actor, focusId = null) {
  const { focus } = resolveCastingFocus(actor, focusId);
  const persistence = focus?.system?.characteristics?.persistencia;
  const baseTurns = Number(mechanics?.durationTurns);
  const increase = Number(persistence?.durationTurns);
  if (persistence?.enabled !== true || mechanics?.durationUnit !== "turns"
    || !Number.isInteger(baseTurns) || baseTurns <= 0
    || !Number.isInteger(increase) || increase <= 0) return mechanics;
  return { ...mechanics, durationTurns: baseTurns + increase };
}

/**
 * Builds a per-target Trajetória damage part only from a measured path length
 * supplied by the caller. The current casting dialog does not measure that
 * path, so no caster-to-target estimate is made here.
 */
export function resolveFocusTrajectoryDamagePart({ actor, mechanics, distanceSpaces, damageParts = [], focusId = null } = {}) {
  const { focus, reason } = resolveCastingFocus(actor, focusId);
  if (!focus) return { part: null, reason };
  const trajectory = focus.system?.characteristics?.trajetoria;
  if (trajectory?.enabled !== true) return { part: null, reason: "trajectoryDisabled" };
  if (!["single", "multiple"].includes(mechanics?.targeting?.type)) return { part: null, reason: "unsupportedTargeting" };
  if (!Number.isInteger(distanceSpaces) || distanceSpaces <= 0) return { part: null, reason: "measuredPathRequired" };
  if (!Array.isArray(damageParts) || damageParts.length !== 1) return { part: null, reason: "ambiguousDamageType" };
  const damageFormula = String(trajectory.damageFormula ?? "").trim();
  if (!damageFormula) return { part: null, reason: "missingDamageFormula" };
  const formula = multiplyDamageFormula(damageFormula, distanceSpaces);
  if (!formula) return { part: null, reason: "invalidDamageFormula" };
  const [damagePart] = damageParts;
  return {
    part: {
      formula,
      nature: damagePart.nature,
      type: damagePart.type,
      source: "trajectory",
      distanceSpaces
    },
    reason: null,
    focus
  };
}

export function getExplicitTrajectoryDistance(target, distances) {
  const token = target?.token?.document ?? target?.token;
  const keys = [token?.id, target?.token?.id, target?.actor?.id].filter(Boolean);
  for (const key of keys) {
    const value = distances instanceof Map ? distances.get(key) : distances?.[key];
    if (Number.isInteger(value) && value > 0) return value;
  }
  return null;
}

export const SpellcastingFocusService = Object.freeze({
  getEquippedCastingFoci,
  resolveCastingFocus,
  isFocusHeldWithTwoHands,
  calculateFocusManaReduction,
  calculateFocusAdjustedManaCost,
  applyFocusPersistence,
  resolveFocusTrajectoryDamagePart,
  getExplicitTrajectoryDistance
});
