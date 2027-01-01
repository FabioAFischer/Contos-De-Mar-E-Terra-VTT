import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = { user: { targets: new Set() }, i18n: { localize: (key) => key } };
globalThis.foundry = { applications: { api: {} }, utils: { escapeHTML: (value) => String(value) } };
globalThis.canvas = {
  grid: { size: 100, measurePath: (points) => ({ spaces: Math.max(Math.abs(points[0].x - points[1].x), Math.abs(points[0].y - points[1].y)) / 100 }) },
  tokens: { placeables: [], controlled: [] }
};

const { resolveAbilityTargets, selectAbilityTargets } = await import("../module/services/ability-target-service.mjs");

function createToken(id, { x = 0, actorId = id, type = "personagem", disposition = 1 } = {}) {
  const actor = { id: actorId, uuid: `Actor.${actorId}`, type, name: `Ator ${actorId}` };
  return { id, uuid: `Scene.scene.Token.${id}`, name: `Token ${id}`, actor, document: { id, uuid: `Scene.scene.Token.${id}`, actor, x, y: 0, width: 1, height: 1, disposition } };
}

function sourceActor(token) { return token.actor; }

test("seleciona um alvo e preserva IDs estáveis de Actor e Token", () => {
  const source = createToken("source", { x: 0, actorId: "source" });
  const target = createToken("target", { x: 400, actorId: "target", disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, target];
  globalThis.canvas.tokens.controlled = [source];
  globalThis.game.user.targets = new Set([target]);
  const result = resolveAbilityTargets({ actor: sourceActor(source), config: { targetMode: "selected", targetRelation: "enemy", targetRange: 3, targetCount: 1 } });
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].actorUuid, "Actor.target");
  assert.equal(result.targets[0].tokenUuid, "Scene.scene.Token.target");
});

test("valida múltiplos alvos e rejeita excedente sem descartar alvos silenciosamente", () => {
  const source = createToken("source", { actorId: "source" });
  const first = createToken("first", { x: 200, actorId: "first", disposition: -1 });
  const second = createToken("second", { x: 300, actorId: "second", disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, first, second];
  const allowed = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "multiple", targetRelation: "enemy", targetCount: 2 }, context: { selectedTokens: [first, second] } });
  assert.deepEqual(allowed.targets.map((target) => target.actorId), ["first", "second"]);
  const excessive = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "multiple", targetRelation: "enemy", targetCount: 1 }, context: { selectedTokens: [first, second] } });
  assert.equal(excessive.reason, "tooManyTargets");
  assert.equal(excessive.targets.length, 0);
});

test("rejeita seleção múltipla com Token inválido em vez de aplicar só parte dos alvos", () => {
  const source = createToken("source", { actorId: "source" });
  const valid = createToken("valid", { actorId: "valid", disposition: -1 });
  const result = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "multiple", targetRelation: "enemy" }, context: { selectedTokens: [valid, { id: "broken-token" }] } });
  assert.equal(result.reason, "invalidTarget");
  assert.deepEqual(result.targets, []);
});

test("filtra relação, tipos de Actor e exclusão explícita do usuário", () => {
  const source = createToken("source", { actorId: "source", disposition: 1 });
  const ally = createToken("ally", { x: 100, actorId: "ally", disposition: 1 });
  const enemy = createToken("enemy", { x: 100, actorId: "enemy", type: "npc", disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, ally, enemy];
  const result = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "multiple", targetRelation: "enemy", targetCount: 0, targetActorTypes: "npc", targetExcludeSelf: true, targetFilterCandidates: true }, context: { selectedTokens: [source, ally, enemy] } });
  assert.deepEqual(result.targets.map((target) => target.actorId), ["enemy"]);
});

test("rejeita alcance excedido e exige token de origem para validar alcance", () => {
  const source = createToken("source", { actorId: "source" });
  const far = createToken("far", { x: 800, actorId: "far", disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, far];
  const outOfRange = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "selected", targetRange: 2 }, context: { selectedTokens: [far] } });
  assert.equal(outOfRange.reason, "outOfRange");
  globalThis.canvas.tokens.placeables = [far];
  const missingOrigin = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "selected", targetRange: 2 }, context: { selectedTokens: [far] } });
  assert.equal(missingOrigin.reason, "missingRangeOrigin");
});

