import { ITEM_TYPES, SKILL_LABELS, SYSTEM_ID } from "../config/constants.mjs";
import { SPELL_DEFENSE_TYPES, SPELL_MODIFIER_PROPERTIES } from "../config/spell-config.mjs";
import { ARMOR_ELEMENTS } from "../config/armor-config.mjs";
import { CombatActionError, CombatActionService } from "./combat-action-service.mjs";
import { applyDamage, calculateDamageApplication } from "./damage-application-service.mjs";
import { DamageReductionService } from "./damage-reduction-service.mjs";
import { DamageRollService } from "./damage-roll-service.mjs";
import { compareSkillRolls, findSkillDefinition, sendSkillRollToChat } from "./skill-roll-service.mjs";
import { openSkillRollDialog } from "../dialogs/skill-roll-dialog.mjs";
import { applyNamedCondition, clearNamedCondition, getConditionDefinition, getConditionStatusSnapshot, getNamedCondition, processConditionTurnStart, resolveConditionKey, setActorConditionFlag, syncNamedConditionEffect } from "./combat-condition-service.mjs";
import { calculateCharacterDerivedData } from "./character-calculations.mjs";
import { requestSpellDefense } from "./combat-attack-service.mjs";
import { SpellBarrierService } from "./spell-barrier-service.mjs";
import { SpellModifierService } from "./spell-modifier-service.mjs";
import { SpellEvasionService } from "./spell-evasion-service.mjs";
import { SpellReactionService } from "./spell-reaction-service.mjs";
import { SpellRegionService } from "./spell-region-service.mjs";
import { SpellSummonService } from "./spell-summon-service.mjs";
import { SpellAbjurationService } from "./spell-abjuration-service.mjs";
import { createSpellDuration, currentWorldTime } from "./spell-effect-duration-service.mjs";
import { arePotentialAdversaries, measureTokenDistance } from "./weapon-combat-state-service.mjs";
import { applyFocusPersistence, calculateFocusAdjustedManaCost, getEquippedCastingFoci, getExplicitTrajectoryDistance, resolveCastingFocus, resolveFocusTrajectoryDamagePart } from "./spellcasting-focus-service.mjs";

const FLAG_SCOPE = () => globalThis.game?.system?.id ?? SYSTEM_ID;
const ACTIVE_SPELLS_FLAG = "spellEffects";
const PERIODIC_EFFECTS_FLAG = "spellPeriodicEffects";
const PENDING_ROLL_TESTS_FLAG = "spellPendingRollTests";
const CONCENTRATION_FLAG = "concentration";
const activeAttempts = new Map();
const areaHealingMutationQueues = new Map();

export class SpellCastingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SpellCastingError";
    this.code = code;
  }
}

function number(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function spellNotificationKey(code) {
  const areaCodes = new Set(["invalidAreaOrigin", "invalidAreaAttachment", "unsupportedAreaShape", "invalidAreaSize", "areaCasterTokenRequired", "areaPositionRequired", "areaPlacementUnavailable"]);
  const summonCodes = new Set(["summonModelRequired", "summonModelInvalid", "summonCasterTokenRequired", "summonSceneRequired", "summonPositionRequired", "summonPositionInvalid", "summonPositionOccupied", "summonRangeExceeded", "summonLineOfSightRequired", "summonPositionBlocked", "summonTokenCreationFailed"]);
  return `CMET.Spell.${areaCodes.has(code) ? "AreaNotifications" : summonCodes.has(code) ? "SummonNotifications" : "Notifications"}.${code}`;
}

export function normalizeSpellMechanics(item) {
  const mechanics = item?.system?.mechanics ?? {};
  const targeting = mechanics.targeting ?? {};
  const defense = mechanics.defense ?? {};
  const concentration = mechanics.concentration ?? {};
  const rawMechanics = item?._source?.system?.mechanics;
  const durationUnit = rawMechanics && !Object.hasOwn(rawMechanics, "durationUnit") && number(mechanics.durationTurns) > 0 ? "turns" : mechanics.durationUnit;
  const configuredEffects = Array.isArray(mechanics.effects) ? mechanics.effects : [];
  const abjurationArea = configuredEffects.find((effect) => effect.type === "threshold" || effect.type === "inertiaSphere" || effect.type === "redirectRift");
  const configuredAreaSize = number(targeting.areaSize);
  const defaultAreaSize = abjurationArea?.type === "threshold"
    ? number(abjurationArea.threshold?.radius)
    : abjurationArea?.type === "inertiaSphere"
      ? number(abjurationArea.inertiaSphere?.diameter) / 2
      : abjurationArea?.type === "redirectRift" ? 1 : 0;
  return {
    actionCost: 1,
    targeting: {
      type: targeting.type || "single",
      relation: targeting.relation || "any",
      rangeMode: targeting.rangeMode || "distance",
      range: targeting.rangeMode && targeting.rangeMode !== "distance" ? 0 : Math.max(0, number(targeting.range)),
      areaShape: targeting.areaShape || "radius",
      areaSize: Math.max(0, configuredAreaSize || defaultAreaSize),
      areaOrigin: targeting.areaOrigin || "caster",
      areaAttachment: targeting.areaAttachment || "fixed"
    },
    defense: {
      type: defense.type || "none",
      skillKey: defense.skillKey || "",
      testId: defense.testId || "",
      successOutcome: defense.successOutcome || "avoid",
      instructions: defense.instructions || ""
    },
    concentration: {
      required: concentration.required === true,
      turns: Math.max(0, Math.trunc(number(concentration.turns)))
    },
    durationUnit: durationUnit || "instant",
    durationValue: Math.max(0, Math.trunc(number(mechanics.durationValue))),
    durationTurns: durationUnit && durationUnit !== "turns" ? 0 : Math.max(0, Math.trunc(number(mechanics.durationTurns))) || (item?.name?.toLocaleLowerCase?.() === "incendiar" ? 3 : 0),
    rollTests: Array.isArray(mechanics.rollTests) ? mechanics.rollTests : [],
    rolls: Array.isArray(mechanics.rolls) ? mechanics.rolls : [],
    effects: configuredEffects,
    upgrades: Array.isArray(mechanics.upgrades) ? mechanics.upgrades : []
  };
}

export function calculateSpellManaCost(item, selectedUpgrades = []) {
  const mechanics = normalizeSpellMechanics(item);
  const upgrades = new Map(mechanics.upgrades.map((upgrade) => [upgrade.id, upgrade]));
  const selections = Array.isArray(selectedUpgrades) ? selectedUpgrades : [];
  return Math.max(0, Math.trunc(number(item?.system?.manaCost)) + selections.reduce((total, selection) => {
    const id = typeof selection === "string" ? selection : selection?.id;
    const configured = upgrades.get(id);
    const applications = Math.max(0, Math.trunc(number(typeof selection === "object" ? selection.applications : 1, 1)));
    if (!configured || applications <= 0) return total;
    const maxApplications = Math.max(0, Math.trunc(number(configured.maxApplications, 1)));
    return total + Math.trunc(number(configured.manaCost)) * (maxApplications === 0 ? applications : Math.min(applications, maxApplications));
  }, 0));
}

function actorMana(actor) {
  return number(actor?.system?.resources?.mana?.value, NaN);
}

export function getSpellCombatant(actor, combat = globalThis.game?.combat) {
  if (!combat?.started || !actor) return null;
  const tokenId = actor.token?.document?.id ?? actor.token?.id;
  return combat.combatants?.find?.((combatant) => tokenId
    ? combatant.tokenId === tokenId
    : combatant.actor === actor || combatant.actor?.uuid === actor.uuid) ?? null;
}

export function getActiveSpellConcentration(actor) {
  return actor?.getFlag?.(FLAG_SCOPE(), CONCENTRATION_FLAG) ?? null;
}

export function validateSpellTargets({ actor, mechanics, targetTokens = [] } = {}) {
  const targets = Array.isArray(targetTokens) ? targetTokens : [];
  const type = mechanics?.targeting?.type ?? "single";
  if (type === "point") return { valid: true, targets: [] };
  if (type === "self" || type === "manual") return { valid: true, targets };
  if (type === "single" && targets.length !== 1) return { valid: false, code: "invalidTargets" };
  if (type === "area") {
    const areaValidation = SpellRegionService.validateAreaConfiguration({ actor, mechanics });
    // Keep direct programmatic callers compatible with older area items that
    // supplied explicit targets. The normal UI path always uses a Region.
    if (!areaValidation.valid && areaValidation.code !== "areaPositionRequired" && !(targets.length && areaValidation.code === "areaCasterTokenRequired")) return areaValidation;
    return { valid: true, targets: targets.length ? targets : [] };
  }
  if (type === "multiple" && targets.length < 1) return { valid: false, code: "invalidTargets" };
  const relation = mechanics?.targeting?.relation ?? "any";
  if (targets.some((target) => !targetHasActor(target) || !spellTargetMatchesRelation({ actor, target, relation }))) {
    return { valid: false, code: "invalidTargets" };
  }
  const maximum = number(mechanics?.targeting?.range);
  const source = actor?.token?.object ?? actor?.token ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((token) => token.actor === actor);
  if (maximum > 0 && source) {
    const outOfRange = targets.some((target) => {
      const distance = measureTokenDistance(source, target);
      return Number.isFinite(distance) && distance > maximum;
    });
    if (outOfRange) return { valid: false, code: "rangeExceeded" };
  }
  return { valid: true, targets };
}

function hasActiveConcentration(actor) {
  const concentration = getActiveSpellConcentration(actor);
  return Boolean(concentration?.active && !concentration.completed);
}

export function resolveSpellCastingSkill(actor, item) {
  const school = item?.system?.school;
  const definition = findSkillDefinition(school);
  const value = definition && actor?.system?.attributes?.[definition.key]?.skills?.[school];
  if (definition && Number.isFinite(Number(value))) {
    return { kind: "skill", skillKey: school, skillLabel: game.i18n.localize(`CMET.Spell.Schools.${school}`), baseValue: Number(value) };
  }

  // NPCs do not use the player skill tree. These paths are intentionally limited
  // to the simplified attributes exposed by NPC data models.
  const simplified = actor?.system?.ataqueMagico
    ?? actor?.system?.attributes?.ataqueMagico?.value
    ?? actor?.system?.attributes?.ataqueMagico;
  if (Number.isFinite(Number(simplified))) {
    return { kind: "attribute", skillKey: "ataqueMagico", skillLabel: game.i18n.localize("CMET.Spell.SimplifiedMagicAttack"), baseValue: Number(simplified) };
  }
  return null;
}

export function validateSpellConditionKeys(mechanics = {}, selectedUpgrades = []) {
  const entries = (Array.isArray(mechanics.effects) ? mechanics.effects : []).map((effect, index) => ({
    effect,
    path: `effects.${index}`
  }));
  const upgrades = Array.isArray(mechanics.upgrades) ? mechanics.upgrades : [];
  const byId = new Map(upgrades.map((upgrade, index) => [upgrade.id, { upgrade, index }]));
  for (const selection of Array.isArray(selectedUpgrades) ? selectedUpgrades : []) {
    const id = typeof selection === "string" ? selection : selection?.id;
    const configured = byId.get(id);
    if (!configured) continue;
    const requested = Math.max(1, Math.trunc(number(typeof selection === "object" ? selection.applications : 1)));
    const limit = Math.max(0, Math.trunc(number(configured.upgrade.maxApplications, 1)));
    const applications = limit === 0 ? requested : Math.min(requested, limit);
    for (let application = 0; application < applications; application += 1) {
      for (const [effectIndex, effect] of (configured.upgrade.effects ?? []).entries()) {
        entries.push({ effect, path: `upgrades.${configured.index}.effects.${effectIndex}` });
      }
    }
  }
  const invalid = entries.flatMap(({ effect, path }) => {
    if (!effect || !["conditionAdd", "conditionRemove"].includes(effect.type)) return [];
    const resolution = resolveConditionKey(effect.conditionKey);
    if (resolution.key) return [];
    return [{
      path,
      operationId: effect.id ?? path,
      conditionKey: String(effect.conditionKey ?? "").trim(),
      reason: resolution.reason
    }];
  });
  return { valid: invalid.length === 0, invalid };
}

function resolveNpcAttribute(actor, key) {
  const direct = actor?.system?.[key];
  if (Number.isFinite(Number(direct))) return Number(direct);
  const nested = actor?.system?.attributes?.[key];
  if (Number.isFinite(Number(nested?.value))) return Number(nested.value);
  if (Number.isFinite(Number(nested))) return Number(nested);
  return null;
}

export function validateSpellCast({ actor, item, selectedUpgrades = [], selectedFocusId = null, allowAmbiguousFocus = false, validateMana = true, targetTokens = [], combat = globalThis.game?.combat, validateTargets = true } = {}) {
  if (!actor || !item || item.type !== ITEM_TYPES.MAGIA) return { valid: false, code: "invalidSpell" };
  const focusResolution = resolveCastingFocus(actor, selectedFocusId);
  if (focusResolution.reason === "multipleEquippedFoci" && !allowAmbiguousFocus) return { valid: false, code: "multipleEquippedFoci", candidates: focusResolution.candidates };
  if (focusResolution.reason === "invalidFocusSelection") return { valid: false, code: "invalidFocusSelection" };
  const focusId = focusResolution.focus?.id ?? null;
  const mechanics = applyFocusPersistence(normalizeSpellMechanics(item), actor, focusId);
  const conditionValidation = validateSpellConditionKeys(mechanics, selectedUpgrades);
  if (!conditionValidation.valid) return { valid: false, code: "invalidCondition", invalidConditions: conditionValidation.invalid, mechanics };
  const casting = resolveSpellCastingSkill(actor, item);
  if (!casting) return { valid: false, code: "invalidSchool" };
  const cost = calculateFocusAdjustedManaCost(calculateSpellManaCost(item, selectedUpgrades), actor, focusId);
  if (validateMana && (!Number.isFinite(actorMana(actor)) || actorMana(actor) < cost)) return { valid: false, code: "insufficientMana", cost };
  if (hasActiveConcentration(actor) && mechanics.concentration.required) return { valid: false, code: "alreadyConcentrating", cost, casting };
  const targetValidation = validateTargets ? validateSpellTargets({ actor, mechanics, targetTokens }) : { valid: true, targets: targetTokens };
  if (!targetValidation.valid) return { valid: false, code: targetValidation.code };
  const combatant = getSpellCombatant(actor, combat);
  if (combat?.started && !combatant) return { valid: false, code: "notInCombat", cost, casting };
  if (combatant) {
    const state = CombatActionService.getState(combatant);
    if (state.current < mechanics.actionCost) return { valid: false, code: "insufficientActions", cost, casting, combatant };
    if (combat.combatant && combat.combatant.id !== combatant.id) return { valid: false, code: "notActiveTurn", cost, casting, combatant };
  }
  return { valid: true, cost, casting, combatant, mechanics, targets: targetValidation.targets, focusId };
}

function currentTurnKey(combatant) {
  const combat = combatant?.combat ?? globalThis.game?.combat;
  if (!combat?.id || !Number.isInteger(combat.round) || !Number.isInteger(combat.turn)) return null;
  return `${combat.id}:${combat.round}:${combat.turn}:${combatant.id}`;
}

async function paySpellResources({ actor, combatant, cost, actionCost }) {
  const manaBefore = actorMana(actor);
  if (!Number.isFinite(manaBefore) || manaBefore < cost) throw new SpellCastingError("insufficientMana", game.i18n.localize("CMET.Spell.Notifications.InsufficientMana"));
  await actor.update({ "system.resources.mana.value": manaBefore - cost });
  try {
    if (combatant) await CombatActionService.spendAction(combatant, actionCost);
  } catch (error) {
    try { await actor.update({ "system.resources.mana.value": manaBefore }); } catch (rollbackError) { console.error("CMET | Falha ao reverter Mana após falha de ação.", rollbackError); }
    if (error instanceof CombatActionError && error.code === "insufficientActions") throw new SpellCastingError("insufficientActions", game.i18n.localize("CMET.Spell.Notifications.InsufficientActions"));
    throw error;
  }
  return { manaBefore, manaAfter: manaBefore - cost, actionCost };
}

export async function beginSpellAttempt({ actor, item, selectedUpgrades = [], selectedFocusId = null, targetTokens = [], combat = globalThis.game?.combat } = {}) {
  const key = `${actor?.uuid ?? actor?.id}:${item?.uuid ?? item?.id}`;
  if (activeAttempts.has(key)) throw new SpellCastingError("duplicateAttempt", game.i18n.localize("CMET.Spell.Notifications.duplicateAttempt"));
  const validation = validateSpellCast({ actor, item, selectedUpgrades, selectedFocusId, targetTokens, combat });
  if (!validation.valid) {
    const notification = validation.code === "invalidCondition"
      ? game.i18n.format("CMET.Spell.Notifications.invalidCondition", { condition: validation.invalidConditions?.[0]?.conditionKey || "" })
      : game.i18n.localize(spellNotificationKey(validation.code));
    throw new SpellCastingError(validation.code, notification);
  }
  const summonValidation = await SpellSummonService.validateSummonEffects([
    ...validation.mechanics.effects,
    ...selectedUpgradeEffects(validation.mechanics, selectedUpgrades)
  ]);
  if (!summonValidation.valid) {
    throw new SpellCastingError(summonValidation.code, game.i18n.localize(spellNotificationKey(summonValidation.code)));
  }
  const operation = (async () => {
    const payment = await paySpellResources({ actor, combatant: validation.combatant, cost: validation.cost, actionCost: validation.mechanics.actionCost });
    return { ...validation, payment, startedAt: Date.now(), turnKey: currentTurnKey(validation.combatant) };
  })();
  activeAttempts.set(key, operation);
  try { return await operation; } catch (error) { activeAttempts.delete(key); throw error; }
}

function spellAttemptKey(actor, item) {
  return `${actor?.uuid ?? actor?.id}:${item?.uuid ?? item?.id}`;
}

export function finishSpellAttempt({ actor, item } = {}) {
  activeAttempts.delete(spellAttemptKey(actor, item));
}

function selectedUpgradeEffects(mechanics, selectedUpgrades) {
  const byId = new Map(mechanics.upgrades.map((upgrade) => [upgrade.id, upgrade]));
  return (Array.isArray(selectedUpgrades) ? selectedUpgrades : []).flatMap((selection) => {
    const configured = byId.get(typeof selection === "string" ? selection : selection?.id);
    if (!configured) return [];
    const requested = Math.max(1, Math.trunc(number(typeof selection === "object" ? selection.applications : 1)));
    const limit = Math.max(0, Math.trunc(number(configured.maxApplications, 1)));
    const applications = limit === 0 ? requested : Math.min(requested, limit);
    return Array.from({ length: applications }, () => configured.effects ?? []).flat();
  });
}

function getTargetActor(target) {
  return target?.actor ?? target?.document?.actor ?? target;
}

function targetHasActor(target) {
  return Boolean(target?.actor ?? target?.document?.actor ?? target?.documentName === "Actor");
}

function getTargetLabel(target) {
  return target?.name ?? target?.actor?.name ?? target?.document?.name ?? game.i18n.localize("CMET.Spell.Targets.Target");
}

function spellTargetMatchesRelation({ actor, target, relation = "any" } = {}) {
  const targetActor = getTargetActor(target);
  if (!targetActor) return false;
  if (relation === "self") return targetActor === actor;
  // A non-self spell must never fall back to the caster when the target list
  // is stale or was supplied by a caller instead of the selection dialog.
  if (targetActor === actor) return false;
  if (relation === "enemy") {
    const casterToken = actor?.token?.object ?? actor?.token ?? null;
    return !casterToken || !target || arePotentialAdversaries(casterToken, target);
  }
  if (relation === "ally") {
    const casterToken = actor?.token?.object ?? actor?.token ?? null;
    return !casterToken || !target || !arePotentialAdversaries(casterToken, target);
  }
  return true;
}

function findActorById(actorId) {
  return game.actors?.get?.(actorId)
    ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].map((token) => token.actor).find((actor) => actor?.id === actorId)
    ?? null;
}

