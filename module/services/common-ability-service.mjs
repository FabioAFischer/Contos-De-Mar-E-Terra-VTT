import { ABILITY_ACTIVATION_TYPES } from "../config/ability-config.mjs";
import { ITEM_TYPES } from "../config/constants.mjs";
import { resolveItemRollSkill, rollConfiguredItemSkill } from "./item-roll-service.mjs";
import { compareSkillRolls, findSkillDefinition, resolveActorSkillValue, rollAttributeTest } from "./skill-roll-service.mjs";
import { executeCommonAbilityGroup as runCommonAbilityGroup, executeCommonAbilityOperation, executeCommonAbilityTrigger, getCommonAbilityGroups, getCommonAbilityOperationDefinition, getCommonAbilityOperationUseState, getCommonAbilityPassiveUnsupportedOperations, getCommonAbilityResolutions, removeCommonAbilityReductionSources, reserveCommonAbilityTriggerEvent, resolveCommonAbilityTargets, syncCommonAbilityPassiveEffects, syncCommonAbilityPassiveReductions } from "./common-ability-resolution-service.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { expireTemporaryModifiersAtOwnerTurnStart } from "./spell-modifier-service.mjs";
import { CombatActionService } from "./combat-action-service.mjs";
import { getMissingCommonAbilityUpgradeChoices } from "./common-ability-upgrade-service.mjs";
import { registerAbilityTriggerContextHooks } from "./ability-trigger-context-service.mjs";

const ACTIVATION_TYPES = new Map(ABILITY_ACTIVATION_TYPES.map((entry) => [entry.key, entry]));
let commonAbilityHooksRegistered = false;
let commonAbilityTestSocketRegistered = false;
const pendingAbilityTestRequests = new Map();
const handledAbilityTestRequests = new Set();
const pendingReactionEventReservations = new Set();
const handledCommonAbilityDefenseEvents = new Set();
const pendingCommonAbilityDefenseEvents = new Set();

function localize(key) {
  return globalThis.game?.i18n?.localize?.(key) ?? key;
}

function escape(value) {
  return globalThis.foundry?.utils?.escapeHTML?.(String(value ?? "")) ?? String(value ?? "");
}

function format(key, data = {}) {
  return globalThis.game?.i18n?.format?.(key, data) ?? localize(key);
}

function text(value) {
  return String(value ?? "").trim();
}

export function getCommonAbilityActivationType(item) {
  const requested = item?.system?.activationType;
  return ACTIVATION_TYPES.has(requested) ? requested : "ativa";
}

export function getCommonAbilityActivationDefinition(item) {
  return ACTIVATION_TYPES.get(getCommonAbilityActivationType(item));
}

export function isCommonAbilityPassive(item) {
  return item?.type === ITEM_TYPES.HABILIDADE && getCommonAbilityActivationType(item) === "passiva";
}

export function isCommonAbilityTestConfigured(item) {
  return item?.type === ITEM_TYPES.HABILIDADE && (Array.isArray(item.system?.testSteps) && item.system.testSteps.length > 0
    || ![undefined, null, "", "manual"].includes(item.system?.testType));
}

function isReactionResolution(item, operation) {
  if (operation?.trigger === "reaction") return true;
  return getCommonAbilityActivationType(item) === "reativa"
    && (operation?.trigger ?? "activation") === "activation";
}

function reactionEventKey(item, eventId) {
  if (eventId === undefined || eventId === null || eventId === "") return null;
  return `${String(eventId)}::${item?.uuid ?? item?.id ?? "ability"}`;
}

function storedReactionEventKeys(actor) {
  const entries = actor?.getFlag?.(globalThis.game?.system?.id, "commonAbilityReactionEvents");
  return Array.isArray(entries) ? entries.map((entry) => typeof entry === "string" ? entry : entry?.key).filter(Boolean) : [];
}

export function getCommonAbilityReactionAvailability({ actor, item, eventId = null } = {}) {
  if (!actor || !item || item.type !== ITEM_TYPES.HABILIDADE) return { available: false, operations: [], reason: "invalid" };
  if (!canUseCommonAbility(item)) return { available: false, operations: [], reason: "permission" };
  if (isCommonAbilityPassive(item) && item.system?.active !== true) return { available: false, operations: [], reason: "inactive" };
  const configured = getCommonAbilityResolutions(item, { availableOnly: true }).filter((operation) => isReactionResolution(item, operation));
  const useStates = new Map(configured.map((operation) => [operation, getCommonAbilityOperationUseState({ actor, item, operation })]));
  const unavailableGroups = new Set(configured
    .filter((operation) => text(operation.executionGroup) && !useStates.get(operation)?.available)
    .map((operation) => text(operation.executionGroup)));
  const operations = configured.filter((operation) => useStates.get(operation)?.available
    && (!text(operation.executionGroup) || !unavailableGroups.has(text(operation.executionGroup))));
  const eventKey = reactionEventKey(item, eventId);
  const alreadyUsed = Boolean(eventKey && (storedReactionEventKeys(actor).includes(eventKey)
    || pendingReactionEventReservations.has(`${actor.uuid ?? actor.id}:${eventKey}`)));
  if (alreadyUsed) return { available: false, operations: [], configured, reason: "alreadyUsed" };
  const reactiveAbilityWithoutResolutions = getCommonAbilityActivationType(item) === "reativa"
    && configured.length === 0 && getCommonAbilityResolutions(item, { availableOnly: true }).length === 0;
  return {
    available: operations.length > 0 || reactiveAbilityWithoutResolutions,
    operations,
    configured,
    reason: operations.length || reactiveAbilityWithoutResolutions ? null : configured.length ? "uses" : "notReactive"
  };
}

async function reserveReactionEvent({ actor, item, eventId } = {}) {
  const eventKey = reactionEventKey(item, eventId);
  if (!eventKey) return true;
  const reservationKey = `${actor.uuid ?? actor.id}:${eventKey}`;
  if (pendingReactionEventReservations.has(reservationKey) || storedReactionEventKeys(actor).includes(eventKey)) return false;
  if (typeof actor?.setFlag !== "function") {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return false;
  }
  pendingReactionEventReservations.add(reservationKey);
  try {
    const current = actor.getFlag?.(globalThis.game?.system?.id, "commonAbilityReactionEvents");
    const entries = Array.isArray(current) ? current : [];
    if (entries.some((entry) => (typeof entry === "string" ? entry : entry?.key) === eventKey)) return false;
    await actor.setFlag(globalThis.game?.system?.id, "commonAbilityReactionEvents", [...entries, { key: eventKey, eventId: String(eventId), itemId: item.id ?? null }].slice(-100));
    return true;
  } catch {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return false;
  } finally {
    pendingReactionEventReservations.delete(reservationKey);
  }
}

export function canUseCommonAbility(item, user = globalThis.game?.user) {
  const actor = item?.parent;
  if (!actor || item.type !== ITEM_TYPES.HABILIDADE || !user) return false;
  if (user.isGM) return true;
  if (typeof actor.testUserPermission === "function") return actor.testUserPermission(user, "OWNER");
  return actor.isOwner === true && item.isOwner !== false;
}

export function getCommonAbilityRollContext(actor, item) {
  const activation = getCommonAbilityActivationDefinition(item);
  return {
    type: "ability",
    actorName: actor?.name ?? "",
    itemName: item?.name ?? "",
    activationType: getCommonAbilityActivationType(item),
    activationLabel: localize(activation.label),
    effect: text(item?.system?.effect)
  };
}

