import {
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_TRIGGERS,
  COMMON_ABILITY_MOVEMENT_DIRECTIONS,
  COMMON_ABILITY_MOVEMENT_KINDS,
  COMMON_ABILITY_MOVEMENT_TARGET_MODES,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_TARGET_MODES
} from "../config/ability-config.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../config/armor-config.mjs";
import { CONDITION_STAGES, CONDITION_DEFINITIONS, CONDITION_REGION_KEYS } from "../config/condition-config.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES } from "../config/weapon-config.mjs";
import { calculateCharacterDerivedData } from "./character-calculations.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { applyNamedCondition, clearNamedCondition, getConditionDefinition } from "./combat-condition-service.mjs";
import { applyDamage } from "./damage-application-service.mjs";
import { resolveDamageReduction } from "./damage-reduction-service.mjs";
import { rollConfiguredDamage, sendDamageToChat } from "./damage-roll-service.mjs";
import { createSpellModifier, getActiveSpellModifiers, incrementTemporarySkillModifier, normalizeModifierProperty, removeSpellModifiersBySourceItem } from "./spell-modifier-service.mjs";
import { executeTokenMovement } from "./weapon-pull-service.mjs";
import { startNaturalAttack, startWeaponAttack } from "./combat-attack-service.mjs";
import { arePotentialAdversaries, measureTokenDistance } from "./weapon-combat-state-service.mjs";
import { isTokenWithinDistance } from "./spell-region-service.mjs";
import { getCommonAbilityExecutionResolutions } from "./common-ability-upgrade-service.mjs";

const OPERATION_TYPES = new Map(COMMON_ABILITY_OPERATION_TYPES.map((entry) => [entry.key, entry]));
const RESOURCE_KEYS = new Set(COMMON_ABILITY_RESOURCE_KEYS.map(({ key }) => key));
const RESOURCE_DIRECTIONS = new Set(COMMON_ABILITY_RESOURCE_DIRECTIONS.map(({ key }) => key));
const TARGET_MODES = new Set(COMMON_ABILITY_TARGET_MODES.map(({ key }) => key));
const NATURES = new Set(DAMAGE_NATURES.map(({ key }) => key));
const DAMAGE_TYPE_KEYS = new Set(DAMAGE_TYPES.map(({ key }) => key));
const MOVEMENT_DIRECTION_VECTORS = Object.freeze({ n: { x: 0, y: -1 }, ne: { x: 1, y: -1 }, e: { x: 1, y: 0 }, se: { x: 1, y: 1 }, s: { x: 0, y: 1 }, sw: { x: -1, y: 1 }, w: { x: -1, y: 0 }, nw: { x: -1, y: -1 } });
const MOVEMENT_DIRECTION_KEYS = new Set(COMMON_ABILITY_MOVEMENT_DIRECTIONS.map(({ key }) => key));
const MOVEMENT_KIND_KEYS = new Set(COMMON_ABILITY_MOVEMENT_KINDS.map(({ key }) => key));
const MOVEMENT_TARGET_MODES = new Set(COMMON_ABILITY_MOVEMENT_TARGET_MODES.map(({ key }) => key));
const ABILITY_TRIGGERS = new Set(COMMON_ABILITY_TRIGGERS.map(({ key }) => key));
const DEFENSE_RESULT_TRIGGERS = new Set(["defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost"]);
const EVENT_TARGET_OPERATION_TYPES = new Set(["damage", "damageReduction", "modifier", "conditionAdd", "conditionRemove"]);
const CONDITION_KEYS = new Set(CONDITION_DEFINITIONS.map(({ key }) => key));
const REDUCTION_CHARACTERISTICS = new Map(Object.entries(ARMOR_REDUCTION_RULES));
const REDUCTION_TARGETS = new Set(ARMOR_ELEMENTS.map(({ key }) => key));
const operationLocks = new Set();
const groupLocks = new Set();
const passiveReductionLocks = new Map();
const usageLocks = new Map();
const passiveCompatibilityNotices = new Map();
const pendingTriggerEventReservations = new Set();

const TRIGGER_EVENTS_FLAG = "commonAbilityTriggerEvents";

function localize(key) {
  return globalThis.game?.i18n?.localize?.(key) ?? key;
}

function format(key, data = {}) {
  return globalThis.game?.i18n?.format?.(key, data) ?? localize(key);
}

function escape(value) {
  return globalThis.foundry?.utils?.escapeHTML?.(String(value ?? "")) ?? String(value ?? "");
}

function text(value) {
  return String(value ?? "").trim();
}

function collectionContents(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (collection instanceof Set) return [...collection];
  if (Array.isArray(collection.contents)) return collection.contents;
  if (typeof collection.values === "function") return [...collection.values()];
  try { return [...collection]; } catch { return Object.values(collection); }
}

function tokenActor(token) {
  return token?.actor ?? token?.document?.actor ?? null;
}

function operationSource(item, operation) {
  return `common-ability:${item?.uuid ?? item?.id ?? "item"}:${operation?.id ?? "operation"}`;
}

function notify(key, data = {}) {
  globalThis.ui?.notifications?.warn?.(format(`CMET.Ability.Resolutions.Notifications.${key}`, data));
}

export function getCommonAbilityResolutions(item, { availableOnly = false } = {}) {
  const resolutions = Array.isArray(item?.system?.manualResolutions) ? item.system.manualResolutions : [];
  return availableOnly ? getCommonAbilityExecutionResolutions(item, resolutions) : resolutions;
}

export function getCommonAbilityGroups(item, { includeTriggered = false, availableOnly = false } = {}) {
  const groups = new Map();
  for (const operation of getCommonAbilityResolutions(item, { availableOnly })) {
    const name = text(operation.executionGroup);
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(operation);
  }
  return [...groups]
    .map(([name, operations]) => ({ name, operations }))
    .filter(({ operations }) => includeTriggered || operations.every((operation) => ["activation", "reaction"].includes(operation.trigger ?? "activation")));
}

export function getCommonAbilityOperationDefinition(operation) {
  return OPERATION_TYPES.get(operation?.type) ?? OPERATION_TYPES.get("manual");
}

export function isCommonAbilityStructuredOperation(operation) {
  return Boolean(operation && operation.type && operation.type !== "manual" && OPERATION_TYPES.has(operation.type));
}

export function getCommonAbilityReductionDefinition(key) {
  const rule = REDUCTION_CHARACTERISTICS.get(key);
  return rule ? { key, ...rule } : null;
}

export function validateCommonAbilityFormula(formula, { RollClass = globalThis.Roll } = {}) {
  const value = text(formula);
  if (!value || typeof RollClass !== "function") return false;
  try {
    new RollClass(value);
    return true;
  } catch {
    return false;
  }
}

async function evaluateFormula(formula) {
  if (!validateCommonAbilityFormula(formula)) {
    notify("InvalidFormula", { formula: text(formula) });
    return null;
  }
  try {
    const roll = new Roll(formula);
    await roll.evaluate();
    const total = Number(roll.total);
    if (!Number.isFinite(total)) throw new TypeError("Invalid roll total");
    return { roll, total };
  } catch {
    notify("InvalidFormula", { formula: text(formula) });
    return null;
  }
}

function operationLabel(operation) {
  return text(operation?.name) || localize(getCommonAbilityOperationDefinition(operation).label);
}

function targetTokens() {
  const targeted = collectionContents(globalThis.game?.user?.targets);
  if (targeted.length) return targeted;
  return collectionContents(globalThis.canvas?.tokens?.controlled);
}

function triggerEventKey(trigger, eventId) {
  if (eventId === undefined || eventId === null || eventId === "") return null;
  return `${trigger}:${String(eventId)}`;
}

