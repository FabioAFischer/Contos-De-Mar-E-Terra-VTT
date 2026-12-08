import { ITEM_TYPES, SKILL_LABELS, SYSTEM_ID } from "../config/constants.mjs";
import { SPELL_DEFENSE_TYPES } from "../config/spell-config.mjs";
import { CombatActionError, CombatActionService } from "./combat-action-service.mjs";
import { applyDamage, calculateDamageApplication } from "./damage-application-service.mjs";
import { DamageReductionService } from "./damage-reduction-service.mjs";
import { DamageRollService } from "./damage-roll-service.mjs";
import { compareSkillRolls, findSkillDefinition, sendSkillRollToChat } from "./skill-roll-service.mjs";
import { openSkillRollDialog } from "../dialogs/skill-roll-dialog.mjs";
import { applyNamedCondition, clearNamedCondition, getNamedCondition } from "./combat-condition-service.mjs";
import { calculateCharacterDerivedData } from "./character-calculations.mjs";
import { requestSpellDefense } from "./combat-attack-service.mjs";

const FLAG_SCOPE = () => globalThis.game?.system?.id ?? SYSTEM_ID;
const ACTIVE_SPELLS_FLAG = "spellEffects";
const CONCENTRATION_FLAG = "concentration";
const activeAttempts = new Map();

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

