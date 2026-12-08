import { DAMAGE_NATURES, DAMAGE_TYPES } from "./weapon-config.mjs";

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

export const SPELL_OPERATION_TYPES = Object.freeze([
  { key: "damage", label: "CMET.Spell.Operations.Damage" },
  { key: "heal", label: "CMET.Spell.Operations.Heal" },
  { key: "conditionAdd", label: "CMET.Spell.Operations.AddCondition" },
  { key: "conditionRemove", label: "CMET.Spell.Operations.RemoveCondition" },
  { key: "manual", label: "CMET.Spell.Operations.Manual" },
  { key: "resource", label: "CMET.Spell.Operations.Resource" },
  { key: "modifier", label: "CMET.Spell.Operations.Modifier" },
  { key: "barrier", label: "CMET.Spell.Operations.Barrier" },
  { key: "summon", label: "CMET.Spell.Operations.Summon" }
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
  conditionKey: "",
  propertyKey: "",
  modifierValue: 0,
  duration: "",
  description: ""
});

export function createSpellEffect(overrides = {}) {
  return { ...SPELL_DEFAULT_EFFECT, id: foundry.utils.randomID(), ...overrides };
}

export function getSpellOperationLabel(type) {
  return SPELL_OPERATION_TYPES.find((entry) => entry.key === type)?.label ?? "CMET.Spell.Operations.Manual";
}
