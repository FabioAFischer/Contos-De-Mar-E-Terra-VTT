import { ITEM_TYPES, SKILL_LABELS } from "../config/constants.mjs";
import { findSkillDefinition, resolveActorSkillValue, rollSkill, sendSkillRollToChat } from "./skill-roll-service.mjs";
import { isNpc, resolveNpcAttributeKey } from "./npc-test-service.mjs";
import { NPC_SPELL_ATTRIBUTE } from "../config/npc-config.mjs";
import { openSkillRollDialog } from "../dialogs/skill-roll-dialog.mjs";
import { getDraummaModifierSources, getDraummaSkillModifier } from "./ability-da-draumma-service.mjs";

function getItemSkillKey(item) {
  if (!item?.system) return "";
  if (item.type === ITEM_TYPES.ARMA) return item.system.combatSkill ?? "";
  if (item.type === ITEM_TYPES.MAGIA) return item.system.school ?? "";
  if (item.type === ITEM_TYPES.HABILIDADE) return item.system.rollSkill ?? "";
  return "";
}

function getItemSkillLabel(item, skillKey) {
  if (item?.type === ITEM_TYPES.MAGIA) {
    return game.i18n.localize(`CMET.Spell.Schools.${skillKey}`);
  }
  return SKILL_LABELS[skillKey] ?? skillKey;
}

export function resolveItemRollSkill(item) {
  const skillKey = getItemSkillKey(item);
  if (!skillKey || !findSkillDefinition(skillKey)) return null;
  return { skillKey, skillLabel: getItemSkillLabel(item, skillKey) };
}

export function resolveActorItemRollSkill(actor, item) {
  const resolved = resolveItemRollSkill(item);
  if (!isNpc(actor)) return resolved;
  if (item?.type === ITEM_TYPES.MAGIA) return { skillKey: NPC_SPELL_ATTRIBUTE, skillLabel: game.i18n.localize("CMET.NPC.Attributes.AtaqueMagico") };
  if (item?.type === ITEM_TYPES.ARMA && resolved) {
    const key = resolveNpcAttributeKey(resolved.skillKey, { context: "weapon" });
    return { skillKey: key, skillLabel: game.i18n.localize(`CMET.NPC.Attributes.${key[0].toUpperCase()}${key.slice(1)}`) };
  }
  return resolved;
}

export function rollItemSkill({ actor, item, context = {} } = {}) {
  if (item?.type === ITEM_TYPES.HABILIDADE && (Array.isArray(item.system?.testSteps) && item.system.testSteps.length > 0
    || ![undefined, null, "", "manual"].includes(item.system?.testType))) {
    globalThis.ui?.notifications?.warn?.(globalThis.game?.i18n?.localize?.("CMET.Ability.Tests.Notifications.UseActivation") ?? "CMET.Ability.Tests.Notifications.UseActivation");
    return null;
  }
  const resolved = resolveActorItemRollSkill(actor, item);
  if (!resolved) {
    ui.notifications.warn(game.i18n.localize("CMET.Rolling.InvalidItemSkill"));
    return null;
  }
  const definition = findSkillDefinition(resolved.skillKey);
  const baseValue = resolveActorSkillValue(actor, resolved.skillKey);
  if (!Number.isFinite(Number(baseValue))) {
    ui.notifications.warn(game.i18n.localize("CMET.Rolling.InvalidItemSkill"));
    return null;
  }
  return openSkillRollDialog({
    actor,
    skillKey: resolved.skillKey,
    skillLabel: resolved.skillLabel,
    baseValue,
    initialModifier: getDraummaSkillModifier(actor, resolved.skillKey),
    context: { ...context, modifierSources: getDraummaModifierSources(actor, resolved.skillKey) }
  });
}

/** Roll a previously configured item skill without opening the interactive roll dialog. */
export async function rollConfiguredItemSkill({ actor, item, skillKey = null, modifier = 0, context = {} } = {}) {
  const resolved = skillKey
    ? { skillKey, skillLabel: getItemSkillLabel(item, skillKey) }
    : resolveActorItemRollSkill(actor, item);
  if (!actor || !resolved?.skillKey) {
    ui.notifications.warn(game.i18n.localize("CMET.Rolling.InvalidItemSkill"));
    return null;
  }
  const definition = findSkillDefinition(resolved.skillKey);
  const baseValue = resolveActorSkillValue(actor, resolved.skillKey, { context: context.type === "defense" ? "defense" : context.type === "attack" ? "weapon" : "generic" });
  if ((!definition && !isNpc(actor)) || !Number.isFinite(Number(baseValue))) {
    ui.notifications.warn(game.i18n.localize("CMET.Rolling.InvalidItemSkill"));
    return null;
  }
  const sources = getDraummaModifierSources(actor, resolved.skillKey);
  const result = await rollSkill({
    actor,
    skillKey: resolved.skillKey,
    modifier: Number(modifier) + getDraummaSkillModifier(actor, resolved.skillKey),
    context: { ...context, modifierSources: [...(context.modifierSources ?? []), ...sources] }
  });
  if (!result) return null;
  const message = await sendSkillRollToChat(result, { actor, context: result.context });
  return { result: { ...result, skillLabel: resolved.skillLabel }, message };
}
