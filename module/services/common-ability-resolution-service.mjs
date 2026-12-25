import {
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_TARGET_MODES
} from "../config/ability-config.mjs";
import { CONDITION_STAGES, CONDITION_DEFINITIONS, CONDITION_REGION_KEYS } from "../config/condition-config.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES } from "../config/weapon-config.mjs";
import { calculateCharacterDerivedData } from "./character-calculations.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { applyNamedCondition, clearNamedCondition, getConditionDefinition } from "./combat-condition-service.mjs";
import { applyDamage } from "./damage-application-service.mjs";
import { resolveDamageReduction } from "./damage-reduction-service.mjs";
import { rollConfiguredDamage, sendDamageToChat } from "./damage-roll-service.mjs";

const OPERATION_TYPES = new Map(COMMON_ABILITY_OPERATION_TYPES.map((entry) => [entry.key, entry]));
const RESOURCE_KEYS = new Set(COMMON_ABILITY_RESOURCE_KEYS.map(({ key }) => key));
const RESOURCE_DIRECTIONS = new Set(COMMON_ABILITY_RESOURCE_DIRECTIONS.map(({ key }) => key));
const TARGET_MODES = new Set(COMMON_ABILITY_TARGET_MODES.map(({ key }) => key));
const NATURES = new Set(DAMAGE_NATURES.map(({ key }) => key));
const DAMAGE_TYPE_KEYS = new Set(DAMAGE_TYPES.map(({ key }) => key));
const CONDITION_KEYS = new Set(CONDITION_DEFINITIONS.map(({ key }) => key));
const operationLocks = new Set();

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
  const confirm = globalThis.foundry?.applications?.api?.DialogV2?.confirm;
  if (typeof confirm !== "function") return false;
  return Boolean(await confirm({
    window: { title: localize("CMET.Ability.Resolutions.Confirm.Title") },
    content: `<p>${escape(format("CMET.Ability.Resolutions.Confirm.Message", { operation: operationLabel(operation), target: targetActor?.name ?? "" }))}</p>`,
    yes: localize("CMET.Ability.Resolutions.Confirm.Apply"),
    no: localize("CMET.Ability.Resolutions.Confirm.Cancel")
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
    const targets = resolveCommonAbilityTargets(actor, operation);
    if (!targets.targets.length) {
      notify(targets.reason === "multiple" ? "MultipleTargets" : "MissingTarget");
      return null;
    }
    const target = targets.targets[0];
    if (operation.type === "effectRoll") return executeEffectRoll({ actor, item, operation });
    if (operation.type === "damage") return executeDamage({ actor, item, operation, target });
    if (operation.type === "resource") return executeResource({ actor, item, operation, target });
    if (operation.type === "conditionAdd" || operation.type === "conditionRemove") return executeCondition({ actor, item, operation, target });
    return executeManual({ actor, item, operation });
  } catch (error) {
    notify("OperationFailed", { operation: operationLabel(operation) });
    return null;
  } finally {
    operationLocks.delete(operationKey);
  }
}

export const CommonAbilityResolutionService = Object.freeze({
  getCommonAbilityResolutions,
  getCommonAbilityOperationDefinition,
  isCommonAbilityStructuredOperation,
  validateCommonAbilityFormula,
  resolveCommonAbilityTargets,
  executeCommonAbilityOperation
});
