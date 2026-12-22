import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  users: [{ id: "gm", active: true, isGM: true }],
  user: { id: "gm", color: "#4f8f92", isGM: true },
  time: { worldTime: 1000 },
  i18n: { localize: (key) => key, format: (key, data) => `${key}:${JSON.stringify(data)}` },
  actors: { contents: [] }
};
globalThis.foundry = { utils: { randomID: (() => { let id = 0; return () => `area-${++id}`; })() } };
globalThis.CONST = { REGION_VISIBILITY: { ALWAYS: 0 }, TOKEN_SHAPES: { RECTANGLE_1: 0 }, DOCUMENT_OWNERSHIP_LEVELS: { OWNER: 3 } };
globalThis.Hooks = { callAll() {}, on() {} };

const { SpellRegionService } = await import("../module/services/spell-region-service.mjs");
const { SpellBarrierService } = await import("../module/services/spell-barrier-service.mjs");
const { applyDamage } = await import("../module/services/damage-application-service.mjs");

const canvas = {
  dimensions: { distancePixels: 100 },
  grid: { size: 100 },
  tokens: { placeables: [] }
};
globalThis.canvas = canvas;

function token(id, x, y, actor, width = 1, height = 1) {
  const document = { id, x, y, width, height, elevation: 0, actor };
  return { id, document, actor, center: { x: x + width * 50, y: y + height * 50 } };
}

function actor(id, hp = 30) {
  return {
    id, uuid: `Actor.${id}`, name: id,
    system: { resources: { vida: { value: hp } } }, flags: {}, effects: [],
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = value; },
    testUserPermission() { return true; },
    async update(data) { this.system.resources.vida.value = data["system.resources.vida.value"]; },
    async createEmbeddedDocuments(_type, entries) { const effect = { id: "effect-1", ...entries[0] }; this.effects.push(effect); return [effect]; },
    async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter((effect) => !ids.includes(effect.id)); }
  };
}

function scene() {
  const value = { uuid: "Scene.test", regions: { contents: [] } };
  value.createEmbeddedDocuments = async (_type, entries) => {
    const source = entries[0];
    const region = {
      id: `region-${value.regions.contents.length + 1}`,
      uuid: `Scene.test.Region.${value.regions.contents.length + 1}`,
      flags: source.flags,
      shapes: source.shapes,
      active: true,
      getFlag(scope, key) { return this.flags[scope]?.[key] ?? null; },
      testPoint(point) {
        const shape = this.shapes[0];
        return Math.hypot(point.x - shape.x, point.y - shape.y) <= shape.radius;
      },
      async update(data) { this.flags = data[`flags.${game.system.id}.spellRegion`] ? { [game.system.id]: { spellRegion: data[`flags.${game.system.id}.spellRegion`] } } : this.flags; },
      async delete() { value.regions.contents = value.regions.contents.filter((entry) => entry !== this); }
    };
    value.regions.contents.push(region);
    return [region];
  };
  return value;
}

test("área converte espaços do grid em pixels e rejeita geometria não suportada", () => {
  assert.equal(SpellRegionService.areaRadiusPixels(4, canvas), 400);
  const result = SpellRegionService.validateAreaConfiguration({ actor: {}, mechanics: { targeting: { type: "area", areaOrigin: "point", areaAttachment: "fixed", areaShape: "cone", areaSize: 4 } }, center: { x: 0, y: 0 } });
  assert.deepEqual(result, { valid: false, code: "unsupportedAreaShape" });
});

test("área valida origem, tamanho e alcance do ponto escolhido", () => {
  const caster = actor("caster");
  const casterToken = token("caster-token", 0, 0, caster);
  canvas.tokens.placeables = [casterToken];
  const mechanics = { targeting: { type: "area", areaOrigin: "point", areaAttachment: "fixed", areaShape: "radius", areaSize: 4, range: 5 } };
  assert.equal(SpellRegionService.validateAreaConfiguration({ actor: caster, mechanics, center: { x: 300, y: 400 } }).valid, true);
  assert.equal(SpellRegionService.validateAreaConfiguration({ actor: caster, mechanics, center: { x: 900, y: 0 } }).code, "rangeExceeded");
  mechanics.targeting.areaSize = 0;
  assert.equal(SpellRegionService.validateAreaConfiguration({ actor: caster, mechanics, center: { x: 0, y: 0 } }).code, "invalidAreaSize");
});

test("região detecta tokens grandes por geometria e mantém associação da magia", () => {
  const caster = actor("caster");
  const target = actor("target");
  const inside = token("inside", 250, 100, target, 2, 2);
  const outside = token("outside", 700, 700, actor("outside"));
  const region = {
    tokens: new Set(),
    testPoint(point) { return Math.hypot(point.x - 300, point.y - 300) <= 250; }
  };
  assert.equal(SpellRegionService.isTokenInRegion(region, inside), true);
  assert.equal(SpellRegionService.isTokenInRegion(region, outside), false);
  const data = SpellRegionService.buildAreaRegionData({ actor: caster, item: { id: "spell", name: "Globo de Energia" }, mechanics: { targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" } }, center: { x: 300, y: 300 }, instanceId: "spell-1", canvasObject: canvas });
  assert.equal(data.shapes[0].type, "circle");
  assert.equal(data.shapes[0].radius, 400);
  assert.equal(data.flags[game.system.id].spellInstanceId, "spell-1");
  assert.equal(data.flags[game.system.id].sceneUuid, null);
});

test("barreira de área é compartilhada entre tokens e destrói a região ao zerar", async () => {
  const caster = actor("caster");
  const targetA = actor("a");
  const targetB = actor("b");
  const tokenA = token("token-a", 100, 100, targetA);
  const tokenB = token("token-b", 150, 150, targetB);
  canvas.tokens.placeables = [tokenA, tokenB];
  canvas.scene = scene();
  const mechanics = { targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" }, durationUnit: "hours", durationValue: 1 };
  const created = await SpellBarrierService.createAreaBarrier({ actor: caster, sourceActor: caster, sourceItem: { id: "globo", uuid: "Item.globo", name: "Globo de Energia" }, spellInstanceId: "instance-area", effect: { amount: 35, absorption: { channel: "nature", target: "magical", multiplier: 0.5 } }, mechanics, center: { x: 200, y: 200 } });
  assert.equal(created.barrier.current, 35);
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: tokenA }).length, 1);
  const first = await applyDamage({ actor: targetA, token: tokenA, amount: 10, damageGroups: [{ nature: "magical", finalDamage: 10 }] });
  const second = await applyDamage({ actor: targetB, token: tokenB, amount: 20, damageGroups: [{ nature: "magical", finalDamage: 20 }] });
  assert.equal(first.barrierAbsorbed, 5);
  assert.equal(second.barrierAbsorbed, 10);
  assert.equal(canvas.scene.regions.contents[0].getFlag(game.system.id, "spellRegion").barrier.current, 20);
  const third = await applyDamage({ actor: targetA, token: tokenA, amount: 40, damageGroups: [{ nature: "magical", finalDamage: 40 }] });
  assert.equal(third.barrierDestroyed, true);
  assert.equal(canvas.scene.regions.contents.length, 0);
});