async function findActorByUuid(uuid, fallbackId = null) {
  if (uuid && typeof globalThis.fromUuid === "function") {
    try {
      const document = await fromUuid(uuid);
      if (document?.documentName === "Actor" || document?.type) return document;
    } catch { /* UUID sintético pode não existir depois que o Token for removido. */ }
  }
  return findActorById(fallbackId ?? uuid);
}

async function removeSpellInstanceEffects(instance, fallbackActor = null) {
  const targetUuids = instance?.targetUuids ?? [];
  const targetIds = instance?.targetIds ?? [];
  const targets = [];
  for (let index = 0; index < Math.max(targetUuids.length, targetIds.length); index += 1) {
    const target = await findActorByUuid(targetUuids[index], targetIds[index]);
    if (target && !targets.includes(target)) targets.push(target);
  }
  if (!targets.length && fallbackActor) targets.push(fallbackActor);
  for (const target of targets) {
    await SpellBarrierService.removeBarriersBySpellInstance(target, instance.id, { reason: "spell-ended" });
    await SpellModifierService.removeSpellModifiersByInstance(target, instance.id, { reason: "spell-ended" });
    await SpellEvasionService.removeSpellEvasionsByInstance(target, instance.id, { reason: "spell-ended" });
    for (const effect of instance.outcomes?.find?.((outcome) => outcome.targetId === target.id)?.effects ?? []) {
      if (effect.type === "conditionAdd") await clearNamedCondition(target, effect.conditionKey, { source: instance.id });
    }
  }
  await SpellAbjurationService.removeEffectsBySpellInstance(instance?.id, targets);
  for (const region of SpellRegionService.getActiveSpellRegions({ instanceId: instance?.id })) {
    await SpellRegionService.deleteSpellRegion(region, { reason: "spell-ended" });
  }
  const caster = fallbackActor ?? await findActorByUuid(instance?.casterUuid, instance?.casterId);
  if (caster) await SpellSummonService.endSummonsBySpellInstance({ actor: caster, instanceId: instance?.id, reason: "spell-ended" });
}

function areaTargetAllowed({ actor, casterToken, token, relation }) {
  if (relation === "self") return getTargetActor(token) === actor || token === casterToken;
  if (relation === "enemy") return token !== casterToken && arePotentialAdversaries(casterToken, token);
  if (relation === "ally") {
    if (token === casterToken) return true;
    const casterDisposition = Number(casterToken?.document?.disposition);
    const targetDisposition = Number(token?.document?.disposition);
    if (Number.isFinite(casterDisposition) && Number.isFinite(targetDisposition)) return casterDisposition === targetDisposition;
    return !arePotentialAdversaries(casterToken, token);
  }
  if (relation === "object") return Boolean(token?.document?.actor ?? token?.actor);
  return true;
}

function resolveSpellTargets({ actor, mechanics, targetTokens = [], areaRegion = null }) {
  if (mechanics.targeting.type === "point") return [];
  if (mechanics.targeting.type === "self") return [{ actor, token: actor.token?.object ?? actor.token ?? null, name: actor.name }];
  if (areaRegion) {
    const casterToken = SpellRegionService.getActorToken?.(actor) ?? actor?.token?.object ?? actor?.token ?? null;
    return SpellRegionService.getTokensInRegion(areaRegion)
      .filter((token) => areaTargetAllowed({ actor, casterToken, token, relation: mechanics.targeting.relation }))
      .map((token) => ({ actor: getTargetActor(token), token, name: getTargetLabel(token) }))
      .filter(({ actor: targetActor }) => targetActor);
  }
  return targetTokens.map((target) => ({ actor: getTargetActor(target), token: target, name: getTargetLabel(target) })).filter(({ actor: targetActor }) => targetActor);
}

function areaHasPersistentEffects(item, mechanics, effects) {
  return mechanics.durationUnit !== "instant"
    || effects.some((effect) => ["barrier", "modifier", "armorReduction", "evasion", "conditionAdd", "guardian", "threshold", "redirectRift", "inertiaSphere", "silentVeil"].includes(effect.type) || effect.periodic)
    || isIncendiar(item);
}

function isIncendiar(item) { return item?.name?.trim?.().toLocaleLowerCase?.() === "incendiar"; }

function persistentSpellEffects(item, mechanics, selectedUpgrades) {
  const configured = [...mechanics.effects, ...selectedUpgradeEffects(mechanics, selectedUpgrades)];
  if (isIncendiar(item)) {
    const periodic = configured.some((effect) => effect.type === "damage" && effect.periodic);
    if (periodic) return configured.map((effect) => effect.type === "damage" && effect.periodic ? {
      formula: "1d8", nature: "magical", damageType: "fogo", testSkillKey: "fortitude", failureConditionKey: "queimado", ...effect
    } : effect);
  } else if (configured.some((effect) => effect.periodic)) return configured;
  // Preserve compatibility with existing Incendiar Items whose schema predates periodic effects.
  if (!isIncendiar(item)) return configured;
  return [...configured, { id: "incendiar-periodic-damage", name: item.name, type: "damage", formula: "1d8", nature: "magical", damageType: "fogo", periodic: true, testSkillKey: "fortitude", failureConditionKey: "queimado" }];
}

function aggregatePeriodicAreaHealingEffects(effects, mechanics = {}) {
  if (mechanics?.targeting?.type !== "area") return effects;
  const healing = effects.filter((effect) => effect.type === "heal" && effect.periodic);
  if (healing.length < 2) return effects;
  const formulas = healing.map((effect) => String(effect.formula ?? "").trim() || String(number(effect.amount)));
  const combined = {
    ...healing[0],
    formula: formulas.map((formula) => `(${formula})`).join("+"),
    sourceEffectIds: healing.map((effect) => effect.id).filter(Boolean)
  };
  let inserted = false;
  return effects.flatMap((effect) => {
    if (effect.type !== "heal" || !effect.periodic) return [effect];
    if (inserted) return [];
    inserted = true;
    return [combined];
  });
}

function aggregatePersistentEffects(effects, mechanics = {}) {
  const result = [];
  const aggregate = new Map();
  for (const effect of effects) {
    if (effect.type === "barrier") {
      const existing = aggregate.get("barrier");
      if (existing) existing.amount += Math.max(0, number(effect.amount));
      else {
        const copy = { ...effect, amount: Math.max(0, number(effect.amount)) };
        aggregate.set("barrier", copy);
        result.push(copy);
      }
      continue;
    }
    if (effect.type === "modifier") {
      const key = `${effect.propertyKey}:${effect.modifierTarget}:${effect.modifierOperation || "add"}`;
      const existing = aggregate.get(key);
      if (existing) existing.modifierValue += number(effect.modifierValue);
      else {
        const copy = { ...effect, modifierValue: number(effect.modifierValue) };
        aggregate.set(key, copy);
        result.push(copy);
      }
      continue;
    }
    result.push(effect);
  }
  return aggregatePeriodicAreaHealingEffects(result, mechanics);
}

