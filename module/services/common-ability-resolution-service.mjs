import {
  COMMON_ABILITY_OPERATION_TYPES,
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
import { createSpellModifier, getActiveSpellModifiers, removeSpellModifiersBySourceItem } from "./spell-modifier-service.mjs";
import { executeTokenMovement } from "./weapon-pull-service.mjs";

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
const CONDITION_KEYS = new Set(CONDITION_DEFINITIONS.map(({ key }) => key));
const REDUCTION_CHARACTERISTICS = new Map(Object.entries(ARMOR_REDUCTION_RULES));
const REDUCTION_TARGETS = new Set(ARMOR_ELEMENTS.map(({ key }) => key));
const operationLocks = new Set();
const passiveReductionLocks = new Map();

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

export function getCommonAbilityResolutions(item) {
  return Array.isArray(item?.system?.manualResolutions) ? item.system.manualResolutions : [];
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

export function resolveCommonAbilityTargets(actor, operation) {
  const targetMode = TARGET_MODES.has(operation?.targetMode) ? operation.targetMode : "self";
  if (targetMode === "self") return { targets: [{ actor, token: null }], targetMode };
  const candidates = targetTokens().map((token) => ({ token, actor: tokenActor(token) })).filter(({ actor: targetActor }) => Boolean(targetActor));
  if (candidates.length !== 1) {
    return { targets: [], targetMode, reason: candidates.length ? "multiple" : "missing" };
  }
  return { targets: candidates, targetMode };
}

function actorCanBeUpdated(actor) {
  if (!actor) return false;
  if (globalThis.game?.user?.isGM || actor.isOwner === true) return true;
  return getActorUpdateAuthority(actor)?.id === globalThis.game?.user?.id;
}

async function confirmOtherActor(actor, targetActor, operation) {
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

async function executeDamage({ actor, item, operation, target }) {
  if (!validDamageOperation(operation)) {
    notify("InvalidDamage", { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation))) return { cancelled: true };
  const rolled = await rollConfiguredDamage([{ formula: text(operation.formula), nature: operation.nature, type: operation.damageType, source: "habilidade" }]);
  if (!rolled) return null;
  const resolved = resolveDamageReduction({ groups: rolled.groups, actor: target.actor });
  const combatant = collectionContents(globalThis.game?.combat?.combatants).find((entry) => entry.actor === target.actor || entry.actor?.id === target.actor?.id) ?? null;
  const application = await applyDamage({ actor: target.actor, combatant, token: target.token, sourceToken: actor?.token?.object ?? actor?.token ?? null, amount: resolved.totalFinalDamage, damageGroups: resolved.groups });
  await sendDamageToChat({ ...rolled, ...resolved }, { attackerName: actor?.name ?? "", defenderName: target.actor?.name ?? "", item, actor, damageApplication: application });
  return { operation, target: target.actor, rolled, resolved, application };
}

async function executeResource({ actor, item, operation, target }) {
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
  if (!(await confirmOtherActor(actor, target.actor, operation))) return { cancelled: true };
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
  const configuredDuration = Number(operation.durationTurns);
  const durationTurns = Number.isFinite(configuredDuration) ? configuredDuration : 0;
  if (!definition || !Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) return { valid: false, reason: "value" };
  if (definition.targetRequired && !REDUCTION_TARGETS.has(operation.reductionTarget)) return { valid: false, reason: "target" };
  if (!persistent && (!Number.isInteger(configuredDuration) || durationTurns <= 0)) return { valid: false, reason: "duration" };
  return { valid: true, definition, value, durationTurns, target: reductionTarget(operation) };
}

function currentTurnKeyForActor(actor) {
  const combat = globalThis.game?.combat;
  const combatant = collectionContents(combat?.combatants).find((entry) => entry.actor === actor || entry.actor?.id === actor?.id);
  if (!combat?.id || !combatant || !Number.isInteger(combat.round) || !Number.isInteger(combat.turn)) return null;
  return `${combat.id}:${combat.round}:${combat.turn}:${combatant.id}`;
}

function reductionDurationLabel(persistent, turns) {
  if (persistent) return localize("CMET.Ability.Resolutions.Persistent");
  return format("CMET.Ability.Resolutions.DurationSummary", { turns });
}

function reductionChatContent({ actor, item, operation, target, validation, persistent }) {
  const characteristic = validation.definition;
  const targetLabel = validation.target ? ` (${escape(localize(ARMOR_ELEMENTS.find(({ key }) => key === validation.target)?.label ?? validation.target))})` : "";
  return `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.ReductionTargetActor"))}:</strong> ${escape(target.actor?.name ?? "")}</p><p><strong>${escape(localize(characteristic.label))}${targetLabel}:</strong> ${escape(validation.value)}</p><p><strong>${escape(localize("CMET.Ability.Resolutions.Duration"))}:</strong> ${escape(reductionDurationLabel(persistent, validation.durationTurns))}</p></article>`;
}

async function createCommonAbilityReduction({ actor, item, operation, target, persistent = false }) {
  const validation = validReductionOperation(operation, { persistent });
  if (!validation.valid) {
    notify(`InvalidReduction${validation.reason[0].toUpperCase()}${validation.reason.slice(1)}`, { operation: operationLabel(operation) });
    return null;
  }
  if (!(await confirmOtherActor(actor, target.actor, operation))) return { cancelled: true };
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
      : { durationUnit: "turns", durationTurns: validation.durationTurns },
    turnKey: persistent ? null : currentTurnKeyForActor(target.actor)
  });
  if (!result?.modifier) {
    notify("ReductionFailed", { operation: operationLabel(operation) });
    return null;
  }
  if (!persistent) await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: reductionChatContent({ actor, item, operation, target, validation, persistent }) });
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

