import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = { system: { id: "contos-de-mar-e-terra" }, user: { id: "owner", targets: new Set() }, i18n: { localize: (key) => key } };
globalThis.foundry = {
  utils: { deepClone: (value) => structuredClone(value), escapeHTML: (value) => String(value), randomID: () => "generated-id" },
  applications: { api: {} }
};
globalThis.canvas = {
  grid: { size: 100, measurePath: (points) => ({ spaces: Math.max(Math.abs(points[0].x - points[1].x), Math.abs(points[0].y - points[1].y)) / 100 }) },
  tokens: { placeables: [], controlled: [] }
};

const { resolveAbilityDaTargets } = await import("../module/services/ability-da-service.mjs");

function token(id, { x = 0, disposition = 1 } = {}) {
  const actor = { id: `actor-${id}`, uuid: `Actor.actor-${id}`, type: "personagem", name: id };
  return { id, uuid: `Scene.scene.Token.${id}`, name: id, actor, document: { id, uuid: `Scene.scene.Token.${id}`, actor, x, y: 0, width: 1, height: 1, disposition } };
}

test("alvo DA usa seleção compartilhada com relação, alcance e IDs estáveis", async () => {
  const source = token("source");
  const nearEnemy = token("near", { x: 200, disposition: -1 });
  const farEnemy = token("far", { x: 700, disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, nearEnemy, farEnemy];
  let content = "";
  globalThis.foundry.applications.api.DialogV2 = {
    wait: async ({ content: dialogContent, buttons }) => {
      content = dialogContent;
      return buttons.find(({ action }) => action === "confirm").callback(null, { form: { querySelectorAll: () => [{ value: nearEnemy.uuid }] } });
    }
  };
  const result = await resolveAbilityDaTargets(source.actor, {
    name: "Teste DA",
    targets: { relation: "enemy", count: 1, requiresSelection: true, range: 3 }
  });
  assert.deepEqual(result.targets.map(({ actorId }) => actorId), ["actor-near"]);
  assert.equal(result.targets[0].tokenUuid, nearEnemy.uuid);
  assert.match(content, /near/);
  assert.doesNotMatch(content, /far/);
});

test("alvos DA fornecidos pelo evento não abrem modal e preservam resultados por Token", async () => {
  const source = token("source");
  const first = token("first", { x: 100, disposition: -1 });
  const second = token("second", { x: 200, disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, first, second];
  let dialogs = 0;
  globalThis.foundry.applications.api.DialogV2.wait = async () => { dialogs++; return null; };
  const result = await resolveAbilityDaTargets(source.actor, {
    name: "Reação DA",
    trigger: { event: "attackHit" },
    targets: { relation: "enemy", count: 0, range: 3 }
  }, { eventTriggered: true, trigger: "attackHit", targetTokens: [first, second] });
  assert.deepEqual(result.targets.map(({ tokenId }) => tokenId), ["first", "second"]);
  assert.equal(dialogs, 0);
});
