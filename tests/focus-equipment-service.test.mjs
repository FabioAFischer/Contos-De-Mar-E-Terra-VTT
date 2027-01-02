import test from "node:test";
import assert from "node:assert/strict";
import { setOwnedFocusEquipped } from "../module/services/focus-equipment-service.mjs";

function focusCopy(id, equipped) {
  const updates = [];
  return {
    id,
    type: "focoConjuracao",
    system: { equipped },
    updates,
    async update(data) {
      updates.push(data);
      this.system.equipped = data["system.equipped"];
    }
  };
}

test("marcar e desmarcar persiste equipped na cópia do foco embutida no personagem", async () => {
  const compendiumDocument = focusCopy("focus", false);
  const actorCopy = focusCopy("focus", false);
  const actor = { items: { get: (id) => id === actorCopy.id ? actorCopy : null } };

  assert.equal(await setOwnedFocusEquipped(actor, "focus", true), true);
  assert.equal(actorCopy.system.equipped, true);
  assert.deepEqual(actorCopy.updates[0], { "system.equipped": true });
  assert.equal(compendiumDocument.system.equipped, false);

  assert.equal(await setOwnedFocusEquipped(actor, "focus", false), true);
  assert.equal(actorCopy.system.equipped, false);
  assert.deepEqual(actorCopy.updates[1], { "system.equipped": false });
  assert.equal(compendiumDocument.system.equipped, false);
});

test("o serviço ignora IDs ausentes e Items que não são focos embutidos", async () => {
  const item = { id: "weapon", type: "arma", system: { equipped: false }, async update() { throw new Error("não deveria atualizar"); } };
  const actor = { items: { get: (id) => id === item.id ? item : null } };
  assert.equal(await setOwnedFocusEquipped(actor, "missing", true), false);
  assert.equal(await setOwnedFocusEquipped(actor, "weapon", true), false);
});