function applySelectedModifierChoices(effects, selectedModifiers = {}, selectedArmorReductions = {}) {
  return effects.map((effect) => {
    if (!effect.id) return effect;
    if (effect.type === "modifier" && selectedModifiers[effect.id]) return { ...effect, ...selectedModifiers[effect.id] };
    if (effect.type === "armorReduction" && selectedArmorReductions[effect.id]) {
      return { ...effect, armorReduction: { ...effect.armorReduction, ...selectedArmorReductions[effect.id] } };
    }
    return effect;
  });
}

function validateModifierSelections(effects) {
  const selected = new Set();
  for (const effect of effects.filter((entry) => entry.type === "modifier")) {
    const propertyKey = String(effect.propertyKey ?? "").trim();
    const target = String(effect.modifierTarget ?? "").trim();
    if (!propertyKey) continue;
    const key = `${propertyKey}:${target}`;
    if (selected.has(key)) {
      throw new SpellCastingError("duplicateModifierTarget", game.i18n.localize("CMET.Spell.Notifications.duplicateModifierTarget"));
    }
    selected.add(key);
  }
}

function periodicDuration(item, mechanics, selectedUpgrades) {
  const base = mechanics.durationTurns || (isIncendiar(item) ? 3 : 0);
  const upgrades = new Map(mechanics.upgrades.map((upgrade) => [upgrade.id, upgrade]));
  const configuredIncrease = (Array.isArray(selectedUpgrades) ? selectedUpgrades : []).reduce((total, selection) => {
    const id = typeof selection === "string" ? selection : selection?.id;
    const upgrade = upgrades.get(id);
    if (!upgrade) return total;
    const requested = Math.max(0, Math.trunc(number(typeof selection === "object" ? selection.applications : 1, 1)));
    const limit = Math.max(0, Math.trunc(number(upgrade.maxApplications, 1)));
    const applications = limit === 0 ? requested : Math.min(requested, limit);
    return total + Math.max(0, Math.trunc(number(upgrade.durationTurnsIncrease))) * applications;
  }, 0);
  if (configuredIncrease > 0) return base + configuredIncrease;
  if (!isIncendiar(item)) return base;
  const extraMana = calculateSpellManaCost(item, selectedUpgrades) - number(item.system?.manaCost);
  return base + Math.floor(Math.max(0, extraMana) / 4);
}

function defenseSkillKey(defense, targetActor) {
  if (["esquivar", "bloquear", "fortitude", "vontade"].includes(defense.type)) return defense.type;
  if (defense.type === "skill") return defense.skillKey;
  if (defense.type === "choice") return null;
  if (defense.type === "none" || defense.type === "manual") return null;
  return targetActor?.type === "personagem" ? defense.skillKey : defense.type;
}

function getTargetSkill(targetActor, key) {
  if (targetActor?.type === "npc") return resolveNpcAttribute(targetActor, key);
  const definition = findSkillDefinition(key);
  if (definition) return targetActor?.system?.attributes?.[definition.key]?.skills?.[key];
  return resolveNpcAttribute(targetActor, key);
}

async function rollTargetDefense({ targetActor, skillKey, castingResult, targetName, contextType = "defense", titleKey = "DefenseRoll" }) {
  const baseValue = getTargetSkill(targetActor, skillKey);
  if (!Number.isFinite(Number(baseValue))) return null;
  if (targetActor.type === "personagem" && findSkillDefinition(skillKey)) {
    return new Promise((resolve) => openSkillRollDialog({
      actor: targetActor,
      skillKey,
      skillLabel: SKILL_LABELS[skillKey] ?? skillKey,
      baseValue: Number(baseValue),
      titleKey,
      context: { type: contextType, defenderName: targetName },
      onResult: (result) => resolve(result),
      onCancel: () => resolve(null)
    }));
  }
  const roll = await rollSimplifiedTest({ actor: targetActor, skillKey, baseValue: Number(baseValue), context: { type: contextType, defenderName: targetName } });
  await sendSkillRollToChat(roll, { actor: targetActor, context: roll.context });
  return roll;
}

export function resolveDefenseConsequence({ defenseResult, castingResult, outcome = "avoid" }) {
  if (!defenseResult) return { resolved: false, effect: "manual" };
  const opposed = ["esquivar", "bloquear"].includes(defenseResult.skillKey)
    ? compareSkillRolls(castingResult, defenseResult).winner === "defense"
    : defenseResult.success;
  if (!opposed) return { resolved: true, prevented: false, multiplier: 1, defenseResult, defenseSucceeded: false };
  if (outcome === "halfDamage") return { resolved: true, prevented: false, multiplier: 0.5, defenseResult, defenseSucceeded: true };
  if (outcome === "partial" || outcome === "secondary") return { resolved: true, prevented: false, partial: true, multiplier: 1, defenseResult, defenseSucceeded: true };
  if (outcome === "manual") return { resolved: true, effect: "manual", defenseResult, defenseSucceeded: true };
  return { resolved: true, prevented: true, multiplier: 0, defenseResult, defenseSucceeded: true };
}

export function spellDefenseTestSuccess(defense) {
  return defense?.defenseSucceeded ?? defense?.defenseResult?.success ?? null;
}

async function rollSimplifiedTest({ actor, skillKey, baseValue, context }) {
  const DiceRoll = globalThis.Roll;
  const roll = new DiceRoll("1d100");
  await roll.evaluate();
  const selectedRoll = Number(roll.total);
  const { calculateEffectiveTarget, calculateThresholds, classifySkillRoll, SKILL_ROLL_DEGREES } = await import("./skill-roll-service.mjs");
  const { rawTarget, effectiveTarget } = calculateEffectiveTarget(baseValue, 0);
  const degree = classifySkillRoll(selectedRoll, effectiveTarget);
  return { actorId: actor.id, actorName: actor.name, skillKey, skillLabel: skillKey, baseValue, modifier: 0, rawTarget, effectiveTarget, rollMode: "normal", formula: "1d100", rolls: [selectedRoll], rollResults: [{ value: selectedRoll, active: true, discarded: false }], selectedRoll, thresholds: calculateThresholds(effectiveTarget), degree, success: degree === SKILL_ROLL_DEGREES.CRITICAL_SUCCESS || degree === SKILL_ROLL_DEGREES.OPTIMAL_SUCCESS || degree === SKILL_ROLL_DEGREES.GOOD_SUCCESS || degree === SKILL_ROLL_DEGREES.NORMAL_SUCCESS, context, roll };
}

async function resolveTargetDefense({ target, mechanics, castingResult }) {
  const defense = { ...mechanics.defense };
  if (defense.type === "none") return { resolved: true, prevented: false, multiplier: 1 };
  if (defense.type === "manual") return { resolved: false, effect: "manual", instructions: defense.instructions };
  if (["esquivar", "bloquear", "choice"].includes(defense.type)) {
    const allowedDefenses = defense.type === "choice" ? ["esquivar", "bloquear"] : [defense.type];
    const reaction = await requestSpellDefense({
      targetCombatant: target.combatant,
      targetActor: target.actor,
      caster: target.caster,
      item: target.spell,
      allowedDefenses
    });
    if (reaction.reason === "noReserved" || reaction.reason === "noCombatant") {
      return { resolved: true, prevented: false, multiplier: 1, reason: reaction.reason, choice: "none" };
    }
    if (reaction.choice === "none" || !reaction.defense) {
      return { resolved: true, prevented: false, multiplier: 1, reason: "noDefense", choice: "none" };
    }
    const skillKey = reaction.choice === "dodge" ? "esquivar" : "bloquear";
    return {
      ...resolveDefenseConsequence({ defenseResult: { ...reaction.defense, skillKey }, castingResult, outcome: defense.successOutcome }),
      testId: defense.testId || "",
      choice: reaction.choice,
      reason: "defense"
    };
  }
  const key = defenseSkillKey(defense, target.actor);
  if (!key) return { resolved: false, effect: "manual", instructions: defense.instructions };
  const result = await rollTargetDefense({ targetActor: target.actor, skillKey: key, castingResult, targetName: target.name });
  return { ...resolveDefenseConsequence({ defenseResult: result, castingResult, outcome: defense.successOutcome }), testId: defense.testId || "", required: true, choice: "required" };
}

async function runConfiguredCastTests({ actor, item, mechanics, outcomes }) {
  for (const test of mechanics.rollTests) {
    if (test.timing !== "onCast" || test.handledByDefense || test.handledByPeriodicEffect) continue;
    let assigned = [];
    if (test.roller === "caster") assigned = [{ actor, target: actor.name }];
    else if (["target", "eachTarget"].includes(test.roller)) assigned = outcomes.map((outcome) => ({ actor: outcome.actor, target: outcome.target, outcome }));
    if (test.kind !== "skill") continue;
    for (const entry of assigned) {
      const result = await rollTargetDefense({ targetActor: entry.actor, skillKey: test.skillKey, castingResult: null, targetName: entry.target, contextType: "spellEffect", titleKey: "SkillTest" });
      entry.outcome?.testResults?.push({ id: test.id, result, success: result?.success ?? null });
    }
  }
}

function testMatchesRoll(testResult, roll) {
  if (!roll.testId || roll.whenTest === "any") return true;
  if (!testResult) return false;
  return roll.whenTest === "success" ? testResult.success === true : testResult.success === false;
}

async function runConfiguredCastRolls({ actor, item, mechanics, selectedUpgrades, outcomes }) {
  const selected = new Set((Array.isArray(selectedUpgrades) ? selectedUpgrades : []).map((entry) => typeof entry === "string" ? entry : entry?.id));
  const rolled = [];
  for (const spec of mechanics.rolls) {
    if (spec.execution !== "automatic" || spec.timing !== "onCast" || (spec.upgradeId && !selected.has(spec.upgradeId))) continue;
    const assignments = spec.roller === "caster" ? [{ actor, target: actor.name, outcome: null }] : outcomes.map((outcome) => ({ actor: outcome.actor, target: outcome.target, outcome }));
    for (const assignment of assignments) {
      const testResult = assignment.outcome?.testResults?.find(({ id }) => id === spec.testId)
        ?? (assignment.outcome?.defense?.testId === spec.testId ? { success: assignment.outcome.defense.defenseResult?.success ?? assignment.outcome.defense.defenseSucceeded } : null);
      if (!testMatchesRoll(testResult, spec)) continue;
      const result = await evaluateFormula(spec.formula);
      rolled.push({ spec, target: assignment.target, total: result.total });
    }
  }
  if (rolled.length && globalThis.ChatMessage) {
    const rows = rolled.map(({ spec, target, total }) => `<li>${foundry.utils.escapeHTML(target)} — ${foundry.utils.escapeHTML(spec.name || spec.formula)}: ${foundry.utils.escapeHTML(spec.formula)} = <strong>${total}</strong>. ${game.i18n.localize("CMET.Spell.Chat.ManualRollResult")}</li>`).join("");
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<article class="cmet-roll-card cmet-spell-roll-card"><h3>${foundry.utils.escapeHTML(item.name)}</h3><ul>${rows}</ul></article>` });
  }
  return rolled;
}

async function sendConfiguredRollInstructions({ actor, item, mechanics, selectedUpgrades = [] }) {
  if (!globalThis.ChatMessage) return null;
  const hasTurnDuration = mechanics.durationTurns > 0;
  const selected = new Set((Array.isArray(selectedUpgrades) ? selectedUpgrades : []).map((entry) => typeof entry === "string" ? entry : entry?.id));
  const tests = mechanics.rollTests.filter((test) => !test.handledByDefense && !test.handledByPeriodicEffect && (test.timing !== "onCast" && test.timing !== "turnStart" || test.timing === "turnStart" && !hasTurnDuration));
  const rolls = mechanics.rolls.filter((roll) => (roll.execution === "manual" || roll.timing === "turnStart" && !hasTurnDuration) && (!roll.upgradeId || selected.has(roll.upgradeId)));
  if (!tests.length && !rolls.length) return null;
  const rows = [
    ...tests.map((test) => `<li><strong>${foundry.utils.escapeHTML(test.skillLabel || SKILL_LABELS[test.skillKey] || test.name || "Teste")}</strong> — ${foundry.utils.escapeHTML(test.trigger || test.timing)} ${test.manualReason ? `(${foundry.utils.escapeHTML(test.manualReason)})` : hasTurnDuration ? "" : "(a magia não registra uma duração em turnos para agendar este teste)"}</li>`),
    ...rolls.map((roll) => `<li><strong>${foundry.utils.escapeHTML(roll.formula)}</strong> — ${foundry.utils.escapeHTML(roll.trigger || roll.timing)} ${roll.manualReason ? `(${foundry.utils.escapeHTML(roll.manualReason)})` : hasTurnDuration ? "" : "(a magia não registra uma duração em turnos para agendar esta rolagem)"}</li>`)
  ].join("");
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<article class="cmet-roll-card cmet-spell-roll-card"><h3>${foundry.utils.escapeHTML(item.name)} — ${game.i18n.localize("CMET.Spell.Chat.ManualRollInstructions")}</h3><ul>${rows}</ul></article>` });
}