function abilityValue(item, field) {
  return text(item?.system?.[field]) || localize("CMET.Ability.Fields.None");
}

function manualResolutionContent(actor, item) {
  const activation = getCommonAbilityActivationDefinition(item);
  return `<article class="cmet-chat-card cmet-common-ability-card"><header><strong>${escape(actor.name)}</strong> — ${escape(item.name)}</header><p><strong>${escape(localize("CMET.Ability.Fields.ActivationType"))}:</strong> ${escape(localize(activation.label))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Requirements"))}:</strong> ${escape(abilityValue(item, "requirements"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Description"))}:</strong> ${escape(abilityValue(item, "description"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Effect"))}:</strong> ${escape(abilityValue(item, "effect"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Upgrade"))}:</strong> ${escape(abilityValue(item, "upgrade"))}</p><footer>${escape(localize("CMET.Ability.Chat.ManualResolution"))}<br>${escape(localize("CMET.Ability.Chat.NoAutomaticEffects"))}</footer></article>`;
}

export async function publishCommonAbilityResolution({ actor, item } = {}) {
  if (!actor || !item) return null;
  return ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: manualResolutionContent(actor, item)
  });
}

export async function toggleCommonAbility({ item, active } = {}) {
  if (!isCommonAbilityPassive(item)) return false;
  if (!canUseCommonAbility(item)) {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return false;
  }
  const previous = item.system.active === true;
  const next = Boolean(active);
  try {
    await item.update({ "system.active": next });
    await syncCommonAbilityPassiveEffects({ actor: item.parent, item, active: next });
    return next;
  } catch (error) {
    await item.update({ "system.active": previous });
    try { await syncCommonAbilityPassiveEffects({ actor: item.parent, item, active: previous }); } catch {}
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Resolutions.Notifications.UpdateFailed"));
    return previous;
  }
}

export function registerCommonAbilityHooks() {
  if (commonAbilityHooksRegistered || !globalThis.Hooks) return;
  commonAbilityHooksRegistered = true;
  registerAbilityTriggerContextHooks();
  registerCommonAbilityTestSocket();
  Hooks.on("deleteItem", async (item) => {
    if (item?.type !== ITEM_TYPES.HABILIDADE || !item.parent) return;
    try { await removeCommonAbilityReductionSources(item.parent, item); } catch (error) { console.warn("CMET | Não foi possível remover reduções da habilidade excluída.", error); }
  });
  Hooks.on("updateItem", async (item, changes = {}) => {
    if (item?.type !== ITEM_TYPES.HABILIDADE) return;
    const activationChanged = updateTouchesPath(changes, "system.activationType");
    const resolutionsChanged = updateTouchesPath(changes, "system.manualResolutions");
    const activeChanged = updateTouchesPath(changes, "system.active");
    if (!activationChanged && !resolutionsChanged && !activeChanged) return;
    try {
      await syncCommonAbilityPassiveEffects({ actor: item.parent, item, active: item.system?.active === true });
    } catch (error) { console.warn("CMET | Não foi possível sincronizar os efeitos da habilidade passiva.", error); }
  });
  Hooks.on("cmetAbilityTriggerContext", handleCommonAbilityTriggerContext);
}

export async function handleCommonAbilityTriggerContext(event) {
  if (!event?.dispatchable || !event.trigger) return [];
  if (event.source === "cmetCombatDefenseResolved") return handleCommonAbilityDefenseEvent(event.rawEvent);
  const actor = event.actor;
  if (!actor || getActorUpdateAuthority(actor)?.id !== game.user?.id) return [];
  if (!await reserveCommonAbilityTriggerEvent(actor, event.trigger, event.eventId)) return [];
  if (event.trigger === "turnStart") await expireTemporaryModifiersAtOwnerTurnStart(actor, event.eventId);
  const context = {
    ...event,
    eventId: event.eventId,
    targetTokens: event.targetTokens,
    effectiveHitTargets: event.trigger === "attackHit" ? event.targetTokens : undefined,
    combatant: event.source === "combatTurnChange" ? event.combat?.combatants?.get?.(event.result?.combatantId) ?? null : null
  };
  const blockedTestItems = new Set();
  for (const item of documentItems(actor).filter((entry) => entry.type === ITEM_TYPES.HABILIDADE
    && entry.system?.testSteps?.some((step) => (step.trigger ?? "activation") === event.trigger))) {
    if (item.system?.activationType === "passiva" && item.system?.active !== true) continue;
    const testResult = await executeConfiguredAbilitySequence({ actor, item, eventContext: context });
    if (!testResult) {
      blockedTestItems.add(item.uuid ?? item.id);
      continue;
    }
    // The sequence itself applies only its configured result groups. Any
    // additional trigger resolutions need an explicit group/test link.
    blockedTestItems.add(item.uuid ?? item.id);
  }
  context.blockedTestItems = [...blockedTestItems];
  return executeCommonAbilityTrigger({ actor, trigger: event.trigger, eventId: event.eventId, context, reserved: true });
}

function defenseWinTrigger(event) {
  if (event?.eventType !== "attackDefenseResolved" || event.phase !== "afterDamage"
    || !["attack", "defense"].includes(event.comparisonResult?.winner)
    || event.attackRoll?.success !== true || event.defenseRoll?.success !== true) return null;
  if (event.defenseType === "block") return event.comparisonResult.winner === "defense" ? "defenseBlockWon" : "defenseBlockLost";
  if (event.defenseType === "dodge") return event.comparisonResult.winner === "defense" ? "defenseDodgeWon" : "defenseDodgeLost";
  return null;
}

function findUser(id) {
  const users = globalThis.game?.users;
  if (typeof users?.get === "function") return users.get(id) ?? null;
  const entries = Array.isArray(users?.contents) ? users.contents : Array.isArray(users) ? users : [];
  return entries.find((user) => user.id === id) ?? null;
}

function canReportAttackResult(actor, user) {
  if (!actor || !user?.active) return false;
  if (user.isGM) return true;
  if (typeof actor.testUserPermission === "function") return actor.testUserPermission(user, "OWNER");
  return user.id === globalThis.game?.user?.id && actor.isOwner === true;
}

function defenseEventWireData(event) {
  return {
    eventType: event.eventType,
    eventId: event.eventId,
    attackId: event.attackId,
    phase: event.phase,
    attackerActorUuid: event.attackerActorUuid ?? event.attackerActor?.uuid ?? null,
    attackerTokenUuid: event.attackerTokenUuid ?? event.attackerToken?.document?.uuid ?? event.attackerToken?.uuid ?? null,
    defenderActorUuid: event.defenderActorUuid ?? event.defenderActor?.uuid ?? null,
    defenderTokenUuid: event.defenderTokenUuid ?? event.defenderToken?.document?.uuid ?? event.defenderToken?.uuid ?? null,
    attackItemUuid: event.attackItemUuid ?? event.attackItem?.uuid ?? null,
    attackItemName: event.attackItemName ?? event.attackItem?.name ?? "",
    attackItemType: event.attackItemType ?? event.attackItem?.type ?? "",
    actionType: event.actionType ?? "",
    attackMode: event.attackMode ?? "normal",
    thrownAttack: event.thrownAttack === true,
    reaction: event.reaction === true,
    combinedAttack: event.combinedAttack === true,
    physicalProjectile: event.physicalProjectile === true,
    defenseType: event.defenseType,
    attackRoll: event.attackRoll ?? null,
    defenseRoll: event.defenseRoll ?? null,
    comparisonResult: event.comparisonResult ?? null,
    attackDegree: event.attackDegree ?? null,
    defenseDegree: event.defenseDegree ?? null,
    attackerAuthorityId: event.attackerAuthorityId ?? null,
    defenderAuthorityId: event.defenderAuthorityId ?? null,
    damageApplied: event.damageApplied === true
  };
}

