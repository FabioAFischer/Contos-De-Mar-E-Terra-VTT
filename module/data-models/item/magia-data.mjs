import { ATTRIBUTE_DEFINITIONS } from "../../config/constants.mjs";
import { SPELL_AREA_ATTACHMENTS, SPELL_AREA_ORIGINS, SPELL_AREA_SHAPES, SPELL_BARRIER_ABSORPTION_CHANNELS, SPELL_BARRIER_STACKING, SPELL_DEFENSE_OUTCOMES, SPELL_DEFENSE_TYPES, SPELL_OPERATION_TYPES, SPELL_TARGET_TYPES, SPELL_TARGET_RELATIONS, SPELL_RANGE_MODES, SPELL_DURATION_UNITS, SPELL_DAMAGE_NATURES, SPELL_DAMAGE_TYPES, SPELL_MODIFIER_OPERATIONS, SPELL_SUMMON_PLACEMENTS, SPELL_SUMMON_MOBILITIES, SPELL_SUMMON_TRIGGERS, SPELL_TEST_TIMINGS, SPELL_TEST_ROLLERS, SPELL_TEST_KINDS, SPELL_ROLL_KINDS } from "../../config/spell-config.mjs";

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
    conditionStage: new StringField({ initial: "", blank: true }),
    conditionRegion: new StringField({ initial: "", blank: true }),
    conditionOrigin: new StringField({ initial: "", blank: true }),
    conditionGrappler: new StringField({ initial: "", blank: true }),
    conditionUses: new NumberField({ initial: 0, min: 0, integer: true }),
    propertyKey: new StringField({ initial: "", blank: true }),
    modifierOperation: new StringField({ initial: "add", choices: values(SPELL_MODIFIER_OPERATIONS) }),
    modifierTarget: new StringField({ initial: "", blank: true }),
    modifierValue: new NumberField({ initial: 0 }),
    armorReduction: new SchemaField({
      firstProperty: new StringField({ initial: "", blank: true }),
      firstValue: new NumberField({ initial: 6, min: 0 }),
      firstTarget: new StringField({ initial: "", blank: true }),
      secondProperty: new StringField({ initial: "", blank: true }),
      secondValue: new NumberField({ initial: 5, min: 0 }),
      secondTarget: new StringField({ initial: "", blank: true })
    }),
    evasion: new SchemaField({
      maxDistance: new NumberField({ initial: 2, min: 0, integer: true })
    }),
    counterspell: new SchemaField({
      baseLimit: new NumberField({ initial: 8, min: 0, integer: true }),
      upgradeCost: new NumberField({ initial: 4, min: 0, integer: true }),
      limitIncrease: new NumberField({ initial: 3, min: 0, integer: true }),
      range: new NumberField({ initial: 6, min: 0, integer: true })
    }),
    guardian: new SchemaField({
      modelUuid: new StringField({ initial: "", blank: true }),
      modelName: new StringField({ initial: "", blank: true }),
      absorption: new NumberField({ initial: 25, min: 0 }),
      attackFormula: new StringField({ initial: "2d6", blank: true }),
      attackDamageType: new StringField({ initial: "radiante", blank: true }),
      attackNature: new StringField({ initial: "magical", blank: true })
    }),
    threshold: new SchemaField({
      radius: new NumberField({ initial: 4, min: 0 }),
      crossingFormula: new StringField({ initial: "1d6", blank: true }),
      crossingDamageTypeEntering: new StringField({ initial: "fogo", blank: true }),
      crossingDamageTypeLeaving: new StringField({ initial: "frio", blank: true }),
      blockedDamageTypes: new ArrayField(new StringField({ initial: "", blank: true }), { initial: ["fogo", "frio"] })
    }),
    redirectRift: new SchemaField({
      redirectRange: new NumberField({ initial: 4, min: 0 }),
      physicalOnly: new BooleanField({ initial: true }),
      enemyOnly: new BooleanField({ initial: true })
    }),
    inertiaSphere: new SchemaField({
      diameter: new NumberField({ initial: 3, min: 0 }),
      movementLimit: new NumberField({ initial: 1, min: 0 }),
      exitDefense: new StringField({ initial: "esquivar", blank: true }),
      pullSpaces: new NumberField({ initial: 1, min: 0 })
    }),
    silentVeil: new SchemaField({
      charges: new NumberField({ initial: 1, min: 1, integer: true }),
      advantageSkill: new StringField({ initial: "vontade", blank: true }),
      mentalTypes: new ArrayField(new StringField({ initial: "", blank: true }), { initial: ["encantamento", "ilusao"] })
    }),
    duration: new StringField({ initial: "", blank: true }),
    periodic: new BooleanField({ initial: false }),
    testSkillKey: new StringField({ initial: "", blank: true }),
    failureConditionKey: new StringField({ initial: "", blank: true }),
    absorption: new SchemaField({
      channel: new StringField({ initial: "", blank: true, choices: ["", ...values(SPELL_BARRIER_ABSORPTION_CHANNELS)] }),
      target: new StringField({ initial: "", blank: true }),
      multiplier: new NumberField({ initial: 1, min: 0, max: 1 })
    }),
    barrierStacking: new StringField({ initial: "preserve", choices: values(SPELL_BARRIER_STACKING) }),
    removeOnZero: new BooleanField({ initial: true }),
    summon: new SchemaField({
      key: new StringField({ initial: "", blank: true }),
      modelUuid: new StringField({ initial: "", blank: true }),
      modelName: new StringField({ initial: "", blank: true }),
      replaceModel: new BooleanField({ initial: false }),
      quantity: new NumberField({ initial: 1, min: 1, integer: true }),
      quantityIncrease: new NumberField({ initial: 0, min: 0, integer: true }),
      summonDurationTurns: new NumberField({ initial: 0, min: 0, integer: true }),
      placement: new StringField({ initial: "casterAdjacent", choices: SPELL_SUMMON_PLACEMENTS.map(({ key }) => key) }),
      mobility: new StringField({ initial: "mobile", choices: SPELL_SUMMON_MOBILITIES.map(({ key }) => key) }),
      participateInCombat: new BooleanField({ initial: false }),
      endOnCombat: new BooleanField({ initial: false }),
      endOnDestroyed: new BooleanField({ initial: true }),
      dismissible: new BooleanField({ initial: true }),
      requireLineOfSight: new BooleanField({ initial: false }),
      aura: new SchemaField({
        trigger: new StringField({ initial: "", blank: true, choices: ["", ...SPELL_SUMMON_TRIGGERS.map(({ key }) => key)] }),
        effectType: new StringField({ initial: "", blank: true, choices: ["", "heal"] }),
        formula: new StringField({ initial: "", blank: true }),
        relation: new StringField({ initial: "ally", blank: true, choices: ["ally"] }),
        distance: new NumberField({ initial: 1, min: 0 }),
        oncePerTurn: new BooleanField({ initial: true })
      })
    }),
    description: new StringField({ initial: "", blank: true })
  });
}