async function scheduleSpellTurnTests({ item, mechanics, outcomes, instanceId, castTurnKey }) {
  const tests = mechanics.rollTests.filter((test) => test.timing === "turnStart" && !test.handledByPeriodicEffect && test.kind === "skill");
  const rolls = mechanics.rolls.filter((roll) => roll.timing === "turnStart" && roll.execution === "automatic");
  if (!tests.length && !rolls.length) return false;
  const durationTurns = Math.max(0, mechanics.durationTurns);
  if (!durationTurns) return false;
  for (const outcome of outcomes) {
    const actor = outcome.actor;
    if (!actor?.setFlag) continue;
    const current = actor.getFlag?.(FLAG_SCOPE(), PENDING_ROLL_TESTS_FLAG) ?? [];
    const pending = [];
    for (const test of tests) {
      const testRolls = rolls.filter((roll) => !roll.testId || roll.testId === test.id);
      const id = `${instanceId}:${actor.id}:${test.id}`;
      if (current.some((entry) => entry.id === id)) continue;
      pending.push({
        id, instanceId, itemId: item.id, itemUuid: item.uuid ?? "", itemName: item.name,
        spellEffectText: item.system?.effect ?? "", remainingTurns: durationTurns,
        appliedTurnKey: castTurnKey ?? null, lastProcessedTurnKey: null, test,
        rolls: testRolls
      });
    }
    for (const roll of rolls.filter((entry) => !entry.testId)) {
      const id = `${instanceId}:${actor.id}:${roll.id}`;
      if (current.some((entry) => entry.id === id)) continue;
      pending.push({
        id, instanceId, itemId: item.id, itemUuid: item.uuid ?? "", itemName: item.name,
        spellEffectText: item.system?.effect ?? "", remainingTurns: durationTurns,
        appliedTurnKey: castTurnKey ?? null, lastProcessedTurnKey: null, test: null,
        rolls: [roll]
      });
    }
    if (pending.length) await actor.setFlag(FLAG_SCOPE(), PENDING_ROLL_TESTS_FLAG, [...current, ...pending]);
  }
  return true;
}

async function processPendingSpellTurnTests(combatant, turnKey) {
  const actor = combatant?.actor;
  if (!actor?.getFlag || !actor?.setFlag || !turnKey) return false;
  const current = actor.getFlag(FLAG_SCOPE(), PENDING_ROLL_TESTS_FLAG);
  if (!Array.isArray(current) || !current.length) return false;
  let changed = false;
  const remaining = [];
  for (const entry of current) {
    if (entry.appliedTurnKey === turnKey || entry.lastProcessedTurnKey === turnKey || number(entry.remainingTurns) <= 0) {
      remaining.push(entry);
      continue;
    }
    const marked = { ...entry, lastProcessedTurnKey: turnKey };
    await actor.setFlag(FLAG_SCOPE(), PENDING_ROLL_TESTS_FLAG, current.map((candidate) => candidate.id === entry.id ? marked : candidate));
    let testResult = null;
    if (entry.test?.kind === "skill") {
      testResult = await rollTargetDefense({ targetActor: actor, skillKey: entry.test.skillKey, castingResult: null, targetName: actor.name, contextType: "spellEffect", titleKey: "SkillTest" });
    }
    const matchingRolls = (entry.rolls ?? []).filter((roll) => testMatchesRoll(testResult ? { success: testResult.success } : null, roll));
    const rolled = [];
    for (const roll of matchingRolls) {
      const result = await evaluateFormula(roll.formula);
      rolled.push({ formula: roll.formula, name: roll.name, total: result.total });
    }
    if (rolled.length && globalThis.ChatMessage) {
      const rows = rolled.map((roll) => `<li>${foundry.utils.escapeHTML(roll.name || roll.formula)}: ${foundry.utils.escapeHTML(roll.formula)} = <strong>${roll.total}</strong>. ${game.i18n.localize("CMET.Spell.Chat.ManualRollResult")}</li>`).join("");
      await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<article class="cmet-roll-card cmet-spell-roll-card"><h3>${foundry.utils.escapeHTML(entry.itemName)} — ${actor.name}</h3><ul>${rows}</ul></article>` });
    }
    if ((testResult || rolled.length) && entry.spellEffectText && globalThis.ChatMessage) {
      const description = foundry.utils.escapeHTML(entry.spellEffectText);
      await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<article class="cmet-roll-card cmet-spell-roll-card"><h3>${foundry.utils.escapeHTML(entry.itemName)} — ${game.i18n.localize("CMET.Spell.Chat.ManualResolution")}</h3><p>${description}</p></article>` });
    }
    const turnsLeft = Math.max(0, number(entry.remainingTurns) - 1);
    if (turnsLeft > 0) remaining.push({ ...marked, remainingTurns: turnsLeft });
    changed = true;
  }
  await actor.setFlag(FLAG_SCOPE(), PENDING_ROLL_TESTS_FLAG, remaining);
  return changed;
}

async function evaluateFormula(formula) {
  if (!formula) return null;
  const roll = new Roll(formula);
  await roll.evaluate();
  if (!Number.isFinite(Number(roll.total))) throw new SpellCastingError("invalidFormula", game.i18n.localize("CMET.Spell.Notifications.InvalidFormula"));
  return { roll, total: Number(roll.total) };
}

async function applyHeal(actor, amount) {
  const current = number(actor?.system?.resources?.vida?.value, 0);
  const configuredMax = Number(actor?.system?.resources?.vida?.max);
  const derived = actor?.type === "personagem" ? calculateCharacterDerivedData(actor.system).vidaMax : null;
  const derivedValue = derived == null ? NaN : Number(derived);
  const max = Number.isFinite(configuredMax) ? configuredMax : Number.isFinite(derivedValue) ? derivedValue : Infinity;
  const derivedMax = Number.isFinite(max) ? max : current + amount;
  const next = Math.min(derivedMax, Math.max(0, current + amount));
  if (actor?.update && next !== current) await actor.update({ "system.resources.vida.value": next });
  return { current, next, amount: next - current };
}

async function sendSummonAuraHeal({ caster, record, target, formula, rolled, healing } = {}) {
  if (!globalThis.ChatMessage?.create) return;
  const escape = globalThis.foundry?.utils?.escapeHTML ?? ((value) => String(value ?? ""));
  const orbName = record?.spellName ?? record?.configuration?.key ?? "Orbe Vital";
  const targetName = target?.name ?? target?.id ?? "criatura";
  const amount = Number(healing?.amount ?? 0);
  const content = `<article class="cmet-roll-card cmet-spell-effect-card"><h3 class="cmet-roll-context">${escape(orbName)}</h3><p>${game.i18n.format("CMET.Spell.Chat.SummonAuraHeal", { orb: escape(orbName), target: escape(targetName), formula: escape(formula), roll: rolled, amount })}</p></article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: caster }), content });
}

async function sendPeriodicHeal({ caster, spell, target, formula, rolled, healing } = {}) {
  if (!globalThis.ChatMessage?.create) return;
  const escape = globalThis.foundry?.utils?.escapeHTML ?? ((value) => String(value ?? ""));
  const spellName = spell?.itemName ?? "Magia de Restauração";
  const targetName = target?.name ?? target?.id ?? "criatura";
  const amount = Number(healing?.amount ?? 0);
  const content = `<article class="cmet-roll-card cmet-spell-effect-card"><h3 class="cmet-roll-context">${escape(spellName)}</h3><p>${game.i18n.format("CMET.Spell.Chat.PeriodicHeal", { spell: escape(spellName), target: escape(targetName), formula: escape(formula), roll: rolled, amount })}</p></article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: caster }), content });
}

function hasNativeConditionEffect(actor, key) {
  const canonical = resolveConditionKey(key).key ?? key;
  if (actor?.hasStatusEffect?.(canonical)) return true;
  if (actor?.statuses?.has?.(canonical)) return true;
  const effects = actor?.effects?.contents ?? actor?.effects ?? [];
  return [...effects].some((effect) => (
    effect.statuses?.has?.(canonical) || effect.statuses?.includes?.(canonical)
    || effect.getFlag?.(FLAG_SCOPE(), "conditionKey") === canonical
  ));
}

async function applySpellEffect(effect, target, multiplier, instanceId, preRolled = null, sourceItem = null, mechanics = {}, sourceActor = null, turnKey = null, areaRegion = null, duration = null) {
  const targetActor = target.actor;
  if (["encantamento", "ilusao"].includes(sourceItem?.system?.school) && !["silentVeil"].includes(effect.type)) {
    const veil = await SpellAbjurationService.consumeSilentVeil(targetActor, sourceItem.system.school);
    if (veil.canceled) return { type: effect.type, canceledBy: "silentVeil", veilId: veil.veilId };
  }
  if (effect.type === "damage") {
    const rolled = preRolled ?? await evaluateFormula(effect.formula);
    if (!rolled) return { type: "damage", skipped: true };
    return { type: "damage", formula: effect.formula, damageType: effect.damageType, nature: effect.nature, rolledDamage: rolled.total, amount: rolled.total * multiplier };
  }
  if (effect.type === "heal") {
    const rolled = await evaluateFormula(effect.formula);
    const amount = rolled?.total ?? number(effect.amount);
    return { type: "heal", ...(await applyHeal(targetActor, amount)) };
  }
  if (effect.type === "conditionAdd") {
    const resolution = resolveConditionKey(effect.conditionKey);
    if (!resolution.key) throw new SpellCastingError("invalidCondition", game.i18n.format("CMET.Spell.Notifications.invalidCondition", { condition: effect.conditionKey ?? "" }));
    const conditionKey = resolution.key;
    const definition = getConditionDefinition(conditionKey);
    const hasParameter = (parameter) => parameter === "stage" ? Boolean(effect.conditionStage)
      : parameter === "region" ? Boolean(effect.conditionRegion)
        : parameter === "origin" ? Boolean(effect.conditionOrigin)
          : parameter === "grappler" ? Boolean(effect.conditionGrappler)
            : parameter === "uses" ? Number(effect.conditionUses) > 0
              : true;
    const parametersComplete = (definition?.parameters ?? []).every(hasParameter);
    const applied = await applyNamedCondition(targetActor, conditionKey, {
      source: instanceId,
      sourceItem: sourceItem?.uuid,
      origin: effect.conditionOrigin || sourceItem?.uuid,
      fearOrigin: effect.conditionOrigin || null,
      stage: effect.conditionStage || undefined,
      region: effect.conditionRegion || undefined,
      grapplerUuid: effect.conditionGrappler || undefined,
      remainingUses: Number(effect.conditionUses) > 0 ? Number(effect.conditionUses) : undefined,
      manualResolution: definition?.manual === true || !parametersComplete,
      duration: effect.duration,
      targetCombatantId: target.combatant?.id,
      appliedTurnKey: targetTurnKey(target.combatant)
    });
    const condition = getNamedCondition(targetActor, conditionKey);
    const snapshot = getConditionStatusSnapshot(targetActor, conditionKey);
    const nativeEffect = snapshot.effects.find((candidate) => candidate.conditionKey === conditionKey || candidate.statuses.includes(conditionKey));
    const sourceIds = Array.isArray(nativeEffect?.sourceIds) ? nativeEffect.sourceIds : [];
    const sourceItemUuids = Array.isArray(nativeEffect?.sourceItemUuids) ? nativeEffect.sourceItemUuids : [];
    const sourceConfirmed = Boolean(nativeEffect && sourceIds.includes(instanceId));
    const originConfirmed = !sourceItem?.uuid || nativeEffect?.origin === sourceItem.uuid || sourceItemUuids.includes(sourceItem.uuid);
    const durationConfirmed = Boolean(nativeEffect
      && nativeEffect.durationTurns === (condition?.durationTurns ?? null)
      && nativeEffect.conditionDuration === (condition?.duration ?? null));
    const confirmed = Boolean(condition?.active && hasNativeConditionEffect(targetActor, conditionKey) && sourceConfirmed && originConfirmed && durationConfirmed);
    if (!confirmed) {
      const error = new SpellCastingError("effectApplyFailed", game.i18n.localize("CMET.Spell.Notifications.effectApplyFailed"));
      error.conditionKey = conditionKey;
      error.conditionInput = effect.conditionKey;
      error.statusSnapshot = snapshot;
      throw error;
    }
    return { type: "conditionAdd", conditionKey, conditionInput: effect.conditionKey, applied, confirmed };
  }
  if (effect.type === "conditionRemove") {
    const resolution = resolveConditionKey(effect.conditionKey);
    if (!resolution.key) throw new SpellCastingError("invalidCondition", game.i18n.format("CMET.Spell.Notifications.invalidCondition", { condition: effect.conditionKey ?? "" }));
    const conditionKey = resolution.key;
    const current = getNamedCondition(targetActor, conditionKey);
    const sources = Array.isArray(current?.sources) ? current.sources : current?.source ? [{ id: current.source }] : [];
    const ownsCondition = current?.source === instanceId || sources.some((source) => source.id === instanceId);
    const removed = ownsCondition ? await clearNamedCondition(targetActor, conditionKey, { source: instanceId }) : false;
    const remaining = getNamedCondition(targetActor, conditionKey);
    const confirmed = removed && (!remaining?.active || hasNativeConditionEffect(targetActor, conditionKey));
    if (!confirmed) {
      const error = new SpellCastingError("effectRemoveFailed", game.i18n.localize("CMET.Spell.Notifications.effectRemoveFailed"));
      error.conditionKey = conditionKey;
      error.conditionInput = effect.conditionKey;
      error.statusSnapshot = getConditionStatusSnapshot(targetActor, conditionKey);
      throw error;
    }
    return { type: "conditionRemove", conditionKey, conditionInput: effect.conditionKey, removed, confirmed };
  }
  if (effect.type === "barrier") {
    const result = await SpellBarrierService.createBarrier({
      targetActor,
      sourceActor,
      sourceItem,
      spellInstanceId: instanceId,
      effect,
      mechanics,
      turnKey
    });
    if (!result.barrier) throw new SpellCastingError("barrierApplyFailed", game.i18n.localize("CMET.Spell.Notifications.barrierApplyFailed"));
    return { type: "barrier", barrierId: result.barrier.id, maximum: result.barrier.maximum, current: result.barrier.current, created: result.created, alreadyActive: result.alreadyActive === true };
  }
  if (effect.type === "modifier") {
    const result = await SpellModifierService.createSpellModifier({
      targetActor,
      sourceActor,
      sourceItem,
      spellInstanceId: instanceId,
      sourceEffectId: effect.id,
      effect,
      mechanics,
      turnKey
    });
    if (!result.modifier) throw new SpellCastingError("modifierApplyFailed", game.i18n.localize("CMET.Spell.Notifications.modifierApplyFailed"));
    return { type: "modifier", modifierId: result.modifier.id, propertyKey: result.modifier.propertyKey, value: result.modifier.value, target: result.modifier.target, created: result.created };
  }
  if (effect.type === "armorReduction") {
    const configured = effect.armorReduction ?? {};
    const entries = [
      { propertyKey: configured.firstProperty, modifierValue: configured.firstValue, modifierTarget: configured.firstTarget, suffix: "first" },
      { propertyKey: configured.secondProperty, modifierValue: configured.secondValue, modifierTarget: configured.secondTarget, suffix: "second" }
    ].filter((entry) => String(entry.propertyKey ?? "").trim());
    const modifiers = [];
    for (const entry of entries) {
      if (modifiers.some((modifier) => modifier.propertyKey === entry.propertyKey && modifier.target === entry.modifierTarget)) continue;
      const result = await SpellModifierService.createSpellModifier({
        targetActor,
        sourceActor,
        sourceItem,
        spellInstanceId: instanceId,
        sourceEffectId: `${effect.id ?? "armor"}:${entry.suffix}`,
        effect: { ...effect, propertyKey: entry.propertyKey, modifierValue: entry.modifierValue, modifierTarget: entry.modifierTarget, modifierOperation: "add" },
        mechanics,
        turnKey
      });
      if (!result.modifier) throw new SpellCastingError("modifierApplyFailed", game.i18n.localize("CMET.Spell.Notifications.modifierApplyFailed"));
      modifiers.push({ propertyKey: result.modifier.propertyKey, value: result.modifier.value, target: result.modifier.target, modifierId: result.modifier.id, created: result.created });
    }
    if (!modifiers.length) throw new SpellCastingError("modifierApplyFailed", game.i18n.localize("CMET.Spell.Notifications.modifierApplyFailed"));
    return { type: "armorReduction", modifiers };
  }
  if (effect.type === "evasion") {
    const result = await SpellEvasionService.createSpellEvasion({ targetActor, sourceActor, sourceItem, spellInstanceId: instanceId, effect, mechanics, turnKey });
    if (!result.evasion) throw new SpellCastingError("evasionApplyFailed", game.i18n.localize("CMET.Spell.Notifications.evasionApplyFailed"));
    return { type: "evasion", evasionId: result.evasion.id, maxDistance: result.evasion.maxDistance, created: result.created, alreadyActive: result.alreadyActive === true };
  }
  if (["guardian", "threshold", "redirectRift", "inertiaSphere", "silentVeil"].includes(effect.type)) {
    return SpellAbjurationService.applyEffect({ effect, targetActor, sourceActor, sourceItem, spellInstanceId: instanceId, areaRegion, duration });
  }
  return { type: effect.type, manual: true, description: effect.description };
}

