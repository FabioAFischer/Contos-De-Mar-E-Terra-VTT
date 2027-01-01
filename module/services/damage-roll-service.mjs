import { DAMAGE_NATURES, DAMAGE_TYPES } from "../config/weapon-config.mjs";
import { ARMOR_REDUCTION_RULES } from "../config/armor-config.mjs";
import { getVersatileDamageParts, additionalDamageFormulas } from "./weapon-characteristics-service.mjs";

const VALID_NATURES = new Set(DAMAGE_NATURES.map(({ key }) => key));
const VALID_TYPES = new Set(DAMAGE_TYPES.map(({ key }) => key));
const DAMAGE_SOURCE_LABELS = Object.freeze({
  base: "CMET.Damage.Sources.Base",
  spell: "CMET.Damage.Sources.Spell",
  trajectory: "CMET.Damage.Sources.Trajectory",
  alcance: "CMET.Damage.Sources.Alcance",
  sequencial: "CMET.Damage.Sources.Sequencial",
  armaDeHaste: "CMET.Damage.Sources.ArmaDeHaste",
  pontoFraco: "CMET.Damage.Sources.PontoFraco",
  apunhalhar: "CMET.Damage.Sources.Apunhalhar",
  armaDeManobra: "CMET.Damage.Sources.ArmaDeManobra",
  executar: "CMET.Damage.Sources.Executar",
  punhosAbrasivos: "CMET.Damage.Sources.PunhosAbrasivos",
  habilidade: "CMET.Damage.Sources.Ability"
});

export function normalizeDamageParts(source) {
  const parts = Array.isArray(source?.system?.damage) ? source.system.damage : Array.isArray(source?.damage) ? source.damage : [];
  return parts.map((part, index) => ({
    formula: String(part?.formula ?? "").trim(),
    nature: VALID_NATURES.has(part?.nature) ? part.nature : "physical",
    type: VALID_TYPES.has(part?.type) ? part.type : "cortante",
    availableTypes: Array.isArray(part?.availableTypes) ? part.availableTypes.filter((type) => VALID_TYPES.has(type)) : [],
    source: part?.source ?? "base",
    sourcePartIndex: Number.isInteger(part?.sourcePartIndex) ? part.sourcePartIndex : index,
    ...(part?.criticalMax === false ? { criticalMax: false } : {}),
  }));
}

