import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = readFileSync(new URL("../templates/item/foco-conjuracao-sheet.hbs", import.meta.url), "utf8");
const model = readFileSync(new URL("../module/data-models/item/foco-conjuracao-data.mjs", import.meta.url), "utf8");
const character = readFileSync(new URL("../templates/actor/personagem-sheet.hbs", import.meta.url), "utf8");
const portuguese = JSON.parse(readFileSync(new URL("../lang/pt-BR.json", import.meta.url), "utf8"));
const english = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));

test("Ficha do foco oferece núcleo, afinidade Gemática, característica e parâmetros estruturados", () => {
  assert.match(template, /name="system\.core"/);
  assert.match(template, /name="system\.gemAffinity"/);
  assert.match(template, /class="cmet-focus-core-description"/);
  assert.match(template, /name="system\.characteristics\.\{\{key\}\}\.enabled"/);
  assert.match(template, /name="system\.characteristics\.\{\{\.\.\/key\}\}\.\{\{key\}\}"/);
  assert.match(template, /data-group="primary" data-tab="configuracao"/);
  assert.doesNotMatch(template, /name="system\.equipped"/);
  assert.match(model, /choices: FOCUS_CORES\.map/);
  assert.match(model, /characteristics: new SchemaField/);
});

test("ficha do personagem expõe focos e sua empunhadura sem alterar a navegação existente", () => {
  assert.match(character, /itemType="focoConjuracao" items=focos equipped=true isFocus=true/);
  assert.match(character, /data-focus-use/);
  for (const tab of ["atributos", "equipamentos", "inventario", "habilidades", "magias", "biografia"]) assert.match(character, new RegExp(`data-tab-content="${tab}"`));
});

test("foco, modelo Gemático e características possuem traduções nos dois idiomas", () => {
  for (const language of [portuguese, english]) {
    assert.ok(language.TYPES.Item.focoConjuracao);
    for (const key of ["Efficiency", "Anchor", "Projection", "Deflection", "FreeHands", "Trick", "Trajectory", "Persistence"]) assert.ok(language.CMET.Focus.Characteristics[key]);
    for (const key of ["Core", "GemAffinity", "ManaReduction", "ProjectionSpaces", "DamagePerSpace", "DurationIncrease", "TrickSpell"]) assert.ok(language.CMET.Focus.Fields[key]);
    assert.ok(language.CMET.Focus.Cores.Immaculate);
    assert.ok(language.CMET.Focus.Cores.Gemstone);
    assert.ok(language.CMET.Focus.CoreDescriptions.Immaculate);
    assert.ok(language.CMET.Focus.CoreDescriptions.Gemstone);
  }
});
