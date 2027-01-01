import {
  ABILITY_ACTIVATION_TYPES,
  COMMON_ABILITY_MOVEMENT_DIRECTIONS,
  COMMON_ABILITY_MOVEMENT_KINDS,
  COMMON_ABILITY_MOVEMENT_TARGET_MODES,
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_ATTACK_TYPES,
  COMMON_ABILITY_ATTACK_MODES,
  COMMON_ABILITY_TEST_TYPES,
  COMMON_ABILITY_TEST_ACTORS,
  COMMON_ABILITY_TEST_METHODS,
  COMMON_ABILITY_TEST_ACTION_COST_MODES,
  COMMON_ABILITY_MODIFIER_MODES,
  COMMON_ABILITY_MODIFIER_CONTEXTS,
  COMMON_ABILITY_MODIFIER_EXPIRIES,
  COMMON_ABILITY_TRIGGERS,
  COMMON_ABILITY_RELATIONS,
  COMMON_ABILITY_AREA_ORIGINS,
  COMMON_ABILITY_DURATION_UNITS,
  COMMON_ABILITY_USE_RESETS,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_TARGET_MODES
} from "../../config/ability-config.mjs";
import { CONDITION_DEFINITIONS } from "../../config/condition-config.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../../config/armor-config.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES, WEAPON_COMBAT_SKILLS } from "../../config/weapon-config.mjs";
import { ATTRIBUTE_DEFINITIONS } from "../../config/constants.mjs";
import { migrateCommonAbilityUpgradeState, migrateLegacyAbilityMetadata } from "./habilidade-migration.mjs";

const { ArrayField, BooleanField, NumberField, SchemaField, StringField } = foundry.data.fields;
const { TypeDataModel } = foundry.abstract;

const text = (initial = "") => new StringField({ initial, blank: true });
const id = () => new StringField({ initial: () => foundry.utils.randomID(), blank: true });
const SKILL_KEYS = ATTRIBUTE_DEFINITIONS.flatMap(({ skills }) => skills);

const createManualResolution = () => new SchemaField({
  id: id(),
  name: text(),
  type: new StringField({ initial: "manual", choices: COMMON_ABILITY_OPERATION_TYPES.map(({ key }) => key) }),
  executionGroup: text(),
  requiresAcquiredUpgrade: new BooleanField({ initial: false }),
  upgradeId: text(),
  replacesOperationId: text(),
  choiceKey: text(),
  choiceField: text(),
  trigger: new StringField({ initial: "activation", choices: COMMON_ABILITY_TRIGGERS.map(({ key }) => key) }),
  maxUses: new NumberField({ initial: 0, min: 0, integer: true }),
  usesReset: new StringField({ initial: "never", choices: COMMON_ABILITY_USE_RESETS.map(({ key }) => key) }),
  formula: text(),
  amount: new NumberField({ initial: 0, integer: true }),
  nature: new StringField({ initial: "physical", choices: DAMAGE_NATURES.map(({ key }) => key) }),
  damageType: new StringField({ initial: "impacto", choices: DAMAGE_TYPES.map(({ key }) => key) }),
  resourceKey: new StringField({ initial: "vida", choices: COMMON_ABILITY_RESOURCE_KEYS.map(({ key }) => key) }),
  direction: new StringField({ initial: "recover", choices: COMMON_ABILITY_RESOURCE_DIRECTIONS.map(({ key }) => key) }),
  reductionCharacteristic: new StringField({ initial: "encouracado", choices: Object.keys(ARMOR_REDUCTION_RULES) }),
  reductionValue: new NumberField({ initial: 0, min: 0, integer: true }),
  reductionTarget: new StringField({ initial: "", blank: true, choices: ["", ...ARMOR_ELEMENTS.map(({ key }) => key)] }),
  targetMode: new StringField({ initial: "self", choices: [...new Set([...COMMON_ABILITY_TARGET_MODES, ...COMMON_ABILITY_MOVEMENT_TARGET_MODES].map(({ key }) => key))] }),
  targetRelation: new StringField({ initial: "any", choices: COMMON_ABILITY_RELATIONS.map(({ key }) => key) }),
  targetRange: new NumberField({ initial: 0, min: 0, integer: true }),
  targetCount: new NumberField({ initial: 0, min: 0, integer: true }),
  targetActorTypes: text(),
  targetExcludeSelf: new BooleanField({ initial: false }),
  areaRadius: new NumberField({ initial: 0, min: 0, integer: true }),
  areaOrigin: new StringField({ initial: "user", choices: COMMON_ABILITY_AREA_ORIGINS.map(({ key }) => key) }),
  modifierSkill: new StringField({ initial: "", blank: true, choices: ["", ...SKILL_KEYS] }),
  modifierMode: new StringField({ initial: "add", choices: COMMON_ABILITY_MODIFIER_MODES.map(({ key }) => key) }),
  modifierContext: new StringField({ initial: "all", choices: COMMON_ABILITY_MODIFIER_CONTEXTS.map(({ key }) => key) }),
  modifierValue: new NumberField({ initial: 0, integer: true }),
  modifierSourceId: text(),
  modifierIncrement: new NumberField({ initial: 0, min: 0, integer: true }),
  modifierCap: new NumberField({ initial: 0, min: 0, integer: true }),
  modifierExpiry: new StringField({ initial: "", blank: true, choices: ["", ...COMMON_ABILITY_MODIFIER_EXPIRIES.map(({ key }) => key)] }),
  durationUnit: new StringField({ initial: "turns", choices: COMMON_ABILITY_DURATION_UNITS.map(({ key }) => key) }),
  durationValue: new NumberField({ initial: 0, min: 0, integer: true }),
  attackType: new StringField({ initial: "weapon", choices: COMMON_ABILITY_ATTACK_TYPES.map(({ key }) => key) }),
  attackItemId: text(),
  attackSkill: new StringField({ initial: "corpoACorpo", choices: WEAPON_COMBAT_SKILLS.map(({ key }) => key) }),
  attackDamageFormula: text(),
  attackMode: new StringField({ initial: "normal", choices: COMMON_ABILITY_ATTACK_MODES.map(({ key }) => key) }),
  conditionKey: new StringField({ initial: "", blank: true, choices: ["", ...CONDITION_DEFINITIONS.map(({ key }) => key)] }),
  stage: text(),
  region: text(),
  fearOrigin: text(),
  grappler: text(),
  uses: new NumberField({ initial: 0, min: 0, integer: true }),
  durationTurns: new NumberField({ initial: 0, min: 0, integer: true }),
  movementSpaces: new NumberField({ initial: 0, min: 0, integer: true }),
  movementDirection: new StringField({ initial: "manual", choices: COMMON_ABILITY_MOVEMENT_DIRECTIONS.map(({ key }) => key) }),
  movementKind: new StringField({ initial: "voluntary", choices: COMMON_ABILITY_MOVEMENT_KINDS.map(({ key }) => key) }),
  movementCheckRequired: new BooleanField({ initial: false }),
  movementCheckDescription: text(),
  confirmBeforeExecution: new BooleanField({ initial: false }),
  description: text()
});