export function groupDamageComponents(components) {
  const groups = [];
  const byKey = new Map();
  for (const component of components) {
    const key = `${component.nature}:${component.type}`;
    let group = byKey.get(key);
    if (!group) {
      group = { nature: component.nature, type: component.type, rawDamage: 0, components: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.rawDamage += component.total;
    group.components.push(component);
  }
  return groups;
}

export async function rollConfiguredDamage(parts) {
  const components = [];
  for (const part of parts ?? []) {
    const formula = String(part?.formula ?? "").trim();
    if (!formula) {
      ui.notifications.warn(game.i18n.localize("CMET.Spell.Notifications.MissingDamageFormula"));
      return null;
    }
    try {
      const roll = new Roll(formula);
      await roll.evaluate();
      const rolledDamage = Number(roll.total);
      if (!Number.isFinite(rolledDamage)) throw new TypeError("Invalid damage total");
      components.push({ ...part, formula, source: part.source ?? "spell", roll, rolledDamage, total: rolledDamage, critical: false });
    } catch (error) {
      ui.notifications.warn(game.i18n.format("CMET.Damage.Notifications.InvalidFormula", { weapon: part.name ?? game.i18n.localize("CMET.Spell.Fields.Damage"), formula }));
      return null;
    }
  }
  if (!components.length) return null;
  const groups = groupDamageComponents(components);
  return { components, groups, totalRawDamage: groups.reduce((total, group) => total + group.rawDamage, 0) };
}

export function getMaximumRollTotal(roll) {
  if (!roll?.clone || !roll.evaluateSync) throw new TypeError("CMET | Roll inválida para calcular o máximo.");
  const maximumRoll = roll.clone();
  maximumRoll.evaluateSync({ maximize: true, strict: true });
  const maximum = Number(maximumRoll.total);
  if (!Number.isFinite(maximum)) throw new TypeError("CMET | Não foi possível calcular o máximo da Roll.");
  return maximum;
}

async function evaluateDamageParts(item, parts, critical) {
  const emptyPart = parts.find(({ formula }) => !formula);
  if (emptyPart) {
    emptyFormula(item);
    return null;
  }
  const components = [];
  for (const part of parts) {
    try {
      const roll = new Roll(part.formula);
      await roll.evaluate();
      const rolledDamage = Number(roll.total);
      const maximumDamage = critical && part.criticalMax !== false ? getMaximumRollTotal(roll) : null;
      if (!Number.isFinite(rolledDamage) || (critical && part.criticalMax !== false && !Number.isFinite(maximumDamage))) throw new TypeError("Invalid damage total");
      components.push({ ...part, roll, rolledDamage, ...(critical ? { maximumDamage } : {}), total: critical && part.criticalMax !== false ? rolledDamage + maximumDamage : rolledDamage, critical });
    } catch (error) {
      invalidFormula(item, part.formula);
      return null;
    }
  }
  return components;
}

export async function rollWeaponBaseDamage(item, { critical = false, versatileSelections = {} } = {}) {
  const parts = normalizeDamageParts({ damage: getVersatileDamageParts(item, versatileSelections) });
  if (!parts.length) {
    missingDamage(item);
    return null;
  }
  return evaluateDamageParts(item, parts, critical);
}

function invalidFormula(item, formula) {
  ui.notifications.warn(game.i18n.format("CMET.Damage.Notifications.InvalidFormula", { weapon: item?.name ?? "", formula }));
}

function missingDamage(item) {
  ui.notifications.warn(game.i18n.format("CMET.Damage.Notifications.MissingDamage", { weapon: item?.name ?? "" }));
}

function emptyFormula(item) {
  ui.notifications.warn(game.i18n.format("CMET.Damage.Notifications.EmptyFormula", { weapon: item?.name ?? "" }));
}

export async function rollWeaponDamage(item, { attacker = null, target = null, critical = false, versatileSelections = {}, sequential = false, sequentialCount = null, pointWeak = false, apunhalhar = false, maneuverWeapon = false, polearm = false, reachDistance = null, baseComponents = null, extraDamageFormulas = [] } = {}) {
  const parts = additionalDamageFormulas(item, { critical, sequential, sequentialCount, pointWeak, apunhalhar, maneuverWeapon, polearm, reachDistance, versatileSelections });
  const baseParts = normalizeDamageParts({ damage: getVersatileDamageParts(item, versatileSelections) });
  const base = baseComponents ?? (baseParts.length ? await evaluateDamageParts(item, baseParts, critical) : []);
  if (base === null) return null;
  if (!base.length && !parts.length) {
    missingDamage(item);
    return null;
  }
  const extra = extraDamageFormulas.map((entry) => ({ formula: entry.formula, nature: entry.nature ?? "physical", type: entry.type ?? "impacto", source: entry.source ?? "manual", criticalMax: entry.criticalMax !== false }));
  const additional = await evaluateDamageParts(item, [...parts, ...extra], critical);
  if (!additional) return null;
  const components = [...base, ...additional];
  const groups = groupDamageComponents(components);
  return { weapon: item, attacker, target, critical, components, groups, totalRawDamage: groups.reduce((total, group) => total + group.rawDamage, 0) };
}

function localizedDamageLabel(namespace, key) {
  const entry = namespace.find((candidate) => candidate.key === key);
  return entry ? game.i18n.localize(entry.label) : key;
}

function localizedDamageSource(source) {
  const key = DAMAGE_SOURCE_LABELS[source] ?? source;
  return DAMAGE_SOURCE_LABELS[source] ? game.i18n.localize(key) : source;
}

function prepareDamageGroups(groups = []) {
  return groups.map((group) => ({
    ...group,
    natureLabel: localizedDamageLabel(DAMAGE_NATURES, group.nature),
    typeLabel: localizedDamageLabel(DAMAGE_TYPES, group.type),
    components: (group.components ?? []).map(({ formula, total, rolledDamage, maximumDamage, critical, source }) => ({
      formula,
      total,
      rolledDamage,
      maximumDamage,
      critical,
      source,
      sourceLabel: localizedDamageSource(source)
    })),
    reductions: (group.reductions ?? []).map((reduction) => ({
      ...reduction,
      displayLabel: reduction.key === "revestimento"
        ? reduction.label
        : game.i18n.localize(ARMOR_REDUCTION_RULES[reduction.key]?.label ?? reduction.label)
    }))
  }));
}

export async function sendDamageToChat(result, { attackerName, defenderName, item, actor = null, damageApplication = null, spellName = null, targets = null } = {}) {
  const { renderTemplate } = foundry.applications.handlebars;
  const effectiveApplication = damageApplication ?? null;
  const effectiveFinalDamage = effectiveApplication?.damageFinal
    ?? effectiveApplication?.damageAfterBarriers
    ?? result.totalFinalDamage
    ?? result.totalRawDamage;
  const presentation = {
    attackerName,
    defenderName,
    critical: Boolean(result.critical),
    spellName,
    formula: (result.components ?? []).map(({ formula }) => formula).join(" + "),
    groups: prepareDamageGroups(result.groups),
    targets: (targets ?? []).map((target) => {
      const defense = target.defense ?? {};
      const damage = target.damage ?? null;
      const defenseKey = defense.choice === "dodge" ? "esquivar" : defense.choice === "block" ? "bloquear" : target.defenseType;
      const defenseLabel = defense.choice === "none" || defense.reason === "noDefense"
        ? game.i18n.localize("CMET.Spell.Chat.NoDefense")
        : defense.reason === "noReserved" || defense.reason === "noCombatant"
          ? game.i18n.localize("CMET.Spell.Chat.DefenseUnavailable")
          : target.defenseLabel ?? (defenseKey ? game.i18n.localize(`CMET.Skills.${defenseKey}`) : defense.effect === "manual" ? game.i18n.localize("CMET.Spell.Chat.ManualDefense") : "");
      return {
        ...target,
        defenseLabel,
        defenseOutcomeLabel: defense.defenseSucceeded === true
          ? game.i18n.localize("CMET.Spell.Chat.DefenseSuccess")
          : defense.defenseSucceeded === false
            ? game.i18n.localize("CMET.Spell.Chat.DefenseFailure")
            : "",
        defenseInstructions: defense.instructions ?? "",
        manual: defense.effect === "manual",
        prevented: defense.prevented === true,
        totalRawDamage: damage?.totalRawDamage ?? 0,
        totalAppliedReduction: damage?.totalAppliedReduction ?? 0,
        totalFinalDamage: damage?.application?.damageFinal
          ?? damage?.application?.damageAfterBarriers
          ?? damage?.totalFinalDamage
          ?? 0,
        damageApplication: damage?.application ?? target.damageApplication ?? null,
        groups: prepareDamageGroups(damage?.groups ?? [])
      };
    })
  };
  const content = await renderTemplate("systems/contos-de-mar-e-terra/templates/chat/damage-card.hbs", {
    ...presentation,
    damageApplication,
    totalRawDamage: result.totalRawDamage,
    totalAppliedReduction: result.totalAppliedReduction ?? 0,
    totalFinalDamage: effectiveFinalDamage
  });
  const rolls = [
    ...result.components.map(({ roll }) => roll),
    ...(targets ?? []).flatMap((target) => (target.damage?.groups ?? [])
      .flatMap((group) => group.components ?? [])
      .filter((component) => component.source === "trajectory")
      .map(({ roll }) => roll))
  ].filter((roll, index, all) => roll && all.indexOf(roll) === index);
  const speaker = ChatMessage.getSpeaker({ actor: actor ?? item?.parent?.actor ?? item?.parent });
  return ChatMessage.create({ speaker, content, rolls: rolls.map((roll) => roll.toJSON()) });
}

export const DamageRollService = Object.freeze({ getMaximumRollTotal, rollWeaponBaseDamage, rollWeaponDamage, rollConfiguredDamage, sendDamageToChat });