async function hydrateDefenseEvent(event) {
  const resolve = (document, uuid) => document ?? (uuid && typeof globalThis.fromUuid === "function" ? globalThis.fromUuid(uuid) : null);
  const [attackerActor, defenderActor, attackerToken, defenderToken, attackItem] = await Promise.all([
    resolve(event.attackerActor, event.attackerActorUuid),
    resolve(event.defenderActor, event.defenderActorUuid),
    resolve(event.attackerToken, event.attackerTokenUuid),
    resolve(event.defenderToken, event.defenderTokenUuid),
    resolve(event.attackItem, event.attackItemUuid)
  ]);
  return { attackerActor, defenderActor, attackerToken, defenderToken, attackItem };
}

/** Routes a final, post-damage attack-defense result to the defender's Actor authority. */
export async function handleCommonAbilityDefenseEvent(event, { requesterId = globalThis.game?.user?.id, receivedFromSocket = false } = {}) {
  const trigger = defenseWinTrigger(event);
  const localEventKey = `${globalThis.game?.user?.id ?? "user"}:${event?.eventId ?? ""}`;
  if (!trigger || !event.eventId || pendingCommonAbilityDefenseEvents.has(localEventKey) || handledCommonAbilityDefenseEvents.has(localEventKey)) return [];
  pendingCommonAbilityDefenseEvents.add(localEventKey);
  try {
    const { attackerActor, defenderActor, attackerToken, defenderToken, attackItem } = await hydrateDefenseEvent(event);
    const requester = findUser(requesterId);
    if (!attackerActor || !defenderActor || !canReportAttackResult(attackerActor, requester)) return [];
    if (event.attackItemUuid && (!attackItem || attackItem.parent !== attackerActor)) return [];
    if (attackerToken?.actor && attackerToken.actor !== attackerActor) return [];
    if (defenderToken?.actor && defenderToken.actor !== defenderActor) return [];

    const authority = getActorUpdateAuthority(defenderActor);
    if (!authority) return [];
    const wireEvent = defenseEventWireData({ ...event, attackerActor, defenderActor, attackerToken, defenderToken, attackItem });
    if (authority.id !== globalThis.game?.user?.id) {
      if (receivedFromSocket) return [];
      globalThis.game?.socket?.emit?.(`system.${globalThis.game.system.id}`, {
        type: "common-ability-defense-event",
        targetUserId: authority.id,
        requesterId,
        event: wireEvent
      });
      handledCommonAbilityDefenseEvents.add(localEventKey);
      while (handledCommonAbilityDefenseEvents.size > 200) handledCommonAbilityDefenseEvents.delete(handledCommonAbilityDefenseEvents.values().next().value);
      return [];
    }

    if (receivedFromSocket && event.defenderAuthorityId && event.defenderAuthorityId !== authority.id) return [];
    const results = await executeCommonAbilityTrigger({
      actor: defenderActor,
      trigger,
      eventId: event.eventId,
      context: {
        eventId: event.eventId,
        attackId: event.attackId,
        phase: event.phase,
        attacker: attackerActor,
        defender: defenderActor,
        attackerToken,
        defenderToken,
        targetActor: attackerActor,
        targetTokens: [attackerToken].filter(Boolean),
        attackItem,
        actionType: event.actionType,
        attackMode: event.attackMode,
        thrownAttack: event.thrownAttack === true,
        reaction: event.reaction === true,
        combinedAttack: event.combinedAttack === true,
        physicalProjectile: event.physicalProjectile === true,
        attackRoll: event.attackRoll,
        defenseRoll: event.defenseRoll,
        defenseType: event.defenseType,
        comparisonResult: event.comparisonResult,
        attackDegree: event.attackDegree,
        defenseDegree: event.defenseDegree,
        damageApplied: event.damageApplied === true
      }
    });
    handledCommonAbilityDefenseEvents.add(localEventKey);
    while (handledCommonAbilityDefenseEvents.size > 200) handledCommonAbilityDefenseEvents.delete(handledCommonAbilityDefenseEvents.values().next().value);
    return results;
  } finally {
    pendingCommonAbilityDefenseEvents.delete(localEventKey);
  }
}

function updateTouchesPath(changes, path) {
  if (!changes || typeof changes !== "object") return false;
  if (Object.hasOwn(changes, path) || Object.keys(changes).some((key) => key.startsWith(`${path}.`))) return true;
  const nested = path.split(".").reduce((value, part) => value?.[part], changes);
  if (nested !== undefined) return true;
  const parts = path.split(".");
  let value = changes;
  for (const part of parts) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return false;
    value = value[part];
  }
  return true;
}

function documentItems(actor) {
  const items = actor?.items;
  if (Array.isArray(items?.contents)) return items.contents;
  if (Array.isArray(items)) return items;
  if (typeof items?.values === "function") return [...items.values()];
  return [];
}

export async function reconcileCommonAbilityPassiveEffects(actors = null) {
  const candidates = actors ?? [
    ...(globalThis.game?.actors?.contents ?? []),
    ...(globalThis.canvas?.tokens?.placeables ?? []).map((token) => token.actor).filter(Boolean)
  ];
  const uniqueActors = [...new Map(candidates.filter(Boolean).map((actor) => [actor.uuid ?? actor.id, actor])).values()];
  const results = [];
  for (const actor of uniqueActors) {
    const authority = getActorUpdateAuthority(actor);
    if (!authority || authority.id !== globalThis.game?.user?.id) continue;
    for (const item of documentItems(actor).filter((entry) => entry.type === ITEM_TYPES.HABILIDADE && entry.system?.activationType === "passiva")) {
      try {
        results.push({ item, result: await syncCommonAbilityPassiveEffects({ actor, item, active: item.system?.active === true }) });
      } catch (error) {
        console.warn("CMET | Não foi possível reconciliar uma habilidade passiva após carregar o mundo.", error);
      }
    }
  }
  return results;
}

function serializableSkillResult(result) {
  if (!result?.result) return null;
  const { roll, ...serializable } = result.result;
  return { result: serializable };
}

function commonAbilityCombatant(actor) {
  const combatants = globalThis.game?.combat?.combatants;
  const entries = Array.isArray(combatants?.contents) ? combatants.contents : typeof combatants?.values === "function" ? [...combatants.values()] : [];
  return entries.find((entry) => entry.actor === actor || entry.actor?.id === actor?.id) ?? null;
}