async function reserveTriggerEvent(actor, trigger, eventId) {
  const key = triggerEventKey(trigger, eventId);
  if (!key) return true;
  if (!actorCanBeUpdated(actor) || typeof actor.getFlag !== "function" || typeof actor.setFlag !== "function") return false;
  const actorKey = `${actor.uuid ?? actor.id}:${key}`;
  if (pendingTriggerEventReservations.has(actorKey)) return false;
  pendingTriggerEventReservations.add(actorKey);
  try {
    const existing = actor.getFlag(globalThis.game?.system?.id, TRIGGER_EVENTS_FLAG);
    const keys = Array.isArray(existing) ? existing.filter((entry) => typeof entry === "string") : [];
    if (keys.includes(key)) return false;
    await actor.setFlag(globalThis.game?.system?.id, TRIGGER_EVENTS_FLAG, [...keys, key].slice(-200));
    return true;
  } catch (error) {
    console.warn("CMET | Não foi possível reservar o evento de gatilho da habilidade.", { actorId: actor?.id, trigger, error });
    return false;
  } finally {
    pendingTriggerEventReservations.delete(actorKey);
  }
}

function resolveOperationTargets(actor, operation, context = {}) {
  if (operation?.targetMode !== "eventTargets") return resolveCommonAbilityTargets(actor, operation);
  if (!["attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved"].includes(operation?.trigger)) return { targets: [], targetMode: "eventTargets", reason: "unsupportedEvent" };
  const tokens = collectionContents(context?.targetTokens ?? context?.effectiveHitTargets);
  if (!tokens.length) return { targets: [], targetMode: "eventTargets", reason: "missing" };
  return resolveCommonAbilityTargets(actor, {
    ...operation,
    targetMode: "manual",
    manualTokens: tokens,
    allowMultipleEventTargets: true
  });
}

export function resolveCommonAbilityTargets(actor, operation) {
  const targetMode = TARGET_MODES.has(operation?.targetMode) ? operation.targetMode : "self";
  if (targetMode === "self") return { targets: [{ actor, token: null }], targetMode };
  let tokens = [];
  if (targetMode === "selected") tokens = targetTokens();
  else if (targetMode === "multiple") tokens = collectionContents(globalThis.game?.user?.targets);
  else if (targetMode === "manual") {
    if (Array.isArray(operation.manualTokens) && operation.manualTokens.length) tokens = operation.manualTokens;
    else if (operation.manualToken) tokens = [operation.manualToken];
    else return { targets: [], targetMode, reason: "manualChoice" };
  }
  else if (targetMode === "area") {
    const originToken = operation.areaOrigin === "selected"
      ? (collectionContents(globalThis.game?.user?.targets).length === 1 ? collectionContents(globalThis.game?.user?.targets)[0] : null)
      : tokenForActor(actor);
    const radius = Number(operation.areaRadius);
    if (!originToken || !Number.isFinite(radius) || radius <= 0) return { targets: [], targetMode, reason: !originToken ? "missingAreaOrigin" : "invalidArea" };
    tokens = collectionContents(globalThis.canvas?.tokens?.placeables).filter((token) => tokenActor(token) && isTokenWithinDistance(originToken, token, radius));
  }
  const candidates = tokens.map((token) => ({ token, actor: tokenActor(token) })).filter(({ actor: targetActor }) => Boolean(targetActor));
  if (targetMode === "area" && operation.areaOrigin !== "selected") {
    const ownToken = tokenForActor(actor);
    if (ownToken && !candidates.some(({ token }) => (token.document?.id ?? token.id) === (ownToken.document?.id ?? ownToken.id))) candidates.push({ token: ownToken, actor });
  }
  const relation = operation.targetRelation ?? "any";
  const originToken = tokenForActor(actor);
  const relationMatches = (candidate) => {
    if (relation === "any") return true;
    const sameActor = candidate.actor === actor || (candidate.actor?.uuid && candidate.actor.uuid === actor?.uuid);
    if (relation === "self") return sameActor;
    if (sameActor) return false;
    const originDisposition = Number(originToken?.document?.disposition);
    const targetDisposition = Number(candidate.token?.document?.disposition);
    if (Number.isFinite(originDisposition) && Number.isFinite(targetDisposition) && originDisposition !== 0 && targetDisposition !== 0) {
      return relation === "ally" ? Math.sign(originDisposition) === Math.sign(targetDisposition) : Math.sign(originDisposition) !== Math.sign(targetDisposition);
    }
    return relation === "enemy" && arePotentialAdversaries(originToken, candidate.token);
  };
  const related = candidates.filter(relationMatches);
  const maximum = Number(operation.targetRange);
  if (maximum > 0 && targetMode !== "self") {
    const sourceToken = originToken;
    if (!sourceToken) return { targets: [], targetMode, reason: "missingRangeOrigin" };
    if (related.some(({ token }) => measureTokenDistance(sourceToken, token) > maximum)) return { targets: [], targetMode, reason: "outOfRange" };
  }
  if (relation === "ally" && candidates.length && !related.length) return { targets: [], targetMode, reason: "unsupportedRelation" };
  if (targetMode === "selected" || targetMode === "manual") {
    if ((targetMode === "selected" && operation.allowMultipleSelected === true)
      || (targetMode === "manual" && operation.allowMultipleEventTargets === true)) return { targets: related, targetMode };
    if (related.length !== 1) return { targets: [], targetMode, reason: related.length ? "multiple" : "missing" };
    return { targets: related, targetMode };
  }
  if (targetMode === "multiple" && !related.length) return { targets: [], targetMode, reason: "missing" };
  if (targetMode === "area" && !related.length) return { targets: [], targetMode, reason: "missing" };
  return { targets: related, targetMode };
}

function actorCanBeUpdated(actor) {
  if (!actor) return false;
  if (globalThis.game?.user?.isGM || actor.isOwner === true) return true;
  return getActorUpdateAuthority(actor)?.id === globalThis.game?.user?.id;
}

async function confirmOtherActor(actor, targetActor, operation, required = true) {
  if (!required) return true;
  if (actor === targetActor || actor?.uuid === targetActor?.uuid) return true;
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.confirm !== "function") return false;
  return Boolean(await DialogV2.confirm({
    window: { title: localize("CMET.Ability.Resolutions.Confirm.Title") },
    content: `<p>${escape(format("CMET.Ability.Resolutions.Confirm.Message", { operation: operationLabel(operation), target: targetActor?.name ?? "" }))}</p>`,
    yes: { label: localize("CMET.Ability.Resolutions.Confirm.Apply") },
    no: { label: localize("CMET.Ability.Resolutions.Confirm.Cancel") }
  }));
}

function commonAbilityChatHeader(actor, item, operation) {
  return `<header><strong>${escape(actor?.name)}</strong> — ${escape(item?.name)}</header><p><strong>${escape(localize("CMET.Ability.Resolutions.Operation"))}:</strong> ${escape(operationLabel(operation))}</p>`;
}

async function publishEffectRoll({ actor, item, operation, roll, total }) {
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.Formula"))}:</strong> ${escape(operation.formula)}</p><p><strong>${escape(localize("CMET.Ability.Resolutions.Result"))}:</strong> ${escape(total)}</p></article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content, rolls: roll?.toJSON ? [roll.toJSON()] : [] });
}

async function executeEffectRoll({ actor, item, operation }) {
  const evaluated = await evaluateFormula(operation.formula);
  if (!evaluated) return null;
  await publishEffectRoll({ actor, item, operation, ...evaluated });
  return { operation, total: evaluated.total, roll: evaluated.roll };
}

function validDamageOperation(operation) {
  return text(operation.formula) && NATURES.has(operation.nature) && DAMAGE_TYPE_KEYS.has(operation.damageType);
}

