import {
  ABILITY_ACTIVATION_TYPES,
  COMMON_ABILITY_MOVEMENT_DIRECTIONS,
  COMMON_ABILITY_MOVEMENT_KINDS,
  COMMON_ABILITY_MOVEMENT_TARGET_MODES,
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_TARGET_MODES
} from "../../config/ability-config.mjs";
import { CONDITION_DEFINITIONS } from "../../config/condition-config.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../../config/armor-config.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES } from "../../config/weapon-config.mjs";

const { ArrayField, BooleanField, NumberField, SchemaField, StringField } = foundry.data.fields;
const { TypeDataModel } = foundry.abstract;

const text = (initial = "") => new StringField({ initial, blank: true });
const id = () => new StringField({ initial: () => foundry.utils.randomID(), blank: true });

const createManualResolution = () => new SchemaField({
  id: id(),
  name: text(),
  type: new StringField({ initial: "manual", choices: COMMON_ABILITY_OPERATION_TYPES.map(({ key }) => key) }),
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
  description: text()
});

export class HabilidadeData extends TypeDataModel {
  static defineSchema() {
    return {
      category: new StringField({ initial: "", blank: true }),
      activationType: new StringField({ initial: "ativa", choices: ABILITY_ACTIVATION_TYPES.map(({ key }) => key) }),
      active: new BooleanField({ initial: false }),
      manualResolutions: new ArrayField(createManualResolution(), { initial: [] }),
      rollSkill: new StringField({ initial: "", blank: true }),
      path: new StringField({ initial: "", blank: true }),
      cost: new NumberField({ initial: 0, min: 0, integer: true }),
      requirements: new StringField({ initial: "", blank: true }),
      description: new StringField({ initial: "", blank: true }),
      effect: new StringField({ initial: "", blank: true }),
      upgrade: new StringField({ initial: "", blank: true })
    };
  }
}
