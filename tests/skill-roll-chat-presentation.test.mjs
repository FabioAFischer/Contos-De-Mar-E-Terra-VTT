import test from "node:test";
import assert from "node:assert/strict";

import { sendSkillRollToChat } from "../module/services/skill-roll-service.mjs";

test("teste de conjuração usa o cartão D100 com conjurador, magia e escola", async () => {
  let context;
  let messageData;
  globalThis.game = {
    i18n: { localize: (key) => key },
    actors: { get: () => null }
  };
  globalThis.foundry = {
    applications: { handlebars: { renderTemplate: async (_path, data) => { context = data; return "skill-card"; } } }
  };
  globalThis.ChatMessage = {
    getSpeaker: ({ actor }) => ({ actor: actor.id }),
    create: async (data) => { messageData = data; return data; }
  };
  const actor = { id: "tyra" };
  const roll = { toMessage: async (data) => data };

  await sendSkillRollToChat({
    actorId: actor.id,
    actorName: "Tyra",
    skillKey: "evocacao",
    skillLabel: "Evocação",
    baseValue: 50,
    modifier: 0,
    effectiveTarget: 50,
    degree: "optimalSuccess",
    rollMode: "normal",
    rollResults: [{ value: 23, active: true, discarded: false }],
    roll
  }, {
    actor,
    context: { type: "spell", itemName: "Bola de Fogo", schoolLabel: "Evocação" }
  });

  assert.equal(context.contextTitle, "Tyra — Bola de Fogo");
  assert.equal(context.contextSubtitle, "Evocação");
  assert.equal(context.degreeLabel, "CMET.Rolling.optimalSuccess");
  assert.deepEqual(context.rolls, [{ value: 23, selected: true, discarded: false }]);
  assert.equal(messageData.content, "skill-card");
});
