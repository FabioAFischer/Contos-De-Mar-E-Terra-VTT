import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = readFileSync(new URL("../templates/item/magia-sheet.hbs", import.meta.url), "utf8");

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
  assert.match(template, /<select name="system\.mechanics\.effects\.\{\{index\}\}\.conditionKey">/);
  assert.match(template, /<select name="system\.mechanics\.upgrades\.\{\{\.\.\/index\}\}\.effects\.\{\{index\}\}\.conditionKey">/);
  assert.doesNotMatch(template, /name="system\.mechanics\.effects\.\{\{index\}\}\.conditionKey" type="text"/);
  assert.doesNotMatch(template, /name="system\.mechanics\.upgrades\.\{\{\.\.\/index\}\}\.effects\.\{\{index\}\}\.conditionKey" type="text"/);
});