async function executeDamage({ actor, item, operation, target, confirmOtherActors = true }) {
  if (!validDamageOperation(operation)) {
    notify("InvalidDamage", { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation, confirmOtherActors))) return { cancelled: true };
  const rolled = await rollConfiguredDamage([{ formula: text(operation.formula), nature: operation.nature, type: operation.damageType, source: "habilidade" }]);
  if (!rolled) return null;
  const resolved = resolveDamageReduction({ groups: rolled.groups, actor: target.actor });
  const combatant = collectionContents(globalThis.game?.combat?.combatants).find((entry) => entry.actor === target.actor || entry.actor?.id === target.actor?.id) ?? null;
  const application = await applyDamage({ actor: target.actor, combatant, token: target.token, sourceToken: actor?.token?.object ?? actor?.token ?? null, amount: resolved.totalFinalDamage, damageGroups: resolved.groups });
  await sendDamageToChat({ ...rolled, ...resolved }, { attackerName: actor?.name ?? "", defenderName: target.actor?.name ?? "", item, actor, damageApplication: application });
  return { operation, target: target.actor, rolled, resolved, application };
}

async function executeResource({ actor, item, operation, target, confirmOtherActors = true }) {
  if (!RESOURCE_KEYS.has(operation.resourceKey) || !RESOURCE_DIRECTIONS.has(operation.direction)) {
    notify("InvalidResource", { operation: operationLabel(operation) });
    return null;
  }
  const amountResult = text(operation.formula) ? await evaluateFormula(operation.formula) : null;
  if (text(operation.formula) && !amountResult) return null;
  const amount = Math.trunc(amountResult?.total ?? Number(operation.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    notify("InvalidAmount", { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation, confirmOtherActors))) return { cancelled: true };
  if (!actorCanBeUpdated(target.actor)) {
    notify("NoTargetPermission", { target: target.actor?.name ?? "" });
    return null;
  }
  const current = Number(target.actor.system?.resources?.[operation.resourceKey]?.value);
  if (!Number.isFinite(current)) {
    notify("MissingResource", { resource: operation.resourceKey });
    return null;
  }
  const maximum = calculateCharacterDerivedData(target.actor.system)[`${operation.resourceKey}Max`];
  const next = operation.direction === "recover"
    ? Math.min(maximum, current + amount)
    : Math.max(0, current - amount);
  await target.actor.update({ [`system.resources.${operation.resourceKey}.value`]: next });
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.Resource"))}:</strong> ${escape(localize(`CMET.Ability.Resolutions.Resources.${operation.resourceKey === "vida" ? "Health" : operation.resourceKey === "mana" ? "Mana" : "Sanity"}`))}</p><p>${escape(current)} → <strong>${escape(next)}</strong></p></article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content, rolls: amountResult?.roll?.toJSON ? [amountResult.roll.toJSON()] : [] });
  return { operation, target: target.actor, amount, current, next, roll: amountResult?.roll ?? null };
}

function reductionPropertyKey(operation) {
  return `damageReduction.${operation.reductionCharacteristic}`;
}

function reductionTarget(operation) {
  const definition = getCommonAbilityReductionDefinition(operation.reductionCharacteristic);
  return definition?.targetRequired ? operation.reductionTarget : definition?.target ?? null;
}

function validReductionOperation(operation, { persistent = false } = {}) {
  const definition = getCommonAbilityReductionDefinition(operation.reductionCharacteristic);
  const value = Number(operation.reductionValue);
  const durationUnit = operation.durationUnit || "turns";
  // Older Items only stored durationTurns. Keep those values valid as turns.
  const configuredDuration = Number(operation.durationValue) > 0 ? operation.durationValue : operation.durationTurns;
  const durationValue = Number(configuredDuration);
  const durationTurns = durationUnit === "turns" ? durationValue : 0;
  if (!definition || !Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) return { valid: false, reason: "value" };
  if (definition.targetRequired && !REDUCTION_TARGETS.has(operation.reductionTarget)) return { valid: false, reason: "target" };
  if (!persistent && (!Number.isInteger(durationValue) || durationValue <= 0 || !["turns", "rounds", "minutes", "hours", "special"].includes(durationUnit))) return { valid: false, reason: "duration" };
  return { valid: true, definition, value, durationUnit, durationValue, durationTurns, target: reductionTarget(operation) };
}

function currentTurnKeyForActor(actor) {
  const combat = globalThis.game?.combat;
  const combatant = collectionContents(combat?.combatants).find((entry) => entry.actor === actor || entry.actor?.id === actor?.id);
  if (!combat?.id || !combatant || !Number.isInteger(combat.round) || !Number.isInteger(combat.turn)) return null;
  return `${combat.id}:${combat.round}:${combat.turn}:${combatant.id}`;
}

function reductionDurationLabel(persistent, unit, value) {
  if (persistent) return localize("CMET.Ability.Resolutions.Persistent");
  return format("CMET.Ability.Resolutions.DurationSummary", { duration: value, unit: localize(`CMET.Spell.DurationUnits.${unit[0].toUpperCase()}${unit.slice(1)}`) });
}

function reductionChatContent({ actor, item, operation, target, validation, persistent }) {
  const characteristic = validation.definition;
  const targetLabel = validation.target ? ` (${escape(localize(ARMOR_ELEMENTS.find(({ key }) => key === validation.target)?.label ?? validation.target))})` : "";
  return `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.ReductionTargetActor"))}:</strong> ${escape(target.actor?.name ?? "")}</p><p><strong>${escape(localize(characteristic.label))}${targetLabel}:</strong> ${escape(validation.value)}</p><p><strong>${escape(localize("CMET.Ability.Resolutions.Duration"))}:</strong> ${escape(reductionDurationLabel(persistent, validation.durationUnit, validation.durationValue))}</p></article>`;
}

async function createCommonAbilityReduction({ actor, item, operation, target, persistent = false, confirmOtherActors = true }) {
  const validation = validReductionOperation(operation, { persistent });
  if (!validation.valid) {
    notify(`InvalidReduction${validation.reason[0].toUpperCase()}${validation.reason.slice(1)}`, { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation, confirmOtherActors))) return { cancelled: true };
  const sourceId = operationSource(item, operation);
  const result = await createSpellModifier({
    targetActor: target.actor,
    sourceActor: actor,
    sourceItem: item,
    sourceKind: "commonAbility",
    spellInstanceId: sourceId,
    sourceEffectId: operation.id ?? null,
    effect: {
      id: operation.id ?? null,
      propertyKey: reductionPropertyKey(operation),
      modifierValue: validation.value,
      modifierTarget: validation.target,
      modifierOperation: "add"
    },
    mechanics: persistent
      ? { durationUnit: "special", durationValue: 0 }
      : { durationUnit: validation.durationUnit, durationValue: validation.durationValue, durationTurns: validation.durationUnit === "turns" ? validation.durationValue : 0 },
    turnKey: persistent ? null : currentTurnKeyForActor(target.actor)
  });
  if (!result?.modifier) {
    notify("ReductionFailed", { operation: operationLabel(operation) });
    return null;
  }
  if (!persistent) await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: reductionChatContent({ actor, item, operation, target, validation, persistent }) });
  return { operation, target: target.actor, modifier: result.modifier, created: result.created === true, persistent };
}

function validCommonAbilityModifier(operation, { persistent = false } = {}) {
  const skill = text(operation.modifierSkill);
  const propertyKey = `skill.${skill}`;
  const property = normalizeModifierProperty(propertyKey);
  const mode = operation.modifierMode ?? "add";
  const configured = Number(operation.modifierValue);
  const value = mode === "advantage" ? 1 : mode === "disadvantage" ? -1 : configured;
  const durationValue = Number(operation.durationValue ?? operation.durationTurns);
  const durationUnit = operation.durationUnit || "turns";
  if (!property || property.characteristic !== "skill") return { valid: false, reason: "skill" };
  if (!["add", "advantage", "disadvantage"].includes(mode)) return { valid: false, reason: "mode" };
  if (!Number.isInteger(value) || value === 0) return { valid: false, reason: "value" };
  if (!persistent && (!Number.isInteger(durationValue) || durationValue <= 0 || !["turns", "rounds", "minutes", "hours", "special"].includes(durationUnit))) return { valid: false, reason: "duration" };
  return { valid: true, propertyKey, property, value, mode, durationValue, durationUnit };
}