function combatantForSpellTarget(target) {
  const tokenId = target.token?.document?.id ?? target.token?.id;
  return game.combat?.combatants?.find?.((entry) => tokenId ? entry.tokenId === tokenId : entry.actor === target.actor) ?? null;
}

export function buildSpellDamageParts(effects) {
  const byDamageType = new Map();
  for (const effect of effects.filter((entry) => entry.type === "damage")) {
    const nature = effect.nature ?? "magical";
    const type = effect.damageType ?? "fogo";
    const key = `${nature}:${type}`;
    const component = byDamageType.get(key) ?? { name: effect.name ?? "", nature, type, formulas: [] };
    component.formulas.push(String(effect.formula ?? "").trim());
    byDamageType.set(key, component);
  }
  return [...byDamageType.values()].map(({ formulas, ...part }) => ({ ...part, formula: formulas.some((formula) => !formula) ? "" : formulas.map((formula) => `(${formula})`).join("+") }));
}

async function registerConcentration(actor, item, targets, mechanics, instanceId, turnKey) {
  if (!mechanics.concentration.required) return null;
  const concentration = { active: true, completed: false, instanceId, itemId: item.id, itemName: item.name, casterId: actor.id, targets: targets.map(({ actor: target }) => target.id).filter(Boolean), turnsTotal: mechanics.concentration.turns, turnsRemaining: Math.max(0, mechanics.concentration.turns - 1), lastTurnKey: turnKey, effects: true };
  await actor.setFlag(FLAG_SCOPE(), CONCENTRATION_FLAG, concentration);
  return concentration;
}

