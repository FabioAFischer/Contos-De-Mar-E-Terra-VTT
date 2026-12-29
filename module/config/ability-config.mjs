export const ABILITY_CATEGORIES = Object.freeze([
  { key: "origem", label: "CMET.Ability.Categories.Origem" },
  { key: "corpo", label: "CMET.Ability.Categories.Corpo" },
  { key: "armamento", label: "CMET.Ability.Categories.Armamento" },
  { key: "mistico", label: "CMET.Ability.Categories.Mistico" },
  { key: "social", label: "CMET.Ability.Categories.Social" },
  { key: "religiao", label: "CMET.Ability.Categories.Religiao" },
  { key: "tatica", label: "CMET.Ability.Categories.Tatica" },
  { key: "cosmico", label: "CMET.Ability.Categories.Cosmico" }
]);

export const ABILITY_ACTIVATION_TYPES = Object.freeze([
  { key: "ativa", label: "CMET.Ability.Activation.Active" },
  { key: "passiva", label: "CMET.Ability.Activation.Passive" },
  { key: "reativa", label: "CMET.Ability.Activation.Reactive" }
]);

export const COMMON_ABILITY_OPERATION_TYPES = Object.freeze([
  { key: "effectRoll", label: "CMET.Ability.Resolutions.Types.EffectRoll" },
  { key: "damage", label: "CMET.Ability.Resolutions.Types.Damage" },
  { key: "resource", label: "CMET.Ability.Resolutions.Types.Resource" },
  { key: "damageReduction", label: "CMET.Ability.Resolutions.Types.DamageReduction" },
  { key: "movement", label: "CMET.Ability.Resolutions.Types.Movement" },
  { key: "conditionAdd", label: "CMET.Ability.Resolutions.Types.ConditionAdd" },
  { key: "conditionRemove", label: "CMET.Ability.Resolutions.Types.ConditionRemove" },
  { key: "manual", label: "CMET.Ability.Resolutions.Types.Manual" }
]);

export const COMMON_ABILITY_TARGET_MODES = Object.freeze([
  { key: "self", label: "CMET.Ability.Resolutions.Targets.Self" },
  { key: "selected", label: "CMET.Ability.Resolutions.Targets.Selected" }
]);

export const COMMON_ABILITY_MOVEMENT_DIRECTIONS = Object.freeze([
  { key: "toward", label: "CMET.Ability.Resolutions.MovementDirections.Toward" },
  { key: "away", label: "CMET.Ability.Resolutions.MovementDirections.Away" },
  { key: "manual", label: "CMET.Ability.Resolutions.MovementDirections.Manual" }
]);

export const COMMON_ABILITY_MOVEMENT_TARGET_MODES = Object.freeze([
  { key: "self", label: "CMET.Ability.Resolutions.Targets.Self" },
  { key: "selected", label: "CMET.Ability.Resolutions.Targets.Selected" },
  { key: "manual", label: "CMET.Ability.Resolutions.Targets.Manual" }
]);

export const COMMON_ABILITY_MOVEMENT_KINDS = Object.freeze([
  { key: "voluntary", label: "CMET.Ability.Resolutions.MovementKinds.Voluntary" },
  { key: "forced", label: "CMET.Ability.Resolutions.MovementKinds.Forced" }
]);

export const COMMON_ABILITY_RESOURCE_KEYS = Object.freeze([
  { key: "vida", label: "CMET.Ability.Resolutions.Resources.Health" },
  { key: "mana", label: "CMET.Ability.Resolutions.Resources.Mana" },
  { key: "sanidade", label: "CMET.Ability.Resolutions.Resources.Sanity" }
]);

export const COMMON_ABILITY_RESOURCE_DIRECTIONS = Object.freeze([
  { key: "recover", label: "CMET.Ability.Resolutions.Directions.Recover" },
  { key: "spend", label: "CMET.Ability.Resolutions.Directions.Spend" }
]);
