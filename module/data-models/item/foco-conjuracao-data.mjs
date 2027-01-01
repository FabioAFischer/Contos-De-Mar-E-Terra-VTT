import { FOCUS_CHARACTERISTICS, FOCUS_CORES } from "../../config/focus-config.mjs";

const { BooleanField, NumberField, SchemaField, StringField } = foundry.data.fields;
const { TypeDataModel } = foundry.abstract;

const characteristicSchema = () => Object.fromEntries(FOCUS_CHARACTERISTICS.map(({ key, parameters = [] }) => [
  key,
  new SchemaField({
    enabled: new BooleanField({ initial: false }),
    ...Object.fromEntries(parameters.map(({ key: parameterKey, field }) => [
      parameterKey,
      field === "number"
        ? new NumberField({ initial: 0, min: 0, integer: true })
        : new StringField({ initial: "", blank: true })
    ]))
  })
]));

export class FocoConjuracaoData extends TypeDataModel {
  static defineSchema() {
    return {
      core: new StringField({ initial: "imaculado", choices: FOCUS_CORES.map(({ key }) => key) }),
      gemAffinity: new StringField({ initial: "", blank: true }),
      equipped: new BooleanField({ initial: false }),
      characteristics: new SchemaField(characteristicSchema())
    };
  }
}