async function sendSpellOutcome({ actor, item, effects, onlyFailures = false }) {
  if (!globalThis.ChatMessage) return null;
  const targetResults = (effects ?? []).flatMap((outcome) => (outcome.effects ?? [])
    .filter((effect) => effect.type !== "damage" && (!onlyFailures || effect.failed || effect.confirmed === false || effect.type === "manual"))
    .map((effect) => ({ target: outcome.target, effect })));
  if (!targetResults.length) return null;
  const rows = targetResults.map(({ target, effect }) => {
    const targetName = foundry.utils.escapeHTML(target);
    if (effect.type === "heal") return `<p>${targetName} — ${game.i18n.format("CMET.Spell.Chat.HealApplied", { amount: effect.amount, hpBefore: effect.current, hpAfter: effect.next })}</p>`;
    if (effect.failed || (effect.type === "conditionAdd" && effect.confirmed === false)) {
      const key = effect.type === "conditionRemove" ? "CMET.Spell.Chat.EffectRemoveFailed" : "CMET.Spell.Chat.EffectApplyFailed";
      return `<p>${targetName} — ${game.i18n.localize(key)}</p>`;
    }
    if (effect.type === "barrier") {
      if (effect.area) {
        const position = effect.position ? `${Math.round(effect.position.x)}, ${Math.round(effect.position.y)}` : "—";
        const durationUnit = effect.durationUnit ? game.i18n.localize(`CMET.Spell.DurationUnits.${effect.durationUnit[0].toUpperCase()}${effect.durationUnit.slice(1)}`) : "—";
        return `<p>${targetName} — ${game.i18n.format("CMET.Spell.Chat.AreaBarrierCreated", { amount: effect.maximum, current: effect.current, radius: effect.radius, position, duration: `${effect.durationValue} ${durationUnit}`, mana: effect.manaCost })}</p>`;
      }
      const key = effect.alreadyActive ? "CMET.Spell.BarrierAlreadyActive" : "CMET.Spell.Chat.BarrierCreated";
      return `<p>${targetName} — ${game.i18n.format(key, { amount: effect.maximum, current: effect.current })}</p>`;
    }
    if (effect.type === "modifier") return `<p>${targetName} — ${game.i18n.format("CMET.Spell.Chat.ModifierApplied", { amount: effect.value })}</p>`;
    if (effect.type === "armorReduction") return `<p>${targetName} — ${game.i18n.localize("CMET.Spell.Chat.ArmorReductionApplied")}</p>`;
    if (effect.type === "evasion") return `<p>${targetName} — ${game.i18n.localize("CMET.Spell.Chat.EvasionApplied")}</p>`;
    if (effect.type === "summon") return `<p>${targetName} — ${game.i18n.format("CMET.Spell.Chat.SummonCreated", { quantity: effect.quantity, model: effect.modelName })}</p>`;
    if (effect.type === "manual") {
      const details = foundry.utils.escapeHTML(effect.description || game.i18n.localize("CMET.Spell.Chat.ManualResolutionFallback"));
      return `<p>${targetName} — <strong>${game.i18n.localize("CMET.Spell.Chat.ManualResolution")}</strong> ${details}</p>`;
    }
    if (effect.type === "conditionAdd" && effect.applied === false) return `<p>${targetName} — ${game.i18n.localize("CMET.Spell.Chat.EffectAlreadyActive")}</p>`;
    return `<p>${targetName} — ${game.i18n.localize("CMET.Spell.Chat.EffectApplied")}</p>`;
  }).join("");
  const hasFailure = targetResults.some(({ effect }) => effect.failed || effect.confirmed === false);
  const cardClass = hasFailure ? "cmet-roll-card--failure" : "cmet-roll-card--success";
  const content = `<article class="cmet-roll-card ${cardClass} cmet-spell-effect-card"><h3 class="cmet-roll-context">${foundry.utils.escapeHTML(actor.name)} — ${foundry.utils.escapeHTML(item.name)}</h3>${rows}</article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
}

export async function resolveSpellCast({ actor, item, selectedUpgrades = [], selectedModifiers = {}, selectedArmorReductions = {}, targetTokens = [], areaPlacement = null, summonPlacement = null, trajectoryDistances = null, castingResult, validation } = {}) {
  const mechanics = validation?.mechanics ?? applyFocusPersistence(normalizeSpellMechanics(item), actor, validation?.focusId ?? null);
  if (!castingResult?.success) {
    return { success: false, effects: [], targets: [], concentration: null };
  }
  const selectedEffects = applySelectedModifierChoices(persistentSpellEffects(item, mechanics, selectedUpgrades), selectedModifiers, selectedArmorReductions);
  const effects = aggregatePersistentEffects(selectedEffects, mechanics);
  validateModifierSelections(effects);
  const summonEffects = SpellSummonService.resolveSummonEffects(effects);
  const instanceId = foundry.utils.randomID();
  let areaRegion = null;
  let areaCenter = areaPlacement?.center ?? null;
  const areaEffects = [];
  if (mechanics.targeting.type === "area") {
    if (!areaCenter && mechanics.targeting.areaOrigin === "caster") {
      const casterToken = SpellRegionService.getActorToken(actor);
      if (casterToken) areaCenter = SpellRegionService.tokenCenter(casterToken);
    }
    const areaValidation = SpellRegionService.validateAreaConfiguration({ actor, mechanics, center: areaCenter });
    const hasLegacyTargets = targetTokens.length > 0 && !areaCenter;
    if (!areaValidation.valid && !hasLegacyTargets) throw new SpellCastingError(areaValidation.code, game.i18n.localize(spellNotificationKey(areaValidation.code)));
    if (areaValidation.valid) {
      const areaBarrierEffect = effects.find((entry) => entry.type === "barrier");
      if (areaBarrierEffect) {
        try {
          const result = await SpellBarrierService.createAreaBarrier({ actor, sourceActor: actor, sourceItem: item, spellInstanceId: instanceId, effect: areaBarrierEffect, mechanics, center: areaCenter });
          if (!result.barrier) throw new SpellCastingError("barrierApplyFailed", game.i18n.localize("CMET.Spell.Notifications.barrierApplyFailed"));
          areaRegion = result.region;
          areaEffects.push({ type: "barrier", barrierId: result.barrier.id, maximum: result.barrier.maximum, current: result.barrier.current, created: result.created, area: true, position: areaCenter, radius: mechanics.targeting.areaSize, durationUnit: mechanics.durationUnit, durationValue: mechanics.durationValue, manaCost: calculateFocusAdjustedManaCost(calculateSpellManaCost(item, selectedUpgrades), actor, validation?.focusId ?? null) });
        } catch (cause) {
          console.error("CMET | Falha ao aplicar barreira de área.", cause);
          throw cause;
        }
      } else {
        const created = await SpellRegionService.createSpellRegion({ actor, item, mechanics, instanceId, center: areaCenter });
        areaRegion = created.region;
      }
    }
  }
  const targets = resolveSpellTargets({ actor, mechanics, targetTokens, areaRegion });
  const spellDuration = createSpellDuration(mechanics, { turnKey: validation?.turnKey ?? null });
  const summonResult = summonEffects.length
    ? await SpellSummonService.createSummons({
      actor, item, mechanics, effects, instanceId, duration: spellDuration,
      placement: summonPlacement, selectedUpgrades, concentration: mechanics.concentration.required ? { turnsTotal: mechanics.concentration.turns, turnsRemaining: Math.max(0, mechanics.concentration.turns - 1) } : null
    })
    : { summons: [], tokens: [], combatants: [] };
  const outcomes = [];
  for (const target of targets) {
    const targetCombatant = combatantForSpellTarget(target);
    const defense = await resolveTargetDefense({ target: { ...target, combatant: targetCombatant, caster: actor, spell: item }, mechanics, castingResult });
    if (!defense.type) defense.type = defense.choice === "dodge" ? "esquivar" : defense.choice === "block" ? "bloquear" : mechanics.defense.type;
    // For opposed dodge/block, success means winning against the casting roll,
    // not merely rolling a successful percentile result in isolation.
    const testResults = defense.testId ? [{ id: defense.testId, result: defense.defenseResult ?? null, success: spellDefenseTestSuccess(defense) }] : [];
    outcomes.push({ target: target.name, targetId: target.actor.id, actor: target.actor, token: target.token, combatant: targetCombatant, defense, testResults, effects: [] });
  }

  await runConfiguredCastTests({ actor, item, mechanics, outcomes });
  await runConfiguredCastRolls({ actor, item, mechanics, selectedUpgrades, outcomes });

  // Uma instância de dano é rolada uma vez e compartilhada entre os alvos da mesma magia.
  const damageParts = buildSpellDamageParts(effects.filter((effect) => !effect.periodic));
  const rolledDamage = damageParts.length && targets.length
    ? await DamageRollService.rollConfiguredDamage(damageParts)
    : null;
  const trajectoryRolls = new Map();
  if (rolledDamage) {
    for (const outcome of outcomes) {
      if (outcome.defense.effect === "manual" || outcome.defense.prevented) continue;
      const distanceSpaces = getExplicitTrajectoryDistance(outcome, trajectoryDistances);
      const trajectory = resolveFocusTrajectoryDamagePart({ actor, mechanics, distanceSpaces, damageParts, focusId: validation?.focusId ?? null });
      if (!trajectory.part) continue;
      const rolledTrajectory = await DamageRollService.rollConfiguredDamage([trajectory.part]);
      if (rolledTrajectory) trajectoryRolls.set(outcome, rolledTrajectory);
    }
  }
  const castTurnKey = currentTurnKey(validation?.combatant) ?? (game.combat?.id ? `${game.combat.id}:${game.combat.round}:${game.combat.turn}:${game.combat.combatantId ?? ""}` : null);
  for (const outcome of outcomes) {
    if (outcome.defense.effect === "manual") continue;
    if (rolledDamage && outcome.defense.prevented) {
      const groups = rolledDamage.groups.map((group) => ({ ...group, rawDamage: 0 }));
      const resolved = DamageReductionService.resolveDamageReduction({ groups, actor: outcome.actor });
      const application = calculateDamageApplication({ hpBefore: outcome.actor.system.resources.vida.value, amount: 0 });
      outcome.effects.push({ type: "damage", formula: rolledDamage.components.map(({ formula }) => formula).join(" + "), ...resolved, application, prevented: true });
      continue;
    }
    const multiplier = outcome.defense.multiplier ?? 1;
    const nonDamageEffects = effects.filter((effect) => !["damage", "summon", "counterspell"].includes(effect.type) && !effect.periodic && !(areaRegion && effect.type === "barrier"));
    for (const effect of nonDamageEffects) {
      try {
        outcome.effects.push(await applySpellEffect(effect, { actor: outcome.actor, name: outcome.target, combatant: outcome.combatant }, multiplier, instanceId, null, item, mechanics, actor, castTurnKey, areaRegion, spellDuration));
      } catch (cause) {
        console.error("CMET | Falha ao aplicar efeito da magia.", {
          spell: { name: item.name ?? null, uuid: item.uuid ?? null },
          operationId: effect.id ?? null,
          targetUuid: outcome.actor?.uuid ?? outcome.actor?.id ?? null,
          conditionInput: effect.conditionKey ?? null,
          canonicalConditionKey: resolveConditionKey(effect.conditionKey).key,
          statusSnapshot: effect.type === "conditionAdd" || effect.type === "conditionRemove"
            ? getConditionStatusSnapshot(outcome.actor, effect.conditionKey)
            : null,
          effectType: effect.type,
          error: cause
        });
        outcome.effects.push({
          type: effect.type,
          conditionKey: resolveConditionKey(effect.conditionKey).key ?? effect.conditionKey,
          conditionInput: effect.conditionKey,
          failed: true,
          confirmed: false,
          errorCode: cause?.code ?? "effect-apply-failed"
        });
      }
    }
    if (rolledDamage) {
      const trajectoryRoll = trajectoryRolls.get(outcome);
      const damageGroups = rolledDamage.groups.map((group) => ({ ...group, components: [...group.components] }));
      for (const extraGroup of trajectoryRoll?.groups ?? []) {
        const matching = damageGroups.find((group) => group.nature === extraGroup.nature && group.type === extraGroup.type);
        if (matching) {
          matching.rawDamage += extraGroup.rawDamage;
          matching.components.push(...extraGroup.components);
        } else {
          damageGroups.push({ ...extraGroup, components: [...extraGroup.components] });
        }
      }
      const scaledGroups = damageGroups.map((group) => ({ ...group, rawDamage: group.rawDamage * multiplier }));
      const resolved = DamageReductionService.resolveDamageReduction({ groups: scaledGroups, actor: outcome.actor });
      const application = await applyDamage({ actor: outcome.actor, combatant: outcome.combatant, token: outcome.token, sourceToken: SpellRegionService.getActorToken(actor), amount: resolved.totalFinalDamage, damageGroups: resolved.groups });
      // The barrier is part of the same damage resolution. Do not leave the
      // pre-barrier total in the target result, or the chat card will show a
      // different final damage than the value actually written to Health.
      outcome.effects.push({
        type: "damage",
        formula: [...rolledDamage.components, ...(trajectoryRoll?.components ?? [])].map(({ formula }) => formula).join(" + "),
        trajectoryDistance: trajectoryRoll?.components?.[0]?.distanceSpaces ?? null,
        ...resolved,
        totalFinalDamage: application.damageFinal,
        application
      });
    }
  }
  const hasPeriodicEffects = effects.some((effect) => effect.periodic);
  const durationTurns = hasPeriodicEffects
    ? periodicDuration(item, mechanics, selectedUpgrades)
    : ["turns", "rounds"].includes(spellDuration.unit) ? spellDuration.value : 0;
  const periodicEffects = effects.filter((effect) => effect.periodic).map((effect) => ({ ...effect }));
  const hasAreaPeriodicHealing = mechanics.targeting.type === "area"
    && periodicEffects.some((effect) => effect.type === "heal");
  for (const outcome of outcomes) {
    const periodic = effects.filter((effect) => effect.type === "damage" && effect.periodic);
    if (!periodic.length || durationTurns <= 0 || outcome.defense.effect === "manual" || outcome.defense.prevented) continue;
    const records = outcome.actor.getFlag?.(FLAG_SCOPE(), PERIODIC_EFFECTS_FLAG) ?? [];
    const spellEffects = periodic.map((effect, index) => ({
      id: `${instanceId}:${outcome.combatant?.id ?? outcome.actor.id}:${index}`, instanceId, itemId: item.id, itemUuid: item.uuid,
      itemName: item.name, casterId: actor.id, targetId: outcome.actor.id,
      targetCombatantId: outcome.combatant?.id ?? null,
      effect: { ...effect }, remainingTurns: durationTurns,
      appliedTurnKey: castTurnKey, lastProcessedTurnKey: null
    }));
    await setActorConditionFlag(outcome.actor, PERIODIC_EFFECTS_FLAG, [...records, ...spellEffects]);
  }
  const concentration = await registerConcentration(actor, item, targets, mechanics, instanceId, validation?.turnKey ?? null);
  const active = {
    id: instanceId,
    itemId: item.id,
    itemName: item.name,
    casterId: actor.id,
    casterUuid: actor.uuid ?? actor.id,
    targets: targets.map(({ actor: target }) => target.id).filter(Boolean),
    targetIds: targets.map(({ actor: target }) => target.id).filter(Boolean),
    targetUuids: targets.map(({ actor: target }) => target.uuid ?? target.id).filter(Boolean),
    regionId: areaRegion?.id ?? null,
    regionUuid: areaRegion?.uuid ?? null,
    area: areaRegion ? { ...mechanics.targeting, center: areaCenter } : null,
    startedAt: Date.now(),
    durationUnit: spellDuration.unit,
    durationValue: spellDuration.value,
    durationExpiresAt: spellDuration.expiresAt,
    duration: item.system.duration,
    durationTurns: hasAreaPeriodicHealing ? durationTurns : hasPeriodicEffects ? 0 : durationTurns,
    durationRemaining: hasAreaPeriodicHealing ? durationTurns : hasPeriodicEffects ? 0 : durationTurns,
    lastDurationTurnKey: validation?.turnKey ?? null,
    periodicEffects,
    areaHealingLastTurnKeys: hasAreaPeriodicHealing ? {} : null,
    outcomes
  };
  active.summonIds = summonResult.summons.map(({ id }) => id);
  active.summons = summonResult.summons;
  const persistentArea = Boolean(areaRegion && areaHasPersistentEffects(item, mechanics, effects));
  if (!persistentArea && areaRegion) await SpellRegionService.deleteSpellRegion(areaRegion, { reason: "instant" });
  if (!persistentArea) {
    active.regionId = null;
    active.regionUuid = null;
    active.area = null;
  }
  const current = actor.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG) ?? [];
  if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, [...current, active]);
  await scheduleSpellTurnTests({ item, mechanics, outcomes, instanceId, castTurnKey });
  await sendConfiguredRollInstructions({ actor, item, mechanics, selectedUpgrades });
  if (rolledDamage) {
    await DamageRollService.sendDamageToChat({ ...rolledDamage, totalAppliedReduction: 0, totalFinalDamage: rolledDamage.totalRawDamage }, {
      actor,
      attackerName: actor.name,
      item,
      spellName: item.name,
      targets: outcomes.map(({ target, defense, effects: targetEffects }) => ({
        defenderName: target,
        defense,
        defenseLabel: defense.type === "none" ? game.i18n.localize("CMET.Spell.Chat.NoDefense")
          : game.i18n.localize(SPELL_DEFENSE_TYPES.find(({ key }) => key === defense.type)?.label ?? defense.type),
        damage: targetEffects.find((effect) => effect.type === "damage") ?? null
      }))
    });
  } else {
    const resultEffects = areaEffects.length ? [...outcomes, { target: game.i18n.localize("CMET.Spell.TargetAreaInfo.Area"), effects: areaEffects }] : [...outcomes];
    if (summonResult.summons.length) resultEffects.push({ target: item.name, effects: summonResult.summons.map((summon) => ({ type: "summon", quantity: summon.tokenIds.length, modelName: summon.modelName })) });
    await sendSpellOutcome({ actor, item, effects: resultEffects });
  }
  if (rolledDamage) await sendSpellOutcome({ actor, item, effects: areaEffects.length ? [...outcomes, { target: game.i18n.localize("CMET.Spell.TargetAreaInfo.Area"), effects: areaEffects }] : outcomes, onlyFailures: true });
  return { success: true, instanceId, effects: outcomes, summons: summonResult.summons, concentration };
}

async function runCastingRoll({ actor, item, validation, selectedUpgrades, selectedModifiers, selectedArmorReductions, targetTokens, areaPlacement = null, summonPlacement = null, trajectoryDistances = null }) {
  const { casting } = validation;
  if (casting.kind === "skill") {
    let started = false;
    let cancelled = false;
    return new Promise((resolve) => openSkillRollDialog({
      actor,
      skillKey: casting.skillKey,
      skillLabel: casting.skillLabel,
      baseValue: casting.baseValue,
      titleKey: "SpellCasting",
      context: { type: "spell", itemName: item.name, schoolLabel: game.i18n.localize(`CMET.Spell.Schools.${casting.skillKey}`) },
      beforeRoll: async () => {
        if (cancelled) return false;
        try {
          await beginSpellAttempt({ actor, item, selectedUpgrades, selectedFocusId: validation.focusId, targetTokens });
          const reaction = await SpellReactionService.openCounterspellWindow({ caster: actor, item, cost: validation.cost, casterToken: actor?.token?.object ?? actor?.token, spellInstanceId: `spell-attempt:${actor?.uuid ?? actor?.id}:${item?.uuid ?? item?.id}:${Date.now()}` });
          if (reaction.cancelled) {
            cancelled = true;
            finishSpellAttempt({ actor, item });
            return false;
          }
          started = true;
          return true;
        }
        catch (error) { ui.notifications.warn(error.message); return false; }
      },
      onResult: async (result) => {
          try { resolve({ result, outcome: await resolveSpellCast({ actor, item, selectedUpgrades, selectedModifiers, selectedArmorReductions, targetTokens, areaPlacement, summonPlacement, trajectoryDistances, castingResult: result, validation }) }); }
        finally { finishSpellAttempt({ actor, item }); }
      },
      onCancel: () => { if (started) finishSpellAttempt({ actor, item }); resolve(cancelled ? { cancelled: true } : null); }
    }));
  }
  try {
    await beginSpellAttempt({ actor, item, selectedUpgrades, selectedFocusId: validation.focusId, targetTokens });
    const reaction = await SpellReactionService.openCounterspellWindow({ caster: actor, item, cost: validation.cost, casterToken: actor?.token?.object ?? actor?.token, spellInstanceId: `spell-attempt:${actor?.uuid ?? actor?.id}:${item?.uuid ?? item?.id}:${Date.now()}` });
    if (reaction.cancelled) {
      finishSpellAttempt({ actor, item });
      return { cancelled: true, reaction: reaction.result };
    }
    const context = { type: "spell", itemName: item.name, schoolLabel: game.i18n.localize(`CMET.Spell.Schools.${item.system.school}`) };
    const result = await rollSimplifiedTest({ actor, skillKey: casting.skillKey, baseValue: casting.baseValue, context });
    await sendSkillRollToChat(result, { actor, context });
    try { return { result, outcome: await resolveSpellCast({ actor, item, selectedUpgrades, selectedModifiers, selectedArmorReductions, targetTokens, areaPlacement, summonPlacement, trajectoryDistances, castingResult: result, validation }) }; }
    finally { finishSpellAttempt({ actor, item }); }
  } catch (error) {
    ui.notifications.warn(error.message);
    return null;
  }
}

export async function openSpellCastingDialog({ actor, item, trajectoryDistances = null } = {}) {
  const targets = [...(game.user?.targets ?? [])];
  const equippedFoci = getEquippedCastingFoci(actor);
  const initialFocusId = equippedFoci.length === 1 ? equippedFoci[0].id : null;
  const hasAmbiguousFoci = equippedFoci.length > 1;
  const initial = validateSpellCast({ actor, item, selectedFocusId: initialFocusId, allowAmbiguousFocus: true, validateMana: !hasAmbiguousFoci, targetTokens: targets, validateTargets: false });
  if (!initial.valid) {
      ui.notifications.warn(game.i18n.localize(spellNotificationKey(initial.code)));
    return null;
  }
  const mechanics = initial.mechanics;
  const isArea = mechanics.targeting.type === "area";
  const hasSummon = mechanics.effects.some((effect) => effect.type === "summon");
  const candidateTokens = mechanics.targeting.type === "self" || mechanics.targeting.type === "point" || isArea || hasSummon
    ? []
    : [...(globalThis.canvas?.tokens?.placeables ?? [])].filter((token) => spellTargetMatchesRelation({ actor, target: token, relation: mechanics.targeting.relation }));
  const upgrades = mechanics.upgrades.map((upgrade) => `<label><input type="number" min="0" ${Number(upgrade.maxApplications) > 0 ? `max="${Math.max(1, upgrade.maxApplications)}"` : ""} value="0" data-spell-upgrade="${upgrade.id}" />${foundry.utils.escapeHTML(upgrade.name || upgrade.id)} (+${upgrade.manaCost} Mana)</label>`).join("");
  const modifierEffects = [...mechanics.effects, ...mechanics.upgrades.flatMap((upgrade) => upgrade.effects ?? [])].filter((effect) => effect.type === "modifier");
  const armorReductionEffects = [...mechanics.effects, ...mechanics.upgrades.flatMap((upgrade) => upgrade.effects ?? [])].filter((effect) => effect.type === "armorReduction");
  const modifierChoices = modifierEffects.map((effect, index) => {
    const options = SPELL_MODIFIER_PROPERTIES.filter((property) => !property.abilityOnly).map((property) => `<option value="${property.key}" ${property.key === effect.propertyKey ? "selected" : ""}>${foundry.utils.escapeHTML(game.i18n.localize(property.label))}</option>`).join("");
    const targetOptions = ARMOR_ELEMENTS.map((element) => `<option value="${element.key}" ${element.key === effect.modifierTarget ? "selected" : ""}>${foundry.utils.escapeHTML(game.i18n.localize(element.label))}</option>`).join("");
    return `<label>${game.i18n.localize("CMET.Spell.Fields.PropertyKey")} — ${foundry.utils.escapeHTML(effect.name || String(index + 1))}<select data-spell-modifier="${effect.id}">${options}</select></label><label>${game.i18n.localize("CMET.Spell.Fields.ModifierValue")} <strong>${effect.modifierValue}</strong></label><label>${game.i18n.localize("CMET.Armor.Fields.Element")}<select data-spell-modifier-target="${effect.id}"><option value="">—</option>${targetOptions}</select></label>`;
  }).join("");
  const armorReductionChoices = armorReductionEffects.map((effect, index) => {
    const configured = effect.armorReduction ?? {};
    const options = (selected) => SPELL_MODIFIER_PROPERTIES.filter((property) => !property.abilityOnly).map((property) => `<option value="${property.key}" ${property.key === selected ? "selected" : ""}>${foundry.utils.escapeHTML(game.i18n.localize(property.label))}</option>`).join("");
    return `<fieldset><legend>${foundry.utils.escapeHTML(effect.name || `${game.i18n.localize("CMET.Spell.Operations.ArmorReduction")} ${index + 1}`)}</legend><label>${game.i18n.localize("CMET.Spell.Fields.ArmorFirstCharacteristic")}<select data-spell-armor="${effect.id}"><option value="">${game.i18n.localize("CMET.Armor.Fields.NoCharacteristic")}</option>${options(configured.firstProperty)}</select></label><label>${game.i18n.localize("CMET.Spell.Fields.ArmorFirstReduction")} <strong>${configured.firstValue ?? 6}</strong></label><label>${game.i18n.localize("CMET.Spell.Fields.ArmorSecondCharacteristic")}<select data-spell-armor-second="${effect.id}"><option value="">${game.i18n.localize("CMET.Armor.Fields.NoCharacteristic")}</option>${options(configured.secondProperty)}</select></label><label>${game.i18n.localize("CMET.Spell.Fields.ArmorSecondReduction")} <strong>${configured.secondValue ?? 5}</strong></label></fieldset>`;
  }).join("");
  const targetText = targets.length ? targets.map((target) => foundry.utils.escapeHTML(getTargetLabel(target))).join(", ") : game.i18n.localize("CMET.Spell.Targets.None");
  const areaText = isArea
    ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.TargetAreaInfo.Area")}</legend><p>${game.i18n.localize("CMET.Spell.TargetAreaInfo.Automatic")}</p><p>${game.i18n.format("CMET.Spell.TargetAreaInfo.Details", { size: mechanics.targeting.areaSize, origin: game.i18n.localize(`CMET.Spell.AreaOrigins.${mechanics.targeting.areaOrigin === "point" ? "Point" : "Caster"}`) })}</p></fieldset>`
    : null;
  const summonText = hasSummon ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Summons.PlacementTitle")}</legend><p>${game.i18n.localize("CMET.Spell.Summons.PlacementHint")}</p></fieldset>` : null;
  const focusChoices = hasAmbiguousFoci
    ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Fields.CastingFocus")}</legend>${equippedFoci.map((focus) => `<label><input type="radio" name="spell-casting-focus" data-spell-focus="${foundry.utils.escapeHTML(focus.id)}" />${foundry.utils.escapeHTML(focus.name)}</label>`).join("")}<small>${game.i18n.localize("CMET.Spell.Fields.FocusChoiceManaNote")}</small></fieldset>`
    : "";
  const targetInputType = mechanics.targeting.type === "single" ? "radio" : "checkbox";
  const targetInputName = mechanics.targeting.type === "single" ? "spell-single-target" : "";
  const targetChoices = areaText ?? summonText ?? (candidateTokens.length ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Targets.Selected")}</legend>${candidateTokens.map((target) => `<label><input type="${targetInputType}" ${targetInputName ? `name="${targetInputName}"` : ""} data-spell-target="${target.document?.id ?? target.id}" ${targets.includes(target) ? "checked" : ""} />${foundry.utils.escapeHTML(getTargetLabel(target))}</label>`).join("")}</fieldset>` : `<p>${targetText}</p>`);
  const content = `<div class="cmet-spell-cast-dialog"><p><strong>${foundry.utils.escapeHTML(item.name)}</strong></p><p>${game.i18n.localize("CMET.Spell.Fields.ManaCost")}: <strong data-spell-total-cost>${initial.cost}</strong></p>${focusChoices}${targetChoices}${upgrades ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Fields.Upgrades")}</legend>${upgrades}</fieldset>` : ""}${modifierChoices || armorReductionChoices ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Fields.Effects")}</legend>${modifierChoices}${armorReductionChoices}</fieldset>` : ""}<p>${game.i18n.localize("CMET.Spell.Chat.AttemptWarning")}</p></div>`;
  const { DialogV2 } = foundry.applications.api;
  const selection = await DialogV2.wait({
    window: { title: game.i18n.localize("CMET.Spell.Actions.Cast") },
    content,
    buttons: [
      { action: "cancel", label: game.i18n.localize("CMET.Hotbar.Actions.Cancel"), type: "button", callback: () => null },
      { action: "confirm", label: game.i18n.localize("CMET.Spell.Actions.Confirm"), type: "button", default: true, callback: (_event, button) => ({ selectedFocusId: button.form.querySelector("[data-spell-focus]:checked")?.dataset.spellFocus ?? initialFocusId, selectedUpgrades: [...button.form.querySelectorAll("[data-spell-upgrade]")].map((input) => ({ id: input.dataset.spellUpgrade, applications: Number(input.value) || 0 })).filter(({ applications }) => applications > 0), selectedModifiers: Object.fromEntries([...button.form.querySelectorAll("[data-spell-modifier]")].map((input) => [input.dataset.spellModifier, { propertyKey: input.value, ...(button.form.querySelector(`[data-spell-modifier-target=\"${input.dataset.spellModifier}\"]`) ? { modifierTarget: button.form.querySelector(`[data-spell-modifier-target=\"${input.dataset.spellModifier}\"]`).value } : {}) }])), selectedArmorReductions: Object.fromEntries([...button.form.querySelectorAll("[data-spell-armor]")].map((input) => [input.dataset.spellArmor, { firstProperty: input.value, secondProperty: button.form.querySelector(`[data-spell-armor-second=\"${input.dataset.spellArmor}\"]`)?.value ?? "" }])), targetTokens: [...button.form.querySelectorAll("[data-spell-target]:checked")].map((input) => candidateTokens.find((target) => (target.document?.id ?? target.id) === input.dataset.spellTarget)).filter(Boolean) }) }
    ]
  });
  if (!selection) return null;
  const selectedTargets = isArea ? [] : (selection.targetTokens ?? targets);
  const targetValidation = validateSpellCast({ actor, item, selectedUpgrades: selection.selectedUpgrades, selectedFocusId: selection.selectedFocusId, targetTokens: selectedTargets });
  if (!targetValidation.valid) {
    ui.notifications.warn(game.i18n.localize(spellNotificationKey(targetValidation.code)));
    return null;
  }
  try {
    validateModifierSelections(applySelectedModifierChoices(persistentSpellEffects(item, targetValidation.mechanics, selection.selectedUpgrades), selection.selectedModifiers, selection.selectedArmorReductions));
  } catch (error) {
    ui.notifications.warn(error.message);
    return null;
  }
  let areaPlacement = null;
  if (isArea) {
    try {
      areaPlacement = await SpellRegionService.previewAreaPlacement({ actor, item, mechanics: targetValidation.mechanics });
    } catch (error) {
      ui.notifications.warn(game.i18n.localize(spellNotificationKey(error.message)) || error.message);
      return null;
    }
    if (!areaPlacement) return null;
  }
  let summonPlacement = null;
  if (hasSummon) {
    const summonEffects = SpellSummonService.resolveSummonEffects(applySelectedModifierChoices(persistentSpellEffects(item, targetValidation.mechanics, selection.selectedUpgrades), selection.selectedModifiers, selection.selectedArmorReductions));
    const summon = summonEffects[0];
    try {
      summonPlacement = await SpellSummonService.previewSummonPlacement({ actor, item, mechanics: targetValidation.mechanics, config: summon });
    } catch (error) {
      ui.notifications.warn(game.i18n.localize(spellNotificationKey(error.message)) || error.message);
      return null;
    }
    if (!summonPlacement) return null;
  }
  return runCastingRoll({ actor, item, validation: targetValidation, selectedUpgrades: selection.selectedUpgrades, selectedModifiers: selection.selectedModifiers, selectedArmorReductions: selection.selectedArmorReductions, targetTokens: selectedTargets, areaPlacement, summonPlacement, trajectoryDistances });
}

export async function maintainConcentration({ actor } = {}) {
  const concentration = getActiveSpellConcentration(actor);
  if (!concentration?.active || concentration.completed) throw new SpellCastingError("noConcentration", game.i18n.localize("CMET.Spell.Notifications.NoConcentration"));
  const combatant = getSpellCombatant(actor);
  if (!combatant) throw new SpellCastingError("combatRequired", game.i18n.localize("CMET.Spell.Notifications.CombatRequired"));
  const key = currentTurnKey(combatant);
  if (key && concentration.lastTurnKey === key) throw new SpellCastingError("alreadyMaintained", game.i18n.localize("CMET.Spell.Notifications.AlreadyMaintained"));
  await CombatActionService.spendAction(combatant, 1);
  const remaining = Math.max(0, number(concentration.turnsRemaining) - 1);
  if (remaining === 0 && number(concentration.turnsTotal) > 0) return endConcentration(actor, { completed: true });
  return actor.setFlag(FLAG_SCOPE(), CONCENTRATION_FLAG, { ...concentration, turnsRemaining: remaining, lastTurnKey: key });
}

export async function endConcentration(actor, { completed = false } = {}) {
  const concentration = getActiveSpellConcentration(actor);
  if (!concentration) return false;
  const storedActive = actor.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
  const active = Array.isArray(storedActive) ? storedActive : [];
  await actor.unsetFlag?.(FLAG_SCOPE(), CONCENTRATION_FLAG);
  if (completed) {
    const remaining = active.map((spell) => spell.id === concentration.instanceId ? { ...spell, concentrationCompleted: true } : spell);
    if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, remaining);
    await SpellSummonService.markSummonsConcentrationCompleted({ actor, instanceId: concentration.instanceId });
    return { ...concentration, active: false, completed: true };
  }
  const instance = active.find((spell) => spell.id === concentration.instanceId);
  if (instance) await removeSpellInstanceEffects(instance, actor);
  const remaining = active.filter((spell) => spell.id !== concentration.instanceId);
  if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, remaining);
  return { ...concentration, active: false, completed };
}