function validTriggeredModifier(operation) {
  const sourceId = text(operation.modifierSourceId);
  const skillKey = text(operation.modifierSkill);
  const increment = Number(operation.modifierIncrement);
  const cap = Number(operation.modifierCap);
  const property = normalizeModifierProperty(`skill.${skillKey}`);
  if (!sourceId || !property || property.characteristic !== "skill") return { valid: false, reason: "skill" };
  if (operation.modifierMode !== "add" || !Number.isInteger(increment) || increment <= 0) return { valid: false, reason: "increment" };
  if (!Number.isInteger(cap) || cap < increment) return { valid: false, reason: "cap" };
  if (operation.modifierExpiry !== "ownerTurnStart" || operation.targetMode !== "self") return { valid: false, reason: "expiry" };
  if (["activation", "reaction"].includes(operation.trigger)) return { valid: false, reason: "trigger" };
  return { valid: true, sourceId, skillKey, property, increment, cap };
}

async function executeTriggeredModifier({ actor, item, operation, context = {} }) {
  const validation = validTriggeredModifier(operation);
  if (!validation.valid) {
    notify(`InvalidModifier${validation.reason[0].toUpperCase()}${validation.reason.slice(1)}`, { operation: operationLabel(operation) });
    return null;
  }
  if (operation.trigger === "defenseBlockWon"
    && (context.defenseType !== "block" || context.comparisonResult?.winner !== "defense" || context.defenseRoll?.success !== true)) return null;
  const turnKey = currentTurnKeyForActor(actor);
  if (!turnKey) {
    notify("ModifierTurnContextUnavailable", { operation: operationLabel(operation) });
    return null;
  }
  const result = await incrementTemporarySkillModifier({
    targetActor: actor,
    sourceActor: actor,
    sourceItem: item,
    sourceKind: "commonAbility",
    modifierSourceId: validation.sourceId,
    skillKey: validation.skillKey,
    increment: validation.increment,
    cap: validation.cap,
    eventId: context.eventId,
    expiryType: operation.modifierExpiry,
    grantedTurnKey: turnKey
  });
  if (!result?.modifier) notify("ModifierFailed", { operation: operationLabel(operation) });
  return result?.modifier ? { operation, modifier: result.modifier, incremented: result.incremented ?? 0, duplicate: result.duplicate === true } : null;
}

async function createCommonAbilityModifier({ actor, item, operation, target, persistent = false, confirmOtherActors = true }) {
  const validation = validCommonAbilityModifier(operation, { persistent });
  if (!validation.valid) {
    notify(`InvalidModifier${validation.reason[0].toUpperCase()}${validation.reason.slice(1)}`, { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation, confirmOtherActors))) return { cancelled: true };
  const sourceId = operationSource(item, operation);
  const result = await createSpellModifier({
    targetActor: target.actor,
    sourceActor: actor,
    sourceItem: item,
    sourceKind: "commonAbility",
    spellInstanceId: sourceId,
    sourceEffectId: operation.id ?? null,
    effect: {
      id: operation.id ?? null,
      propertyKey: validation.propertyKey,
      modifierValue: validation.value,
      modifierOperation: validation.mode
    },
    mechanics: persistent
      ? { durationUnit: "special", durationValue: 0 }
      : { durationUnit: validation.durationUnit, durationValue: validation.durationValue, durationTurns: validation.durationUnit === "turns" ? validation.durationValue : 0 },
    turnKey: persistent ? null : currentTurnKeyForActor(target.actor)
  });
  if (!result?.modifier) {
    notify("ModifierFailed", { operation: operationLabel(operation) });
    return null;
  }
  if (!persistent) {
    const modeLabel = validation.mode === "add"
      ? `${validation.value > 0 ? "+" : ""}${validation.value}`
      : localize(validation.mode === "advantage" ? "CMET.Ability.Resolutions.ModifierModes.Advantage" : "CMET.Ability.Resolutions.ModifierModes.Disadvantage");
    const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.Target"))}:</strong> ${escape(target.actor?.name ?? "")}</p><p><strong>${escape(localize(`CMET.Skills.${validation.property.target}`))}:</strong> ${escape(modeLabel)}</p><p><strong>${escape(localize("CMET.Ability.Resolutions.Duration"))}:</strong> ${escape(format(`CMET.Spell.DurationUnits.${validation.durationUnit[0].toUpperCase()}${validation.durationUnit.slice(1)}`, {}))} ${escape(validation.durationValue)}</p></article>`;
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  }
  return { operation, target: target.actor, modifier: result.modifier, created: result.created === true, persistent };
}

export async function removeCommonAbilityReductionSources(actor, item) {
  return removeSpellModifiersBySourceItem(actor, item, { sourceKind: "commonAbility", reason: "ability-removed" });
}

async function withPassiveReductionLock(actor, callback) {
  const key = actor?.uuid ?? actor?.id ?? actor;
  const previous = passiveReductionLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  passiveReductionLocks.set(key, current);
  await previous;
  try {
    return await callback();
  } finally {
    release();
    if (passiveReductionLocks.get(key) === current) passiveReductionLocks.delete(key);
  }
}

function modifierBelongsToAbility(modifier, item) {
  return modifier?.sourceKind === "commonAbility"
    && ((item?.uuid && modifier.sourceItemUuid === item.uuid)
      || (item?.id && modifier.sourceItemId === item.id));
}

function passiveReductionMatches(modifier, item, operation, validation) {
  return modifier.spellInstanceId === operationSource(item, operation)
    && modifier.propertyKey === reductionPropertyKey(operation)
    && modifier.operation === "add"
    && Number(modifier.value) === validation.value
    && modifier.duration?.unit === "special"
    && (modifier.target ?? null) === (validation.target ?? null);
}

function isPassivePersistentOperation(operation) {
  return ["damageReduction", "modifier"].includes(operation?.type)
    && (operation?.trigger ?? "activation") === "activation"
    && [undefined, "", "self"].includes(operation?.targetMode)
    && !(Number(operation?.maxUses) > 0);
}

export function getCommonAbilityPassiveUnsupportedOperations(item) {
  return getCommonAbilityResolutions(item, { availableOnly: true }).filter((operation) =>
    (operation?.trigger ?? "activation") === "activation" && !isPassivePersistentOperation(operation)
  );
}

export async function syncCommonAbilityPassiveReductions({ actor, item, active = item?.system?.active === true } = {}) {
  if (!actor || !item) return { removed: [], applied: [], unsupported: [] };
  return withPassiveReductionLock(actor, async () => {
    const passiveActive = item?.system?.activationType === "passiva" && active === true;
    const allOperations = getCommonAbilityResolutions(item, { availableOnly: true });
    const operations = passiveActive
      ? allOperations.filter(isPassivePersistentOperation)
      : [];
    const unsupported = passiveActive ? getCommonAbilityPassiveUnsupportedOperations(item) : [];
    const itemKey = item.uuid ?? item.id;
    const unsupportedFingerprint = unsupported.map((entry) => `${entry.id ?? entry.type}:${entry.type}`).sort().join("|");
    if (unsupportedFingerprint) {
      if (passiveCompatibilityNotices.get(itemKey) !== unsupportedFingerprint) {
        notify("PassiveUnsupported", { ability: item.name ?? "" });
        passiveCompatibilityNotices.set(itemKey, unsupportedFingerprint);
      }
    } else passiveCompatibilityNotices.delete(itemKey);
    const configured = operations.map((operation) => ({
      operation,
      validation: operation.type === "damageReduction"
        ? { ...validReductionOperation(operation, { persistent: true }), type: "damageReduction" }
        : { ...validCommonAbilityModifier(operation, { persistent: true }), type: "modifier" }
    }));
    for (const entry of configured.filter(({ validation }) => !validation.valid)) {
      const prefix = entry.operation.type === "modifier" ? "InvalidModifier" : "InvalidReduction";
      notify(`${prefix}${entry.validation.reason[0].toUpperCase()}${entry.validation.reason.slice(1)}`, { operation: operationLabel(entry.operation) });
    }
    const valid = configured.filter(({ validation }) => validation.valid);
    const existing = getActiveSpellModifiers(actor).filter((modifier) => modifierBelongsToAbility(modifier, item));
    const matches = existing.length === valid.length && valid.every(({ operation, validation }) => (
      operation.type === "damageReduction"
        ? existing.some((modifier) => passiveReductionMatches(modifier, item, operation, validation))
        : existing.some((modifier) => modifier.spellInstanceId === operationSource(item, operation)
          && modifier.propertyKey === validation.propertyKey
          && modifier.operation === validation.mode
          && Number(modifier.value) === validation.value
          && modifier.duration?.unit === "special")
    ));
    if (matches) return { removed: [], applied: [], unsupported, unchanged: true };

    const removed = await removeCommonAbilityReductionSources(actor, item);
    const applied = [];
    for (const { operation } of valid) {
      const result = operation.type === "damageReduction"
        ? await createCommonAbilityReduction({ actor, item, operation, target: { actor, token: null }, persistent: true })
        : await createCommonAbilityModifier({ actor, item, operation, target: { actor, token: null }, persistent: true });
      if (result?.modifier) applied.push(result);
    }
    return { removed, applied, unsupported };
  });
}