async function configureMissingUpgradeChoices({ actor, item, resolutions } = {}) {
  const sourceItem = item?._sourceAbilityItem ?? item;
  const missing = getMissingCommonAbilityUpgradeChoices(sourceItem, resolutions);
  if (!missing.length) return true;
  if (!canUseCommonAbility(sourceItem)) return false;
  const fields = missing.map((entry, index) => `<label>${escape(entry.upgradeName)} — ${escape(entry.label)}<input name="upgradeChoice${index}" type="text" value="" autocomplete="off"></label>`).join("");
  const { DialogV2 } = foundry.applications.api;
  const values = await DialogV2.wait({
    window: { title: localize("CMET.Ability.Upgrades.ChooseTitle") },
    content: `<div class="cmet-skill-roll-dialog"><p>${escape(localize("CMET.Ability.Upgrades.ChoosePrompt"))}</p>${fields}</div>`,
    buttons: [
      { action: "cancel", label: localize("CMET.Ability.Actions.Cancel"), type: "button", callback: () => null },
      { action: "confirm", label: localize("CMET.Ability.Actions.Confirm"), type: "button", default: true, callback: (_event, button) => missing.map((_entry, index) => String(button.form.elements[`upgradeChoice${index}`]?.value ?? "").trim()) }
    ]
  });
  if (!values || values.some((value) => !value)) return false;
  const choices = foundry.utils.deepClone(sourceItem.system.upgradeChoices ?? []);
  for (let index = 0; index < missing.length; index += 1) {
    const entry = missing[index];
    const existing = choices.find((choice) => choice.upgradeId === entry.upgradeId && choice.key === entry.key);
    if (existing) existing.value = values[index];
    else choices.push({ id: foundry.utils.randomID(), upgradeId: entry.upgradeId, key: entry.key, label: entry.label, value: values[index] });
  }
  await sourceItem.update({ "system.upgradeChoices": choices }, { render: false });
  if (item !== sourceItem) item.system = { ...item.system, upgradeChoices: choices.map((choice) => ({ ...choice })) };
  return true;
}

function requestAuthoritySkillRoll({ actor, item, skillKey, modifier, role = "tester", context, testStepId = "" } = {}) {
  if (actor?.isOwner === true || game.user?.isGM) return rollConfiguredItemSkill({ actor, item, skillKey, modifier, context });
  const authority = getActorUpdateAuthority(actor);
  if (!authority || !actor?.uuid || !item?.uuid || !globalThis.game?.socket) return Promise.resolve(null);
  if (authority.id === game.user?.id) return rollConfiguredItemSkill({ actor, item, skillKey, modifier, context });
  const requestId = foundry.utils.randomID();
  return new Promise((resolve) => {
    let timer;
    const finish = (result) => {
      clearTimeout(timer);
      pendingAbilityTestRequests.delete(requestId);
      resolve(result ?? null);
    };
    pendingAbilityTestRequests.set(requestId, finish);
    timer = setTimeout(() => finish(null), 30000);
    game.socket.emit(`system.${game.system.id}`, {
      type: "common-ability-test-request",
      requestId,
      requesterId: game.user.id,
      targetUserId: authority.id,
      actorUuid: actor.uuid,
      itemUuid: item.uuid,
      skillKey,
      modifier,
      role,
      testStepId,
      context: { ...context, targetActorName: context?.targetActor?.name, targetActor: undefined }
    });
  });
}

function registerCommonAbilityTestSocket() {
  if (commonAbilityTestSocketRegistered || !globalThis.game?.socket) return;
  commonAbilityTestSocketRegistered = true;
  game.socket.on(`system.${game.system.id}`, async (message) => {
    if (message?.type === "common-ability-test-response") {
      if (message.requesterId !== game.user?.id) return;
      pendingAbilityTestRequests.get(message.requestId)?.(message.result);
      return;
    }
    if (message?.type === "common-ability-defense-event") {
      if (message.targetUserId !== game.user?.id || !message.requesterId || !message.event?.eventId) return;
      await handleCommonAbilityDefenseEvent(message.event, { requesterId: message.requesterId, receivedFromSocket: true });
      return;
    }
    if (message?.type !== "common-ability-test-request" || message.targetUserId !== game.user?.id || !message.requestId || handledAbilityTestRequests.has(message.requestId)) return;
    handledAbilityTestRequests.add(message.requestId);
    try {
      const [actor, item] = await Promise.all([fromUuid(message.actorUuid), fromUuid(message.itemUuid)]);
      const requester = game.users?.get?.(message.requesterId);
      const authority = getActorUpdateAuthority(actor);
      const validation = configuredTestValidation(item);
      const step = message.testStepId ? validation.sequence?.find((entry) => entry.id === message.testStepId) : null;
      const expectedSkill = step
        ? (message.role === "opponent" ? step.opposedSkill : step.skillKey)
        : message.role === "opponent" ? item?.system?.testOpposedSkill : item?.system?.rollSkill;
      const expectedModifier = step ? Number(step.modifier ?? 0) : message.role === "opponent" ? 0 : Number(item?.system?.testModifier ?? 0);
      const expectedSourceActor = step
        ? (step.actorMode === "user" ? item.parent : null)
        : message.role === "opponent"
        ? (item?.system?.testActorMode === "target" ? item.parent : null)
        : (item?.system?.testActorMode === "target" ? null : item?.parent);
      const isExpectedActor = step
        ? (message.role === "opponent"
          ? (step.actorMode === "target" ? actor === item.parent : actor !== item.parent)
          : (step.actorMode === "user" ? actor === item.parent : actor !== item.parent))
        : message.role === "opponent"
        ? (expectedSourceActor ? actor === expectedSourceActor : actor !== item?.parent)
        : (expectedSourceActor ? actor === expectedSourceActor : true);
      const validRole = ["tester", "opponent"].includes(message.role)
        && (!message.testStepId || Boolean(step) && step.type !== "attribute" && (message.role !== "opponent" || step.type === "opposed"))
        && (message.role !== "opponent" || validation.resolutionMode === "opposed")
        && message.skillKey === expectedSkill
        && Number(message.modifier) === expectedModifier
        && isExpectedActor;
      if (!actor || !item || item.type !== ITEM_TYPES.HABILIDADE || !validation.valid || !validation.automatic || !validRole || !requester?.active || !canUseCommonAbility(item, requester) || authority?.id !== game.user.id) {
        game.socket.emit(`system.${game.system.id}`, {
          type: "common-ability-test-response", requestId: message.requestId,
          requesterId: message.requesterId, result: null
        });
        return;
      }
      const result = await rollConfiguredItemSkill({
        actor, item, skillKey: message.skillKey, modifier: Number(message.modifier) || 0,
        context: { ...(message.context ?? {}), actorName: actor.name }
      });
      game.socket.emit(`system.${game.system.id}`, {
        type: "common-ability-test-response", requestId: message.requestId,
        requesterId: message.requesterId, result: serializableSkillResult(result)
      });
    } catch (error) {
      console.error("CMET | Falha ao rolar teste de habilidade pela autoridade do alvo.", error);
      game.socket.emit(`system.${game.system.id}`, {
        type: "common-ability-test-response", requestId: message.requestId,
        requesterId: message.requesterId, result: null
      });
    } finally {
      handledAbilityTestRequests.delete(message.requestId);
    }
  });
}

