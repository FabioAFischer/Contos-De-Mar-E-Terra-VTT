import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = readFileSync(new URL("../templates/item/magia-sheet.hbs", import.meta.url), "utf8");
const sheet = readFileSync(new URL("../module/sheets/item/magia-sheet.mjs", import.meta.url), "utf8");
const sheetData = readFileSync(new URL("../module/services/spell-sheet-data.mjs", import.meta.url), "utf8");
const portuguese = JSON.parse(readFileSync(new URL("../lang/pt-BR.json", import.meta.url), "utf8"));
const english = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));

test("MagiaSheet mantém quatro abas nativas e não oferece campos legados concorrentes", () => {
  for (const tab of ["configuracao", "efeitos", "aprimoramentos", "descricao"]) {
    assert.match(template, new RegExp(`data-group="primary" data-tab="${tab}"`));
  }
  for (const legacy of ["target", "range", "concentration", "duration"]) {
    assert.doesNotMatch(template, new RegExp(`name="system\\.${legacy}"`));
  }
});

test("efeitos e aprimoramentos possuem controles seguros e campos aninhados", () => {
  for (const action of ["add-effect", "remove-effect", "move-effect-up", "move-effect-down", "add-upgrade", "remove-upgrade", "move-upgrade-up", "move-upgrade-down", "add-upgrade-effect", "remove-upgrade-effect", "toggle-card"]) {
    assert.match(template, new RegExp(`type="button" data-spell-action="${action}"`));
  }
  assert.match(template, /name="system\.mechanics\.effects\.\{\{index\}\}\.formula"/);
  assert.match(template, /name="system\.mechanics\.upgrades\.\{\{\.\.\/index\}\}\.effects\.\{\{index\}\}\.formula"/);
  assert.match(template, /data-spell-effect-id="\{\{id\}\}"/);
  assert.match(template, /data-spell-upgrade-id="\{\{id\}\}"/);
  assert.match(template, /data-effect-id="\{\{id\}\}"/);
  assert.match(template, /data-upgrade-id="\{\{\.\.\/id\}\}"/);
  assert.match(template, /<select name="system\.mechanics\.effects\.\{\{index\}\}\.conditionKey">/);
  assert.match(template, /<select name="system\.mechanics\.upgrades\.\{\{\.\.\/index\}\}\.effects\.\{\{index\}\}\.conditionKey">/);
  assert.doesNotMatch(template, /name="system\.mechanics\.effects\.\{\{index\}\}\.conditionKey" type="text"/);
  assert.doesNotMatch(template, /name="system\.mechanics\.upgrades\.\{\{\.\.\/index\}\}\.effects\.\{\{index\}\}\.conditionKey" type="text"/);
});

test("a edição dos arrays de resoluções de magia é serializada e persiste o array completo", () => {
  assert.match(sheet, /this\._editQueue = this\._editQueue\.then\(work\)/);
  assert.match(sheet, /this\.item\.update\(\{ \[`system\.mechanics\.\$\{array\}`\]: mechanics\[array\] \}, \{ render: false \}\)/);
  assert.match(sheet, /if \(conditional\)[\s\S]*?this\.#draftUpdate\(mechanics\)[\s\S]*?await this\.item\.update\(update, \{ render: false \}\)[\s\S]*?await this\.#renderEdited\(\)/);
  assert.match(sheetData, /ArrayField entries must be replaced as arrays/);
  assert.match(sheetData, /export function assignSpellArrayField/);
});

test("a ficha de magia mantém traduções dos campos de configuração e invocação", () => {
  const fieldKeys = [
    "TargetType", "TargetRelation", "Range", "AreaShape", "AreaSize", "AreaOrigin", "AreaAttachment",
    "DefenseInstructions", "ParticipateInCombat", "EndOnCombat", "EndOnDestroyed", "Dismissible", "AuraFormula"
  ];
  for (const language of [portuguese, english]) {
    for (const key of fieldKeys) assert.ok(language.CMET.Spell.Fields[key] || language.CMET.Spell.Summons[key], `tradução ausente: ${key}`);
  }
  assert.match(template, /<select name="system\.mechanics\.effects\.\{\{index\}\}\.summon\.modelUuid">/);
  assert.match(template, /<option value="\{\{uuid\}\}" \{\{#if selected\}\}selected\{\{\/if\}\}>\{\{name\}\}<\/option>/);
  assert.match(template, /data-spell-summon-model-name readonly/);
  assert.doesNotMatch(template, /name="system\.mechanics\.effects\.\{\{index\}\}\.summon\.modelUuid" type="text"/);
  assert.match(template, /class="cmet-spell-field--wide"[^>]*>\{\{localize "CMET\.Spell\.Summons\.AuraFormula"\}/);
});
