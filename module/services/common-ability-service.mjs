import { ABILITY_ACTIVATION_TYPES } from "../config/ability-config.mjs";
import { ITEM_TYPES } from "../config/constants.mjs";
import { resolveItemRollSkill, rollItemSkill } from "./item-roll-service.mjs";
import { executeCommonAbilityOperation, getCommonAbilityOperationDefinition, getCommonAbilityResolutions, removeCommonAbilityReductionSources, syncCommonAbilityPassiveReductions } from "./common-ability-resolution-service.mjs";

const ACTIVATION_TYPES = new Map(ABILITY_ACTIVATION_TYPES.map((entry) => [entry.key, entry]));
let commonAbilityHooksRegistered = false;

function localize(key) {
  return globalThis.game?.i18n?.localize?.(key) ?? key;
}

function escape(value) {
  return globalThis.foundry?.utils?.escapeHTML?.(String(value ?? "")) ?? String(value ?? "");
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
    await syncCommonAbilityPassiveReductions({ actor: item.parent, item, active: next });
    return next;
  } catch (error) {
    await item.update({ "system.active": previous });
    try { await syncCommonAbilityPassiveReductions({ actor: item.parent, item, active: previous }); } catch {}
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Resolutions.Notifications.UpdateFailed"));
    return previous;
  }
}

export function registerCommonAbilityHooks() {
  if (commonAbilityHooksRegistered || !globalThis.Hooks) return;
  commonAbilityHooksRegistered = true;
  Hooks.on("deleteItem", async (item) => {
    if (item?.type !== ITEM_TYPES.HABILIDADE || !item.parent) return;
    try { await removeCommonAbilityReductionSources(item.parent, item); } catch (error) { console.warn("CMET | Não foi possível remover reduções da habilidade excluída.", error); }
  });
}

export async function executeCommonAbility({ actor, item } = {}) {
  if (!actor || !item || item.type !== ITEM_TYPES.HABILIDADE) return null;
  if (!canUseCommonAbility(item)) {
    globalThis.ui?.notifications?.warn?.(localize("CMET.Ability.Notifications.NoPermission"));
    return null;
  }

  const activation = getCommonAbilityActivationDefinition(item);
  const resolvedRoll = resolveItemRollSkill(item);
  const content = `<article class="cmet-common-ability-resolution"><h3>${escape(item.name)}</h3><p><strong>${escape(localize("CMET.Ability.Fields.ActivationType"))}:</strong> ${escape(localize(activation.label))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Requirements"))}:</strong> ${escape(abilityValue(item, "requirements"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Description"))}:</strong> ${escape(abilityValue(item, "description"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Effect"))}:</strong> ${escape(abilityValue(item, "effect"))}</p><p><strong>${escape(localize("CMET.Ability.Fields.Upgrade"))}:</strong> ${escape(abilityValue(item, "upgrade"))}</p><p class="hint">${escape(localize("CMET.Ability.Chat.NoAutomaticEffects"))}</p></article>`;
  const { DialogV2 } = foundry.applications.api;
  const context = getCommonAbilityRollContext(actor, item);
  const buttons = getCommonAbilityResolutions(item).map((operation, index) => ({
    action: `resolution-${operation.id ?? index}`,
    label: `${operation.name || localize(getCommonAbilityOperationDefinition(operation).label)} — ${localize(getCommonAbilityOperationDefinition(operation).label)}`,
    type: "button",
    callback: () => executeCommonAbilityOperation({ actor, item, operation })
  }));
  buttons.push(
    {
      action: "resolve-manually",
      label: localize("CMET.Ability.Actions.ResolveManually"),
      default: !resolvedRoll,
      callback: async () => publishCommonAbilityResolution({ actor, item })
    }
  );
  if (resolvedRoll) {
    buttons.unshift({
      action: "roll-skill",
      label: `${localize("CMET.Ability.Actions.RollSkill")}: ${resolvedRoll.skillLabel}`,
      default: true,
      callback: () => rollItemSkill({ actor, item, context })
    });
  }
  buttons.push({ action: "cancel", label: localize("CMET.Ability.Actions.Cancel"), type: "button", callback: (_event, _button, dialog) => dialog.close() });
  return new DialogV2({
    window: { title: `${item.name} — ${localize(activation.label)}` },
    content,
    buttons
  }).render({ force: true });
}

export const CommonAbilityService = Object.freeze({
  getCommonAbilityActivationType,
  getCommonAbilityActivationDefinition,
  isCommonAbilityPassive,
  canUseCommonAbility,
  getCommonAbilityRollContext,
  publishCommonAbilityResolution,
  toggleCommonAbility,
  executeCommonAbility
});

export { executeCommonAbilityOperation, getCommonAbilityOperationDefinition, getCommonAbilityResolutions, removeCommonAbilityReductionSources, syncCommonAbilityPassiveReductions };