function effectsField() {
  return new ArrayField(effectSchema(), { initial: [] });
}

function rollTestSchema() {
  return new SchemaField({
    id: new StringField({ initial: "", blank: true }),
    name: new StringField({ initial: "", blank: true }),
    kind: new StringField({ initial: "skill", choices: SPELL_TEST_KINDS.map(({ key }) => key) }),
    skillKey: new StringField({ initial: "", blank: true }),
    skillLabel: new StringField({ initial: "", blank: true }),
    attributeKey: new StringField({ initial: "", blank: true }),
    roller: new StringField({ initial: "target", choices: SPELL_TEST_ROLLERS.map(({ key }) => key) }),
    timing: new StringField({ initial: "onCast", choices: SPELL_TEST_TIMINGS.map(({ key }) => key) }),
    repeatPerTarget: new BooleanField({ initial: true }),
    trigger: new StringField({ initial: "", blank: true }),
    threshold: new NumberField({ initial: 0, min: 0, max: 100, integer: true }),
    comparison: new StringField({ initial: "atMost", choices: ["atMost", "above"] }),
    successOutcome: new StringField({ initial: "manual", choices: values(SPELL_DEFENSE_OUTCOMES) }),
    handledByDefense: new BooleanField({ initial: false }),
    handledByPeriodicEffect: new BooleanField({ initial: false }),
    manualReason: new StringField({ initial: "", blank: true })
  });
}

function rollSchema() {
  return new SchemaField({
    id: new StringField({ initial: "", blank: true }),
    name: new StringField({ initial: "", blank: true }),
    formula: new StringField({ initial: "", blank: true }),
    kind: new StringField({ initial: "damage", choices: SPELL_ROLL_KINDS.map(({ key }) => key) }),
    timing: new StringField({ initial: "onCast", choices: SPELL_TEST_TIMINGS.map(({ key }) => key) }),
    roller: new StringField({ initial: "eachTarget", choices: SPELL_TEST_ROLLERS.map(({ key }) => key) }),
    upgradeId: new StringField({ initial: "", blank: true }),
    sourcePart: new StringField({ initial: "base", choices: ["base", "upgrade"] }),
    testId: new StringField({ initial: "", blank: true }),
    whenTest: new StringField({ initial: "any", choices: ["any", "success", "failure"] }),
    execution: new StringField({ initial: "manual", choices: ["automatic", "manual", "effect"] }),
    trigger: new StringField({ initial: "", blank: true }),
    manualReason: new StringField({ initial: "", blank: true })
  });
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
          areaSize: new NumberField({ initial: 0, min: 0 }),
          areaOrigin: new StringField({ initial: "caster", choices: values(SPELL_AREA_ORIGINS) }),
          areaAttachment: new StringField({ initial: "fixed", choices: values(SPELL_AREA_ATTACHMENTS) })
        }),
        defense: new SchemaField({
          type: new StringField({ initial: "none", choices: values(SPELL_DEFENSE_TYPES) }),
          skillKey: new StringField({ initial: "", blank: true }),
          testId: new StringField({ initial: "", blank: true }),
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
        rollTests: new ArrayField(rollTestSchema(), { initial: [] }),
        rolls: new ArrayField(rollSchema(), { initial: [] }),
        effects: effectsField(),
        upgrades: new ArrayField(new SchemaField({
          id: new StringField({ initial: "", blank: true }),
          name: new StringField({ initial: "", blank: true }),
          description: new StringField({ initial: "", blank: true }),
          manaCost: new NumberField({ initial: 0, min: 0, integer: true }),
          applications: new NumberField({ initial: 1, min: 1, integer: true }),
          maxApplications: new NumberField({ initial: 1, min: 0, integer: true }),
          durationTurnsIncrease: new NumberField({ initial: 0, min: 0, integer: true }),
          effects: effectsField()
        }), { initial: [] })
      }),
      description: new StringField({ initial: "", blank: true }),
      effect: new StringField({ initial: "", blank: true }),
      upgrade: new StringField({ initial: "", blank: true })
    };
  }
}
