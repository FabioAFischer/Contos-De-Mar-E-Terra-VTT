import { ATTRIBUTE_DEFINITIONS } from "../../config/constants.mjs";
import { SPELL_AREA_SHAPES, SPELL_DEFENSE_OUTCOMES, SPELL_DEFENSE_TYPES, SPELL_OPERATION_TYPES, SPELL_TARGET_TYPES, SPELL_TARGET_RELATIONS, SPELL_RANGE_MODES, SPELL_DURATION_UNITS, SPELL_DAMAGE_NATURES, SPELL_DAMAGE_TYPES } from "../../config/spell-config.mjs";

const { ArrayField, BooleanField, NumberField, SchemaField, StringField } = foundry.data.fields;
const { TypeDataModel } = foundry.abstract;
const magicSchools = ATTRIBUTE_DEFINITIONS.find(({ key }) => key === "magia").skills;
const values = (entries) => entries.map(({ key }) => key);

function effectSchema() {
  return new SchemaField({
    id: new StringField({ initial: "", blank: true }),
    name: new StringField({ initial: "", blank: true }),
    type: new StringField({ initial: "manual", choices: values(SPELL_OPERATION_TYPES) }),
    formula: new StringField({ initial: "", blank: true }),
    nature: new StringField({ initial: "magical", choices: values(SPELL_DAMAGE_NATURES) }),
    damageType: new StringField({ initial: "fogo", choices: values(SPELL_DAMAGE_TYPES) }),
    amount: new NumberField({ initial: 0, min: 0 }),
    conditionKey: new StringField({ initial: "", blank: true }),
    propertyKey: new StringField({ initial: "", blank: true }),
    modifierValue: new NumberField({ initial: 0 }),
    duration: new StringField({ initial: "", blank: true }),
    periodic: new BooleanField({ initial: false }),
    testSkillKey: new StringField({ initial: "", blank: true }),
    failureConditionKey: new StringField({ initial: "", blank: true }),
    description: new StringField({ initial: "", blank: true })
  });
}

function effectsField() {
  return new ArrayField(effectSchema(), { initial: [] });
}

export class MagiaData extends TypeDataModel {
  static defineSchema() {
    return {
      school: new StringField({ initial: "", blank: true, choices: ["", ...magicSchools] }),
      manaCost: new NumberField({ initial: 0, min: 0, integer: true }),
      casting: new SchemaField({
        verbal: new BooleanField({ initial: false }),
        somatic: new BooleanField({ initial: false }),
        material: new BooleanField({ initial: false }),
        details: new StringField({ initial: "", blank: true }),
        materialDescription: new StringField({ initial: "", blank: true })
      }),
      target: new StringField({ initial: "", blank: true }),
      range: new StringField({ initial: "", blank: true }),
      concentration: new StringField({ initial: "", blank: true }),
      duration: new StringField({ initial: "", blank: true }),
      mechanics: new SchemaField({
        actionCost: new NumberField({ initial: 1, min: 1, max: 1, integer: true }),
        targeting: new SchemaField({
          type: new StringField({ initial: "single", choices: values(SPELL_TARGET_TYPES) }),
          relation: new StringField({ initial: "any", choices: values(SPELL_TARGET_RELATIONS) }),
          count: new NumberField({ initial: 1, min: 1, integer: true }),
          rangeMode: new StringField({ initial: "distance", choices: values(SPELL_RANGE_MODES) }),
          range: new NumberField({ initial: 0, min: 0 }),
          areaShape: new StringField({ initial: "radius", choices: values(SPELL_AREA_SHAPES) }),
          areaSize: new NumberField({ initial: 0, min: 0 })
        }),
        defense: new SchemaField({
          type: new StringField({ initial: "none", choices: values(SPELL_DEFENSE_TYPES) }),
          skillKey: new StringField({ initial: "", blank: true }),
          successOutcome: new StringField({ initial: "avoid", choices: values(SPELL_DEFENSE_OUTCOMES) }),
          instructions: new StringField({ initial: "", blank: true })
        }),
        concentration: new SchemaField({
          required: new BooleanField({ initial: false }),
          turns: new NumberField({ initial: 0, min: 0, integer: true })
        }),
        durationUnit: new StringField({ initial: "instant", choices: values(SPELL_DURATION_UNITS) }),
        durationValue: new NumberField({ initial: 0, min: 0, integer: true }),
        durationTurns: new NumberField({ initial: 0, min: 0, integer: true }),
        effects: effectsField(),
        upgrades: new ArrayField(new SchemaField({
          id: new StringField({ initial: "", blank: true }),
          name: new StringField({ initial: "", blank: true }),
          description: new StringField({ initial: "", blank: true }),
          manaCost: new NumberField({ initial: 0, min: 0, integer: true }),
          applications: new NumberField({ initial: 1, min: 1, integer: true }),
          maxApplications: new NumberField({ initial: 1, min: 1, integer: true }),
          effects: effectsField()
        }), { initial: [] })
      }),
      description: new StringField({ initial: "", blank: true }),
      effect: new StringField({ initial: "", blank: true }),
      upgrade: new StringField({ initial: "", blank: true })
    };
  }
}
