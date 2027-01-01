import {
  ABILITY_ACTIVATION_TYPES,
  ABILITY_CATEGORIES,
  COMMON_ABILITY_OPERATION_TYPES,
  COMMON_ABILITY_ATTACK_TYPES,
  COMMON_ABILITY_ATTACK_MODES,
  COMMON_ABILITY_TEST_TYPES,
  COMMON_ABILITY_TEST_ACTORS,
  COMMON_ABILITY_TEST_METHODS,
  COMMON_ABILITY_TEST_ACTION_COST_MODES,
  COMMON_ABILITY_MODIFIER_MODES,
  COMMON_ABILITY_MODIFIER_CONTEXTS,
  COMMON_ABILITY_MODIFIER_EXPIRIES,
  COMMON_ABILITY_TRIGGERS,
  COMMON_ABILITY_RELATIONS,
  COMMON_ABILITY_AREA_ORIGINS,
  COMMON_ABILITY_DURATION_UNITS,
  COMMON_ABILITY_USE_RESETS,
  COMMON_ABILITY_MOVEMENT_DIRECTIONS,
  COMMON_ABILITY_MOVEMENT_KINDS,
  COMMON_ABILITY_MOVEMENT_TARGET_MODES,
  COMMON_ABILITY_RESOURCE_DIRECTIONS,
  COMMON_ABILITY_RESOURCE_KEYS,
  COMMON_ABILITY_TARGET_MODES
} from "../../config/ability-config.mjs";
import { ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../../config/armor-config.mjs";
import { CONDITION_DEFINITIONS, CONDITION_REGION_KEYS, CONDITION_STAGES } from "../../config/condition-config.mjs";
import { ATTRIBUTE_DEFINITIONS, SKILL_LABELS } from "../../config/constants.mjs";
import { DAMAGE_NATURES, DAMAGE_TYPES, WEAPON_COMBAT_SKILLS } from "../../config/weapon-config.mjs";
import { getCommonAbilityGroups, getCommonAbilityOperationDefinition } from "../../services/common-ability-resolution-service.mjs";
import { getCommonAbilityUpgradeChoiceFields } from "../../services/common-ability-upgrade-service.mjs";
import { CmetTabbedItemSheet } from "./tabbed-item-sheet.mjs";

function localize(key) { return game.i18n.localize(key); }

function localizedOptions(definitions, value) {
  return definitions.map((entry) => ({ ...entry, label: localize(entry.label), selected: entry.key === value }));
}

function prepareResolution(resolution, index, weapons = []) {
  const normalized = {
    id: resolution.id || foundry.utils.randomID(),
    name: resolution.name || "",
    type: resolution.type || "manual",
    executionGroup: resolution.executionGroup || "",
    requiresAcquiredUpgrade: resolution.requiresAcquiredUpgrade === true,
    upgradeId: resolution.upgradeId || "",
    choiceKey: resolution.choiceKey || "",
    choiceField: resolution.choiceField || "",
    trigger: resolution.trigger || "activation",
    maxUses: resolution.maxUses ?? 0,
    usesReset: resolution.usesReset || "never",
    formula: resolution.formula || "",
    amount: resolution.amount ?? 0,
    nature: resolution.nature || "physical",
    damageType: resolution.damageType || "impacto",
    resourceKey: resolution.resourceKey || "vida",
    direction: resolution.direction || "recover",
    reductionCharacteristic: resolution.reductionCharacteristic || "encouracado",
    reductionValue: resolution.reductionValue ?? 0,
    reductionTarget: resolution.reductionTarget || "",
    targetMode: resolution.targetMode || "self",
    targetRelation: resolution.targetRelation || "any",
    targetRange: resolution.targetRange ?? 0,
    targetCount: resolution.targetCount ?? 0,
    targetActorTypes: resolution.targetActorTypes || "",
    targetExcludeSelf: resolution.targetExcludeSelf === true,
    areaRadius: resolution.areaRadius ?? 0,
    areaOrigin: resolution.areaOrigin || "user",
    modifierSkill: resolution.modifierSkill || "",
    modifierMode: resolution.modifierMode || "add",
    modifierContext: resolution.modifierContext || "all",
    modifierValue: resolution.modifierValue ?? 0,
    modifierSourceId: resolution.modifierSourceId || "",
    modifierIncrement: resolution.modifierIncrement ?? 0,
    modifierCap: resolution.modifierCap ?? 0,
    modifierExpiry: resolution.modifierExpiry || "",
    durationUnit: resolution.durationUnit || "turns",
    durationValue: Number(resolution.durationValue) > 0 ? resolution.durationValue : resolution.durationTurns ?? 0,
    attackType: resolution.attackType || "weapon",
    attackItemId: resolution.attackItemId || "",
    attackSkill: resolution.attackSkill || "corpoACorpo",
    attackDamageFormula: resolution.attackDamageFormula || "",
    attackMode: resolution.attackMode || "normal",
    conditionKey: resolution.conditionKey || "",
    stage: resolution.stage || "",
    region: resolution.region || "",
    fearOrigin: resolution.fearOrigin || "",
    grappler: resolution.grappler || "",
    uses: resolution.uses ?? 0,
    durationTurns: resolution.durationTurns ?? 0,
    movementSpaces: resolution.movementSpaces ?? 0,
    movementDirection: resolution.movementDirection || "manual",
    movementKind: resolution.movementKind || "voluntary",
    movementCheckRequired: resolution.movementCheckRequired === true,
    movementCheckDescription: resolution.movementCheckDescription || "",
    confirmBeforeExecution: resolution.confirmBeforeExecution === true,
    description: resolution.description || ""
  };
  const condition = CONDITION_DEFINITIONS.find(({ key }) => key === normalized.conditionKey);
  const parameters = condition?.parameters ?? [];
  return {
    ...normalized,
    index,
    typeLabel: localize(getCommonAbilityOperationDefinition(normalized).label),
    operationTypes: localizedOptions(COMMON_ABILITY_OPERATION_TYPES, normalized.type),
    targetModes: localizedOptions(COMMON_ABILITY_TARGET_MODES, normalized.targetMode),
    resourceKeys: localizedOptions(COMMON_ABILITY_RESOURCE_KEYS, normalized.resourceKey),
    directions: localizedOptions(COMMON_ABILITY_RESOURCE_DIRECTIONS, normalized.direction),
    movementDirections: localizedOptions(COMMON_ABILITY_MOVEMENT_DIRECTIONS, normalized.movementDirection),
    movementKinds: localizedOptions(COMMON_ABILITY_MOVEMENT_KINDS, normalized.movementKind),
    movementTargetModes: localizedOptions(COMMON_ABILITY_MOVEMENT_TARGET_MODES, normalized.targetMode),
    triggerOptions: localizedOptions(COMMON_ABILITY_TRIGGERS, normalized.trigger),
    useResetOptions: localizedOptions(COMMON_ABILITY_USE_RESETS, normalized.usesReset),
    modifierModes: localizedOptions(COMMON_ABILITY_MODIFIER_MODES, normalized.modifierMode),
    modifierContexts: localizedOptions(COMMON_ABILITY_MODIFIER_CONTEXTS, normalized.modifierContext),
    modifierExpiries: localizedOptions(COMMON_ABILITY_MODIFIER_EXPIRIES, normalized.modifierExpiry),
    showTriggeredModifier: normalized.trigger !== "activation",
    modifierSkills: ATTRIBUTE_DEFINITIONS.map((definition) => ({
      label: localize(definition.label),
      skills: definition.skills.map((key) => ({ key, label: SKILL_LABELS[key], selected: key === normalized.modifierSkill }))
    })),
    durationUnits: localizedOptions(COMMON_ABILITY_DURATION_UNITS, normalized.durationUnit),
    relationOptions: localizedOptions(COMMON_ABILITY_RELATIONS, normalized.targetRelation),
    areaOrigins: localizedOptions(COMMON_ABILITY_AREA_ORIGINS, normalized.areaOrigin),
    attackTypes: localizedOptions(COMMON_ABILITY_ATTACK_TYPES, normalized.attackType),
    attackModes: localizedOptions(COMMON_ABILITY_ATTACK_MODES, normalized.attackMode),
    attackSkills: localizedOptions(WEAPON_COMBAT_SKILLS, normalized.attackSkill),
    attackWeapons: weapons.map((weapon) => ({ id: weapon.id, name: weapon.name, selected: weapon.id === normalized.attackItemId })),
    reductionCharacteristics: Object.entries(ARMOR_REDUCTION_RULES).map(([key, rule]) => ({ key, label: localize(rule.label), selected: key === normalized.reductionCharacteristic })),
    reductionTargets: ARMOR_ELEMENTS.map((entry) => ({ ...entry, label: localize(entry.label), selected: entry.key === normalized.reductionTarget })),
    natures: localizedOptions(DAMAGE_NATURES, normalized.nature),
    damageTypes: localizedOptions(DAMAGE_TYPES, normalized.damageType),
    conditionOptions: CONDITION_DEFINITIONS.map((entry) => ({ ...entry, localizedLabel: localize(entry.label), selected: entry.key === normalized.conditionKey })),
    stageOptions: (CONDITION_STAGES[normalized.conditionKey] ?? []).map((key) => ({ key, label: localize(`CMET.ConditionParameters.${normalized.conditionKey}.${key}`), selected: key === normalized.stage })),
    regionOptions: CONDITION_REGION_KEYS.map((key) => ({ key, label: localize(`CMET.ConditionParameters.region.${key}`), selected: key === normalized.region })),
    showStage: parameters.includes("stage"),
    showRegion: parameters.includes("region"),
    showFearOrigin: parameters.includes("origin"),
    showGrappler: parameters.includes("grappler"),
    showUses: parameters.includes("uses"),
    showDuration: normalized.type === "conditionAdd",
    showReductionTarget: normalized.type === "damageReduction" && ARMOR_REDUCTION_RULES[normalized.reductionCharacteristic]?.targetRequired === true,
    showTarget: ["damage", "resource", "damageReduction", "modifier", "attack", "conditionAdd", "conditionRemove", "manual"].includes(normalized.type),
    showArea: normalized.targetMode === "area",
    showTargetOptions: normalized.targetMode !== "self",
    isPassive: false,
    showAttackWeapon: normalized.type === "attack" && normalized.attackType === "weapon",
    showNaturalAttack: normalized.type === "attack" && normalized.attackType === "natural"
  };
}

export class HabilidadeSheet extends CmetTabbedItemSheet {
  static DEFAULT_OPTIONS = {
    classes: ["cmet-sheet", "cmet-item-sheet", "cmet-configured-item-sheet", "cmet-ability-sheet"],
    position: { width: 620, height: 760 },
    form: { closeOnSubmit: false, submitOnChange: false }
  };

  static PARTS = { main: { template: "systems/contos-de-mar-e-terra/templates/item/habilidade-sheet.hbs", root: true } };

  constructor(...args) {
    super(...args);
    this._resolutionEditQueue = Promise.resolve();
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const system = this.item.system;
    const upgradeDefinitions = (system.upgradeDefinitions ?? []).map((entry, index) => ({
      ...entry,
      index,
      acquired: (system.acquiredUpgradeIds ?? []).includes(entry.id),
      showMissingCost: !String(entry.costText ?? "").trim(),
      showMissingRequirements: !String(entry.requirements ?? "").trim()
    }));
    return {
      ...context,
      item: this.item,
      system,
      categories: ABILITY_CATEGORIES.map((entry) => ({
        ...entry,
        label: game.i18n.localize(entry.label),
        selected: entry.key === system.category
      })),
      activationTypes: ABILITY_ACTIVATION_TYPES.map((entry) => ({
        ...entry,
        label: game.i18n.localize(entry.label),
        selected: entry.key === (system.activationType ?? "ativa")
      })),
      skillGroups: ATTRIBUTE_DEFINITIONS.map((definition) => ({
        label: game.i18n.localize(definition.label),
        skills: definition.skills.map((key) => ({ key, label: SKILL_LABELS[key], selected: key === system.rollSkill }))
      })),
      opposedSkillGroups: ATTRIBUTE_DEFINITIONS.map((definition) => ({
        label: game.i18n.localize(definition.label),
        skills: definition.skills.map((key) => ({ key, label: SKILL_LABELS[key], selected: key === system.testOpposedSkill }))
      })),
      testTypes: localizedOptions(COMMON_ABILITY_TEST_TYPES.filter((entry) => entry.key !== "opposed" || system.testType === "opposed"), system.testType || "manual"),
      testActorModes: localizedOptions(COMMON_ABILITY_TEST_ACTORS, system.testActorMode || "user"),
      testMethods: localizedOptions(COMMON_ABILITY_TEST_METHODS, system.testResolutionMode || "fixed"),
      testActionCostModes: localizedOptions(COMMON_ABILITY_TEST_ACTION_COST_MODES, system.testActionCostMode || "current"),
      showResistanceMethod: system.testType === "resistance",
      showOpposedSkill: system.testType === "opposed" || (system.testType === "resistance" && system.testResolutionMode === "opposed"),
      testSuccessGroups: [{ name: "", label: localize("CMET.Ability.Tests.NoConsequence"), selected: !system.testSuccessGroup }, ...getCommonAbilityGroups(this.item).map(({ name }) => ({ name, label: name, selected: name === system.testSuccessGroup }))],
      testFailureGroups: [{ name: "", label: localize("CMET.Ability.Tests.NoConsequence"), selected: !system.testFailureGroup }, ...getCommonAbilityGroups(this.item).map(({ name }) => ({ name, label: name, selected: name === system.testFailureGroup }))],
      weapons: this.item.parent?.items?.contents?.filter((entry) => entry.type === "arma") ?? [],
      canConfigureAcquisition: this.item.parent?.documentName === "Actor",
      upgradeDefinitions,
      upgradeChoices: (system.upgradeChoices ?? []).map((entry, index) => ({ ...entry, index, upgradeName: upgradeDefinitions.find((definition) => definition.id === entry.upgradeId)?.name ?? localize("CMET.Ability.Upgrades.BaseAbility") })),
      resolutions: (system.manualResolutions ?? []).map((resolution, index) => ({
        ...prepareResolution(resolution, index, this.item.parent?.items?.contents?.filter((entry) => entry.type === "arma") ?? []),
        isPassive: system.activationType === "passiva",
        upgradeOptions: [{ id: "", name: localize("CMET.Ability.Upgrades.BaseAbility"), selected: !resolution.upgradeId }, ...upgradeDefinitions.map(({ id, name }) => ({ id, name, selected: id === resolution.upgradeId }))],
        choiceFields: [{ key: "", label: "—", selected: !resolution.choiceField }, ...getCommonAbilityUpgradeChoiceFields().map((key) => ({ key, label: key, selected: key === resolution.choiceField }))]
      }))
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this._resolutionListeners?.abort();
    this._resolutionListeners = new AbortController();
    this.element.addEventListener("click", (event) => {
      const upgradeButton = event.target.closest("[data-upgrade-action]");
      if (upgradeButton) {
        event.preventDefault();
        event.stopPropagation();
        Promise.resolve(this._resolutionEditQueue).then(() => this.#handleUpgradeAction(upgradeButton.dataset.upgradeAction, Number(upgradeButton.dataset.upgradeIndex)))
          .catch(() => ui.notifications.warn(game.i18n.localize("CMET.Ability.Upgrades.SaveFailed")));
        return;
      }
      const button = event.target.closest("[data-resolution-action]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      Promise.resolve(this._fieldEditQueue).then(() => this.#handleResolutionAction(button.dataset.resolutionAction, Number(button.closest("[data-resolution-index]")?.dataset.resolutionIndex)))
        .catch(() => ui.notifications.warn(game.i18n.localize("CMET.Ability.Resolutions.Notifications.UpdateFailed")));
    }, { signal: this._resolutionListeners.signal });
  }

  async _onFieldChange(event) {
    const input = event.target.closest("[name]");
    const match = input?.name.match(/^system\.manualResolutions\.(\d+)\.([^.]+)$/);
    const upgradeDefinitionMatch = input?.name.match(/^system\.upgradeDefinitions\.(\d+)\.([^.]+)$/);
    const upgradeChoiceMatch = input?.name.match(/^system\.upgradeChoices\.(\d+)\.([^.]+)$/);
    if (!match && !upgradeDefinitionMatch && !upgradeChoiceMatch) {
      const acquiredInput = input?.closest("[data-acquired-upgrade-id]");
      if (acquiredInput) return this.#setUpgradeAcquired(acquiredInput.dataset.acquiredUpgradeId, acquiredInput.checked);
      return super._onFieldChange(event);
    }

    const [, rawIndex, field] = match ?? upgradeDefinitionMatch ?? upgradeChoiceMatch;
    const index = Number(rawIndex);
    const value = input.type === "checkbox"
      ? input.checked
      : input.type === "number"
        ? (input.value === "" ? 0 : Number(input.value))
        : input.value;
    const shouldRender = input.matches("[data-parameter-toggle]");

    this._resolutionEditQueue = this._resolutionEditQueue.then(async () => {
      if (match) {
        const resolutions = foundry.utils.deepClone(this.item.system.manualResolutions ?? []);
        if (!resolutions[index]) return;
        resolutions[index][field] = value;
        await this.item.update({ "system.manualResolutions": resolutions }, { render: false });
      } else {
        const path = upgradeDefinitionMatch ? "upgradeDefinitions" : "upgradeChoices";
        const entries = foundry.utils.deepClone(this.item.system[path] ?? []);
        if (!entries[index]) return;
        entries[index][field] = value;
        await this.item.update({ [`system.${path}`]: entries }, { render: false });
      }
      if (shouldRender) await this.render();
    }).catch((error) => {
      console.error("CMET | Falha ao salvar resolução de habilidade", error);
      ui.notifications.error(game.i18n.localize("CMET.Ability.Resolutions.Notifications.UpdateFailed"));
    });
    return this._resolutionEditQueue;
  }

  async #setUpgradeAcquired(upgradeId, acquired) {
    if (this.item.parent?.documentName !== "Actor" || !upgradeId) return;
    this._resolutionEditQueue = this._resolutionEditQueue.then(async () => {
      const ids = [...new Set(this.item.system.acquiredUpgradeIds ?? [])];
      const next = acquired ? [...ids, upgradeId] : ids.filter((id) => id !== upgradeId);
      await this.item.update({ "system.acquiredUpgradeIds": next }, { render: false });
    }).catch(() => ui.notifications.warn(game.i18n.localize("CMET.Ability.Upgrades.SaveFailed")));
    return this._resolutionEditQueue;
  }

  async #handleUpgradeAction(action, index) {
    if (this.item.parent?.documentName !== "Actor" || this.item.isOwner === false) return;
    this._resolutionEditQueue = this._resolutionEditQueue.then(async () => {
      const definitions = foundry.utils.deepClone(this.item.system.upgradeDefinitions ?? []);
      const choices = foundry.utils.deepClone(this.item.system.upgradeChoices ?? []);
      if (action === "add") definitions.push({ id: foundry.utils.randomID(), name: "", description: "", costText: "", requirements: "" });
      if (action === "add-base-choice") choices.push({ id: foundry.utils.randomID(), upgradeId: "", key: "", label: "", value: "" });
      if (action === "remove" && definitions[index]) {
        const id = definitions[index].id;
        definitions.splice(index, 1);
        await this.item.update({ "system.acquiredUpgradeIds": (this.item.system.acquiredUpgradeIds ?? []).filter((entry) => entry !== id), "system.upgradeChoices": choices.filter((entry) => entry.upgradeId !== id) }, { render: false });
      }
      if (action === "add-choice" && definitions[index]) choices.push({ id: foundry.utils.randomID(), upgradeId: definitions[index].id, key: "", label: "", value: "" });
      if (action === "remove-choice" && choices[index]) choices.splice(index, 1);
      this._uiState.activeTab = this.tabGroups.primary ?? this._uiState.activeTab;
      await this.item.update({ "system.upgradeDefinitions": definitions, "system.upgradeChoices": choices }, { render: false });
      await this.render();
    }).catch(() => ui.notifications.warn(game.i18n.localize("CMET.Ability.Upgrades.SaveFailed")));
    return this._resolutionEditQueue;
  }

  async #handleResolutionAction(action, index) {
    if (this.item.isOwner === false) {
      ui.notifications.warn(game.i18n.localize("CMET.Ability.Notifications.NoPermission"));
      return;
    }
    this._resolutionEditQueue = this._resolutionEditQueue.then(async () => {
      const resolutions = foundry.utils.deepClone(this.item.system.manualResolutions ?? []);
      if (action === "add") resolutions.push({ id: foundry.utils.randomID(), name: "", type: "manual", executionGroup: "", trigger: "activation", maxUses: 0, usesReset: "never", formula: "", amount: 0, nature: "physical", damageType: "impacto", resourceKey: "vida", direction: "recover", reductionCharacteristic: "encouracado", reductionValue: 0, reductionTarget: "", targetMode: "self", targetRelation: "any", targetRange: 0, areaRadius: 0, areaOrigin: "user", modifierSkill: "", modifierMode: "add", modifierContext: "all", modifierValue: 0, modifierSourceId: "", modifierIncrement: 0, modifierCap: 0, modifierExpiry: "", durationUnit: "turns", durationValue: 0, attackType: "weapon", attackItemId: "", attackSkill: "corpoACorpo", attackDamageFormula: "", attackMode: "normal", conditionKey: "", stage: "", region: "", fearOrigin: "", grappler: "", uses: 0, durationTurns: 0, description: "" });
      if (["remove", "up", "down"].includes(action) && (!Number.isInteger(index) || !resolutions[index])) return;
      if (action === "remove") resolutions.splice(index, 1);
      if (action === "up" && index > 0) [resolutions[index - 1], resolutions[index]] = [resolutions[index], resolutions[index - 1]];
      if (action === "down" && index < resolutions.length - 1) [resolutions[index + 1], resolutions[index]] = [resolutions[index], resolutions[index + 1]];
      this._uiState.activeTab = this.tabGroups.primary ?? this._uiState.activeTab;
      await this.item.update({ "system.manualResolutions": resolutions }, { render: false });
      await this.render();
    }).catch((error) => {
      console.error("CMET | Falha ao atualizar resoluções de habilidade", error);
      ui.notifications.warn(game.i18n.localize("CMET.Ability.Resolutions.Notifications.UpdateFailed"));
    });
    return this._resolutionEditQueue;
  }
}
