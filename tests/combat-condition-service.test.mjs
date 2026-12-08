import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = { system: { id: "contos-de-mar-e-terra" }, user: { id: "gm", isGM: true }, users: [{ id: "gm", active: true, isGM: true }], i18n: { localize: (key) => key } };
globalThis.CONFIG = { statusEffects: { core: { id: "core", name: "Core", img: "icons/svg/star.svg" } } };
const hookHandlers = {};
globalThis.Hooks = { on(name, callback) { (hookHandlers[name] ??= []).push(callback); } };

const { applyNamedCondition, clearNamedCondition, getNamedCondition, registerConditionHooks, registerConditionStatusEffects, syncNamedConditionEffect } = await import("../module/services/combat-condition-service.mjs");

function actor() {
  const flags = {};
  const effects = [];
  return {
    effects,
    getFlag(_scope, key) { return flags[key] ?? null; },
    async setFlag(_scope, key, value) { flags[key] = structuredClone(value); },
    async unsetFlag(_scope, path) {
      const [root, key] = path.split(".");
      if (key) delete flags[root]?.[key];
      else delete flags[root];
    },
    async createEmbeddedDocuments(_type, entries) {
      const effect = { id: "effect-1", ...entries[0], async update(data) { Object.assign(this, data); } };
      effects.push(effect);
      return [effect];
    },
    async deleteEmbeddedDocuments(_type, ids) { for (let i = effects.length - 1; i >= 0; i--) if (ids.includes(effects[i].id)) effects.splice(i, 1); }
  };
}

test("Queimado registra status ActiveEffect e preserva múltiplas origens sem duplicar ícone", async () => {
  const target = actor();
  registerConditionStatusEffects();
  assert.equal(CONFIG.statusEffects.core.name, "Core");
  assert.equal(CONFIG.statusEffects.queimado.name, "CMET.Conditions.Burning");
  assert.equal(CONFIG.statusEffects.queimado.hud, true);
  assert.equal(await applyNamedCondition(target, "queimadura", { source: "spell-a", origin: "Item.a" }), true);
  assert.equal(target.effects.length, 1);
  assert.deepEqual(target.effects[0].statuses, ["queimado"]);
  assert.equal(target.effects[0].origin, "Item.a");

  assert.equal(await applyNamedCondition(target, "queimado", { source: "spell-b" }), false);
  assert.equal(target.effects.length, 1);
  assert.equal(getNamedCondition(target, "queimado").sources.length, 2);

  await clearNamedCondition(target, "queimado", { source: "spell-a" });
  assert.equal(target.effects.length, 1);
  assert.equal(getNamedCondition(target, "queimado").active, true);
  await clearNamedCondition(target, "queimado", { source: "spell-b" });
  assert.equal(target.effects.length, 0);
  assert.equal(getNamedCondition(target, "queimado"), null);
});

test("O registro v14 é idempotente e não substitui o catálogo existente", () => {
  const first = registerConditionStatusEffects();
  const second = registerConditionStatusEffects();
  assert.strictEqual(first, second);
  assert.deepEqual(Object.keys(CONFIG.statusEffects), ["core", "queimado", "desnorteado", "silenciado"]);
});

test("o registro preserva o Proxy de status do Foundry e adiciona IDs pelo índice canônico", () => {
  const raw = [];
  const nativeCatalog = new Proxy(raw, {
    set(target, property, value) {
      if (property === "length") { target.length = value; return true; }
      if (property in target && Number.isInteger(Number(property))) target[Number(property)] = value;
      else if (typeof property === "string" && !property.match(/^\d+$/)) {
        const index = target.findIndex((entry) => entry.id === property);
        if (index >= 0) target[index] = value;
        else target.push(value);
        target[property] = value;
      } else target[property] = value;
      return true;
    },
    ownKeys(target) { return [...target.map((entry) => entry.id), "length"]; }
  });
  nativeCatalog.core = { id: "core", name: "Core", img: "icons/svg/star.svg" };
  CONFIG.statusEffects = nativeCatalog;

  const registered = registerConditionStatusEffects();
  assert.strictEqual(registered, nativeCatalog);
  assert.equal(Array.isArray(CONFIG.statusEffects), true);
  assert.equal(CONFIG.statusEffects.queimado.id, "queimado");
  assert.equal(CONFIG.statusEffects.filter((entry) => entry.id === "queimado").length, 1);

  CONFIG.statusEffects = { core: { id: "core", name: "Core", img: "icons/svg/star.svg" }, queimado: { id: "queimado" }, desnorteado: { id: "desnorteado" }, silenciado: { id: "silenciado" } };
});

test("A aplicação prefere toggleStatusEffect do Actor no catálogo nativo", async () => {
  const target = actor();
  let toggleCalls = 0;
  target.toggleStatusEffect = async (id, options) => {
    toggleCalls += 1;
    assert.equal(id, "desnorteado");
    assert.deepEqual(options, { active: true });
    const effect = { id: "native-effect", statuses: [id], flags: {}, async update(data) { Object.assign(this, data); } };
    target.effects.push(effect);
    return effect;
  };
  await applyNamedCondition(target, "desnorteado");
  assert.equal(toggleCalls, 1);
  assert.equal(target.effects.length, 1);
  await clearNamedCondition(target, "desnorteado");
  assert.equal(target.effects.length, 0);
});

test("retorno true do toggle indica status já ativo e não cria um segundo efeito", async () => {
  const target = actor();
  let createCalls = 0;
  target.hasStatusEffect = (id) => id === "desnorteado";
  target.toggleStatusEffect = async () => true;
  target.createEmbeddedDocuments = async () => { createCalls += 1; throw new Error("não deveria criar"); };

  assert.equal(await applyNamedCondition(target, "desnorteado"), true);
  assert.equal(createCalls, 0);
  assert.equal(target.effects.length, 0);
  assert.equal(getNamedCondition(target, "desnorteado").active, true);
});

test("falha de persistência não deixa a flag confirmar uma condição sem ActiveEffect", async () => {
  const target = actor();
  target.createEmbeddedDocuments = async () => { throw new Error("permission denied"); };

  await assert.rejects(
    () => applyNamedCondition(target, "queimado", { source: "failed-spell" }),
    (error) => error.name === "ConditionSyncError" && error.code === "effect-persist-failed"
  );
  assert.equal(getNamedCondition(target, "queimado"), null);
});

test("condição sem status visual registrado permanece explicitamente não gerenciada", async () => {
  const target = actor();
  await applyNamedCondition(target, "aterrorizado");
  const result = await syncNamedConditionEffect(target, "aterrorizado");
  assert.deepEqual(result, { ok: true, status: "unmanaged", conditionKey: "aterrorizado" });
  assert.equal(target.effects.length, 0);
});

test("o HUD nativo mantém flags mecânicas ao criar e remover um status", async () => {
  registerConditionHooks();
  const target = actor();
  const effect = {
    id: "manual-effect",
    parent: target,
    statuses: ["silenciado"],
    flags: {},
    async update(data) { Object.assign(this, data); }
  };
  target.effects.push(effect);
  await hookHandlers.createActiveEffect[0](effect);
  assert.equal(getNamedCondition(target, "silenciado").active, true);

  target.effects.length = 0;
  await hookHandlers.deleteActiveEffect[0](effect);
  assert.equal(getNamedCondition(target, "silenciado"), null);
});
