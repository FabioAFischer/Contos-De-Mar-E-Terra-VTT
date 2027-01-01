import test from "node:test";
import assert from "node:assert/strict";
import {
  getAcquiredCommonAbilityUpgradeIds,
  getCommonAbilityExecutionResolutions,
  getCommonAbilityUpgradeChoice,
  getMissingCommonAbilityUpgradeChoices,
  isCommonAbilityUpgradeAcquired
} from "../module/services/common-ability-upgrade-service.mjs";

function item(system = {}) {
  return {
    system: {
      upgradeDefinitions: [{ id: "shared", name: "Alcance Ampliado", description: "Texto", costText: "5 pontos", requirements: "" }],
      acquiredUpgradeIds: [],
      upgradeChoices: [],
      manualResolutions: [
        { id: "base", name: "Base", type: "damage", formula: "1d8" },
        { id: "upgrade", name: "Aprimoramento", type: "attack", requiresAcquiredUpgrade: true, upgradeId: "shared", choiceKey: "mode", choiceField: "attackMode", attackMode: "normal" },
        { id: "unmapped", name: "Aprimoramento sem vínculo", type: "manual", requiresAcquiredUpgrade: true }
      ],
      ...system
    }
  };
}

test("copies start without acquired upgrades and omit every gated resolution until explicitly linked and acquired", () => {
  const ability = item();
  assert.deepEqual(getAcquiredCommonAbilityUpgradeIds(ability), new Set());
  assert.equal(isCommonAbilityUpgradeAcquired(ability, "shared"), false);
  assert.deepEqual(getCommonAbilityExecutionResolutions(ability).map(({ id }) => id), ["base"]);

  ability.system.acquiredUpgradeIds = ["shared"];
  assert.deepEqual(getCommonAbilityExecutionResolutions(ability).map(({ id }) => id), ["base", "upgrade"]);
  assert.equal(isCommonAbilityUpgradeAcquired(ability, "shared"), true);
});

test("configured choice overrides the linked operation and is not requested again", () => {
  const ability = item({
    acquiredUpgradeIds: ["shared"],
    upgradeChoices: [{ id: "choice-1", upgradeId: "shared", key: "mode", label: "Modo", field: "attackMode", value: "golpeDeRetaguarda" }]
  });
  const operation = getCommonAbilityExecutionResolutions(ability).find(({ id }) => id === "upgrade");
  assert.equal(operation.attackMode, "golpeDeRetaguarda");
  assert.equal(getCommonAbilityUpgradeChoice(ability, "shared", "mode").value, "golpeDeRetaguarda");
  assert.deepEqual(getMissingCommonAbilityUpgradeChoices(ability), []);
});

test("missing linked choice is exposed once for the activation flow", () => {
  const ability = item({ acquiredUpgradeIds: ["shared"] });
  assert.deepEqual(getMissingCommonAbilityUpgradeChoices(ability), [
    { key: "mode", upgradeId: "shared", label: "mode", field: "attackMode", upgradeName: "Alcance Ampliado" }
  ]);
});

test("base ability choices are persisted and reused without an upgrade purchase", () => {
  const ability = item({
    upgradeChoices: [{ id: "base-choice", upgradeId: "", key: "selectedMode", label: "Modo escolhido", value: "golpeDeRetaguarda" }],
    manualResolutions: [{ id: "base-choice-roll", type: "attack", attackMode: "normal", choiceKey: "selectedMode", choiceField: "attackMode" }]
  });
  const [operation] = getCommonAbilityExecutionResolutions(ability);
  assert.equal(operation.attackMode, "golpeDeRetaguarda");
  assert.equal(operation.configuredChoice.value, "golpeDeRetaguarda");
  assert.equal(isCommonAbilityUpgradeAcquired(ability, "shared"), false);
});

test("acquired upgrade replaces its linked operation once and unacquired option leaves the base unchanged", () => {
  const ability = item({
    upgradeDefinitions: [{ id: "shared", name: "Inspiração Compartilhada" }],
    manualResolutions: [
      { id: "confirm", type: "manual", executionGroup: "success" },
      { id: "inspired", type: "conditionAdd", executionGroup: "success", conditionKey: "inspirado", targetMode: "manual", targetRelation: "any", targetCount: 0 },
      { id: "shared-inspiration", type: "conditionAdd", executionGroup: "success", conditionKey: "inspirado", targetMode: "multiple", targetRelation: "ally", targetCount: 2, requiresAcquiredUpgrade: true, upgradeId: "shared", replacesOperationId: "inspired" }
    ]
  });

  const unavailable = getCommonAbilityExecutionResolutions(ability);
  assert.deepEqual(unavailable.map(({ id }) => id), ["confirm", "inspired"]);
  assert.equal(unavailable[1].targetMode, "manual");

  ability.system.acquiredUpgradeIds = ["shared"];
  const available = getCommonAbilityExecutionResolutions(ability);
  assert.deepEqual(available.map(({ id }) => id), ["confirm", "inspired"]);
  assert.equal(available[1].targetMode, "multiple");
  assert.equal(available[1].targetRelation, "ally");
  assert.equal(available[1].targetCount, 2);
  assert.equal(available[1].upgradeId, "shared");
  assert.equal(available.filter(({ id }) => id === "shared-inspiration").length, 0);
});

test("acquired area upgrade changes only the linked operations' validated range", () => {
  const ability = item({
    upgradeDefinitions: [{ id: "area", name: "Amplitude Sagrada" }],
    manualResolutions: [
      { id: "confirm-call", type: "manual", executionGroup: "Convocação" },
      { id: "call", type: "movement", executionGroup: "Convocação", targetMode: "selected", targetRange: 2, movementDirection: "toward" },
      { id: "area-call", type: "movement", executionGroup: "Convocação", targetMode: "selected", targetRange: 3, movementDirection: "toward", requiresAcquiredUpgrade: true, upgradeId: "area", replacesOperationId: "call" },
      { id: "confirm-repel", type: "manual", executionGroup: "Repulsão" },
      { id: "repel", type: "movement", executionGroup: "Repulsão", targetMode: "selected", targetRange: 2, movementDirection: "away" },
      { id: "area-repel", type: "movement", executionGroup: "Repulsão", targetMode: "selected", targetRange: 3, movementDirection: "away", requiresAcquiredUpgrade: true, upgradeId: "area", replacesOperationId: "repel" }
    ]
  });

  const base = getCommonAbilityExecutionResolutions(ability);
  assert.equal(base.find(({ id }) => id === "call").targetRange, 2);
  assert.equal(base.find(({ id }) => id === "repel").targetRange, 2);
  assert.equal(base.some(({ id }) => id === "area-call" || id === "area-repel"), false);

  ability.system.acquiredUpgradeIds = ["area"];
  const upgraded = getCommonAbilityExecutionResolutions(ability);
  assert.equal(upgraded.find(({ id }) => id === "call").targetRange, 3);
  assert.equal(upgraded.find(({ id }) => id === "repel").targetRange, 3);
  assert.equal(upgraded.find(({ id }) => id === "call").movementDirection, "toward");
  assert.equal(upgraded.find(({ id }) => id === "repel").movementDirection, "away");
  assert.equal(upgraded.filter(({ id }) => id === "call" || id === "repel").length, 2);
});
