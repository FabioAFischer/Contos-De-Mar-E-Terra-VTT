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

test("barreira fixa usa a origem persistida quando o RegionDocument não expõe testPoint", () => {
  const target = actor("fallback-target");
  const inside = token("fallback-inside", 250, 250, target);
  const outside = token("fallback-outside", 800, 800, actor("fallback-outside"));
  const region = {
    flags: {
      [game.system.id]: {
        spellRegion: {
          cmetType: "spellRegion",
          area: { shape: "radius", size: 4, center: { x: 300, y: 300 } }
        }
      }
    },
    getFlag(scope, key) { return this.flags[scope]?.[key] ?? null; }
  };
  assert.equal(SpellRegionService.isTokenInRegion(region, inside), true);
  assert.equal(SpellRegionService.isTokenInRegion(region, outside), false);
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
  assert.equal(first.damageFinal, 0);
  assert.equal(targetA.system.resources.vida.value, 30);
  assert.equal(second.barrierAbsorbed, 10);
  assert.equal(second.damageFinal, 0);
  assert.equal(targetB.system.resources.vida.value, 30);
  assert.equal(canvas.scene.regions.contents[0].getFlag(game.system.id, "spellRegion").barrier.current, 20);
  const third = await applyDamage({ actor: targetA, token: tokenA, amount: 40, damageGroups: [{ nature: "magical", finalDamage: 40 }] });
  assert.equal(third.barrierDestroyed, true);
  assert.equal(canvas.scene.regions.contents.length, 0);
});

test("Globo aplica o excedente mágico depois de consumir os PV da barreira", async () => {
  const caster = actor("caster-magic-overflow");
  const target = actor("target-magic-overflow", 30);
  const targetToken = token("target-magic-overflow-token", 100, 100, target);
  canvas.tokens.placeables = [targetToken];
  canvas.scene = scene();
  await SpellBarrierService.createAreaBarrier({
    actor: caster,
    sourceActor: caster,
    sourceItem: { id: "globo-overflow", uuid: "Item.globo-overflow", name: "Globo de Energia" },
    spellInstanceId: "instance-magic-overflow",
    effect: { amount: 3, absorption: { channel: "nature", target: "magical", multiplier: 0.5 } },
    mechanics: { targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" }, durationUnit: "hours", durationValue: 1 },
    center: { x: 200, y: 200 }
  });
  const result = await applyDamage({ actor: target, token: targetToken, amount: 10, damageGroups: [{ nature: "magical", finalDamage: 10 }] });
  assert.equal(result.barrierAbsorbed, 3);
  assert.equal(result.damageFinal, 2);
  assert.equal(target.system.resources.vida.value, 28);
});

test("Globo de Energia expira após uma hora e remove a região fixa", async () => {
  const caster = actor("caster-duration");
  const target = actor("target-duration");
  canvas.tokens.placeables = [token("target-duration-token", 100, 100, target)];
  canvas.scene = scene();
  const created = await SpellBarrierService.createAreaBarrier({
    actor: caster,
    sourceActor: caster,
    sourceItem: { id: "globo-duration", uuid: "Item.globo-duration", name: "Globo de Energia" },
    spellInstanceId: "instance-duration",
    effect: { amount: 35, absorption: { channel: "nature", target: "magical", multiplier: 0.5 } },
    mechanics: { targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" }, durationUnit: "hours", durationValue: 1 },
    center: { x: 200, y: 200 }
  });
  assert.equal(created.barrier.current, 35);
  const expired = await SpellBarrierService.expireAreaBarriers({ scene: canvas.scene, now: 1000 + 3600 });
  assert.equal(expired.length, 1);
  assert.equal(canvas.scene.regions.contents.length, 0);
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: canvas.tokens.placeables[0] }).length, 0);
});

test("Globo de Energia mantém uma única barreira compartilhada para tokens que entram e saem", async () => {
  const caster = actor("caster-movement");
  const first = actor("first-movement");
  const second = actor("second-movement");
  const firstToken = token("first-movement-token", 100, 100, first);
  const secondToken = token("second-movement-token", 700, 700, second);
  canvas.tokens.placeables = [firstToken, secondToken];
  canvas.scene = scene();
  await SpellBarrierService.createAreaBarrier({
    actor: caster,
    sourceActor: caster,
    sourceItem: { id: "globo-movement", uuid: "Item.globo-movement", name: "Globo de Energia" },
    spellInstanceId: "instance-movement",
    effect: { amount: 35, absorption: { channel: "nature", target: "magical", multiplier: 0.5 } },
    mechanics: { targeting: { type: "area", areaShape: "radius", areaSize: 4, areaOrigin: "point", areaAttachment: "fixed" }, durationUnit: "hours", durationValue: 1 },
    center: { x: 300, y: 300 }
  });
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: firstToken }).length, 1);
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: secondToken }).length, 0);
  secondToken.document.x = 300;
  secondToken.document.y = 300;
  secondToken.center = { x: 350, y: 350 };
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: secondToken }).length, 1);
  secondToken.document.x = 700;
  secondToken.document.y = 700;
  secondToken.center = { x: 750, y: 750 };
  assert.equal(SpellBarrierService.getActiveAreaBarriers({ token: secondToken }).length, 0);
});
