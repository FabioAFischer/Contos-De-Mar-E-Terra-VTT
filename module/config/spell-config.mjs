import { DAMAGE_NATURES, DAMAGE_TYPES } from "./weapon-config.mjs";
import { ARMOR_REDUCTION_RULES } from "./armor-config.mjs";
import { ATTRIBUTE_DEFINITIONS, SKILL_LABELS } from "./constants.mjs";

export const SPELL_TARGET_TYPES = Object.freeze([
  { key: "self", label: "CMET.Spell.TargetTypes.Self" },
  { key: "single", label: "CMET.Spell.TargetTypes.Single" },
  { key: "multiple", label: "CMET.Spell.TargetTypes.Multiple" },
  { key: "area", label: "CMET.Spell.TargetTypes.Area" },
  { key: "point", label: "CMET.Spell.TargetTypes.Point" },
  { key: "manual", label: "CMET.Spell.TargetTypes.Manual" }
]);

export const SPELL_TARGET_RELATIONS = Object.freeze([
  { key: "any", label: "CMET.Spell.Relations.Any" },
  { key: "self", label: "CMET.Spell.Relations.Self" },
  { key: "ally", label: "CMET.Spell.Relations.Ally" },
  { key: "enemy", label: "CMET.Spell.Relations.Enemy" },
  { key: "object", label: "CMET.Spell.Relations.Object" },
  { key: "manual", label: "CMET.Spell.Relations.Manual" }
]);

export const SPELL_RANGE_MODES = Object.freeze([
  { key: "self", label: "CMET.Spell.RangeModes.Self" },
  { key: "touch", label: "CMET.Spell.RangeModes.Touch" },
  { key: "distance", label: "CMET.Spell.RangeModes.Distance" },
  { key: "special", label: "CMET.Spell.RangeModes.Special" }
]);

export const SPELL_DURATION_UNITS = Object.freeze([
  { key: "instant", label: "CMET.Spell.DurationUnits.Instant" },
  { key: "turns", label: "CMET.Spell.DurationUnits.Turns" },
  { key: "rounds", label: "CMET.Spell.DurationUnits.Rounds" },
  { key: "minutes", label: "CMET.Spell.DurationUnits.Minutes" },
  { key: "hours", label: "CMET.Spell.DurationUnits.Hours" },
  { key: "special", label: "CMET.Spell.DurationUnits.Special" }
]);

export const SPELL_AREA_SHAPES = Object.freeze([
  { key: "radius", label: "CMET.Spell.AreaShapes.Radius" },
  { key: "cone", label: "CMET.Spell.AreaShapes.Cone" },
  { key: "line", label: "CMET.Spell.AreaShapes.Line" },
  { key: "template", label: "CMET.Spell.AreaShapes.Template" }
]);

export const SPELL_AREA_ORIGINS = Object.freeze([
  { key: "caster", label: "CMET.Spell.AreaOrigins.Caster" },
  { key: "point", label: "CMET.Spell.AreaOrigins.Point" }
]);

export const SPELL_AREA_ATTACHMENTS = Object.freeze([
  { key: "fixed", label: "CMET.Spell.AreaAttachments.Fixed" },
  { key: "caster", label: "CMET.Spell.AreaAttachments.Caster" }
]);

export const SPELL_BARRIER_ABSORPTION_CHANNELS = Object.freeze([
  { key: "nature", label: "CMET.Spell.BarrierChannels.Nature" },
  { key: "type", label: "CMET.Spell.BarrierChannels.Type" }
]);

export const SPELL_BARRIER_STACKING = Object.freeze([
  { key: "preserve", label: "CMET.Spell.BarrierStacking.Preserve" },
  { key: "stack", label: "CMET.Spell.BarrierStacking.Stack" }
]);

