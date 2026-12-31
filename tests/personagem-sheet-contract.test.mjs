import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const template = fs.readFileSync(new URL("../templates/actor/personagem-sheet.hbs", import.meta.url), "utf8");
const sheet = fs.readFileSync(new URL("../module/sheets/actor/personagem-sheet.mjs", import.meta.url), "utf8");
const noris = fs.readFileSync(new URL("../module/services/ability-da-noris-service.mjs", import.meta.url), "utf8");
const daConfig = fs.readFileSync(new URL("../module/config/ability-da-config.mjs", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../styles/contos-de-mar-e-terra.css", import.meta.url), "utf8");
const abilityTemplate = fs.readFileSync(new URL("../templates/item/habilidade-sheet.hbs", import.meta.url), "utf8");
const abilitySheet = fs.readFileSync(new URL("../module/sheets/item/habilidade-sheet.mjs", import.meta.url), "utf8");

test("o template da PersonagemSheet mantém a estrutura essencial de renderização", () => {
  for (const selector of [
    'class="cmet-sheet__header"',
    'class="cmet-resource-bar',
    'class="cmet-tabs"',
    'class="cmet-sheet__body"',
    'data-tab-content="atributos"',
    'data-tab-content="equipamentos"',
    'data-tab-content="habilidades"',
    'data-tab-content="magias"',
    'data-tab-content="biografia"'
  ]) {
    assert.match(template, new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `ausente: ${selector}`);
  }

  assert.match(template, /<section data-tab-content="atributos" class="cmet-tab-content">/);
  assert.match(template, /<section data-tab-content="equipamentos" class="cmet-tab-content" hidden>/);
  assert.match(template, /<section data-tab-content="habilidades" class="cmet-tab-content" hidden>/);
  assert.match(template, /<section data-tab-content="magias" class="cmet-tab-content" hidden>/);
  assert.match(template, /<section data-tab-content="biografia" class="cmet-tab-content" hidden>/);
});

test("o contexto preserva habilidades unificadas e Frenesi opcional", () => {
  assert.match(sheet, /habilidades: \[\.\.\.groupedItems\.habilidades, \.\.\.habilidadesDa\]/);
  assert.match(sheet, /executeCommonAbility\(\{ actor: this\.actor, item \}\)/);
  assert.match(sheet, /toggleCommonAbility\(\{ item, active: passiveToggle\.checked \}\)/);
  assert.match(template, /data-action="execute-common-ability"/);
  assert.match(template, /data-action="react-common-ability"/);
  assert.match(template, /data-action="execute-common-ability-passive-manual"/);
  assert.match(template, /data-action="toggle-common-ability"/);
  assert.ok(sheet.includes("executeCommonAbilityReaction({ actor: this.actor, item })"));
  assert.ok(sheet.includes("executeCommonAbilityPassiveManual({ actor: this.actor, item })"));
  assert.ok(sheet.includes("getCommonAbilityReactionAvailability({ actor: this.actor, item })"));
  assert.match(sheet, /frenzy: \(\(\) => \{/);
  assert.match(sheet, /visible: hasFrenzy/);
  assert.match(sheet, /resource\?\.current/);
  assert.match(sheet, /system\.characteristics\?\.alcance \?\? \{ enabled: false, spaces: 0 \}/);
  assert.match(sheet, /system\.characteristics\?\.\[key\]\?\.enabled === true/);
  assert.match(noris, /export const NORIS_FRENZY_MAX = 50/);
  assert.match(daConfig, /export const DA_EXECUTABLE_OPERATION_TYPES = Object\.freeze\(new Set\(/);
});

test("o CSS mantém o contrato de dimensão e rolagem da ficha", () => {
  assert.match(styles, /\.application\.cmet-actor-sheet \.window-content[\s\S]*?background:/);
  assert.match(styles, /\.application\.cmet-actor-sheet\s*\{[\s\S]*?height: 100%/);
  assert.doesNotMatch(styles, /\.application\.cmet-actor-sheet > form/);
  assert.match(styles, /\.application\.cmet-actor-sheet \.cmet-sheet__body[\s\S]*?min-height: 0[\s\S]*?overflow: hidden/);
  assert.match(styles, /\.application\.cmet-actor-sheet \.cmet-tab-content[\s\S]*?overflow-y: auto/);
});

test("a ficha de habilidade mantém o editor de resoluções estruturadas", () => {
  for (const action of ["add", "up", "down", "remove"]) {
    assert.match(abilityTemplate, new RegExp(`data-resolution-action="${action}"`));
  }
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.type/);
  assert.match(abilityTemplate, /data-acquired-upgrade-id/);
  assert.match(abilityTemplate, /system\.upgradeChoices\.\{\{index\}\}\.value/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.upgradeId/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.formula/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.conditionKey/);
  assert.match(abilityTemplate, /eq type "damageReduction"/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.reductionCharacteristic/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.reductionValue/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.movementSpaces/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.movementDirection/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.movementKind/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.movementCheckRequired/);
  assert.match(abilityTemplate, /system\.manualResolutions\.\{\{index\}\}\.movementCheckDescription/);
  assert.match(abilityTemplate, /eq type "movement"/);
  assert.match(abilitySheet, /manualResolutions/);
  assert.match(abilitySheet, /#handleResolutionAction/);
  assert.match(abilitySheet, /randomID\(\)/);
  assert.match(abilitySheet, /async _onFieldChange\(event\)/);
  assert.match(abilitySheet, /this\._resolutionEditQueue = this\._resolutionEditQueue\.then/);
  assert.match(abilitySheet, /resolutions\[index\]\[field\] = value/);
  assert.match(abilitySheet, /this\.item\.update\(\{ "system\.manualResolutions": resolutions \}, \{ render: false \}\)/);
  assert.match(abilitySheet, /if \(shouldRender\) await this\.render\(\)/);
  assert.doesNotMatch(abilitySheet, /this\.item\.update\(\{\s*\[input\.name\]: value\s*\}\)/);
});
