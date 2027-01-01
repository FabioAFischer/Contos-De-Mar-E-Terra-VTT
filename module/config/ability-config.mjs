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
  { key: "", label: "CMET.Ability.Activation.Unspecified" },
  { key: "ativa", label: "CMET.Ability.Activation.Active" },
  { key: "passiva", label: "CMET.Ability.Activation.Passive" },
  { key: "reativa", label: "CMET.Ability.Activation.Reactive" }
]);

export const COMMON_ABILITY_OPERATION_TYPES = Object.freeze([
  { key: "effectRoll", label: "CMET.Ability.Resolutions.Types.EffectRoll" },
  { key: "damage", label: "CMET.Ability.Resolutions.Types.Damage" },
  { key: "resource", label: "CMET.Ability.Resolutions.Types.Resource" },
  { key: "damageReduction", label: "CMET.Ability.Resolutions.Types.DamageReduction" },
  { key: "modifier", label: "CMET.Ability.Resolutions.Types.Modifier" },
  { key: "attack", label: "CMET.Ability.Resolutions.Types.Attack" },
  { key: "movement", label: "CMET.Ability.Resolutions.Types.Movement" },
  { key: "conditionAdd", label: "CMET.Ability.Resolutions.Types.ConditionAdd" },
  { key: "conditionRemove", label: "CMET.Ability.Resolutions.Types.ConditionRemove" },
  { key: "manual", label: "CMET.Ability.Resolutions.Types.Manual" }
]);

export const COMMON_ABILITY_TARGET_MODES = Object.freeze([
  { key: "self", label: "CMET.Ability.Resolutions.Targets.Self" },
  { key: "selected", label: "CMET.Ability.Resolutions.Targets.Selected" },
  { key: "multiple", label: "CMET.Ability.Resolutions.Targets.Multiple" },
  { key: "area", label: "CMET.Ability.Resolutions.Targets.Area" },
  { key: "manual", label: "CMET.Ability.Resolutions.Targets.Manual" },
  { key: "eventTargets", label: "CMET.Ability.Resolutions.Targets.EventTargets" }
]);

export const COMMON_ABILITY_ATTACK_TYPES = Object.freeze([
  { key: "weapon", label: "CMET.Ability.Resolutions.AttackTypes.Weapon" },
  { key: "natural", label: "CMET.Ability.Resolutions.AttackTypes.Natural" }
]);

export const COMMON_ABILITY_ATTACK_MODES = Object.freeze([
  { key: "normal", label: "CMET.Ability.Resolutions.AttackModes.normal" },
  { key: "pull", label: "CMET.Ability.Resolutions.AttackModes.pull" },
  { key: "golpeDeRetaguarda", label: "CMET.Ability.Resolutions.AttackModes.golpeDeRetaguarda" }
]);

export const COMMON_ABILITY_TEST_TYPES = Object.freeze([
  { key: "manual", label: "CMET.Ability.Tests.Types.Manual" },
  { key: "skill", label: "CMET.Ability.Tests.Types.Skill" },
  { key: "resistance", label: "CMET.Ability.Tests.Types.Resistance" },
  { key: "opposed", label: "CMET.Ability.Tests.Types.Opposed" }
]);

export const COMMON_ABILITY_TEST_ACTORS = Object.freeze([
  { key: "user", label: "CMET.Ability.Tests.User" },
  { key: "target", label: "CMET.Ability.Tests.Target" }
]);

export const COMMON_ABILITY_TEST_METHODS = Object.freeze([
  { key: "fixed", label: "CMET.Ability.Tests.Methods.Fixed" },
  { key: "opposed", label: "CMET.Ability.Tests.Methods.Opposed" }
]);

export const COMMON_ABILITY_TEST_ACTION_COST_MODES = Object.freeze([
  { key: "current", label: "CMET.Ability.Tests.ActionCostModes.Current" },
  { key: "reserved", label: "CMET.Ability.Tests.ActionCostModes.Reserved" }
]);