export const SPELL_DEFENSE_TYPES = Object.freeze([
  { key: "none", label: "CMET.Spell.Defenses.None" },
  { key: "esquivar", label: "CMET.Skills.esquivar" },
  { key: "bloquear", label: "CMET.Skills.bloquear" },
  { key: "choice", label: "CMET.Spell.Defenses.DodgeOrBlock" },
  { key: "fortitude", label: "CMET.Skills.fortitude" },
  { key: "vontade", label: "CMET.Skills.vontade" },
  { key: "skill", label: "CMET.Spell.Defenses.OtherSkill" },
  { key: "manual", label: "CMET.Spell.Defenses.Manual" }
]);

export const SPELL_DEFENSE_OUTCOMES = Object.freeze([
  { key: "avoid", label: "CMET.Spell.DefenseOutcomes.Avoid" },
  { key: "halfDamage", label: "CMET.Spell.DefenseOutcomes.HalfDamage" },
  { key: "partial", label: "CMET.Spell.DefenseOutcomes.Partial" },
  { key: "secondary", label: "CMET.Spell.DefenseOutcomes.AvoidSecondary" },
  { key: "manual", label: "CMET.Spell.DefenseOutcomes.Manual" }
]);

export const SPELL_TEST_TIMINGS = Object.freeze([
  { key: "onCast", label: "CMET.Spell.TestTimings.OnCast" },
  { key: "turnStart", label: "CMET.Spell.TestTimings.TurnStart" },
  { key: "movementAttempt", label: "CMET.Spell.TestTimings.MovementAttempt" },
  { key: "attack", label: "CMET.Spell.TestTimings.Attack" },
  { key: "observation", label: "CMET.Spell.TestTimings.Observation" },
  { key: "otherEvent", label: "CMET.Spell.TestTimings.OtherEvent" }
]);

export const SPELL_TEST_ROLLERS = Object.freeze([
  { key: "caster", label: "CMET.Spell.TestRollers.Caster" },
  { key: "target", label: "CMET.Spell.TestRollers.Target" },
  { key: "eachTarget", label: "CMET.Spell.TestRollers.EachTarget" },
  { key: "observer", label: "CMET.Spell.TestRollers.Observer" },
  { key: "attacker", label: "CMET.Spell.TestRollers.Attacker" },
  { key: "manual", label: "CMET.Spell.TestRollers.Manual" }
]);

export const SPELL_TEST_KINDS = Object.freeze([
  { key: "skill", label: "CMET.Spell.TestKinds.Skill" },
  { key: "attribute", label: "CMET.Spell.TestKinds.Attribute" },
  { key: "fixedThreshold", label: "CMET.Spell.TestKinds.FixedThreshold" },
  { key: "unmapped", label: "CMET.Spell.TestKinds.Unmapped" }
]);

export const SPELL_ROLL_KINDS = Object.freeze([
  { key: "damage", label: "CMET.Spell.RollKinds.Damage" },
  { key: "healing", label: "CMET.Spell.RollKinds.Healing" },
  { key: "quantity", label: "CMET.Spell.RollKinds.Quantity" },
  { key: "other", label: "CMET.Spell.RollKinds.Other" }
]);

export const SPELL_OPERATION_TYPES = Object.freeze([
  { key: "damage", label: "CMET.Spell.Operations.Damage" },
  { key: "heal", label: "CMET.Spell.Operations.Heal" },
  { key: "conditionAdd", label: "CMET.Spell.Operations.AddCondition" },
  { key: "conditionRemove", label: "CMET.Spell.Operations.RemoveCondition" },
  { key: "manual", label: "CMET.Spell.Operations.Manual" },
  { key: "resource", label: "CMET.Spell.Operations.Resource" },
  { key: "modifier", label: "CMET.Spell.Operations.Modifier" },
  { key: "armorReduction", label: "CMET.Spell.Operations.ArmorReduction" },
  { key: "evasion", label: "CMET.Spell.Operations.Evasion" },
  { key: "counterspell", label: "CMET.Spell.Operations.Counterspell" },
  { key: "barrier", label: "CMET.Spell.Operations.Barrier" },
  { key: "summon", label: "CMET.Spell.Operations.Summon" },
  { key: "guardian", label: "CMET.Spell.Operations.Guardian" },
  { key: "threshold", label: "CMET.Spell.Operations.Threshold" },
  { key: "redirectRift", label: "CMET.Spell.Operations.RedirectRift" },
  { key: "inertiaSphere", label: "CMET.Spell.Operations.InertiaSphere" },
  { key: "silentVeil", label: "CMET.Spell.Operations.SilentVeil" }
]);

