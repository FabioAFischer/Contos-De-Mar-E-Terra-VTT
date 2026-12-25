import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  user: { id: "gm", isGM: true },
  i18n: {
    localize: (key) => ({
      "CMET.Conditions.Burning": "Queimado",
      "CMET.Conditions.Dazed": "Desnorteado",
      "CMET.Conditions.Silenced": "Silenciado"
    }[key] ?? key)
  }
};
globalThis.CONFIG = { statusEffects: {} };

const { getConditionStatusOptions, resolveConditionKey } = await import("../module/services/combat-condition-service.mjs");
const { migrateSpellConditionKeys, normalizeSpellConditionData } = await import("../module/hooks/migrate-spell-conditions.mjs");

test("a resolução prioriza ID e aceita alias e label localizado sem confundir nomes parecidos", () => {
  assert.equal(resolveConditionKey("queimado").key, "queimado");
  assert.equal(resolveConditionKey("Queimadura").key, "queimado");
  assert.equal(resolveConditionKey("QUEIMÁDO").key, "queimado");
  assert.equal(resolveConditionKey("Queimada").reason, "unknown");
  assert.deepEqual(getConditionStatusOptions().map(({ key }) => key), [
    "queimado", "eletrocutado", "congelado", "envenenado", "sangramento", "assustado", "agarrado", "adormecido",
    "confuso", "atordoado", "desnorteado", "cego", "surdo", "mutilado", "preso", "nauseado", "sufocado", "pesado",
    "silenciado", "inconsciente", "caido", "necrosado", "zumbificado", "inspirado", "voando", "cansaco",
    "terrenoAlto", "terrenoDificil", "coberturaParcial", "meiaCobertura", "coberturaTotal"
  ]);
});

test("a migração normaliza efeitos base e de aprimoramento, mas preserva desconhecidos", () => {
  const result = normalizeSpellConditionData({
    mechanics: {
      effects: [{ id: "base", type: "conditionAdd", conditionKey: "Queimado" }],
      upgrades: [{ id: "upgrade", effects: [
        { id: "nested", type: "conditionRemove", conditionKey: "queimadura" },
        { id: "unknown", type: "conditionAdd", conditionKey: "Queimada" }
      ] }]
    }
  });
  assert.equal(result.changed, true);
  assert.equal(result.mechanics.effects[0].conditionKey, "queimado");
  assert.equal(result.mechanics.upgrades[0].effects[0].conditionKey, "queimado");
  assert.equal(result.mechanics.upgrades[0].effects[1].conditionKey, "Queimada");
  assert.deepEqual(result.invalid, [{ path: "upgrades.0.effects.1", conditionKey: "Queimada", reason: "unknown" }]);
});

test("a migração atualiza o Item embedded correto sem substituir a instância do Actor", async () => {
  let update;
  const item = {
    type: "magia",
    name: "Incendiar",
    uuid: "Scene.scene.Token.token.Item.spell",
    _source: { system: { mechanics: { effects: [{ type: "conditionAdd", conditionKey: "Queimadura" }], upgrades: [] } } },
    async update(data) { update = data; }
  };
  const result = await migrateSpellConditionKeys([item]);
  assert.equal(result.updated, 1);
  assert.equal(update["system.mechanics.effects"][0].conditionKey, "queimado");
  assert.equal(update["system.mechanics.upgrades"].length, 0);
});