function targetTurnKey(combatant) {
  const combat = combatant?.combat ?? game.combat;
  return combat?.id && Number.isInteger(combat.round) && Number.isInteger(combat.turn)
    ? `${combat.id}:${combat.round}:${combat.turn}:${combatant.id}` : null;
}

async function enqueueAreaHealingMutation(instanceId, operation) {
  const previous = areaHealingMutationQueues.get(instanceId) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const queued = previous.then(() => current);
  areaHealingMutationQueues.set(instanceId, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (areaHealingMutationQueues.get(instanceId) === queued) areaHealingMutationQueues.delete(instanceId);
  }
}

function pruneAreaHealingTurnKeys(keys, turnKey) {
  const prefix = String(turnKey ?? "").split(":").slice(0, 3).join(":");
  if (!prefix) return {};
  return Object.fromEntries(Object.entries(keys ?? {}).filter(([, value]) => String(value).startsWith(`${prefix}:`)));
}

function tokenForCombatant(combatant) {
  const direct = combatant?.token?.object ?? combatant?.token;
  if (direct) return direct;
  const tokenId = combatant?.tokenId;
  return tokenId
    ? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((token) => (token.document?.id ?? token.id) === tokenId) ?? null
    : null;
}

async function processAreaPeriodicHealing({ combatant, turnKey } = {}) {
  const targetActor = combatant?.actor;
  const targetToken = tokenForCombatant(combatant);
  if (!targetActor || !targetToken || !turnKey) return false;
  const scene = combatant?.combat?.scene ?? globalThis.canvas?.scene;
  let changed = false;
  for (const caster of trackedActors()) {
    const active = caster.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
    if (!Array.isArray(active)) continue;
    for (const spell of active) {
      const periodicHealing = (spell.periodicEffects ?? []).filter((effect) => effect.type === "heal" && effect.periodic);
      if (!periodicHealing.length || spell.area?.type !== "area") continue;
      const region = SpellRegionService.getActiveSpellRegions({ scene, instanceId: spell.id })[0];
      if (!region || !SpellRegionService.isTokenInRegion(region, targetToken)) continue;
      const casterToken = SpellRegionService.getActorToken(caster, globalThis.canvas);
      if (!areaTargetAllowed({ actor: caster, casterToken, token: targetToken, relation: spell.area.relation ?? "ally" })) continue;
      const targetTokenId = targetToken.document?.id ?? targetToken.id ?? combatant.id ?? targetActor.id;
      const processed = await enqueueAreaHealingMutation(spell.id, async () => {
        const currentActive = caster.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
        const currentSpell = Array.isArray(currentActive) ? currentActive.find((entry) => entry.id === spell.id) : null;
        if (!currentSpell) return false;
        const turnKeys = pruneAreaHealingTurnKeys(currentSpell.areaHealingLastTurnKeys, turnKey);
        if (turnKeys[targetTokenId] === turnKey) return false;
        turnKeys[targetTokenId] = turnKey;
        const markedSpell = { ...currentSpell, areaHealingLastTurnKeys: turnKeys };
        await caster.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, currentActive.map((entry) => entry.id === currentSpell.id ? markedSpell : entry));
        const effect = periodicHealing[0];
        const formula = String(effect.formula ?? "").trim() || String(number(effect.amount));
        try {
          const rolled = await evaluateFormula(formula);
          const healing = await applyHeal(targetActor, rolled?.total ?? 0);
          await sendPeriodicHeal({ caster, spell: markedSpell, target: targetActor, formula, rolled: rolled?.total ?? 0, healing });
        } catch (error) {
          console.error("CMET | Falha ao processar a cura periódica da área.", {
            spellInstanceId: currentSpell.id,
            itemName: currentSpell.itemName,
            targetTokenId,
            turnKey,
            formula,
            error
          });
        }
        return true;
      });
      if (processed) changed = true;
    }
  }
  return changed;
}

