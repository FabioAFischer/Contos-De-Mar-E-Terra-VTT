import test from "node:test";
import assert from "node:assert/strict";

class Field {
  constructor(options = {}) { this.options = options; }
}

class SchemaField extends Field {
  constructor(fields, options = {}) { super(options); this.fields = fields; }
}

globalThis.foundry = {
  data: { fields: { BooleanField: Field, NumberField: Field, SchemaField, StringField: Field } },
  abstract: { TypeDataModel: class {} }
};

const { FocoConjuracaoData } = await import("../module/data-models/item/foco-conjuracao-data.mjs");

test("modelo do foco valida núcleo e parâmetros numéricos sem persistir cálculos derivados", () => {
  const schema = FocoConjuracaoData.defineSchema();
  assert.deepEqual(schema.core.options.choices, ["imaculado", "gematico"]);
  assert.equal(schema.gemAffinity.options.initial, "");
  assert.equal(schema.equipped.options.initial, false);
  assert.deepEqual(Object.keys(schema.characteristics.fields), ["eficiencia", "ancora", "projecao", "deflexao", "maosLivres", "truque", "trajetoria", "persistencia"]);
  assert.equal(schema.characteristics.fields.eficiencia.fields.manaReduction.options.integer, true);
  assert.equal(schema.characteristics.fields.eficiencia.fields.manaReduction.options.min, 0);
  assert.equal(schema.characteristics.fields.truque.fields.spellId.options.blank, true);
});