test("área circular usa somente o raio configurado e aplica filtros por alvo", () => {
  const source = createToken("source", { actorId: "source", x: 0 });
  const near = createToken("near", { actorId: "near", x: 100 });
  const far = createToken("far", { actorId: "far", x: 500 });
  globalThis.canvas.tokens.placeables = [source, near, far];
  const result = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "area", targetRelation: "any", areaRadius: 2, areaOrigin: "user" } });
  assert.deepEqual(result.targets.map((target) => target.actorId), ["source", "near"]);
});

test("alvos de evento são deduplicados por Actor e mantêm IDs independentes", () => {
  const source = createToken("source", { actorId: "source" });
  const firstToken = createToken("first-token", { x: 100, actorId: "target", disposition: -1 });
  const duplicateToken = createToken("duplicate-token", { x: 200, actorId: "target", disposition: -1 });
  const secondToken = createToken("second-token", { x: 300, actorId: "other", disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, firstToken, duplicateToken, secondToken];
  const result = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "eventTargets", trigger: "attackHit", targetRelation: "enemy", targetCount: 0 }, context: { eventTriggered: true, trigger: "attackHit", targetTokens: [firstToken, duplicateToken, secondToken] } });
  assert.deepEqual(result.targets.map((target) => target.actorId), ["target", "other"]);
  assert.equal(result.targets[0].tokenUuid, firstToken.uuid);
  const wrongEvent = resolveAbilityTargets({ actor: source.actor, config: { targetMode: "eventTargets", trigger: "attackHit" }, context: { eventTriggered: true, trigger: "defenseBlockWon", targetTokens: [firstToken] } });
  assert.equal(wrongEvent.reason, "eventMismatch");
});

test("seleção interativa retorna alvos filtrados e preserva cancelamento", async () => {
  const source = createToken("source", { actorId: "source" });
  const ally = createToken("ally", { actorId: "ally", x: 100, disposition: 1 });
  const enemy = createToken("enemy", { actorId: "enemy", x: 200, disposition: -1, type: "npc" });
  globalThis.canvas.tokens.placeables = [source, ally, enemy];
  const initialTargets = globalThis.game.user.targets;
  globalThis.foundry.applications.api.DialogV2 = { wait: async ({ buttons }) => buttons.find((button) => button.action === "confirm").callback(null, { form: { querySelectorAll: () => [{ value: enemy.uuid }] } }) };
  const selected = await selectAbilityTargets({ actor: source.actor, config: { targetMode: "manual", targetRelation: "enemy", targetRange: 4, targetCount: 1, targetActorTypes: "npc" } });
  assert.deepEqual(selected.targets.map((target) => target.actorId), ["enemy"]);
  globalThis.foundry.applications.api.DialogV2.wait = async () => null;
  const cancelled = await selectAbilityTargets({ actor: source.actor, config: { targetMode: "manual" } });
  assert.equal(cancelled.cancelled, true);
  globalThis.game.user.targets = initialTargets;
});

test("a lista interativa exclui candidatos fora de alcance sem invalidar os que estão dentro", async () => {
  const source = createToken("source", { actorId: "source" });
  const near = createToken("near", { actorId: "near", x: 200, disposition: -1 });
  const far = createToken("far", { actorId: "far", x: 700, disposition: -1 });
  globalThis.canvas.tokens.placeables = [source, near, far];
  let dialogContent = "";
  globalThis.foundry.applications.api.DialogV2 = {
    wait: async ({ content, buttons }) => {
      dialogContent = content;
      return buttons.find((button) => button.action === "confirm").callback(null, { form: { querySelectorAll: () => [{ value: near.uuid }] } });
    }
  };
  const selected = await selectAbilityTargets({ actor: source.actor, config: { targetMode: "manual", targetRelation: "enemy", targetRange: 3, targetCount: 1 } });
  assert.deepEqual(selected.targets.map((target) => target.actorId), ["near"]);
  assert.match(dialogContent, /Token near/);
  assert.doesNotMatch(dialogContent, /Token far/);
});
