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
