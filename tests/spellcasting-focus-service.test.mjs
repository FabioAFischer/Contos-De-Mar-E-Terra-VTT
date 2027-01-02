import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFocusPersistence,
  calculateFocusAdjustedManaCost,
  calculateFocusManaReduction,
  getExplicitTrajectoryDistance,
  isFocusHeldWithTwoHands,
  resolveCastingFocus,
  resolveFocusTrajectoryDamagePart
} from "../module/services/spellcasting-focus-service.mjs";

function focus({ id = "focus", equipped = true, characteristics = {} } = {}) {
  return {
    id,
    type: "focoConjuracao",
    system: {
      equipped,
      characteristics: {
        eficiencia: { enabled: false, manaReduction: 0 },
        persistencia: { enabled: false, durationTurns: 0 },
        trajetoria: { enabled: false, damageFormula: "" },
        ...characteristics
      }
    }
  };
}

function actor({ foci = [], mainHand = "", offHand = "" } = {}) {
  return {
    system: { hands: { mainHand, offHand } },
    items: { contents: foci }
  };
}

test("Eficiência reduz Mana somente com um foco equipado e registrado nas duas mãos", () => {
  const staff = focus({ characteristics: { eficiencia: { enabled: true, manaReduction: 2 } } });
  const caster = actor({ foci: [staff], mainHand: staff.id, offHand: staff.id });
  assert.equal(isFocusHeldWithTwoHands(caster, staff), true);
  assert.equal(calculateFocusManaReduction(caster), 2);
  assert.equal(calculateFocusAdjustedManaCost(6, caster), 4);
  assert.equal(calculateFocusAdjustedManaCost(1, caster), 0);

  caster.system.hands.offHand = "weapon";
  assert.equal(calculateFocusAdjustedManaCost(6, caster), 6);
  caster.system.hands.offHand = staff.id;
  staff.system.equipped = false;
  assert.equal(calculateFocusAdjustedManaCost(6, caster), 6);
});

test("o serviço exige escolha explícita e não acumula focos equipados ambíguos", () => {
  const first = focus({ id: "first", characteristics: { eficiencia: { enabled: true, manaReduction: 2 } } });
  const second = focus({ id: "second", characteristics: { eficiencia: { enabled: true, manaReduction: 5 } } });
  const caster = actor({ foci: [first, second], mainHand: second.id, offHand: second.id });
  assert.equal(resolveCastingFocus(caster).reason, "multipleEquippedFoci");
  assert.equal(calculateFocusAdjustedManaCost(10, caster), 10);
  assert.equal(resolveCastingFocus(caster, second.id).focus, second);
  assert.equal(calculateFocusAdjustedManaCost(10, caster, second.id), 5);
  assert.equal(resolveCastingFocus(caster, "not-equipped").reason, "invalidFocusSelection");
});

test("Persistência aumenta apenas durações configuradas em turnos e não altera a magia", () => {
  const focusItem = focus({ characteristics: { persistencia: { enabled: true, durationTurns: 1 } } });
  const caster = actor({ foci: [focusItem] });
  const source = { durationUnit: "turns", durationTurns: 2 };
  assert.deepEqual(applyFocusPersistence(source, caster), { durationUnit: "turns", durationTurns: 3 });
  assert.equal(source.durationTurns, 2);
  assert.equal(applyFocusPersistence({ durationUnit: "minutes", durationValue: 5, durationTurns: 0 }, caster).durationValue, 5);
  assert.equal(applyFocusPersistence({ durationUnit: "instant", durationTurns: 0 }, caster).durationTurns, 0);
});

test("Trajetória escala a fórmula de Alcance usando somente distância medida explícita", () => {
  const wand = focus({ characteristics: { trajetoria: { enabled: true, damageFormula: "1d6+2" } } });
  const caster = actor({ foci: [wand] });
  const mechanics = { targeting: { type: "single" } };
  const damageParts = [{ nature: "magical", type: "raio" }];
  assert.equal(resolveFocusTrajectoryDamagePart({ actor: caster, mechanics, distanceSpaces: 3, damageParts }).part.formula, "3d6+6");
  assert.equal(resolveFocusTrajectoryDamagePart({ actor: caster, mechanics, damageParts }).reason, "measuredPathRequired");
  assert.equal(resolveFocusTrajectoryDamagePart({ actor: caster, mechanics: { targeting: { type: "area" } }, distanceSpaces: 3, damageParts }).reason, "unsupportedTargeting");
  assert.equal(resolveFocusTrajectoryDamagePart({ actor: caster, mechanics, distanceSpaces: 3, damageParts: [{ type: "fogo" }, { type: "raio" }] }).reason, "ambiguousDamageType");
});

test("distância de Trajetória aceita somente espaços inteiros positivos já informados pelo fluxo", () => {
  const target = { actor: { id: "actor-target" }, token: { id: "token-target", document: { id: "token-target" } } };
  assert.equal(getExplicitTrajectoryDistance(target, { "token-target": 4 }), 4);
  assert.equal(getExplicitTrajectoryDistance(target, new Map([["actor-target", 2]])), 2);
  assert.equal(getExplicitTrajectoryDistance(target, { "token-target": 4.5 }), null);
  assert.equal(getExplicitTrajectoryDistance(target, null), null);
});