export function normalizeSpellMechanics(item) {
  const mechanics = item?.system?.mechanics ?? {};
  const targeting = mechanics.targeting ?? {};
  const defense = mechanics.defense ?? {};
  const concentration = mechanics.concentration ?? {};
  const rawMechanics = item?._source?.system?.mechanics;
  const durationUnit = rawMechanics && !Object.hasOwn(rawMechanics, "durationUnit") && number(mechanics.durationTurns) > 0 ? "turns" : mechanics.durationUnit;
  return {
    actionCost: 1,
    targeting: {
      type: targeting.type || "single",
      range: targeting.rangeMode && targeting.rangeMode !== "distance" ? 0 : Math.max(0, number(targeting.range)),
      areaShape: targeting.areaShape || "radius",
      areaSize: Math.max(0, number(targeting.areaSize))
    },
    defense: {
      type: defense.type || "none",
      skillKey: defense.skillKey || "",
      successOutcome: defense.successOutcome || "avoid",
      instructions: defense.instructions || ""
    },
    concentration: {
      required: concentration.required === true,
      turns: Math.max(0, Math.trunc(number(concentration.turns)))
    },
    durationTurns: durationUnit && durationUnit !== "turns" ? 0 : Math.max(0, Math.trunc(number(mechanics.durationTurns))),
    effects: Array.isArray(mechanics.effects) ? mechanics.effects : [],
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
    const maxApplications = Math.max(1, Math.trunc(number(configured.maxApplications, 1)));
    return total + Math.trunc(number(configured.manaCost)) * Math.min(applications, maxApplications);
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
  if (type === "self" || type === "manual") return { valid: true, targets };
  if (type === "single" && targets.length !== 1) return { valid: false, code: "invalidTargets" };
  if (["multiple", "area"].includes(type) && targets.length < 1) return { valid: false, code: "invalidTargets" };
  const maximum = number(mechanics?.targeting?.range);
  const source = actor?.token?.object ?? actor?.token ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((token) => token.actor === actor);
  const measureDistance = globalThis.canvas?.grid?.measureDistance;
  if (maximum > 0 && source && typeof measureDistance === "function") {
    const outOfRange = targets.some((target) => number(measureDistance(source, target), 0) > maximum);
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

function resolveNpcAttribute(actor, key) {
  const direct = actor?.system?.[key];
  if (Number.isFinite(Number(direct))) return Number(direct);
  const nested = actor?.system?.attributes?.[key];
  if (Number.isFinite(Number(nested?.value))) return Number(nested.value);
  if (Number.isFinite(Number(nested))) return Number(nested);
  return null;
}

export function validateSpellCast({ actor, item, selectedUpgrades = [], targetTokens = [], combat = globalThis.game?.combat, validateTargets = true } = {}) {
  if (!actor || !item || item.type !== ITEM_TYPES.MAGIA) return { valid: false, code: "invalidSpell" };
  const mechanics = normalizeSpellMechanics(item);
  const casting = resolveSpellCastingSkill(actor, item);
  if (!casting) return { valid: false, code: "invalidSchool" };
  const cost = calculateSpellManaCost(item, selectedUpgrades);
  if (!Number.isFinite(actorMana(actor)) || actorMana(actor) < cost) return { valid: false, code: "insufficientMana", cost };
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
  return { valid: true, cost, casting, combatant, mechanics, targets: targetValidation.targets };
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

export async function beginSpellAttempt({ actor, item, selectedUpgrades = [], targetTokens = [], combat = globalThis.game?.combat } = {}) {
  const key = `${actor?.uuid ?? actor?.id}:${item?.uuid ?? item?.id}`;
  if (activeAttempts.has(key)) throw new SpellCastingError("duplicateAttempt", game.i18n.localize("CMET.Spell.Notifications.duplicateAttempt"));
  const validation = validateSpellCast({ actor, item, selectedUpgrades, targetTokens, combat });
  if (!validation.valid) throw new SpellCastingError(validation.code, game.i18n.localize(`CMET.Spell.Notifications.${validation.code}`));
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
    const applications = Math.min(Math.max(1, Math.trunc(number(typeof selection === "object" ? selection.applications : 1))), Math.max(1, Math.trunc(number(configured.maxApplications, 1))));
    return Array.from({ length: applications }, () => configured.effects ?? []).flat();
  });
}

function getTargetActor(target) {
  return target?.actor ?? target?.document?.actor ?? target;
}

function getTargetLabel(target) {
  return target?.name ?? target?.actor?.name ?? target?.document?.name ?? game.i18n.localize("CMET.Spell.Targets.Target");
}

function findActorById(actorId) {
  return game.actors?.get?.(actorId)
    ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].map((token) => token.actor).find((actor) => actor?.id === actorId)
    ?? null;
}

function resolveSpellTargets({ actor, mechanics, targetTokens = [] }) {
  if (mechanics.targeting.type === "self") return [{ actor, token: actor.token?.object ?? actor.token ?? null, name: actor.name }];
  return targetTokens.map((target) => ({ actor: getTargetActor(target), token: target, name: getTargetLabel(target) })).filter(({ actor: targetActor }) => targetActor);
}

function defenseSkillKey(defense, targetActor) {
  if (["esquivar", "bloquear", "fortitude", "vontade"].includes(defense.type)) return defense.type;
  if (defense.type === "skill") return defense.skillKey;
  if (defense.type === "choice") return null;
  if (defense.type === "none" || defense.type === "manual") return null;
  return targetActor?.type === "personagem" ? defense.skillKey : defense.type;
}

function getTargetSkill(targetActor, key) {
  const definition = findSkillDefinition(key);
  if (definition) return targetActor?.system?.attributes?.[definition.key]?.skills?.[key];
  return resolveNpcAttribute(targetActor, key);
}

async function rollTargetDefense({ targetActor, skillKey, castingResult, targetName }) {
  const baseValue = getTargetSkill(targetActor, skillKey);
  if (!Number.isFinite(Number(baseValue))) return null;
  if (targetActor.type === "personagem" && findSkillDefinition(skillKey)) {
    return new Promise((resolve) => openSkillRollDialog({
      actor: targetActor,
      skillKey,
      skillLabel: SKILL_LABELS[skillKey] ?? skillKey,
      baseValue: Number(baseValue),
      titleKey: "DefenseRoll",
      context: { type: "defense", defenderName: targetName },
      onResult: (result) => resolve(result),
      onCancel: () => resolve(null)
    }));
  }
  const roll = await rollSimplifiedTest({ actor: targetActor, skillKey, baseValue: Number(baseValue), context: { type: "defense", defenderName: targetName } });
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
      choice: reaction.choice,
      reason: "defense"
    };
  }
  const key = defenseSkillKey(defense, target.actor);
  if (!key) return { resolved: false, effect: "manual", instructions: defense.instructions };
  const result = await rollTargetDefense({ targetActor: target.actor, skillKey: key, castingResult, targetName: target.name });
  return { ...resolveDefenseConsequence({ defenseResult: result, castingResult, outcome: defense.successOutcome }), required: true, choice: "required" };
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
  const max = Number.isFinite(configuredMax) ? configuredMax : Number.isFinite(Number(derived)) ? Number(derived) : Infinity;
  const derivedMax = Number.isFinite(max) ? max : current + amount;
  const next = Math.min(derivedMax, Math.max(0, current + amount));
  if (actor?.update && next !== current) await actor.update({ "system.resources.vida.value": next });
  return { current, next, amount: next - current };
}