export const syncCommonAbilityPassiveEffects = syncCommonAbilityPassiveReductions;

export function getCommonAbilityOperationUseState({ actor, item, operation } = {}) {
  const maximum = Number(operation?.maxUses);
  if (!Number.isInteger(maximum) || maximum <= 0) return { available: true, unlimited: true, maximum: 0, remaining: null };
  const key = operationSource(item, operation);
  const entry = actor?.getFlag?.(globalThis.game?.system?.id, "commonAbilityUses")?.[key];
  const remaining = entry?.max === maximum ? Number(entry.remaining) : maximum;
  return {
    available: Number.isInteger(remaining) && remaining > 0,
    unlimited: false,
    maximum,
    remaining: Number.isInteger(remaining) ? remaining : 0
  };
}

async function executeDamageReduction({ actor, item, operation, target, confirmOtherActors = true }) {
  const persistent = item?.system?.activationType === "passiva" && (operation?.trigger ?? "activation") === "activation";
  return createCommonAbilityReduction({ actor, item, operation, target, persistent, confirmOtherActors });
}

function missingConditionParameters(operation, definition) {
  const fields = definition?.parameters ?? [];
  return fields.filter((field) => {
    if (field === "uses") return Number(operation.uses) <= 0;
    return !text(operation[field === "origin" ? "fearOrigin" : field]);
  });
}

function conditionData(operation, actor, item) {
  return {
    source: operationSource(item, operation),
    sourceItem: item.uuid ?? item.id,
    itemUuid: item.uuid ?? item.id,
    origin: actor.uuid ?? actor.id,
    originActorUuid: actor.uuid ?? actor.id,
    ...(text(operation.stage) ? { stage: operation.stage } : {}),
    ...(text(operation.region) ? { region: operation.region } : {}),
    ...(text(operation.fearOrigin) ? { fearOrigin: operation.fearOrigin } : {}),
    ...(text(operation.grappler) ? { grappler: operation.grappler, grapplerUuid: operation.grappler } : {}),
    ...(Number(operation.uses) > 0 ? { uses: Number(operation.uses), remainingUses: Number(operation.uses) } : {}),
    ...(Number(operation.durationTurns) > 0 ? { durationTurns: Number(operation.durationTurns) } : {})
  };
}

async function executeCondition({ actor, item, operation, target, confirmOtherActors = true }) {
  if (!CONDITION_KEYS.has(operation.conditionKey)) {
    notify("InvalidCondition", { operation: operationLabel(operation) });
    return null;
  }
  const definition = getConditionDefinition(operation.conditionKey);
  if (operation.type === "conditionAdd") {
    const missing = missingConditionParameters(operation, definition);
    if (missing.length) {
      notify("MissingConditionParameters", { condition: localize(definition.label) });
      return null;
    }
  }
  if (!(await confirmOtherActor(actor, target.actor, operation, confirmOtherActors))) return { cancelled: true };
  const source = operationSource(item, operation);
  const result = operation.type === "conditionAdd"
    ? await applyNamedCondition(target.actor, operation.conditionKey, conditionData(operation, actor, item))
    : await clearNamedCondition(target.actor, operation.conditionKey, { source });
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p>${escape(result ? localize(operation.type === "conditionAdd" ? "CMET.Ability.Resolutions.ConditionApplied" : "CMET.Ability.Resolutions.ConditionRemoved") : localize("CMET.Ability.Resolutions.ConditionUnchanged"))}</p></article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  return { operation, target: target.actor, result };
}

function tokenForActor(actor) {
  const tokens = collectionContents(globalThis.canvas?.tokens?.placeables);
  return actor?.token?.object ?? actor?.token ?? tokens.find((token) => tokenActor(token)?.uuid === actor?.uuid || tokenActor(token)?.id === actor?.id) ?? null;
}

function movementDirectionFromTokens(source, target, mode) {
  if (!source || !target || source === target) return null;
  const grid = Number(globalThis.canvas?.grid?.size) || 1;
  const center = (token) => {
    const document = token.document ?? token;
    return { x: Number(document.x ?? 0) + Number(document.width ?? 1) * grid / 2, y: Number(document.y ?? 0) + Number(document.height ?? 1) * grid / 2 };
  };
  const from = center(source);
  const to = center(target);
  const sign = mode === "away" ? 1 : -1;
  const direction = { x: Math.sign((to.x - from.x) * sign), y: Math.sign((to.y - from.y) * sign) };
  return direction.x || direction.y ? direction : null;
}

async function chooseMovementTarget(operation) {
  const tokens = collectionContents(globalThis.canvas?.tokens?.placeables).filter((token) => tokenActor(token));
  if (!tokens.length) return undefined;
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.wait !== "function") return undefined;
  const buttons = tokens.map((token, index) => ({
    action: `token-${index}`,
    label: token.name || tokenActor(token)?.name || token.document?.id || token.id,
    type: "button",
    callback: () => token.document?.id ?? token.id
  }));
  buttons.push({ action: "cancel", label: localize("CMET.Ability.Resolutions.Movement.Cancel"), type: "button", callback: () => null });
  const selectedId = await DialogV2.wait({
    window: { title: operationLabel(operation) },
    content: `<p>${escape(localize("CMET.Ability.Resolutions.Movement.ChooseTarget"))}</p>`,
    buttons
  });
  return selectedId == null ? null : tokens.find((token) => (token.document?.id ?? token.id) === selectedId) ?? undefined;
}

async function chooseCommonAbilityTarget(operation, excludedTokenIds = []) {
  const excluded = new Set(excludedTokenIds);
  const tokens = collectionContents(globalThis.canvas?.tokens?.placeables).filter((token) => tokenActor(token) && !excluded.has(token.document?.id ?? token.id));
  if (!tokens.length) return undefined;
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.wait !== "function") return undefined;
  const buttons = tokens.map((token, index) => ({
    action: `target-${index}`,
    label: token.name || tokenActor(token)?.name || token.document?.id || token.id,
    type: "button",
    callback: () => token.document?.id ?? token.id
  }));
  buttons.push({ action: "cancel", label: localize("CMET.Ability.Resolutions.Movement.Cancel"), type: "button", callback: () => null });
  const selectedId = await DialogV2.wait({
    window: { title: operationLabel(operation) },
    content: `<p>${escape(localize("CMET.Ability.Resolutions.ChooseTarget"))}</p>`,
    buttons
  });
  return selectedId == null ? null : tokens.find((token) => (token.document?.id ?? token.id) === selectedId) ?? undefined;
}