function configuredTestValidation(item, { trigger = null } = {}) {
  const system = item?.system ?? {};
  if (Array.isArray(system.testSteps) && system.testSteps.length) {
    const steps = [...system.testSteps]
      .filter((step) => !trigger || (step.trigger ?? "activation") === trigger)
      .sort((a, b) => Number(a.sequence) - Number(b.sequence));
    if (!steps.length) return { valid: false, field: "testSteps", sequence: [] };
    const ids = new Set();
    for (const step of steps) {
      if (!step?.id || ids.has(step.id)) return { valid: false, field: "testSteps" };
      ids.add(step.id);
      if (!["skill", "resistance", "opposed", "attribute"].includes(step.type)
        || !["user", "target", "eachTarget"].includes(step.actorMode)) return { valid: false, field: "testSteps" };
      if (step.type === "attribute" ? !["fisico", "combate", "magia", "mental", "social"].includes(step.attributeKey) : !findSkillDefinition(step.skillKey)) return { valid: false, field: "testSteps" };
      if (step.type === "opposed" && !findSkillDefinition(step.opposedSkill)) return { valid: false, field: "testSteps" };
      if (step.conditionStepId && !steps.slice(0, steps.indexOf(step)).some((entry) => entry.id === step.conditionStepId)) return { valid: false, field: "testSteps" };
    }
    if (!Number.isInteger(Number(system.testActionCost ?? 0)) || Number(system.testActionCost ?? 0) < 0) return { valid: false, field: "testActionCost" };
    return { valid: true, automatic: true, sequence: steps };
  }
  const testType = system.testType ?? "manual";
  if (testType === "manual") return { valid: true, automatic: false };
  if (!findSkillDefinition(system.rollSkill)) return { valid: false, field: "rollSkill" };
  if (!Number.isInteger(Number(system.testModifier ?? 0))) return { valid: false, field: "testModifier" };
  if (!Number.isInteger(Number(system.testActionCost ?? 0)) || Number(system.testActionCost ?? 0) < 0) return { valid: false, field: "testActionCost" };
  if (!["current", "reserved"].includes(system.testActionCostMode ?? "current")) return { valid: false, field: "testActionCostMode" };
  if (!["user", "target"].includes(system.testActorMode ?? "user")) return { valid: false, field: "testActorMode" };
  const groups = new Set(getCommonAbilityGroups(item, { availableOnly: true }).map(({ name }) => name));
  if (text(system.testSuccessGroup) && !groups.has(text(system.testSuccessGroup))) return { valid: false, field: "testSuccessGroup" };
  if (text(system.testFailureGroup) && !groups.has(text(system.testFailureGroup))) return { valid: false, field: "testFailureGroup" };
  if (!["skill", "resistance", "opposed"].includes(testType)) return { valid: false, field: "testType" };
  const resolutionMode = testType === "opposed" ? "opposed" : testType === "resistance" ? (system.testResolutionMode ?? "fixed") : "fixed";
  if (!["fixed", "opposed"].includes(resolutionMode)) return { valid: false, field: "testResolutionMode" };
  if (resolutionMode === "opposed" && !findSkillDefinition(system.testOpposedSkill)) return { valid: false, field: "testOpposedSkill" };
  return { valid: true, automatic: true, testType, resolutionMode };
}

async function executeConfiguredAbilitySequence({ actor, item, beforeExecute = null, eventContext = null } = {}) {
  const sequenceTrigger = eventContext?.trigger ?? "activation";
  const validation = configuredTestValidation(item, { trigger: sequenceTrigger });
  if (!validation.valid || !validation.sequence?.length) return null;
  const needsTarget = validation.sequence.some((step) => ["target", "eachTarget"].includes(step.actorMode));
  const needsSingleTarget = validation.sequence.some((step) => step.actorMode === "target");
  let selectedTargets = eventContext
    ? [...(eventContext.targetTokens ?? [])].map((token) => ({ actor: token.actor ?? token.document?.actor, token })).filter(({ actor: targetActor }) => targetActor)
    : [...(game.user?.targets ?? [])].filter((token) => token.actor).map((token) => ({ actor: token.actor, token }));
  let selectedTarget = selectedTargets[0] ?? null;
  if (needsTarget && (!selectedTargets.length || needsSingleTarget && selectedTargets.length > 1)) {
    if (eventContext) return null;
    const candidates = selectedTargets.length
      ? selectedTargets.map(({ token }) => token)
      : [...(globalThis.canvas?.tokens?.placeables ?? [])].filter((token) => token.actor);
    if (!candidates.length) {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.TargetRequired"));
      return null;
    }
    const { DialogV2 } = foundry.applications.api;
    const choices = candidates.map((token) => `<option value="${escape(token.document?.id ?? token.id)}">${escape(token.name ?? token.actor.name)}</option>`).join("");
    const targetId = await DialogV2.wait({
      window: { title: `${item.name} — ${localize("CMET.Ability.Tests.Target")}` },
      content: `<label>${escape(localize("CMET.Ability.Tests.Target"))}<select name="targetId">${choices}</select></label>`,
      buttons: [
        { action: "cancel", label: localize("CMET.Ability.Actions.Cancel"), type: "button", callback: () => "" },
        { action: "confirm", label: localize("CMET.Ability.Actions.Confirm"), type: "button", default: true, callback: (_event, button) => button.form.elements.targetId?.value ?? "" }
      ]
    });
    if (!targetId) return null;
    const selected = candidates.find((token) => (token.document?.id ?? token.id) === targetId);
    if (!selected) return null;
    selectedTarget = { actor: selected.actor, token: selected };
    if (!selectedTargets.length) selectedTargets = [selectedTarget];
  }
  if (beforeExecute && !(await beforeExecute())) return null;
  const actionCost = Number(item.system.testActionCost ?? 0);
  const costMode = item.system.testActionCostMode ?? "current";
  if (eventContext && actionCost > 0) return null;
  const combatant = actionCost > 0 ? commonAbilityCombatant(actor) : null;
  if (actionCost > 0) {
    if (!combatant) {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.ActionCostRequiresCombat"));
      return null;
    }
    const state = CombatActionService.getState(combatant);
    if ((costMode === "reserved" ? state.reserved : state.current) < actionCost) {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.ActionCostUnavailable"));
      return null;
    }
    if (costMode === "reserved") await CombatActionService.spendReservedAction(combatant, actionCost);
    else await CombatActionService.spendAction(combatant, actionCost);
  }
  const outcomes = new Map();
  const results = [];
  const targetsForStep = (step) => step.actorMode === "user" ? [{ actor, token: null }] : step.actorMode === "target" ? [selectedTarget] : selectedTargets;
  for (const step of validation.sequence) {
    const targetResults = [];
    for (const targetEntry of targetsForStep(step)) {
      if (step.conditionStepId) {
        const prior = outcomes.get(`${step.conditionStepId}:${step.actorMode === "eachTarget" ? targetEntry.actor.id : "global"}`)
          ?? outcomes.get(`${step.conditionStepId}:global`);
        if (prior !== step.conditionResult) continue;
      }
      const tester = step.actorMode === "user" ? actor : targetEntry.actor;
      let roll;
      if (step.type === "attribute") {
        const result = await rollAttributeTest({ actor: tester, attributeKey: step.attributeKey, modifier: Number(step.modifier ?? 0), context: { ...getCommonAbilityRollContext(actor, item), actorName: tester.name, testType: "attribute" } });
        const message = await result.roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: tester }), content: `<p>${escape(item.name)} — ${escape(result.skillLabel)}: ${escape(localize(result.success ? "CMET.Ability.Tests.Success" : "CMET.Ability.Tests.Failure"))}</p>` }, { create: false });
        await ChatMessage.create(message);
        roll = { result };
      } else {
        roll = await requestAuthoritySkillRoll({ actor: tester, item, skillKey: step.skillKey, modifier: Number(step.modifier ?? 0), testStepId: step.id, context: { ...getCommonAbilityRollContext(actor, item), actorName: tester.name, targetActor: actor === tester ? targetEntry.actor : actor, testType: step.type } });
      }
      if (!roll?.result) return null;
      let passed = roll.result.success;
      if (step.type === "opposed") {
        const opponent = step.actorMode === "user" ? targetEntry.actor : actor;
        const opposingRoll = await requestAuthoritySkillRoll({ actor: opponent, item, skillKey: step.opposedSkill, modifier: 0, role: "opponent", testStepId: step.id, context: { ...getCommonAbilityRollContext(actor, item), actorName: opponent.name, targetActor: tester } });
        if (!opposingRoll?.result) return null;
        passed = compareSkillRolls(roll.result, opposingRoll.result).winner === "attack";
        targetResults.push({ stepId: step.id, actor: tester, roll, opposingRoll, passed });
      } else targetResults.push({ stepId: step.id, actor: tester, roll, passed });
    }
    const normalized = step.resultMode === "failure" ? "failure" : "success";
    if (step.actorMode === "eachTarget") {
      for (const entry of targetResults) outcomes.set(`${step.id}:${entry.actor.id}`, entry.passed === (normalized === "success") ? "success" : "failure");
    } else if (targetResults.length) outcomes.set(`${step.id}:global`, targetResults[0].passed === (normalized === "success") ? "success" : "failure");
    results.push(...targetResults);
  }
  const finalStep = validation.sequence.at(-1);
  if (eventContext) {
    const perTarget = finalStep.actorMode === "eachTarget";
    const targetEntries = perTarget ? selectedTargets : [selectedTarget ?? { actor, token: null }];
    const groupResults = [];
    for (const targetEntry of targetEntries) {
      const outcomeKey = outcomes.get(`${finalStep.id}:${finalStep.actorMode === "eachTarget" ? targetEntry.actor.id : "global"}`)
        ?? outcomes.get(`${finalStep.id}:global`)
        ?? "failure";
      const groupName = text(outcomeKey === "success" ? finalStep.successGroup : finalStep.failureGroup);
      if (!groupName) continue;
      const scopedTokens = perTarget ? [targetEntry.token] : finalStep.actorMode === "target" ? [targetEntry.token] : selectedTargets.map(({ token }) => token);
      const scopedContext = {
        ...eventContext,
        targetTokens: scopedTokens.filter(Boolean),
        effectiveHitTargets: scopedTokens.filter(Boolean)
      };
      const groupResult = await executeCommonAbilityGroup({ actor, item, groupName, confirmOtherActors: false, context: scopedContext });
      groupResults.push({ target: targetEntry.actor, outcome: outcomeKey, groupName, groupResult });
    }
    return { configured: true, eventTriggered: true, sequence: results, groupResults, targetOutcomes: [...outcomes.entries()] };
  }
  const globalOutcome = outcomes.get(`${finalStep.id}:global`);
  const perTargetOutcomes = [...outcomes.entries()].filter(([key]) => key.startsWith(`${finalStep.id}:`)).map(([, value]) => value);
  const finalOutcome = globalOutcome ?? (perTargetOutcomes.length && perTargetOutcomes.every((value) => value === "success") ? "success" : "failure");
  const groupName = text(finalOutcome === "success" ? finalStep.successGroup : finalStep.failureGroup);
  const groupResult = groupName ? await executeCommonAbilityGroup({ actor, item, groupName, confirmOtherActors: false }) : null;
  return { configured: true, sequence: results, outcome: finalOutcome, outcomeGroup: groupName, groupResult };
}