const createUpgradeDefinition = () => new SchemaField({
  id: id(),
  name: text(),
  description: text(),
  costText: text(),
  requirements: text()
});

const createUpgradeChoice = () => new SchemaField({
  id: id(),
  upgradeId: text(),
  key: text(),
  label: text(),
  value: text()
});

const createTestStep = () => new SchemaField({
  id: id(),
  name: text(),
  sequence: new NumberField({ initial: 1, min: 1, integer: true }),
  trigger: new StringField({ initial: "activation", choices: COMMON_ABILITY_TRIGGERS.map(({ key }) => key) }),
  type: new StringField({ initial: "skill", choices: ["skill", "resistance", "opposed", "attribute"] }),
  actorMode: new StringField({ initial: "user", choices: ["user", "target", "eachTarget"] }),
  skillKey: new StringField({ initial: "", blank: true, choices: ["", ...SKILL_KEYS] }),
  attributeKey: new StringField({ initial: "", blank: true, choices: ["", "fisico", "combate", "magia", "mental", "social"] }),
  modifier: new NumberField({ initial: 0, integer: true }),
  opposedSkill: new StringField({ initial: "", blank: true, choices: ["", ...SKILL_KEYS] }),
  conditionStepId: text(),
  conditionResult: new StringField({ initial: "success", choices: ["success", "failure"] }),
  resultMode: new StringField({ initial: "success", choices: ["success", "failure"] }),
  successGroup: text(),
  failureGroup: text()
});

export class HabilidadeData extends TypeDataModel {
  static defineSchema() {
    return {
      category: new StringField({ initial: "", blank: true }),
      activationType: new StringField({ initial: "ativa", blank: true, choices: ABILITY_ACTIVATION_TYPES.map(({ key }) => key) }),
      active: new BooleanField({ initial: false }),
      manualResolutions: new ArrayField(createManualResolution(), { initial: [] }),
      upgradeDefinitions: new ArrayField(createUpgradeDefinition(), { initial: [] }),
      acquiredUpgradeIds: new ArrayField(new StringField({ initial: "", blank: true }), { initial: [] }),
      upgradeChoices: new ArrayField(createUpgradeChoice(), { initial: [] }),
      rollSkill: new StringField({ initial: "", blank: true }),
      testType: new StringField({ initial: "manual", choices: COMMON_ABILITY_TEST_TYPES.map(({ key }) => key) }),
      testActorMode: new StringField({ initial: "user", choices: COMMON_ABILITY_TEST_ACTORS.map(({ key }) => key) }),
      testResolutionMode: new StringField({ initial: "fixed", choices: COMMON_ABILITY_TEST_METHODS.map(({ key }) => key) }),
      testModifier: new NumberField({ initial: 0, integer: true }),
      testActionCost: new NumberField({ initial: 0, min: 0, integer: true }),
      testActionCostMode: new StringField({ initial: "current", choices: COMMON_ABILITY_TEST_ACTION_COST_MODES.map(({ key }) => key) }),
      testOpposedSkill: new StringField({ initial: "", blank: true, choices: ["", ...SKILL_KEYS] }),
      testSuccessGroup: text(),
      testFailureGroup: text(),
      testSteps: new ArrayField(createTestStep(), { initial: [] }),
      path: new StringField({ initial: "", blank: true }),
      cost: new NumberField({ initial: 0, min: 0, integer: true }),
      requirements: new StringField({ initial: "", blank: true }),
      description: new StringField({ initial: "", blank: true }),
      effect: new StringField({ initial: "", blank: true }),
      upgrade: new StringField({ initial: "", blank: true })
    };
  }

  static migrateData(source) {
    const migrated = migrateLegacyAbilityMetadata(source, super.migrateData(source));
    return migrateCommonAbilityUpgradeState(source, migrated);
  }
}