async function applySpellEffect(effect, target, multiplier, instanceId, preRolled = null) {
  const targetActor = target.actor;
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
    const applied = await applyNamedCondition(targetActor, effect.conditionKey, { source: instanceId, duration: effect.duration });
    return { type: "conditionAdd", conditionKey: effect.conditionKey, applied };
  }
  if (effect.type === "conditionRemove") {
    const current = getNamedCondition(targetActor, effect.conditionKey);
    const removed = current?.source === instanceId ? await clearNamedCondition(targetActor, effect.conditionKey) : false;
    return { type: "conditionRemove", conditionKey: effect.conditionKey, removed };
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

async function sendSpellOutcome({ actor, item, effects }) {
  if (!globalThis.ChatMessage) return null;
  const targetResults = (effects ?? []).flatMap((outcome) => (outcome.effects ?? []).filter((effect) => effect.type !== "damage").map((effect) => ({ target: outcome.target, effect })));
  if (!targetResults.length) return null;
  const rows = targetResults.map(({ target, effect }) => {
    const targetName = foundry.utils.escapeHTML(target);
    if (effect.type === "heal") return `<p>${targetName} — ${game.i18n.format("CMET.Spell.Chat.HealApplied", { amount: effect.amount, hpBefore: effect.current, hpAfter: effect.next })}</p>`;
    return `<p>${targetName} — ${game.i18n.localize("CMET.Spell.Chat.EffectApplied")}</p>`;
  }).join("");
  const content = `<article class="cmet-roll-card cmet-roll-card--success cmet-spell-effect-card"><h3 class="cmet-roll-context">${foundry.utils.escapeHTML(actor.name)} — ${foundry.utils.escapeHTML(item.name)}</h3>${rows}</article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
}

export async function resolveSpellCast({ actor, item, selectedUpgrades = [], targetTokens = [], castingResult, validation } = {}) {
  const mechanics = validation?.mechanics ?? normalizeSpellMechanics(item);
  const targets = resolveSpellTargets({ actor, mechanics, targetTokens });
  if (!castingResult?.success) {
    return { success: false, effects: [], targets, concentration: null };
  }
  const effects = [...mechanics.effects, ...selectedUpgradeEffects(mechanics, selectedUpgrades)];
  const instanceId = foundry.utils.randomID();
  const outcomes = [];
  for (const target of targets) {
    const targetCombatant = combatantForSpellTarget(target);
    const defense = await resolveTargetDefense({ target: { ...target, combatant: targetCombatant, caster: actor, spell: item }, mechanics, castingResult });
    if (!defense.type) defense.type = defense.choice === "dodge" ? "esquivar" : defense.choice === "block" ? "bloquear" : mechanics.defense.type;
    outcomes.push({ target: target.name, targetId: target.actor.id, actor: target.actor, combatant: targetCombatant, defense, effects: [] });
  }

  // Uma instância de dano é rolada uma vez e compartilhada entre os alvos da mesma magia.
  const damageParts = buildSpellDamageParts(effects);
  const rolledDamage = damageParts.length
    ? await DamageRollService.rollConfiguredDamage(damageParts)
    : null;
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
    const nonDamageEffects = effects.filter((effect) => effect.type !== "damage");
    outcome.effects.push(...await Promise.all(nonDamageEffects.map((effect) => applySpellEffect(effect, { actor: outcome.actor, name: outcome.target }, multiplier, instanceId))));
    if (rolledDamage) {
      const scaledGroups = rolledDamage.groups.map((group) => ({ ...group, rawDamage: group.rawDamage * multiplier }));
      const resolved = DamageReductionService.resolveDamageReduction({ groups: scaledGroups, actor: outcome.actor });
      const application = await applyDamage({ actor: outcome.actor, combatant: outcome.combatant, amount: resolved.totalFinalDamage });
      outcome.effects.push({ type: "damage", formula: rolledDamage.components.map(({ formula }) => formula).join(" + "), ...resolved, application });
    }
  }
  const concentration = await registerConcentration(actor, item, targets, mechanics, instanceId, validation?.turnKey ?? null);
  const active = { id: instanceId, itemId: item.id, itemName: item.name, casterId: actor.id, targets: targets.map(({ actor: target }) => target.id).filter(Boolean), targetIds: targets.map(({ actor: target }) => target.id).filter(Boolean), startedAt: Date.now(), concentrationRequired: mechanics.concentration.required, concentrationCompleted: false, duration: item.system.duration, durationTurns: mechanics.durationTurns, durationRemaining: mechanics.durationTurns > 0 ? Math.max(0, mechanics.durationTurns - 1) : 0, lastDurationTurnKey: validation?.turnKey ?? null, outcomes };
  const current = actor.getFlag?.(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG) ?? [];
  if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, [...current, active]);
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
    await sendSpellOutcome({ actor, item, effects: outcomes });
  }
  return { success: true, instanceId, effects: outcomes, concentration };
}

async function runCastingRoll({ actor, item, validation, selectedUpgrades, targetTokens }) {
  const { casting } = validation;
  if (casting.kind === "skill") {
    let started = false;
    return new Promise((resolve) => openSkillRollDialog({
      actor,
      skillKey: casting.skillKey,
      skillLabel: casting.skillLabel,
      baseValue: casting.baseValue,
      titleKey: "SpellCasting",
      context: { type: "spell", itemName: item.name, schoolLabel: game.i18n.localize(`CMET.Spell.Schools.${casting.skillKey}`) },
      beforeRoll: async () => {
        try { await beginSpellAttempt({ actor, item, selectedUpgrades, targetTokens }); started = true; return true; }
        catch (error) { ui.notifications.warn(error.message); return false; }
      },
      onResult: async (result) => {
        try { resolve({ result, outcome: await resolveSpellCast({ actor, item, selectedUpgrades, targetTokens, castingResult: result, validation }) }); }
        finally { finishSpellAttempt({ actor, item }); }
      },
      onCancel: () => { if (started) finishSpellAttempt({ actor, item }); resolve(null); }
    }));
  }
  try {
    await beginSpellAttempt({ actor, item, selectedUpgrades, targetTokens });
    const context = { type: "spell", itemName: item.name, schoolLabel: game.i18n.localize(`CMET.Spell.Schools.${item.system.school}`) };
    const result = await rollSimplifiedTest({ actor, skillKey: casting.skillKey, baseValue: casting.baseValue, context });
    await sendSkillRollToChat(result, { actor, context });
    try { return { result, outcome: await resolveSpellCast({ actor, item, selectedUpgrades, targetTokens, castingResult: result, validation }) }; }
    finally { finishSpellAttempt({ actor, item }); }
  } catch (error) {
    ui.notifications.warn(error.message);
    return null;
  }
}

export async function openSpellCastingDialog({ actor, item } = {}) {
  const targets = [...(game.user?.targets ?? [])];
  const initial = validateSpellCast({ actor, item, targetTokens: targets, validateTargets: false });
  if (!initial.valid) {
    ui.notifications.warn(game.i18n.localize(`CMET.Spell.Notifications.${initial.code}`));
    return null;
  }
  const mechanics = initial.mechanics;
  const candidateTokens = mechanics.targeting.type === "self"
    ? []
    : [...(globalThis.canvas?.tokens?.placeables ?? [])].filter((token) => getTargetActor(token) && getTargetActor(token) !== actor);
  const upgrades = mechanics.upgrades.map((upgrade) => `<label><input type="number" min="0" max="${Math.max(1, upgrade.maxApplications)}" value="0" data-spell-upgrade="${upgrade.id}" />${foundry.utils.escapeHTML(upgrade.name || upgrade.id)} (+${upgrade.manaCost} Mana)</label>`).join("");
  const targetText = targets.length ? targets.map((target) => foundry.utils.escapeHTML(getTargetLabel(target))).join(", ") : game.i18n.localize("CMET.Spell.Targets.None");
  const targetChoices = candidateTokens.length ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Targets.Selected")}</legend>${candidateTokens.map((target) => `<label><input type="checkbox" data-spell-target="${target.document?.id ?? target.id}" ${targets.includes(target) ? "checked" : ""} />${foundry.utils.escapeHTML(getTargetLabel(target))}</label>`).join("")}</fieldset>` : `<p>${targetText}</p>`;
  const content = `<div class="cmet-spell-cast-dialog"><p><strong>${foundry.utils.escapeHTML(item.name)}</strong></p><p>${game.i18n.localize("CMET.Spell.Fields.ManaCost")}: <strong data-spell-total-cost>${initial.cost}</strong></p>${targetChoices}${upgrades ? `<fieldset><legend>${game.i18n.localize("CMET.Spell.Fields.Upgrades")}</legend>${upgrades}</fieldset>` : ""}<p>${game.i18n.localize("CMET.Spell.Chat.AttemptWarning")}</p></div>`;
  const { DialogV2 } = foundry.applications.api;
  const selection = await DialogV2.wait({
    window: { title: game.i18n.localize("CMET.Spell.Actions.Cast") },
    content,
    buttons: [
      { action: "cancel", label: game.i18n.localize("CMET.Hotbar.Actions.Cancel"), type: "button", callback: () => null },
      { action: "confirm", label: game.i18n.localize("CMET.Spell.Actions.Confirm"), type: "button", default: true, callback: (_event, button) => ({ selectedUpgrades: [...button.form.querySelectorAll("[data-spell-upgrade]")].map((input) => ({ id: input.dataset.spellUpgrade, applications: Number(input.value) || 0 })).filter(({ applications }) => applications > 0), targetTokens: [...button.form.querySelectorAll("[data-spell-target]:checked")].map((input) => candidateTokens.find((target) => (target.document?.id ?? target.id) === input.dataset.spellTarget)).filter(Boolean) }) }
    ]
  });
  if (!selection) return null;
  const selectedTargets = selection.targetTokens ?? targets;
  const targetValidation = validateSpellCast({ actor, item, selectedUpgrades: selection.selectedUpgrades, targetTokens: selectedTargets });
  if (!targetValidation.valid) {
    ui.notifications.warn(game.i18n.localize(`CMET.Spell.Notifications.${targetValidation.code}`));
    return null;
  }
  return runCastingRoll({ actor, item, validation: targetValidation, selectedUpgrades: selection.selectedUpgrades, targetTokens: selectedTargets });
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
    return { ...concentration, active: false, completed: true };
  }
  const instance = active.find((spell) => spell.id === concentration.instanceId);
  for (const targetId of instance?.targetIds ?? concentration.targets ?? []) {
    const target = findActorById(targetId);
    for (const effect of instance?.outcomes?.find?.((outcome) => outcome.targetId === targetId)?.effects ?? []) {
      if (effect.type === "conditionAdd" && getNamedCondition(target, effect.conditionKey)?.source === concentration.instanceId) await clearNamedCondition(target, effect.conditionKey);
    }
  }
  const remaining = active.filter((spell) => spell.id !== concentration.instanceId);
  if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, remaining);
  return { ...concentration, active: false, completed };
}