async function postPeriodicDamage(actor, combatant, { formula, nature, type, sourceName }) {
  const rolled = await DamageRollService.rollConfiguredDamage([{ formula, nature, type, name: sourceName }]);
  if (!rolled) return null;
  const damage = DamageReductionService.resolveDamageReduction({ groups: rolled.groups, actor });
  const application = await applyDamage({ actor, combatant, amount: damage.totalFinalDamage, damageGroups: damage.groups });
  await DamageRollService.sendDamageToChat({ ...rolled, ...damage }, {
    actor, attackerName: sourceName, spellName: sourceName,
    targets: [{ defenderName: actor.name, defense: { choice: "none", reason: "noDefense" }, damage: { ...damage, application } }]
  });
  return { ...damage, application, formula };
}

export async function handleSpellTurnStart(combatant, { turnKey = targetTurnKey(combatant) } = {}) {
  const actor = combatant?.actor;
  if (!actor || !turnKey) return false;
  let changed = await SpellSummonService.processSummonTurnStart({ combatant, applyHeal, sendHeal: sendSummonAuraHeal });
  if (await processPendingSpellTurnTests(combatant, turnKey)) changed = true;
  if (await processAreaPeriodicHealing({ combatant, turnKey })) changed = true;
  const stored = actor.getFlag?.(FLAG_SCOPE(), PERIODIC_EFFECTS_FLAG);
  const entries = Array.isArray(stored) ? stored : [];
  const remaining = [];
  for (const entry of entries) {
    if (entry.targetCombatantId && entry.targetCombatantId !== combatant.id) { remaining.push(entry); continue; }
    if (entry.appliedTurnKey === turnKey || entry.lastProcessedTurnKey === turnKey || number(entry.remainingTurns) <= 0) { remaining.push(entry); continue; }
    const marked = { ...entry, lastProcessedTurnKey: turnKey };
    // This write makes duplicate combat hooks/reloads safe before any roll or damage update.
    const pending = entries.map((candidate) => candidate.id === entry.id ? marked : candidate);
    await actor.setFlag(FLAG_SCOPE(), PERIODIC_EFFECTS_FLAG, pending);
    const effect = entry.effect ?? {};
    if (effect.testSkillKey) {
      const resistance = await rollTargetDefense({ targetActor: actor, skillKey: effect.testSkillKey, castingResult: null, targetName: actor.name });
      if (resistance) {
        if (!resistance.success && effect.failureConditionKey) {
          await applyNamedCondition(actor, effect.failureConditionKey, {
            source: `${entry.instanceId}:condition:${turnKey}`, sourceItem: entry.itemUuid,
            origin: entry.itemUuid, appliedTurnKey: turnKey, durationTurns: 3, periodicDamage: 5
          });
        }
      }
    }
    const damage = await postPeriodicDamage(actor, combatant, {
      formula: effect.formula, nature: effect.nature ?? "magical", type: effect.damageType ?? "fogo",
      sourceName: entry.itemName ?? game.i18n.localize("CMET.Spell.Fields.Damage")
    });
    const turnsLeft = Math.max(0, number(entry.remainingTurns) - 1);
    if (turnsLeft > 0) remaining.push({ ...marked, remainingTurns: turnsLeft, lastDamage: damage });
    changed = true;
  }
  if (changed || entries.length) await actor.setFlag(FLAG_SCOPE(), PERIODIC_EFFECTS_FLAG, remaining);
  if (await processConditionTurnStart(actor, combatant, turnKey, {
    applyPeriodicDamage: async ({ key, formula, nature, type }) => postPeriodicDamage(actor, combatant, {
      formula,
      nature,
      type,
      sourceName: game.i18n.localize(getConditionDefinition(key)?.label ?? key)
    })
  })) changed = true;
  return changed;
}

export async function handleSpellTurnEnd(combatant, { turnKey = currentTurnKey(combatant) } = {}) {
  let changed = await SpellSummonService.processSummonTurnEnd({ combatant, turnKey });
  const actor = combatant?.actor;
  await SpellBarrierService.advanceBarrierDurations(actor, turnKey);
  await SpellModifierService.advanceSpellModifierDurations(actor, turnKey);
  await SpellEvasionService.advanceSpellEvasionDurations(actor, turnKey);
  await SpellAbjurationService.advanceDurations(actor, turnKey);
  const concentration = getActiveSpellConcentration(actor);
  if (concentration?.active && !concentration.completed && concentration.lastTurnKey && concentration.lastTurnKey !== turnKey) {
    await endConcentration(actor);
    changed = true;
  }
  const storedActive = actor?.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
  const active = Array.isArray(storedActive) ? storedActive : [];
  for (const spell of active) {
    if (!spell.durationTurns || spell.lastDurationTurnKey === turnKey) continue;
    const remaining = Math.max(0, number(spell.durationRemaining) - 1);
    if (remaining > 0) {
      await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, active.map((entry) => entry.id === spell.id ? { ...entry, durationRemaining: remaining, lastDurationTurnKey: turnKey } : entry));
      changed = true;
    } else {
      const currentConcentration = getActiveSpellConcentration(actor);
      if (currentConcentration?.instanceId === spell.id) await endConcentration(actor);
      else {
        await removeSpellInstanceEffects(spell);
        if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, active.filter((entry) => entry.id !== spell.id));
      }
      changed = true;
    }
  }
  return changed;
}

function trackedActors() {
  return [...new Set([
    ...(game.actors?.contents ?? []),
    ...(globalThis.canvas?.tokens?.placeables ?? []).map((token) => token.actor).filter(Boolean)
  ])];
}

export async function handleSpellWorldTimeUpdate(worldTime = currentWorldTime()) {
  await SpellBarrierService.expireAreaBarriers({ now: worldTime });
  for (const actor of trackedActors()) {
    await SpellBarrierService.expireBarriers(actor, { now: worldTime });
    await SpellModifierService.expireSpellModifiers(actor, { now: worldTime });
    await SpellEvasionService.expireSpellEvasions(actor, { now: worldTime });
  }
  for (const actor of trackedActors()) {
    const stored = actor.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
    const active = Array.isArray(stored) ? stored : [];
    const expired = active.filter((spell) => Number.isFinite(Number(spell.durationExpiresAt)) && worldTime >= Number(spell.durationExpiresAt));
    if (!expired.length) continue;
    for (const spell of expired) await removeSpellInstanceEffects(spell);
    if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, active.filter((spell) => !expired.some(({ id }) => id === spell.id)));
  }
  return true;
}

export function registerSpellCastingHooks() {
  SpellSummonService.registerSpellSummonHooks();
  SpellAbjurationService.registerSpellAbjurationHooks();
  SpellEvasionService.registerSpellEvasionHooks();
  SpellReactionService.registerSpellReactionHooks();
  Hooks.on("cmetSpellDamageTaken", async (actor) => {
    const concentration = getActiveSpellConcentration(actor);
    if (!concentration?.active) return;
    const result = await rollTargetDefense({ targetActor: actor, skillKey: "fortitude", castingResult: { success: true, degree: "normalSuccess", selectedRoll: 0 }, targetName: actor.name });
    if (!result?.success) await endConcentration(actor);
  });
  Hooks.on("updateWorldTime", (_worldTime, changes) => handleSpellWorldTimeUpdate(Number(changes?.worldTime ?? _worldTime)));
  Hooks.on(SpellRegionService.getRegionDeleteHook(), async ({ flag } = {}) => {
    const instanceId = flag?.spellInstanceId;
    if (!instanceId) return;
    const caster = await findActorByUuid(flag.casterUuid, flag.casterId);
    if (!caster?.getFlag || !caster?.setFlag) {
      await SpellAbjurationService.removeEffectsBySpellInstance(instanceId, trackedActors());
      return;
    }
    const active = caster.getFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG);
    if (!Array.isArray(active) || !active.some((spell) => spell.id === instanceId)) {
      await SpellAbjurationService.removeEffectsBySpellInstance(instanceId, trackedActors());
      return;
    }
    await caster.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, active
      .filter((spell) => spell.id !== instanceId));
    await SpellAbjurationService.removeEffectsBySpellInstance(instanceId, trackedActors());
  });
}

export const SpellCastingService = Object.freeze({
  normalizeSpellMechanics,
  validateSpellTargets,
  calculateSpellManaCost,
  getSpellCombatant,
  getActiveSpellConcentration,
  resolveSpellCastingSkill,
  validateSpellConditionKeys,
  validateSpellCast,
  beginSpellAttempt,
  finishSpellAttempt,
  resolveDefenseConsequence,
  resolveSpellCast,
  openSpellCastingDialog,
  maintainConcentration,
  endConcentration,
  handleSpellTurnEnd,
  handleSpellWorldTimeUpdate
});