export async function syncCommonAbilityPassiveReductions({ actor, item, active = item?.system?.active === true } = {}) {
  if (!actor || !item || item?.system?.activationType !== "passiva") return { removed: [], applied: [] };
  return withPassiveReductionLock(actor, async () => {
    const operations = active
      ? getCommonAbilityResolutions(item).filter((entry) => entry.type === "damageReduction")
      : [];
    const configured = operations.map((operation) => ({
      operation,
      validation: validReductionOperation(operation, { persistent: true })
    }));
    for (const entry of configured.filter(({ validation }) => !validation.valid)) {
      notify(`InvalidReduction${entry.validation.reason[0].toUpperCase()}${entry.validation.reason.slice(1)}`, { operation: operationLabel(entry.operation) });
    }
    const valid = configured.filter(({ validation }) => validation.valid);
    const existing = getActiveSpellModifiers(actor).filter((modifier) => modifierBelongsToAbility(modifier, item));
    const matches = existing.length === valid.length && valid.every(({ operation, validation }) => (
      existing.some((modifier) => passiveReductionMatches(modifier, item, operation, validation))
    ));
    if (matches) return { removed: [], applied: [], unchanged: true };

    const removed = await removeCommonAbilityReductionSources(actor, item);
    const applied = [];
    for (const { operation } of valid) {
      const result = await createCommonAbilityReduction({ actor, item, operation, target: { actor, token: null }, persistent: true });
      if (result?.modifier) applied.push(result);
    }
    return { removed, applied };
  });
}

async function executeDamageReduction({ actor, item, operation, target }) {
  const persistent = item?.system?.activationType === "passiva";
  return createCommonAbilityReduction({ actor, item, operation, target, persistent });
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

async function executeCondition({ actor, item, operation, target }) {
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
  if (!(await confirmOtherActor(actor, target.actor, operation))) return { cancelled: true };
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

async function executeMovement({ actor, item, operation }) {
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
  if (!(await confirmOtherActor(actor, target, operation))) return { operation, target, cancelled: true };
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
  if (operation.movementDirection !== "manual" && !sourceToken) {
    notify("MovementMissingUserToken");
    return null;
  }
  if (operation.movementDirection !== "manual" && targetToken === sourceToken) {
    notify("MovementChooseDirection");
    return null;
  }
  let direction = operation.movementDirection === "manual"
    ? await chooseMovementDirection(operation)
    : movementDirectionFromTokens(sourceToken, targetToken, operation.movementDirection);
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
  const instructions = text(operation.description) || localize("CMET.Ability.Chat.NoAutomaticEffects");
  const content = `<article class="cmet-chat-card cmet-common-ability-card">${commonAbilityChatHeader(actor, item, operation)}<p><strong>${escape(localize("CMET.Ability.Resolutions.ManualInstructions"))}:</strong> ${escape(instructions)}</p></article>`;
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  return { operation, manual: true };
}

export async function executeCommonAbilityOperation({ actor, item, operation } = {}) {
  if (!actor || !item || !operation) return null;
  const operationKey = `${item.uuid ?? item.id}:${operation.id ?? operation.type}`;
  if (operationLocks.has(operationKey)) return { locked: true };
  operationLocks.add(operationKey);
  try {
    if (operation.type === "movement") return await executeMovement({ actor, item, operation });
    const targets = resolveCommonAbilityTargets(actor, operation);
    if (!targets.targets.length) {
      notify(targets.reason === "multiple" ? "MultipleTargets" : "MissingTarget");
      return null;
    }
    const target = targets.targets[0];
    if (operation.type === "effectRoll") return executeEffectRoll({ actor, item, operation });
    if (operation.type === "damage") return executeDamage({ actor, item, operation, target });
    if (operation.type === "resource") return executeResource({ actor, item, operation, target });
    if (operation.type === "damageReduction") return executeDamageReduction({ actor, item, operation, target });
    if (operation.type === "conditionAdd" || operation.type === "conditionRemove") return executeCondition({ actor, item, operation, target });
    return executeManual({ actor, item, operation });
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

export const CommonAbilityResolutionService = Object.freeze({
  getCommonAbilityResolutions,
  getCommonAbilityOperationDefinition,
  getCommonAbilityReductionDefinition,
  isCommonAbilityStructuredOperation,
  validateCommonAbilityFormula,
  resolveCommonAbilityTargets,
  executeCommonAbilityOperation,
  removeCommonAbilityReductionSources,
  syncCommonAbilityPassiveReductions
});