async function chooseMovementDirection(operation) {
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.wait !== "function") return null;
  const buttons = Object.entries(MOVEMENT_DIRECTION_VECTORS).map(([key, vector]) => ({
    action: key,
    label: localize(`CMET.Ability.Resolutions.Movement.Directions.${key}`),
    type: "button",
    callback: () => vector
  }));
  buttons.push({ action: "cancel", label: localize("CMET.Ability.Resolutions.Movement.Cancel"), type: "button", callback: () => null });
  return DialogV2.wait({
    window: { title: operationLabel(operation) },
    content: `<p>${escape(localize("CMET.Ability.Resolutions.Movement.ChooseDirection"))}</p>`,
    buttons
  });
}

async function confirmMovementCheck(operation) {
  if (operation.movementCheckRequired !== true) return true;
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.wait !== "function") return false;
  const detail = text(operation.movementCheckDescription);
  return DialogV2.wait({
    window: { title: operationLabel(operation) },
    content: `<p>${escape(localize("CMET.Ability.Resolutions.Movement.ResolveCheck"))}</p>${detail ? `<p>${escape(detail)}</p>` : ""}`,
    buttons: [
      { action: "success", label: localize("CMET.Ability.Resolutions.Movement.CheckSucceeded"), type: "button", callback: () => true },
      { action: "cancel", label: localize("CMET.Ability.Resolutions.Movement.Cancel"), type: "button", callback: () => false }
    ]
  });
}

function movementBlockedLabel(reason) {
  const keys = { wall: "Wall", token: "Creature", sceneBoundary: "SceneBoundary", attackerSpace: "OccupiedSpace", overlap: "NoDirection", unsnapped: "InvalidGridPosition", permission: "NoPermission", apiError: "ApiError", movementStopped: "MovementStopped", confirmation: "NoConfirmation" };
  return localize(`CMET.Ability.Resolutions.Movement.Blocked.${keys[reason] ?? "Unknown"}`);
}

