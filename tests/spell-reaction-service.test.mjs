import test from "node:test";
import assert from "node:assert/strict";

import { calculateCounterspellLimit, canCounterspellCost } from "../module/services/spell-reaction-service.mjs";

test("Contra-Feitiço usa limite base 8 e rejeita custo 9 sem aprimoramento", () => {
  const config = { baseLimit: 8, limitIncrease: 3 };

  assert.equal(calculateCounterspellLimit({ ...config }), 8);
  assert.equal(canCounterspellCost(8, config), true);
  assert.equal(canCounterspellCost(9, config), false);
});

test("Contra-Feitiço aprimorado aumenta o limite em exatamente 3", () => {
  const config = { baseLimit: 8, limitIncrease: 3 };

  assert.equal(calculateCounterspellLimit({ ...config, amplified: true }), 11);
  assert.equal(canCounterspellCost(11, config, true), true);
  assert.equal(canCounterspellCost(12, config, true), false);
});