export async function handleSpellTurnEnd(combatant, { turnKey = currentTurnKey(combatant) } = {}) {
  const actor = combatant?.actor;
  const concentration = getActiveSpellConcentration(actor);
  let changed = false;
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
        for (const targetId of spell.targetIds ?? []) {
          const target = findActorById(targetId);
          for (const effect of spell.outcomes?.find?.((outcome) => outcome.targetId === targetId)?.effects ?? []) {
            if (effect.type === "conditionAdd" && getNamedCondition(target, effect.conditionKey)?.source === spell.id) await clearNamedCondition(target, effect.conditionKey);
          }
        }
        if (actor.setFlag) await actor.setFlag(FLAG_SCOPE(), ACTIVE_SPELLS_FLAG, active.filter((entry) => entry.id !== spell.id));
      }
      changed = true;
    }
  }
  return changed;
}

export function registerSpellCastingHooks() {
  Hooks.on("cmetSpellDamageTaken", async (actor) => {
    const concentration = getActiveSpellConcentration(actor);
    if (!concentration?.active) return;
    const result = await rollTargetDefense({ targetActor: actor, skillKey: "fortitude", castingResult: { success: true, degree: "normalSuccess", selectedRoll: 0 }, targetName: actor.name });
    if (!result?.success) await endConcentration(actor);
  });
}

export const SpellCastingService = Object.freeze({
  normalizeSpellMechanics,
  validateSpellTargets,
  calculateSpellManaCost,
  getSpellCombatant,
  getActiveSpellConcentration,
  resolveSpellCastingSkill,
  validateSpellCast,
  beginSpellAttempt,
  finishSpellAttempt,
  resolveDefenseConsequence,
  resolveSpellCast,
  openSpellCastingDialog,
  maintainConcentration,
  endConcentration,
  handleSpellTurnEnd
});