async function executeMovement({ actor, item, operation, confirmOtherActors = true, context = {} }) {
  const mode = operation.targetMode ?? "self";
  if (!MOVEMENT_TARGET_MODES.has(mode)
    || !MOVEMENT_DIRECTION_KEYS.has(operation.movementDirection ?? "manual")
    || !MOVEMENT_KIND_KEYS.has(operation.movementKind ?? "voluntary")) {
    notify("MovementChooseDirection");
    return null;
  }
  let targetToken = null;
  if (mode === "self") targetToken = tokenForActor(actor);
  else if (mode === "manual") targetToken = await chooseMovementTarget(operation);
  else {
    const resolved = resolveCommonAbilityTargets(actor, operation);
    targetToken = resolved.targets[0]?.token ?? null;
  }
  if (mode === "manual" && targetToken === null) return { operation, cancelled: true };
  if (!targetToken) {
    notify(mode === "self" ? "MovementMissingToken" : "MissingTarget");
    return null;
  }
  const target = tokenActor(targetToken);
  if (!target) {
    notify("MovementMissingToken");
    return null;
  }
  if (!(await confirmOtherActor(actor, target, operation, confirmOtherActors))) return { operation, target, cancelled: true };
  if (!(await confirmMovementCheck(operation))) return { operation, target, cancelled: true, manualCheck: true };

  let spaces;
  let roll = null;
  if (text(operation.formula)) {
    const evaluated = await evaluateFormula(operation.formula);
    if (!evaluated) return null;
    spaces = evaluated.total;
    roll = evaluated.roll;
  } else spaces = Number(operation.movementSpaces);
  if (!Number.isInteger(spaces) || spaces <= 0) {
    notify("MovementInvalidDistance");
    return null;
  }

  const sourceToken = tokenForActor(actor);
  const eventAnchor = operation.trigger === "defenseBlockWon" && operation.movementDirection === "away"
    ? collectionContents(context.targetTokens)[0] ?? null
    : null;
  const directionSourceToken = eventAnchor ?? sourceToken;
  if (operation.movementDirection !== "manual" && !sourceToken) {
    notify("MovementMissingUserToken");
    return null;
  }
  if (operation.movementDirection !== "manual" && directionSourceToken === targetToken) {
    notify("MovementChooseDirection");
    return null;
  }
  let direction = operation.movementDirection === "manual"
    ? await chooseMovementDirection(operation)
    : movementDirectionFromTokens(directionSourceToken, targetToken, operation.movementDirection);
  if (direction == null) return { operation, target, cancelled: true };
  if (!direction.x && !direction.y) {
    notify("MovementChooseDirection");
    return null;
  }
  let result;
  try {
    result = await executeTokenMovement({
      token: targetToken,
      spaces,
      direction,
      forced: operation.movementKind === "forced"
    });
  } catch (error) {
    console.error("CMET | Falha na resolução de movimento da habilidade", {
      itemId: item?.id,
      operationId: operation?.id,
      targetTokenId: targetToken.document?.id ?? targetToken.id,
      spaces,
      direction,
      error
    });
    result = { moved: false, confirmed: false, executed: false, blockedReason: "apiError", failureReason: "apiError" };
  }
  const moved = result?.moved === true && result?.confirmed === true;
  const details = text(operation.description);
  const outcome = moved
    ? `<p>${escape(format("CMET.Ability.Resolutions.Movement.Completed", { target: target.name ?? "", spaces: result.movedSpaces ?? spaces }))}</p>`
    : `<p>${escape(format("CMET.Ability.Resolutions.Movement.NotCompleted", { target: target.name ?? "", reason: movementBlockedLabel(result?.blockedReason ?? result?.failureReason) }))}</p>`;
  const collision = result?.blocked
    ? `<p>${escape(format("CMET.Ability.Resolutions.Movement.StoppedBy", { reason: movementBlockedLabel(result.blockedReason) }))}</p>`
    : "";
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}${outcome}${collision}${details ? `<p><strong>${escape(localize("CMET.Ability.Resolutions.Movement.ManualFollowUp"))}:</strong> ${escape(details)}</p>` : ""}</article>`;
  if (globalThis.ChatMessage) {
    try {
      await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content, rolls: roll?.toJSON ? [roll.toJSON()] : [] });
    } catch (error) {
      console.error("CMET | Movimento resolvido, mas não foi possível publicar o cartão no chat", {
        itemId: item?.id,
        operationId: operation?.id,
        moved,
        error
      });
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Resolutions.Notifications.MovementChatFailed"));
    }
  }
  return { operation, target, result, roll, manualFollowUp: details || null };
}

async function executeManual({ actor, item, operation }) {
  const choiceSummary = operation.configuredChoice
    ? `<p><strong>${escape(operation.configuredChoice.label)}:</strong> ${escape(operation.configuredChoice.value)}</p>`
    : "";
  const instructions = text(operation.description) || localize("CMET.Ability.Chat.NoAutomaticEffects");
  if (operation.confirmBeforeExecution === true) {
    const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
    if (typeof DialogV2?.confirm !== "function") return { operation, cancelled: true };
    const confirmed = await DialogV2.confirm({
      window: { title: operationLabel(operation) },
      content: `<p>${escape(instructions)}</p>${choiceSummary}`,
      yes: { label: localize("CMET.Ability.Actions.Confirm") },
      no: { label: localize("CMET.Ability.Actions.Cancel") }
    });
    if (!confirmed) return { operation, cancelled: true };
  }
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.ManualInstructions"))}:</strong> ${escape(instructions)}</p>${choiceSummary}</article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  return { operation, manual: true };
}

async function withUsageLock(key, callback) {
  const previous = usageLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  usageLocks.set(key, current);
  await previous;
  try { return await callback(); }
  finally {
    release();
    if (usageLocks.get(key) === current) usageLocks.delete(key);
  }
}

async function reserveOperationUse(actor, item, operation) {
  const maximum = Number(operation.maxUses);
  if (!Number.isInteger(maximum) || maximum <= 0) return { key: null, unlimited: true };
  if (!actorCanBeUpdated(actor) || typeof actor.getFlag !== "function" || typeof actor.setFlag !== "function") {
    notify("NoChargePermission", { target: actor?.name ?? "" });
    return null;
  }
  const key = operationSource(item, operation);
  return withUsageLock(`${actor.uuid ?? actor.id}:${key}`, async () => {
    const flagKey = "commonAbilityUses";
    const current = actor.getFlag(globalThis.game?.system?.id, flagKey) ?? {};
    const entry = current[key];
    const remaining = entry?.max === maximum ? Number(entry.remaining) : maximum;
    if (!Number.isInteger(remaining) || remaining <= 0) {
      notify("NoUsesRemaining", { operation: operationLabel(operation) });
      return null;
    }
    const next = { ...current, [key]: { max: maximum, remaining: remaining - 1 } };
    await actor.setFlag(globalThis.game?.system?.id, flagKey, next);
    return { key, flagKey, previous: { max: maximum, remaining }, actor };
  });
}

async function refundCancelledUse(reservation) {
  if (!reservation?.key) return;
  const { actor, key, flagKey, previous } = reservation;
  await withUsageLock(`${actor.uuid ?? actor.id}:${key}`, async () => {
    const current = actor.getFlag(globalThis.game?.system?.id, flagKey) ?? {};
    const entry = current[key];
    if (entry?.max !== previous.max) return;
    await actor.setFlag(globalThis.game?.system?.id, flagKey, { ...current, [key]: { max: previous.max, remaining: Math.min(previous.max, Number(entry.remaining) + 1) } });
  });
}

export async function resetCommonAbilityOperationUses({ actor, trigger } = {}) {
  if (!actor || !["turnStart", "roundStart", "combatStart"].includes(trigger) || !actorCanBeUpdated(actor)) return 0;
  const flagKey = "commonAbilityUses";
  const current = actor.getFlag?.(globalThis.game?.system?.id, flagKey) ?? {};
  const next = { ...current };
  let resetCount = 0;
  for (const item of collectionContents(actor.items).filter((entry) => entry.type === "habilidade")) {
    for (const operation of getCommonAbilityResolutions(item, { availableOnly: true })) {
      const maximum = Number(operation.maxUses);
      if (!Number.isInteger(maximum) || maximum <= 0 || operation.usesReset !== trigger) continue;
      const key = operationSource(item, operation);
      if (next[key]?.max === maximum && Number(next[key]?.remaining) === maximum) continue;
      next[key] = { max: maximum, remaining: maximum };
      resetCount++;
    }
  }
  if (resetCount && actor.setFlag) await actor.setFlag(globalThis.game?.system?.id, flagKey, next);
  return resetCount;
}

function successfulOperationResult(result) {
  return result !== null && result !== undefined && result?.cancelled !== true && result?.locked !== true && result?.status !== "failed";
}

async function executeAttack({ actor, item, operation, target = null, targets = null }) {
  if (operation.attackType === "natural" && (!text(operation.attackSkill) || !validateCommonAbilityFormula(operation.attackDamageFormula))) {
    notify("InvalidNaturalAttack", { operation: operationLabel(operation) });
    return null;
  }
  if (operation.attackType === "natural" && operation.attackMode === "golpeDeRetaguarda") {
    globalThis.ui?.notifications?.warn?.(localize("CMET.CombatAttack.Notifications.RearStrikeUnavailable"));
    return null;
  }
  const itemDocument = operation.attackType === "natural"
    ? null
    : collectionContents(actor?.items).find((entry) => entry.id === operation.attackItemId && entry.type === "arma");
  if (operation.attackType !== "natural" && !itemDocument) {
    notify("AttackWeaponMissing", { operation: operationLabel(operation) });
    return null;
  }
  const attackTargets = Array.isArray(targets) ? targets : target ? [target] : [];
  if (!attackTargets.length || attackTargets.some((entry) => !entry?.token)) {
    notify("AttackMissingToken", { operation: operationLabel(operation) });
    return null;
  }
  const startAttack = operation.attackType === "natural" ? startNaturalAttack : startWeaponAttack;
  const attackOptions = operation.attackType === "natural"
    ? { actor, attack: { id: operation.id, name: operation.name || item.name, combatSkill: operation.attackSkill, damageFormula: operation.attackDamageFormula }, targetToken: attackTargets[0].token }
    : operation.attackMode === "golpeDeRetaguarda"
      ? { actor, item: itemDocument, attackMode: operation.attackMode, targetTokens: attackTargets.map((entry) => entry.token) }
      : { actor, item: itemDocument, attackMode: operation.attackMode ?? "normal", targetToken: attackTargets[0].token };
  const completion = new Promise((resolve) => {
    Promise.resolve(startAttack({ ...attackOptions, onComplete: resolve })).catch((error) => resolve({ status: "failed", error }));
  });
  const result = await completion;
  if (result?.status === "completed") return { operation, target: attackTargets[0].actor, attack: result };
  if (result?.status === "cancelled") return { operation, target: attackTargets[0].actor, cancelled: true };
  notify("AttackFailed", { operation: operationLabel(operation) });
  return null;
}

async function executeOperationBody({ actor, item, operation, confirmOtherActors = true, context = {} }) {
  if (operation.type === "movement") return executeMovement({ actor, item, operation, confirmOtherActors, context });
  if (operation.type === "effectRoll") return executeEffectRoll({ actor, item, operation });
  if (operation.type === "attack" && operation.attackMode === "golpeDeRetaguarda") {
    const targetMode = operation.targetMode === "self" ? "selected" : operation.targetMode;
    let resolved = resolveOperationTargets(actor, { ...operation, targetMode, allowMultipleSelected: true }, context);
    if (resolved.reason === "manualChoice") {
      const first = await chooseCommonAbilityTarget(operation);
      if (first === null) return { operation, cancelled: true };
      if (!first) { notify("MissingTarget"); return null; }
      const firstId = first.document?.id ?? first.id;
      const second = await chooseCommonAbilityTarget(operation, [firstId]);
      if (second === null) return { operation, cancelled: true };
      if (!second) { notify("MissingTarget"); return null; }
      resolved = resolveOperationTargets(actor, { ...operation, manualTokens: [first, second] }, context);
    }
    if (!resolved.targets.length) {
      const reasons = { outOfRange: "TargetOutOfRange", unsupportedRelation: "UnsupportedAllyRelation" };
      notify(reasons[resolved.reason] ?? "MissingTarget");
      return null;
    }
    return executeAttack({ actor, item, operation, targets: resolved.targets });
  }
  const resolved = operation.type === "attack"
    ? resolveOperationTargets(actor, { ...operation, targetMode: operation.targetMode === "self" ? "selected" : operation.targetMode }, context)
    : resolveOperationTargets(actor, operation, context);
  let targets = resolved.targets;
  if (resolved.reason === "manualChoice") {
    const token = await chooseCommonAbilityTarget(operation);
    if (token === null) return { operation, cancelled: true };
    if (!token) {
      notify("MissingTarget");
      return null;
    }
    const selected = resolveOperationTargets(actor, { ...operation, manualToken: token }, context);
    if (!selected.targets.length) {
      const reasons = { outOfRange: "TargetOutOfRange", unsupportedRelation: "UnsupportedAllyRelation" };
      notify(reasons[selected.reason] ?? "MissingTarget");
      return null;
    }
    targets = selected.targets;
  } else if (!targets.length) {
    const reasons = {
      multiple: "MultipleTargets", missing: "MissingTarget", missingAreaOrigin: "MissingAreaOrigin",
      invalidArea: "InvalidArea", missingRangeOrigin: "MissingUserToken", outOfRange: "TargetOutOfRange",
      unsupportedRelation: "UnsupportedAllyRelation"
    };
    notify(reasons[resolved.reason] ?? "MissingTarget");
    return null;
  }
  const results = [];
  for (const target of targets) {
    let result;
    if (operation.type === "damage") result = await executeDamage({ actor, item, operation, target, confirmOtherActors });
    else if (operation.type === "resource") result = await executeResource({ actor, item, operation, target, confirmOtherActors });
    else if (operation.type === "damageReduction") result = await executeDamageReduction({ actor, item, operation, target, confirmOtherActors });
    else if (operation.type === "modifier" && operation.modifierExpiry) result = await executeTriggeredModifier({ actor, item, operation, context });
    else if (operation.type === "modifier") result = await createCommonAbilityModifier({ actor, item, operation, target, confirmOtherActors, persistent: item?.system?.activationType === "passiva" && (operation?.trigger ?? "activation") === "activation" });
    else if (operation.type === "attack") result = await executeAttack({ actor, item, operation, target });
    else if (operation.type === "conditionAdd" || operation.type === "conditionRemove") result = await executeCondition({ actor, item, operation, target, confirmOtherActors });
    else result = await executeManual({ actor, item, operation });
    if (!successfulOperationResult(result)) return result;
    results.push(result);
  }
  return results.length === 1 ? results[0] : { operation, targets: results, results };
}

export async function executeCommonAbilityOperation({ actor, item, operation, confirmOtherActors = true, context = {} } = {}) {
  if (!actor || !item || !operation) return null;
  const operationKey = `${item.uuid ?? item.id}:${operation.id ?? operation.type}`;
  if (operationLocks.has(operationKey)) return { locked: true };
  operationLocks.add(operationKey);
  try {
    if (operation.trigger && !ABILITY_TRIGGERS.has(operation.trigger)) {
      notify("InvalidTrigger", { operation: operationLabel(operation) });
      return null;
    }
  if (DEFENSE_RESULT_TRIGGERS.has(operation.trigger)
      && !(operation.type === "resource" && operation.targetMode === "self")
    && !(operation.type === "modifier" && validTriggeredModifier(operation).valid)
    && !(operation.type === "movement" && operation.trigger === "defenseBlockWon" && operation.targetMode === "self" && operation.movementDirection === "away")
    && !(operation.targetMode === "eventTargets" && EVENT_TARGET_OPERATION_TYPES.has(operation.type))) {
      notify("InvalidTrigger", { operation: operationLabel(operation) });
      return null;
    }
    if (operation.targetMode === "eventTargets"
      && (!EVENT_TARGET_OPERATION_TYPES.has(operation.type)
        || !["attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved"].includes(operation.trigger)
        || !collectionContents(context?.targetTokens ?? context?.effectiveHitTargets).length)) {
      notify("InvalidTrigger", { operation: operationLabel(operation) });
      return null;
    }
    if (operation.type === "movement" && operation.trigger === "defenseBlockWon" && operation.movementDirection === "away"
      && !collectionContents(context?.targetTokens).length) {
      notify("InvalidTrigger", { operation: operationLabel(operation) });
      return null;
    }
    const reservation = await reserveOperationUse(actor, item, operation);
    if (!reservation) return null;
    const result = await executeOperationBody({ actor, item, operation, confirmOtherActors, context });
    if (result?.cancelled) await refundCancelledUse(reservation);
    return result;
  } catch (error) {
    console.error("CMET | Falha ao executar resolução de habilidade", {
      itemId: item?.id,
      operationId: operation?.id,
      operationType: operation?.type,
      error
    });
    notify("OperationFailed", { operation: operationLabel(operation) });
    return null;
  } finally {
    operationLocks.delete(operationKey);
  }
}

export async function executeCommonAbilityGroup({ actor, item, groupName, confirmOtherActors = true, context = {} } = {}) {
  const name = text(groupName);
  if (!actor || !item || !name) return { status: "failed", applied: [], pending: [] };
  const group = getCommonAbilityGroups(item, { includeTriggered: true, availableOnly: true }).find((entry) => entry.name === name);
  if (!group) return { status: "failed", applied: [], pending: [] };
  const groupKey = `${item.uuid ?? item.id}:group:${name}`;
  if (groupLocks.has(groupKey)) return { status: "locked", applied: [], pending: group.operations };
  groupLocks.add(groupKey);
  const seen = new Set();
  const operations = group.operations.filter((operation) => {
    const key = operation.id || operation;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const applied = [];
  try {
    for (let index = 0; index < operations.length; index++) {
      const operation = operations[index];
      const result = await executeCommonAbilityOperation({ actor, item, operation, confirmOtherActors, context });
      if (!successfulOperationResult(result)) {
        const cancelled = result?.cancelled === true;
        const pending = operations.slice(index + 1);
        const appliedNames = applied.map((entry) => operationLabel(entry.operation));
        const pendingNames = pending.map(operationLabel);
        const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, { id: `group:${name}`, name })}<p>${escape(format(cancelled ? "CMET.Ability.Resolutions.GroupCancelled" : "CMET.Ability.Resolutions.GroupStopped", { group: name, applied: appliedNames.join(", ") || "—", failed: operationLabel(operation), pending: pendingNames.join(", ") || "—" }))}</p></article>`;
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
        return { status: cancelled ? "cancelled" : "failed", applied, pending, failedOperation: operation, result };
      }
      applied.push({ operation, result });
    }
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, { id: `group:${name}`, name })}<p>${escape(format("CMET.Ability.Resolutions.GroupCompleted", { group: name, count: applied.length }))}</p></article>`
    });
    return { status: "completed", applied, pending: [] };
  } finally {
    groupLocks.delete(groupKey);
  }
}

export async function executeCommonAbilityTrigger({ actor, trigger, context = {}, eventId = context?.eventId, reserved = false } = {}) {
  if (!actor || !ABILITY_TRIGGERS.has(trigger) || trigger === "activation" || trigger === "reaction") return [];
  if (!reserved && !await reserveTriggerEvent(actor, trigger, eventId)) return [];
  await resetCommonAbilityOperationUses({ actor, trigger });
  const items = collectionContents(actor.items).filter((item) => item.type === "habilidade");
  const results = [];
  for (const item of items) {
    if (item.system?.activationType === "passiva" && item.system?.active !== true) continue;
    const itemId = item.uuid ?? item.id;
    if (collectionContents(context?.blockedTestItems).includes(itemId)) continue;
    const operations = getCommonAbilityResolutions(item, { availableOnly: true }).filter((entry) => entry.trigger === trigger);
    const groups = new Map();
    for (const operation of operations) {
      const name = text(operation.executionGroup);
      if (!name) {
        results.push(await executeCommonAbilityOperation({ actor, item, operation, context, confirmOtherActors: operation.targetMode !== "eventTargets" }));
        continue;
      }
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(operation);
    }
    for (const [name, groupOperations] of groups) {
      // The event has already established its affected tokens. The group is
      // executed once so operations in the same activation stay ordered.
      const groupItem = { ...item, system: { ...item.system, manualResolutions: groupOperations } };
      results.push(await executeCommonAbilityGroup({ actor, item: groupItem, groupName: name, confirmOtherActors: false, context }));
    }
  }
  return results;
}

export async function reserveCommonAbilityTriggerEvent(actor, trigger, eventId) {
  return reserveTriggerEvent(actor, trigger, eventId);
}

export const CommonAbilityResolutionService = Object.freeze({
  getCommonAbilityResolutions,
  getCommonAbilityOperationDefinition,
  getCommonAbilityGroups,
  getCommonAbilityReductionDefinition,
  isCommonAbilityStructuredOperation,
  validateCommonAbilityFormula,
  resolveCommonAbilityTargets,
  executeCommonAbilityOperation,
  executeCommonAbilityGroup,
  executeCommonAbilityTrigger,
  reserveCommonAbilityTriggerEvent,
  resetCommonAbilityOperationUses,
  removeCommonAbilityReductionSources,
  getCommonAbilityOperationUseState,
  getCommonAbilityPassiveUnsupportedOperations,
  syncCommonAbilityPassiveEffects,
  syncCommonAbilityPassiveReductions
});