export const SPELL_SUMMON_PLACEMENTS = Object.freeze([
  { key: "casterAdjacent", label: "CMET.Spell.Summons.Placements.CasterAdjacent" },
  { key: "point", label: "CMET.Spell.Summons.Placements.Point" }
]);

export const SPELL_SUMMON_MOBILITIES = Object.freeze([
  { key: "fixed", label: "CMET.Spell.Summons.Mobility.Fixed" },
  { key: "mobile", label: "CMET.Spell.Summons.Mobility.Mobile" }
]);

export const SPELL_SUMMON_TRIGGERS = Object.freeze([
  { key: "turnStart", label: "CMET.Spell.Summons.Triggers.TurnStart" }
]);

/** Mechanical properties that a spell modifier is allowed to affect. */
export const SPELL_MODIFIER_PROPERTIES = Object.freeze([
  ...Object.entries(ARMOR_REDUCTION_RULES).map(([key, rule]) => ({
    key: `damageReduction.${key}`,
    label: rule.label,
    characteristic: key,
    channel: rule.channel,
    targetRequired: rule.targetRequired === true
  })),
  ...ATTRIBUTE_DEFINITIONS.flatMap(({ skills }) => skills.map((skillKey) => ({
    key: `skill.${skillKey}`,
    label: SKILL_LABELS[skillKey] ?? skillKey,
    characteristic: "skill",
    channel: "skill",
    target: skillKey,
    abilityOnly: true
  })))
]);

export const SPELL_MODIFIER_OPERATIONS = Object.freeze([
  { key: "add", label: "CMET.Spell.ModifierOperations.Add" }
]);

export const SPELL_DAMAGE_NATURES = DAMAGE_NATURES;
export const SPELL_DAMAGE_TYPES = DAMAGE_TYPES;

export const SPELL_DEFAULT_EFFECT = Object.freeze({
  id: "",
  name: "",
  type: "manual",
  formula: "",
  nature: "magical",
  damageType: "fogo",
  amount: 0,
  periodic: false,
  conditionKey: "",
  conditionStage: "",
  conditionRegion: "",
  conditionOrigin: "",
  conditionGrappler: "",
  conditionUses: 0,
  propertyKey: "",
  modifierOperation: "add",
  modifierTarget: "",
  modifierValue: 0,
  armorReduction: {
    firstProperty: "",
    firstValue: 6,
    firstTarget: "",
    secondProperty: "",
    secondValue: 5,
    secondTarget: ""
  },
  evasion: { maxDistance: 2 },
  counterspell: { baseLimit: 8, upgradeCost: 4, limitIncrease: 3, range: 6 },
  guardian: { modelUuid: "", modelName: "", absorption: 25, attackFormula: "2d6", attackDamageType: "radiante", attackNature: "magical" },
  threshold: { radius: 4, crossingFormula: "1d6", crossingDamageTypeEntering: "fogo", crossingDamageTypeLeaving: "frio", blockedDamageTypes: ["fogo", "frio"] },
  redirectRift: { redirectRange: 4, physicalOnly: true, enemyOnly: true },
  inertiaSphere: { diameter: 3, movementLimit: 1, exitDefense: "esquivar", pullSpaces: 1 },
  silentVeil: { charges: 1, advantageSkill: "vontade", mentalTypes: ["encantamento", "ilusao"] },
  duration: "",
  barrierStacking: "preserve",
  removeOnZero: true,
  description: ""
});

export function createSpellEffect(overrides = {}) {
  return { ...SPELL_DEFAULT_EFFECT, id: foundry.utils.randomID(), ...overrides };
}

export function getSpellOperationLabel(type) {
  return SPELL_OPERATION_TYPES.find((entry) => entry.key === type)?.label ?? "CMET.Spell.Operations.Manual";
}
