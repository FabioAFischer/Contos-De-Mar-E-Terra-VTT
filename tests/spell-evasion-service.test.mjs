import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = { system: { id: "contos-de-mar-e-terra" }, time: { worldTime: 1000 }, user: { id: "user" }, users: [] };
globalThis.foundry = { utils: { randomID: () => "evasion-1", escapeHTML: (value) => String(value) } };
globalThis.ChatMessage = { create: async () => null, getSpeaker: () => ({}) };

const { SpellEvasionService } = await import("../module/services/spell-evasion-service.mjs");

function actor() {
  return {
    id: "target", uuid: "Actor.target", flags: {}, effects: [],
    getFlag(_scope, key) { return this.flags[key] ?? null; },
    async setFlag(_scope, key, value) { this.flags[key] = value; },
    async createEmbeddedDocuments(_type, entries) { const effect = { id: "active-effect-1", ...entries[0] }; this.effects.push(effect); return [effect]; },
    async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter((effect) => !ids.includes(effect.id)); }
  };
}

function token(id, moved = true) {
  return {
    id,
    uuid: `Scene.scene.Token.${id}`,
    document: { id, uuid: `Scene.scene.Token.${id}`, async move(position) { this.position = position; return moved; } }
  };
}

test("Manto de Dissipação consome uma vez por atacante e preserva atacantes diferentes", async () => {
  const target = actor();
  const attackerToken = token("attacker");
  const targetToken = token("target");
  await SpellEvasionService.createSpellEvasion({ targetActor: target, sourceItem: { uuid: "Item.mantle", name: "Manto" }, spellInstanceId: "spell-1", effect: { evasion: { maxDistance: 2 } }, mechanics: { durationUnit: "turns", durationTurns: 4 }, turnKey: "combat.1" });
  assert.equal((await SpellEvasionService.consumeSpellEvasion({ targetActor: target, attacker: { uuid: "Actor.a" }, attackerToken, targetToken })).evaded, true);
  assert.equal((await SpellEvasionService.consumeSpellEvasion({ targetActor: target, attacker: { uuid: "Actor.a" }, attackerToken, targetToken })).evaded, false);
  assert.equal((await SpellEvasionService.consumeSpellEvasion({ targetActor: target, attacker: { uuid: "Actor.b" }, attackerToken, targetToken })).evaded, true);
  assert.deepEqual(SpellEvasionService.getActiveSpellEvasions(target)[0].usedAttackerIds, ["Actor.a", "Actor.b"]);
});

test("Manto de Dissipação é removido junto com sua duração e seu Active Effect", async () => {
  const target = actor();
  await SpellEvasionService.createSpellEvasion({ targetActor: target, sourceItem: { uuid: "Item.mantle", name: "Manto" }, spellInstanceId: "spell-2", effect: { evasion: { maxDistance: 2 } }, mechanics: { durationUnit: "minutes", durationValue: 1 } });
  const expired = await SpellEvasionService.expireSpellEvasions(target, { now: 1060 });
  assert.equal(expired.length, 1);
  assert.deepEqual(target.getFlag(game.system.id, "spellEvasions"), []);
  assert.equal(target.effects.length, 0);
});
