import { ARMOR_REDUCTION_RULES } from "../config/armor-config.mjs";
import { DAMAGE_TYPES } from "../config/weapon-config.mjs";
import { getNorisState, isNorisActor } from "./ability-da-noris-service.mjs";
import { collectSpellReductionSources } from "./spell-modifier-service.mjs";

const ELEMENTAL_TYPES = new Set(["fogo", "frio", "raio"]);

function safeAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function localize(key) {
  return game.i18n.localize(key);
}

function typeLabel(type) {
  const definition = DAMAGE_TYPES.find((entry) => entry.key === type);
  return definition ? localize(definition.label) : type;
}

function sourceLabel(rule, target) {
  const label = localize(rule.label);
  return target ? `${label} ${typeLabel(target)}` : label;
}

export function collectReductionSources(actor) {
  const items = actor?.items?.contents ?? Array.from(actor?.items ?? []);
  const sources = [];
  for (const item of items) {
    if (item.type !== "armadura" || item.system?.equipped !== true) continue;
    for (const [key, rule] of Object.entries(ARMOR_REDUCTION_RULES)) {
      const characteristic = item.system?.characteristics?.[key];
      if (characteristic?.enabled !== true) continue;
      const target = key === "revestimento" ? characteristic.element : rule.target;
      if (key === "revestimento" && !ELEMENTAL_TYPES.has(target)) continue;
      const amount = safeAmount(characteristic.reduction);
      if (!amount) continue;
      sources.push({
        sourceItemId: item.id,
        sourceItemName: item.name,
        key,
        label: sourceLabel(rule, target),
        channel: rule.channel,
        target,
        amount
      });
    }
  }
  for (const modifier of actor?.getFlag?.(globalThis.game?.system?.id ?? "contos-de-mar-e-terra", "daArmor") ?? []) {
    if (!safeAmount(modifier.amount)) continue;
    if (modifier.key === "carapaca") sources.push({ sourceItemId: modifier.source, sourceItemName: "Habilidade DA", key: "carapaca", label: "CMET.Armor.Characteristics.Carapaca", channel: "type", target: "perfurante", amount: safeAmount(modifier.amount) });
    if (modifier.key === "revestimentoNecrotico") sources.push({ sourceItemId: modifier.source, sourceItemName: "Habilidade DA", key: "revestimentoNecrotico", label: "CMET.Armor.Characteristics.Revestimento", channel: "type", target: "necrotico", amount: safeAmount(modifier.amount) });
    if (modifier.key === "encouracado") sources.push({ sourceItemId: modifier.source, sourceItemName: "Habilidade DA", key: "encouracado", label: "CMET.Armor.Characteristics.Encouracado", channel: "type", target: "cortante", amount: safeAmount(modifier.amount) });
    if (modifier.key === "absorcao") sources.push({ sourceItemId: modifier.source, sourceItemName: "Habilidade DA", key: "absorcao", label: "CMET.Armor.Characteristics.Absorcao", channel: "type", target: "impacto", amount: safeAmount(modifier.amount) });
    if (modifier.key === "selo") sources.push({ sourceItemId: modifier.source, sourceItemName: "Habilidade DA", key: "selo", label: "CMET.Armor.Characteristics.Selo", channel: "nature", target: "magical", amount: safeAmount(modifier.amount) });
  }
  for (const item of items) {
    if (item.type !== "habilidadeDa" || item.system?.associatedCharacter !== "Noris") continue;
    for (const effect of item.system?.effects ?? []) for (const operation of effect.operations ?? []) {
      if (operation.type !== "norisAbsorption" || operation.manual) continue;
      sources.push({ sourceItemId: item.id, sourceItemName: item.name, key: "absorcao", label: "CMET.Armor.Characteristics.Absorcao", channel: "type", target: "impacto", amount: safeAmount(operation.amount) });
    }
  }
  for (const [type, entry] of Object.entries(actor?.getFlag?.(globalThis.game?.system?.id ?? "contos-de-mar-e-terra", "norisEffects") ?? {})) {
    if (!["norisAbsorptionAmplification", "norisArmorProtection"].includes(type)) continue;
    const key = entry.key || (type === "norisAbsorptionAmplification" ? "absorcao" : "encouracado");
    const rule = ARMOR_REDUCTION_RULES[key];
    if (!rule) continue;
    sources.push({ sourceItemId: entry.item || type, sourceItemName: "Habilidade DA", key, label: rule.label, channel: rule.channel, target: rule.target, amount: safeAmount(entry.amount) });
  }
  if (isNorisActor(actor)) {
    const noris = getNorisState(actor);
    const absorption = 3 + (noris.active?.absorption ? 3 : 0);
    sources.push({ sourceItemId: "noris-plumagem", sourceItemName: "Plumagem de um Pugilista", key: "absorcao", label: "CMET.Armor.Characteristics.Absorcao", channel: "type", target: "impacto", amount: absorption });
    const protection = noris.active?.armorProtection;
    if (protection?.key && ARMOR_REDUCTION_RULES[protection.key]) {
      const rule = ARMOR_REDUCTION_RULES[protection.key];
      const target = protection.key === "revestimento" ? protection.element : rule.target;
      if (target) sources.push({ sourceItemId: "noris-plumagem", sourceItemName: "Plumagem de um Pugilista", key: protection.key, label: rule.label, channel: rule.channel, target, amount: 3 });
    }
  }
  sources.push(...collectSpellReductionSources(actor));
  return sources;
}

export function resolveDamageGroup(group, reductionSources) {
  const rawDamage = Math.max(0, safeAmount(group?.rawDamage));
  const reductions = reductionSources.filter((source) => (
    source.channel === "nature" && source.target === group.nature
  ) || (
    source.channel === "type" && source.target === group.type
  ));
  const availableReduction = reductions.reduce((total, source) => total + source.amount, 0);
  const appliedReduction = Math.min(rawDamage, availableReduction);
  return {
    ...group,
    rawDamage,
    availableReduction,
    appliedReduction,
    finalDamage: rawDamage - appliedReduction,
    reductions
  };
}

export function resolveDamageGroups(groups, reductionSources) {
  return groups.map((group) => resolveDamageGroup(group, reductionSources));
}

export function calculateDamageTotals(groups) {
  return groups.reduce((totals, group) => ({
    totalRawDamage: totals.totalRawDamage + group.rawDamage,
    totalAvailableReduction: totals.totalAvailableReduction + group.availableReduction,
    totalAppliedReduction: totals.totalAppliedReduction + group.appliedReduction,
    totalFinalDamage: totals.totalFinalDamage + group.finalDamage
  }), {
    totalRawDamage: 0,
    totalAvailableReduction: 0,
    totalAppliedReduction: 0,
    totalFinalDamage: 0
  });
}

export function resolveDamageReduction({ groups, actor }) {
  const reductionSources = collectReductionSources(actor);
  const resolvedGroups = resolveDamageGroups(groups, reductionSources);
  return {
    groups: resolvedGroups,
    reductionSources,
    ...calculateDamageTotals(resolvedGroups)
  };
}

export const DamageReductionService = Object.freeze({
  collectReductionSources,
  resolveDamageGroup,
  resolveDamageGroups,
  calculateDamageTotals,
  resolveDamageReduction
});