async function executeConfiguredAbilityTest({ actor, item, selectedTarget = null } = {}) {
  const validation = configuredTestValidation(item);
  if (!validation.valid) {
    globalThis.ui?.notifications?.warn?.(format("CMET.Ability.Tests.Notifications.MissingConfiguration", { field: localize(`CMET.Ability.Tests.Fields.${validation.field}`) }));
    return null;
  }
  if (!validation.automatic) return { configured: false };
  const system = item.system;
  let target = null;
  if (system.testActorMode === "target" || validation.resolutionMode === "opposed") {
    const resolved = selectedTarget ? { targets: [{ actor: selectedTarget }] } : resolveCommonAbilityTargets(actor, { targetMode: "selected" });
    if (resolved.targets.length !== 1) {
      globalThis.ui?.notifications?.warn?.(localize(resolved.reason === "multiple" ? "CMET.Ability.Tests.Notifications.MultipleTargets" : "CMET.Ability.Tests.Notifications.TargetRequired"));
      return null;
    }
    target = resolved.targets[0].actor;
  }
  const actionCost = Number(system.testActionCost ?? 0);
  const actionCostMode = system.testActionCostMode ?? "current";
  const actionCostCombatant = actionCost > 0 ? commonAbilityCombatant(actor) : null;
  if (actionCost > 0) {
    if (!actionCostCombatant) {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.ActionCostRequiresCombat"));
      return null;
    }
    try {
      const state = CombatActionService.getState(actionCostCombatant);
      const available = actionCostMode === "reserved" ? state.reserved : state.current;
      if (available < actionCost) throw new Error("insufficientActions");
    } catch {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.ActionCostUnavailable"));
      return null;
    }
  }
  const tester = system.testActorMode === "target" ? target : actor;
  const opponent = validation.resolutionMode === "opposed" ? (system.testActorMode === "target" ? actor : target) : null;
  const context = {
    ...getCommonAbilityRollContext(actor, item),
    actorName: tester?.name ?? actor?.name ?? "",
    testType: system.testType,
    targetActor: opponent
  };
  const testerRoll = await requestAuthoritySkillRoll({ actor: tester, item, skillKey: system.rollSkill, modifier: Number(system.testModifier ?? 0), role: "tester", context });
  if (!testerRoll?.result) {
    globalThis.ui?.notifications?.warn?.(localize(system.testActorMode === "target" ? "CMET.Ability.Tests.Notifications.TargetRollUnavailable" : "CMET.Ability.Tests.Notifications.RollUnavailable"));
    return null;
  }
  let success = testerRoll.result.success;
  let opponentRoll = null;
  if (validation.resolutionMode === "opposed") {
    opponentRoll = await requestAuthoritySkillRoll({ actor: opponent, item, skillKey: system.testOpposedSkill, modifier: 0, role: "opponent", context: { ...context, actorName: opponent?.name ?? "", targetActor: tester } });
    if (!opponentRoll?.result) {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.OpponentRollUnavailable"));
      return null;
    }
    success = compareSkillRolls(testerRoll.result, opponentRoll.result).winner === "attack";
  }
  const outcomeGroup = text(success ? system.testSuccessGroup : system.testFailureGroup);
  if (outcomeGroup) {
    const groupResolutions = getCommonAbilityResolutions(item, { availableOnly: true })
      .filter((operation) => text(operation.executionGroup) === outcomeGroup);
    if (!(await configureMissingUpgradeChoices({ actor, item, resolutions: groupResolutions }))) return null;
    item.system = { ...item.system, upgradeChoices: (item._sourceAbilityItem?.system?.upgradeChoices ?? item.system.upgradeChoices ?? []).map((choice) => ({ ...choice })) };
  }
  if (actionCost > 0) {
    try {
      if (actionCostMode === "reserved") await CombatActionService.spendReservedAction(actionCostCombatant, actionCost);
      else await CombatActionService.spendAction(actionCostCombatant, actionCost);
    } catch {
      globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Tests.Notifications.ActionCostUnavailable"));
      return null;
    }
  }
  let groupResult = null;
  if (outcomeGroup) groupResult = await executeCommonAbilityGroup({ actor, item, groupName: outcomeGroup, confirmOtherActors: false });
  const outcomeLabel = localize(success ? "CMET.Ability.Tests.Success" : "CMET.Ability.Tests.Failure");
  const consequence = outcomeGroup
    ? format(groupResult?.status === "completed" ? "CMET.Ability.Tests.ConsequenceApplied" : "CMET.Ability.Tests.ConsequenceFailed", { group: outcomeGroup })
    : localize("CMET.Ability.Tests.NoConsequence");
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<article class="cmet-chat-card cmet-common-ability-card"><header><strong>${escape(item.name)}</strong> — ${escape(localize("CMET.Ability.Tests.Result"))}</header><p>${escape(localize(`CMET.Ability.Tests.Types.${system.testType[0].toUpperCase()}${system.testType.slice(1)}`))}: ${escape(tester?.name ?? "")} — ${escape(outcomeLabel)}</p>${opponentRoll ? `<p>${escape(format("CMET.Ability.Tests.OpposedRoll", { name: opponent?.name ?? "", skill: opponentRoll.result.skillLabel, degree: localize(`CMET.Rolling.${opponentRoll.result.degree}`), roll: opponentRoll.result.selectedRoll }))}</p>` : ""}<p>${escape(consequence)}</p></article>`
  });
  return { configured: true, success, testerRoll, opponentRoll, groupResult, outcomeGroup };
}

function makeCommonAbilityExecutionItem(item, mode, reactionOperations = []) {
  if (mode === "activation") {
    const manualResolutions = getCommonAbilityResolutions(item, { availableOnly: true }).filter((operation) => (operation?.trigger ?? "activation") === "activation");
    return { ...item, _sourceAbilityItem: item, system: { ...item.system, manualResolutions } };
  }
  const manualResolutions = mode === "reaction"
    ? reactionOperations
    : mode === "passiveManual"
      ? getCommonAbilityPassiveUnsupportedOperations(item)
      : getCommonAbilityResolutions(item, { availableOnly: true });
  return {
    ...item,
    _sourceAbilityItem: item,
    system: { ...item.system, ...(mode === "passiveManual" ? { activationType: "ativa" } : {}), manualResolutions }
  };
}

export async function executeCommonAbility({ actor, item, mode = "activation", beforeExecute = null } = {}) {
  if (!actor || !item || item.type !== ITEM_TYPES.HABILIDADE) return null;
  if (getCommonAbilityActivationType(item) === "") {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.ActivationTypeMissing"));
    return null;
  }
  if (!canUseCommonAbility(item)) {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return null;
  }

  let reactionAvailability = null;
  if (mode === "reaction") {
    reactionAvailability = getCommonAbilityReactionAvailability({ actor, item });
    if (!reactionAvailability.available) {
      globalThis.ui?.notifications?.warn?.(localize(reactionAvailability.reason === "permission"
        ? "CMET.Ability.Notifications.NoPermission"
        : "CMET.Ability.Notifications.ReactionUnavailable"));
      return null;
    }
  }
  if (mode === "passiveManual" && (!isCommonAbilityPassive(item) || !getCommonAbilityPassiveUnsupportedOperations(item).length)) return null;
  const executionItem = makeCommonAbilityExecutionItem(item, mode, reactionAvailability?.operations ?? []);

  if (mode === "activation" && Array.isArray(executionItem.system?.testSteps) && executionItem.system.testSteps.length) {
    return executeConfiguredAbilitySequence({ actor, item: executionItem, beforeExecute });
  }

  const activation = mode === "reaction" ? ACTIVATION_TYPES.get("reativa") : getCommonAbilityActivationDefinition(item);
  const validation = configuredTestValidation(executionItem);
  if (!validation.valid) {
    globalThis.ui?.notifications?.warn?.(format("CMET.Ability.Tests.Notifications.MissingConfiguration", { field: localize(`CMET.Ability.Tests.Fields.${validation.field}`) }));
    return null;
  }
  const groups = getCommonAbilityGroups(executionItem);
  const groupedOperations = new Set(groups.flatMap(({ operations }) => operations));
  const standalone = getCommonAbilityResolutions(executionItem, { availableOnly: true }).filter((operation) =>
    (mode === "reaction" ? isReactionResolution(executionItem, operation) : (operation.trigger ?? "activation") === "activation")
    && (!operation.executionGroup || !groupedOperations.has(operation))
  );
  const automaticTest = validation.automatic;
  const groupIsConfigured = automaticTest && (text(executionItem.system.testSuccessGroup) || text(executionItem.system.testFailureGroup));
  const resolved = resolveItemRollSkill(executionItem);
  const needsTarget = automaticTest && (executionItem.system.testActorMode === "target" || validation.resolutionMode === "opposed");
  const targetCandidates = needsTarget
    ? [...new Map([
      ...[...(game.user?.targets ?? [])],
      ...(globalThis.canvas?.tokens?.placeables ?? [])
    ].filter((token) => token.actor).map((token) => [token.document?.id ?? token.id, token])).values()]
    : [];
  const initiallySelected = [...(game.user?.targets ?? [])][0] ?? null;
  const selectedTarget = targetCandidates.find((token) => (token.document?.id ?? token.id) === (initiallySelected?.document?.id ?? initiallySelected?.id))?.actor ?? null;
  const testActor = executionItem.system.testActorMode === "target" ? selectedTarget : actor;
  const skill = automaticTest ? executionItem.system.rollSkill : resolved?.skillKey;
  const base = skill && testActor ? resolveActorSkillValue(testActor, skill) : null;
  const testLabel = automaticTest ? (resolved?.skillLabel ?? skill) : resolved?.skillLabel;
  const executionChoices = [
    ...groups.map(({ name }) => ({ value: `group:${name}`, label: `${localize("CMET.Ability.Resolutions.ExecuteGroup")}: ${name}` })),
    ...standalone.map((operation) => ({ value: `operation:${operation.id}`, label: `${operation.name || localize(getCommonAbilityOperationDefinition(operation).label)} — ${localize(getCommonAbilityOperationDefinition(operation).label)}` }))
  ];
  const selectGroup = !automaticTest && executionChoices.length > 0;
  const groupOptions = executionChoices.map(({ value, label }) => `<option value="${escape(value)}">${escape(label)}</option>`).join("");
  const targetOptions = targetCandidates.map((token) => `<option value="${escape(token.document?.id ?? token.id)}" ${(token.actor === selectedTarget) ? "selected" : ""}>${escape(token.name ?? token.actor.name)}</option>`).join("");
  const targetChoice = needsTarget ? `<label>${escape(localize("CMET.Ability.Tests.Target"))}<select name="abilityTarget"><option value="">${escape(localize("CMET.Ability.Tests.SelectTarget"))}</option>${targetOptions}</select></label>` : "";
  const actionCost = Number(executionItem.system.testActionCost ?? 0);
  const actionCostSummary = automaticTest && actionCost > 0
    ? `<p><strong>${escape(localize("CMET.Ability.Tests.ActionCost"))}:</strong> ${escape(actionCost)} — ${escape(localize(`CMET.Ability.Tests.ActionCostModes.${executionItem.system.testActionCostMode === "reserved" ? "Reserved" : "Current"}`))}</p>`
    : "";
  const content = `<div class="cmet-skill-roll-dialog cmet-ability-execution-dialog"><header><h2>${escape(item.name)}</h2></header><p><strong>${escape(localize("CMET.Ability.Fields.ActivationType"))}:</strong> ${escape(localize(activation.label))}</p><p><strong>${escape(localize("CMET.Ability.Fields.AcquisitionCost"))}:</strong> ${escape(executionItem.system.cost ?? 0)}</p>${actionCostSummary}<p><strong>${escape(localize("CMET.Ability.Tests.Type"))}:</strong> ${escape(localize(`CMET.Ability.Tests.Types.${(executionItem.system.testType ?? "manual")[0].toUpperCase()}${(executionItem.system.testType ?? "manual").slice(1)}`))}${testLabel ? ` — ${escape(testLabel)}` : ""}</p>${targetChoice}${base !== null && Number.isFinite(Number(base)) ? `<p><span>${escape(localize("CMET.Rolling.BaseValue"))}:</span> <strong>${escape(base)}</strong></p><p><span>${escape(localize("CMET.Rolling.Modifier"))}:</span> <strong>${escape(automaticTest ? executionItem.system.testModifier ?? 0 : 0)}</strong></p><p><span>${escape(localize("CMET.Rolling.RollType"))}:</span> <strong>${escape(localize("CMET.Rolling.Normal"))}</strong></p>` : ""}${groupIsConfigured ? `<p><strong>${escape(localize("CMET.Ability.Tests.Consequence"))}:</strong> ${escape(executionItem.system.testSuccessGroup || "—")} / ${escape(executionItem.system.testFailureGroup || "—")}</p>` : ""}${selectGroup ? `<label>${escape(localize("CMET.Ability.Resolutions.ExecuteGroup"))}<select name="abilityGroup">${groupOptions}</select></label>` : ""}${!automaticTest && !executionChoices.length ? `<p class="hint">${escape(localize("CMET.Ability.Chat.ManualResolution"))}</p>` : ""}</div>`;

  // Clicking Execute is already the player's confirmation to roll. Keep a target
  // picker only when there are several plausible targets; do not ask a second
  // time whether to perform the configured test.
  if (automaticTest && (!needsTarget || (selectedTarget && targetCandidates.length === 1))) {
    if (beforeExecute && !(await beforeExecute())) return null;
    return executeConfiguredAbilityTest({ actor, item: executionItem, selectedTarget });
  }

  const { DialogV2 } = foundry.applications.api;
  const selection = await DialogV2.wait({
    window: { title: `${item.name} — ${localize(activation.label)}` },
    content,
    buttons: [
      { action: "cancel", label: localize("CMET.Ability.Actions.Cancel"), type: "button", callback: () => null },
      { action: "confirm", label: localize("CMET.Ability.Actions.Confirm"), type: "button", default: true, callback: (_event, button) => ({ groupName: button.form.elements.abilityGroup?.value ?? "", targetId: button.form.elements.abilityTarget?.value ?? "" }) }
    ]
  });
  if (!selection) return null;
  // Nothing is rolled or applied until the confirmation above.
  if (beforeExecute && !(await beforeExecute())) return null;
  if (automaticTest) {
    const target = targetCandidates.find((token) => (token.document?.id ?? token.id) === selection.targetId)?.actor ?? null;
    return executeConfiguredAbilityTest({ actor, item: executionItem, selectedTarget: target });
  }
  if (selection.groupName?.startsWith("group:")) {
    const groupName = selection.groupName.slice(6);
    const groupOperations = getCommonAbilityResolutions(executionItem, { availableOnly: true }).filter((operation) => text(operation.executionGroup) === groupName);
    if (!(await configureMissingUpgradeChoices({ actor, item, resolutions: groupOperations }))) return null;
    executionItem.system = { ...executionItem.system, upgradeChoices: (item.system.upgradeChoices ?? []).map((choice) => ({ ...choice })) };
    return executeCommonAbilityGroup({ actor, item: executionItem, groupName });
  }
  if (selection.groupName?.startsWith("operation:")) {
    let operation = standalone.find(({ id }) => id === selection.groupName.slice(10));
    if (operation) {
      if (!(await configureMissingUpgradeChoices({ actor, item, resolutions: [operation] }))) return null;
      executionItem.system = { ...executionItem.system, upgradeChoices: (item.system.upgradeChoices ?? []).map((choice) => ({ ...choice })) };
      operation = getCommonAbilityResolutions(executionItem, { availableOnly: true }).find(({ id }) => id === operation.id) ?? operation;
    }
    return operation ? executeCommonAbilityOperation({ actor, item: executionItem, operation }) : null;
  }
  return publishCommonAbilityResolution({ actor, item: executionItem });
}

export async function executeCommonAbilityReaction({ actor, item, context = {} } = {}) {
  const eventId = context?.eventId ?? null;
  const availability = getCommonAbilityReactionAvailability({ actor, item, eventId });
  if (!availability.available) {
    globalThis.ui?.notifications?.warn?.(localize(availability.reason === "permission"
      ? "CMET.Ability.Notifications.NoPermission"
      : availability.reason === "alreadyUsed"
        ? "CMET.Ability.Notifications.ReactionAlreadyUsed"
        : "CMET.Ability.Notifications.ReactionUnavailable"));
    return null;
  }
  return executeCommonAbility({
    actor,
    item,
    mode: "reaction",
    beforeExecute: () => reserveReactionEvent({ actor, item, eventId })
  });
}

export async function executeCommonAbilityPassiveManual({ actor, item } = {}) {
  if (!isCommonAbilityPassive(item) || !getCommonAbilityPassiveUnsupportedOperations(item).length) return null;
  return executeCommonAbility({ actor, item, mode: "passiveManual" });
}

export const CommonAbilityService = Object.freeze({
  getCommonAbilityActivationType,
  getCommonAbilityActivationDefinition,
  isCommonAbilityPassive,
  isCommonAbilityTestConfigured,
  getCommonAbilityReactionAvailability,
  canUseCommonAbility,
  getCommonAbilityRollContext,
  publishCommonAbilityResolution,
  toggleCommonAbility,
  executeCommonAbility,
  executeCommonAbilityReaction,
  executeCommonAbilityPassiveManual,
  executeCommonAbilityGroup
});

export async function executeCommonAbilityGroup({ actor, item, groupName, confirmOtherActors = true } = {}) {
  if (!canUseCommonAbility(item)) {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return null;
  }
  if (!(await configureMissingUpgradeChoices({ actor, item, resolutions: getCommonAbilityResolutions(item, { availableOnly: true }).filter((operation) => text(operation.executionGroup) === text(groupName)) }))) return null;
  return runCommonAbilityGroup({ actor, item, groupName, confirmOtherActors });
}

export { executeCommonAbilityOperation, getCommonAbilityGroups, getCommonAbilityOperationDefinition, getCommonAbilityPassiveUnsupportedOperations, getCommonAbilityResolutions, removeCommonAbilityReductionSources, syncCommonAbilityPassiveEffects, syncCommonAbilityPassiveReductions };
