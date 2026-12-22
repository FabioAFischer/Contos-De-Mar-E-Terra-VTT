import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = {
  system: { id: "contos-de-mar-e-terra" },
  time: { worldTime: 1000 },
  users: [{ id: "gm", active: true, isGM: true }],
  user: { id: "gm", isGM: true },
  i18n: { localize: (key) => key, format: (key, data) => `${key}:${JSON.stringify(data)}` }
};
globalThis.foundry = { utils: { randomID: (() => { let id = 0; return () => `barrier-${++id}`; })() } };

const { SpellBarrierService } = await import("../module/services/spell-barrier-service.mjs");
const { applyDamage } = await import("../module/services/damage-application-service.mjs");

function actor(hp = 30) {
  return {
    id: "target",
    uuid: "Actor.target",
    name: "Alvo",
    system: { resources: { vida: { value: hp } } },
    flags: {},
    effects: [],
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = value; },
    async unsetFlag(_scope, key) { delete this.flags[key]; },
    testUserPermission() { return true; },
    async update(data) { this.system.resources.vida.value = data["system.resources.vida.value"]; },
    async createEmbeddedDocuments(_type, entries) {
      const effect = { id: "effect-1", ...entries[0] };
      this.effects.push(effect);
      return [effect];
    },
    async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter((effect) => !ids.includes(effect.id)); }
  };
}

test("barreira absorve dano parcial e preserva a Vida", async () => {
  const target = actor();
  const created = await SpellBarrierService.createBarrier({
    targetActor: target,
    sourceActor: { uuid: "Actor.caster" },
    sourceItem: { id: "spell", uuid: "Item.shield", name: "Escudo Arcano" },
    spellInstanceId: "instance-1",
    effect: { amount: 20 },
    mechanics: { durationUnit: "hours", durationValue: 1 }
  });
  const result = await applyDamage({ actor: target, amount: 12 });
  assert.equal(created.barrier.current, 20);
  assert.equal(result.barrierAbsorbed, 12);
  assert.equal(target.getFlag(game.system.id, "spellBarriers")[0].current, 8);
  assert.equal(target.system.resources.vida.value, 30);
});

test("barreira destruída deixa somente o dano excedente na Vida", async () => {
  const target = actor();
  await SpellBarrierService.createBarrier({ targetActor: target, sourceItem: { uuid: "Item.shield", name: "Escudo Arcano" }, spellInstanceId: "instance-2", effect: { amount: 8 }, mechanics: { durationUnit: "hours", durationValue: 1 } });
  const result = await applyDamage({ actor: target, amount: 15 });
  assert.equal(result.barrierAbsorbed, 8);
  assert.equal(result.barrierDestroyed, true);
  assert.equal(result.damageAfterBarriers, 7);
  assert.equal(target.system.resources.vida.value, 23);
  assert.equal(target.getFlag(game.system.id, "spellBarriers").length, 0);
  assert.equal(target.effects.length, 0);
});

test("barreira expira pelo relógio do mundo fora do combate", async () => {
  const target = actor();
  await SpellBarrierService.createBarrier({ targetActor: target, sourceItem: { uuid: "Item.shield", name: "Escudo Arcano" }, spellInstanceId: "instance-3", effect: { amount: 30 }, mechanics: { durationUnit: "hours", durationValue: 1 } });
  const result = await SpellBarrierService.expireBarriers(target, { now: 1000 + 3600 });
  assert.equal(result.expired.length, 1);
  assert.deepEqual(target.getFlag(game.system.id, "spellBarriers"), []);
});

test("Escudo Arcano ativo não acumula uma nova conjuração", async () => {
  const target = actor();
  const sourceItem = { id: "shield", uuid: "Item.escudo-arcano", name: "Escudo Arcano" };
  const first = await SpellBarrierService.createBarrier({
    targetActor: target,
    sourceActor: target,
    sourceItem,
    spellInstanceId: "instance-first",
    effect: { amount: 30 },
    mechanics: { durationUnit: "hours", durationValue: 1 }
  });
  const second = await SpellBarrierService.createBarrier({
    targetActor: target,
    sourceActor: target,
    sourceItem,
    spellInstanceId: "instance-second",
    effect: { amount: 30 },
    mechanics: { durationUnit: "hours", durationValue: 1 }
  });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.alreadyActive, true);
  assert.equal(second.barrier.id, first.barrier.id);
  assert.equal(target.getFlag(game.system.id, "spellBarriers").length, 1);
});

test("remoção manual do escudo limpa apenas a proteção e preserva o Actor", async () => {
  const target = actor();
  const created = await SpellBarrierService.createBarrier({
    targetActor: target,
    sourceItem: { id: "shield", uuid: "Item.manual-shield", name: "Escudo Arcano" },
    spellInstanceId: "instance-manual",
    effect: { amount: 30 },
    mechanics: { durationUnit: "hours", durationValue: 1 }
  });
  const removed = await SpellBarrierService.removeBarrier(target, created.barrier.id, { reason: "manual" });
  assert.equal(removed.removed, true);
  assert.equal(target.id, "target");
  assert.deepEqual(target.getFlag(game.system.id, "spellBarriers"), []);
  assert.equal(target.effects.length, 0);
});