export const COMMON_ABILITY_MODIFIER_MODES = Object.freeze([
  { key: "add", label: "CMET.Ability.Resolutions.ModifierModes.Numeric" },
  { key: "advantage", label: "CMET.Ability.Resolutions.ModifierModes.Advantage" },
  { key: "disadvantage", label: "CMET.Ability.Resolutions.ModifierModes.Disadvantage" }
]);

export const COMMON_ABILITY_MODIFIER_CONTEXTS = Object.freeze([
  { key: "all", label: "CMET.Ability.Resolutions.ModifierContexts.AllRolls" },
  { key: "attack", label: "CMET.Ability.Resolutions.ModifierContexts.Attacks" }
]);

export const COMMON_ABILITY_MODIFIER_EXPIRIES = Object.freeze([
  { key: "ownerTurnStart", label: "CMET.Ability.Resolutions.ModifierExpiries.OwnerTurnStart" }
]);

export const COMMON_ABILITY_TRIGGERS = Object.freeze([
  { key: "activation", label: "CMET.Ability.Resolutions.Triggers.Activation" },
  { key: "combatStart", label: "CMET.Ability.Resolutions.Triggers.CombatStart" },
  { key: "turnStart", label: "CMET.Ability.Resolutions.Triggers.TurnStart" },
  { key: "roundStart", label: "CMET.Ability.Resolutions.Triggers.RoundStart" },
  { key: "turnEnd", label: "CMET.Ability.Resolutions.Triggers.TurnEnd" },
  { key: "attackHit", label: "CMET.Ability.Resolutions.Triggers.AttackHit" },
  { key: "attackMiss", label: "CMET.Ability.Resolutions.Triggers.AttackMiss" },
  { key: "defenseBlockWon", label: "CMET.Ability.Resolutions.Triggers.DefenseBlockWon" },
  { key: "defenseBlockLost", label: "CMET.Ability.Resolutions.Triggers.DefenseBlockLost" },
  { key: "defenseDodgeWon", label: "CMET.Ability.Resolutions.Triggers.DefenseDodgeWon" },
  { key: "defenseDodgeLost", label: "CMET.Ability.Resolutions.Triggers.DefenseDodgeLost" },
  { key: "tokenMoved", label: "CMET.Ability.Resolutions.Triggers.TokenMoved" },
  { key: "targetSelected", label: "CMET.Ability.Resolutions.Triggers.TargetSelected" },
  { key: "reaction", label: "CMET.Ability.Resolutions.Triggers.Reaction" }
]);

export const COMMON_ABILITY_USE_RESETS = Object.freeze([
  { key: "never", label: "CMET.Ability.Resolutions.UseResets.Never" },
  { key: "turnStart", label: "CMET.Ability.Resolutions.UseResets.TurnStart" },
  { key: "roundStart", label: "CMET.Ability.Resolutions.UseResets.RoundStart" },
  { key: "combatStart", label: "CMET.Ability.Resolutions.UseResets.CombatStart" }
]);

export const COMMON_ABILITY_RELATIONS = Object.freeze([
  { key: "any", label: "CMET.Ability.Resolutions.Relations.Any" },
  { key: "self", label: "CMET.Ability.Resolutions.Relations.Self" },
  { key: "ally", label: "CMET.Ability.Resolutions.Relations.Ally" },
  { key: "enemy", label: "CMET.Ability.Resolutions.Relations.Enemy" }
]);

export const COMMON_ABILITY_AREA_ORIGINS = Object.freeze([
  { key: "user", label: "CMET.Ability.Resolutions.AreaOrigins.User" },
  { key: "selected", label: "CMET.Ability.Resolutions.AreaOrigins.Selected" },
  { key: "eventTarget", label: "CMET.Ability.Resolutions.AreaOrigins.EventTarget" }
]);

export const COMMON_ABILITY_DURATION_UNITS = Object.freeze([
  { key: "turns", label: "CMET.Spell.DurationUnits.Turns" },
  { key: "rounds", label: "CMET.Spell.DurationUnits.Rounds" },
  { key: "minutes", label: "CMET.Spell.DurationUnits.Minutes" },
  { key: "hours", label: "CMET.Spell.DurationUnits.Hours" },
  { key: "special", label: "CMET.Spell.DurationUnits.Special" }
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
