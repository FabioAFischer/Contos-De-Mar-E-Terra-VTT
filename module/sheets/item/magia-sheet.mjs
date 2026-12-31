import { ATTRIBUTE_DEFINITIONS } from "../../config/constants.mjs";
import { createSpellEffect, SPELL_AREA_ATTACHMENTS, SPELL_AREA_ORIGINS, SPELL_AREA_SHAPES, SPELL_BARRIER_ABSORPTION_CHANNELS, SPELL_BARRIER_STACKING, SPELL_DAMAGE_NATURES, SPELL_DAMAGE_TYPES, SPELL_DEFENSE_OUTCOMES, SPELL_DEFENSE_TYPES, SPELL_DURATION_UNITS, SPELL_OPERATION_TYPES, SPELL_RANGE_MODES, SPELL_TARGET_RELATIONS, SPELL_TARGET_TYPES, SPELL_MODIFIER_PROPERTIES, SPELL_MODIFIER_OPERATIONS, SPELL_SUMMON_PLACEMENTS, SPELL_SUMMON_MOBILITIES } from "../../config/spell-config.mjs";
import { ARMOR_ELEMENTS } from "../../config/armor-config.mjs";
import { assignSpellArrayField, ensureSpellEffectIds } from "../../services/spell-sheet-data.mjs";
import { CONDITION_REGION_KEYS, CONDITION_STAGES } from "../../config/condition-config.mjs";
import { getConditionDefinition, getConditionStatusOptions, resolveConditionKey } from "../../services/combat-condition-service.mjs";
import { normalizeSummonConfig } from "../../services/spell-summon-service.mjs";
import { CmetTabbedItemSheet } from "./tabbed-item-sheet.mjs";

const choices = (entries, selected) => entries.map((entry) => ({ ...entry, label: game.i18n.localize(entry.label), selected: entry.key === selected }));
const conditionField = (input, effect = {}) => {
  const raw = String(input ?? "");
  const resolution = resolveConditionKey(raw);
  const selected = resolution.key ?? (raw.trim() ? raw : "");
  const options = [
    { key: "", label: "CMET.Spell.Fields.SelectCondition" },
    ...getConditionStatusOptions()
  ];
  if (raw.trim() && !resolution.key) options.push({ key: raw, label: raw });
  const conditionKey = resolution.key ?? raw;
  const stageKeys = CONDITION_STAGES[conditionKey] ?? [];
  const regionKeys = ["congelado", "mutilado"].includes(conditionKey) ? CONDITION_REGION_KEYS : [];
  return {
    conditionKey: resolution.key ?? raw,
    conditionInput: raw,
    conditionInvalid: Boolean(raw.trim() && !resolution.key),
    conditionOptions: choices(options, selected),
    conditionParameters: {
      showStage: stageKeys.length > 0,
      stageOptions: choices(stageKeys.map((key) => ({ key, label: `CMET.ConditionParameters.${conditionKey}.${key}` })), effect.conditionStage || stageKeys[0]),
      showRegion: regionKeys.length > 0,
      regionOptions: choices(regionKeys.map((key) => ({ key, label: `CMET.ConditionParameters.region.${key}` })), effect.conditionRegion || regionKeys[0]),
      showOrigin: conditionKey === "assustado",
      showGrappler: conditionKey === "agarrado",
      showUses: conditionKey === "inspirado"
    },
    conditionDefinition: getConditionDefinition(conditionKey)
  };
};
const readInput = (input) => {
  if (input.type === "checkbox") return input.checked;
  if (input.type !== "number") return input.value;
  const minimum = input.min === "" ? 0 : Number(input.min);
  const value = input.value === "" ? minimum : Number(input.value);
  return Number.isFinite(value) ? Math.max(minimum, value) : minimum;
};

function isSummonDurationPath(path) {
  return path.endsWith(".summon.summonDurationTurns");
}

function summonDurationValidationMessage() {
  return localizeSpell("CMET.Spell.SummonNotifications.invalidSummonDuration", "A duração da invocação deve ser um número inteiro positivo.");
}

function validateSummonDurationInput(input) {
  if (!isSummonDurationPath(input?.name)) return true;
  const raw = String(input.value ?? "").trim();
  const valid = /^\d+$/.test(raw) && Number.isInteger(Number(raw)) && Number(raw) > 0;
  input.setCustomValidity?.(valid ? "" : summonDurationValidationMessage());
  return valid;
}

async function resolveSummonActor(uuid) {
  const value = String(uuid ?? "").trim();
  if (!value) return null;
  const worldActor = (game.actors?.contents ?? []).find((actor) => actor.uuid === value || actor.id === value);
  if (worldActor) return worldActor;
  if (typeof globalThis.fromUuid !== "function") return null;
  try {
    const actor = await globalThis.fromUuid(value);
    return actor?.documentName === "Actor" ? actor : null;
  } catch {
    return null;
  }
}

function localizeSpell(key, fallback) {
  const localized = game.i18n.localize(key);
  return localized === key ? fallback : localized;
}

export class MagiaSheet extends CmetTabbedItemSheet {
  constructor(...args) {
    super(...args);
    this._uiState.scrollByTab = { configuracao: 0, efeitos: 0, aprimoramentos: 0, descricao: 0 };
    this._uiState.activeTab = "configuracao";
    this._collapsedCards = new Set();
    this._editQueue = Promise.resolve();
  }

  static TABS = {
    primary: {
      initial: "configuracao",
      tabs: [
        { id: "configuracao", label: "CMET.Weapon.Tabs.Configuration" },
        { id: "efeitos", label: "CMET.Spell.Tabs.Effects" },
        { id: "aprimoramentos", label: "CMET.Spell.Tabs.Upgrades" },
        { id: "descricao", label: "CMET.Weapon.Tabs.Description" }
      ]
    }
  };
  static DEFAULT_OPTIONS = {
    classes: ["cmet-sheet", "cmet-item-sheet", "cmet-configured-item-sheet", "cmet-spell-sheet"],
    position: { width: 620, height: 760 },
    form: { closeOnSubmit: false, submitOnChange: false }
  };
  static PARTS = { main: { template: "systems/contos-de-mar-e-terra/templates/item/magia-sheet.hbs", root: true } };

  async _prepareContext(renderOptions) {
    const context = await super._prepareContext(renderOptions);
    const mechanics = ensureSpellEffectIds(this.item.system.toObject().mechanics);
    const targeting = mechanics.targeting;
    const defense = mechanics.defense;
    const durationUnit = !this.item._source?.system?.mechanics?.durationUnit && mechanics.durationTurns > 0 ? "turns" : mechanics.durationUnit;
    const summonActorsByUuid = new Map((game.actors?.contents ?? []).map((actor) => [actor.uuid, { uuid: actor.uuid, name: actor.name }]));
    const summonEffects = [
      ...(mechanics.effects ?? []),
      ...(mechanics.upgrades ?? []).flatMap((upgrade) => upgrade.effects ?? [])
    ].filter((effect) => effect.type === "summon" && effect.summon?.modelUuid);
    for (const effect of summonEffects) {
      const uuid = String(effect.summon.modelUuid).trim();
      if (summonActorsByUuid.has(uuid)) continue;
      const actor = await resolveSummonActor(uuid);
      summonActorsByUuid.set(uuid, {
        uuid,
        name: actor?.name ?? localizeSpell("CMET.Spell.Summons.ActorNotFound", "Actor não encontrado")
      });
    }
    const summonActors = [...summonActorsByUuid.values()];
    const decorateEffect = async (effect, index, prefix) => {
      const presentationEffect = effect.type === "summon"
        ? { ...effect, summon: { ...(effect.summon ?? {}), summonDurationTurns: normalizeSummonConfig(effect).summonDurationTurns } }
        : effect;
      const summonUuid = String(effect.summon?.modelUuid ?? "").trim();
      const summonActor = summonUuid ? await resolveSummonActor(summonUuid) : null;
      const summonModelName = summonActor?.name
        ?? (summonUuid ? localizeSpell("CMET.Spell.Summons.ActorNotFound", "Actor não encontrado") : localizeSpell("CMET.Spell.Summons.ActorNotSelected", "Criatura ainda não definida"));
      return {
        ...presentationEffect, ...conditionField(effect.conditionKey, effect), index, prefix, cardKey: `${prefix}:${effect.id || index}`,
        collapsed: this._collapsedCards.has(`${prefix}:${effect.id || index}`),
        operationLabel: game.i18n.localize(SPELL_OPERATION_TYPES.find((entry) => entry.key === effect.type)?.label ?? "CMET.Spell.Operations.Manual"),
        operationTypes: choices(SPELL_OPERATION_TYPES, effect.type),
        damageNatures: choices(SPELL_DAMAGE_NATURES, effect.nature),
        damageTypes: choices(SPELL_DAMAGE_TYPES, effect.damageType),
        isDamage: effect.type === "damage", isHeal: effect.type === "heal",
        isCondition: ["conditionAdd", "conditionRemove"].includes(effect.type),
        isModifier: effect.type === "modifier",
        isArmorReduction: effect.type === "armorReduction",
        isEvasion: effect.type === "evasion",
        isCounterspell: effect.type === "counterspell",
        isBarrier: effect.type === "barrier",
        isSummon: effect.type === "summon",
        isGuardian: effect.type === "guardian",
        isThreshold: effect.type === "threshold",
        isRedirectRift: effect.type === "redirectRift",
        isInertiaSphere: effect.type === "inertiaSphere",
        isSilentVeil: effect.type === "silentVeil",
        summonPlacements: choices(SPELL_SUMMON_PLACEMENTS, effect.summon?.placement),
        summonMobilities: choices(SPELL_SUMMON_MOBILITIES, effect.summon?.mobility),
        summonActors: summonActors.map((actor) => ({ ...actor, selected: actor.uuid === summonUuid })),
        summonModelName,
        modifierProperties: choices(SPELL_MODIFIER_PROPERTIES.map((entry) => ({ ...entry, label: entry.label })), effect.propertyKey),
        modifierOperations: choices(SPELL_MODIFIER_OPERATIONS, effect.modifierOperation),
        modifierTargets: choices(ARMOR_ELEMENTS, effect.modifierTarget),
        armorProperties: choices(SPELL_MODIFIER_PROPERTIES, effect.armorReduction?.firstProperty),
        armorSecondProperties: choices(SPELL_MODIFIER_PROPERTIES, effect.armorReduction?.secondProperty),
        armorFirstTargets: choices(ARMOR_ELEMENTS, effect.armorReduction?.firstTarget),
        armorSecondTargets: choices(ARMOR_ELEMENTS, effect.armorReduction?.secondTarget),
        showArmorFirstTarget: effect.armorReduction?.firstProperty === "damageReduction.revestimento",
        showArmorSecondTarget: effect.armorReduction?.secondProperty === "damageReduction.revestimento",
        barrierChannels: choices(SPELL_BARRIER_ABSORPTION_CHANNELS, effect.absorption?.channel),
        barrierStacking: choices(SPELL_BARRIER_STACKING, effect.barrierStacking),
        showModifierTarget: effect.propertyKey === "damageReduction.revestimento",
        isManual: !["damage", "heal", "conditionAdd", "conditionRemove", "modifier", "armorReduction", "evasion", "counterspell", "barrier", "summon", "guardian", "threshold", "redirectRift", "inertiaSphere", "silentVeil"].includes(effect.type)
      };
    };
    return {
      ...context, item: this.item, system: this.item.system,
      targetTypes: choices(SPELL_TARGET_TYPES, targeting.type),
      targetRelations: choices(SPELL_TARGET_RELATIONS, targeting.relation),
      rangeModes: choices(SPELL_RANGE_MODES, targeting.rangeMode),
      areaShapes: choices(SPELL_AREA_SHAPES, targeting.areaShape),
      areaOrigins: choices(SPELL_AREA_ORIGINS, targeting.areaOrigin),
      areaAttachments: choices(SPELL_AREA_ATTACHMENTS, targeting.areaAttachment),
      defenseTypes: choices(SPELL_DEFENSE_TYPES, defense.type),
      defenseOutcomes: choices(SPELL_DEFENSE_OUTCOMES, defense.successOutcome),
      durationUnits: choices(SPELL_DURATION_UNITS, durationUnit),
      showRelation: !["self", "point"].includes(targeting.type),
      showCount: targeting.type === "multiple",
      showArea: targeting.type === "area",
      showRange: targeting.rangeMode === "distance",
      showDefenseSkill: defense.type === "skill",
      showDurationQuantity: ["turns", "rounds", "minutes", "hours"].includes(durationUnit),
      durationQuantity: durationUnit === "turns" ? mechanics.durationTurns : mechanics.durationValue,
      durationIsManual: ["rounds", "minutes", "hours", "special"].includes(durationUnit),
      legacyNotes: ["target", "range", "concentration", "duration"].filter((key) => this.item.system[key]).map((key) => ({ label: game.i18n.localize(`CMET.Spell.Fields.${key[0].toUpperCase()}${key.slice(1)}`), value: this.item.system[key] })),
      effects: await Promise.all((mechanics.effects ?? []).map((effect, index) => decorateEffect(effect, index, "effect"))),
      upgrades: await Promise.all((mechanics.upgrades ?? []).map(async (upgrade, index) => ({
        ...upgrade, index, cardKey: `upgrade:${upgrade.id || index}`,
        collapsed: this._collapsedCards.has(`upgrade:${upgrade.id || index}`),
        repeatable: upgrade.maxApplications !== 1,
        nestedEffects: await Promise.all((upgrade.effects ?? []).map((effect, effectIndex) => decorateEffect(effect, effectIndex, `upgrade:${upgrade.id || index}`)))
      }))),
      schools: ATTRIBUTE_DEFINITIONS.find(({ key }) => key === "magia").skills.map((key) => ({ key, label: game.i18n.localize(`CMET.Spell.Schools.${key}`), selected: key === this.item.system.school }))
    };
  }

  async _onRender(context, renderOptions) {
    await super._onRender(context, renderOptions);
    this._spellListeners?.abort();
    this._spellListeners = new AbortController();
    this.element.addEventListener("click", (event) => {
      const button = event.target.closest("[data-spell-action]");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.#enqueue(() => this.#handleAction(button.dataset.spellAction, button));
    }, { signal: this._spellListeners.signal });
    this.element.addEventListener("change", (event) => {
      if (!event.target.matches("[data-spell-upgrade-repeatability]")) return;
      this.#enqueue(async () => {
        const mechanics = this.item.system.toObject().mechanics;
        const update = this.#draftUpdate(mechanics);
        await this.item.update(update, { render: false });
        await this.render();
      });
    }, { signal: this._spellListeners.signal });
  }

  #enqueue(work) {
    this._editQueue = this._editQueue.then(work).catch((error) => {
      console.error("CMET | Falha ao salvar magia", error);
      ui.notifications.error(error.message);
    });
    return this._editQueue;
  }

  #arrayFieldContext(input) {
    const effectCard = input.closest("[data-spell-effect-id]");
    const upgradeCard = input.closest("[data-spell-upgrade-id]");
    return {
      effectId: effectCard?.dataset.spellEffectId ?? "",
      upgradeId: upgradeCard?.dataset.spellUpgradeId ?? ""
    };
  }

  #effectForField(mechanics, path, { effectId = "", upgradeId = "" } = {}) {
    const segments = path.split(".").slice(2);
    if (segments[0] === "effects") {
      return mechanics.effects?.find((effect) => effect.id === effectId) ?? mechanics.effects?.[Number(segments[1])] ?? null;
    }
    if (segments[0] !== "upgrades") return null;
    const upgrade = mechanics.upgrades?.find((entry) => entry.id === upgradeId) ?? mechanics.upgrades?.[Number(segments[1])];
    if (segments[2] !== "effects" || !upgrade) return null;
    return upgrade.effects?.find((effect) => effect.id === effectId) ?? upgrade.effects?.[Number(segments[3])] ?? null;
  }

  async #renderEdited() {
    this._uiState.activeTab = this.tabGroups.primary ?? this._uiState.activeTab;
    await this.render();
  }

  async _onFieldChange(event) {
    const input = event.target.closest("[name]");
    if (!input) return;
    const path = input.name;
    if (!validateSummonDurationInput(input)) {
      input.reportValidity?.();
      ui.notifications.warn(summonDurationValidationMessage());
      return;
    }
    const value = readInput(input);
    const conditional = input.matches("[data-spell-conditional]");
    this.#enqueue(async () => {
      const mechanics = ensureSpellEffectIds(this.item.system.toObject().mechanics);
      const arrayContext = this.#arrayFieldContext(input);
      if (conditional) {
        const update = this.#draftUpdate(mechanics);
        await this.item.update(update, { render: false });
        await this.#renderEdited();
        return;
      }
      const array = assignSpellArrayField(mechanics, path, value, arrayContext);
      if (array) {
        if (path.endsWith(".summon.modelUuid")) {
          const actor = await resolveSummonActor(value);
          const effect = this.#effectForField(mechanics, path, arrayContext);
          if (effect?.summon) effect.summon.modelName = actor?.name ?? "";
        }
        await this.item.update({ [`system.mechanics.${array}`]: mechanics[array] }, { render: false });
        if (path.endsWith(".summon.modelUuid")) await this.#renderEdited();
      }
      else if (path === "system.mechanics.concentration.turns") {
        const turns = Math.max(1, Math.trunc(value));
        input.value = String(turns);
        await this.item.update({ [path]: turns }, { render: false });
      }
      else if (path === "system.mechanics.durationQuantity") {
        const unit = this.element.querySelector('[name="system.mechanics.durationUnit"]')?.value;
        await this.item.update({ [unit === "turns" ? "system.mechanics.durationTurns" : "system.mechanics.durationValue"]: value }, { render: false });
      } else if (path === "system.mechanics.durationUnit") {
        await this.item.update({ [path]: value }, { render: false });
      } else await this.item.update({ [path]: value }, { render: false });
      this.#refreshCardTitle(input, value);
    });
  }

  #refreshCardTitle(input, value) {
    if (!input.name.endsWith(".name")) return;
    const card = input.closest("[data-spell-card]");
    const title = card?.querySelector("[data-spell-card-title]");
    const emptyKey = card?.classList.contains("cmet-spell-upgrade-card") ? "UntitledUpgrade" : "UntitledEffect";
    const summonName = card?.querySelector("[data-spell-summon-model-name]")?.value;
    if (title) title.textContent = value || summonName || game.i18n.localize(`CMET.Spell.Fields.${emptyKey}`);
  }

  #draftUpdate(mechanics) {
    ensureSpellEffectIds(mechanics);
    const update = {};
    for (const input of this.element.querySelectorAll('[name]')) {
      const path = input.name;
      if (!validateSummonDurationInput(input)) throw new Error(summonDurationValidationMessage());
      const value = readInput(input);
      if (assignSpellArrayField(mechanics, path, value, this.#arrayFieldContext(input))) continue;
      if (path === "system.mechanics.durationQuantity") {
        const unit = this.element.querySelector('[name="system.mechanics.durationUnit"]')?.value;
        update[unit === "turns" ? "system.mechanics.durationTurns" : "system.mechanics.durationValue"] = value;
      } else update[path] = value;
    }
    for (const select of this.element.querySelectorAll("[data-spell-upgrade-repeatability]")) {
      const index = Number(select.dataset.spellUpgradeRepeatability);
      const upgrade = mechanics.upgrades?.[index];
      if (!upgrade) continue;
      if (select.value === "unique") upgrade.maxApplications = 1;
      else if (upgrade.maxApplications === 1) upgrade.maxApplications = 2;
    }
    update["system.mechanics.effects"] = mechanics.effects;
    update["system.mechanics.upgrades"] = mechanics.upgrades;
    if (update["system.mechanics.concentration.required"] === true && Number(update["system.mechanics.concentration.turns"] ?? mechanics.concentration.turns) < 1) update["system.mechanics.concentration.turns"] = 1;
    return update;
  }

  async #handleAction(action, button) {
    const card = button.closest("[data-spell-card]");
    if (action === "toggle-card") {
      const key = card?.dataset.spellCard;
      if (!key) return;
      const collapsed = !this._collapsedCards.has(key);
      if (collapsed) this._collapsedCards.add(key); else this._collapsedCards.delete(key);
      card.querySelector("[data-spell-card-body]").hidden = collapsed;
      button.setAttribute("aria-expanded", String(!collapsed));
      button.textContent = collapsed ? "+" : "−";
      return;
    }
    const mechanics = ensureSpellEffectIds(this.item.system.toObject().mechanics);
    const update = this.#draftUpdate(mechanics);
    const index = Number(button.dataset.index);
    const upgradeIndex = Number(button.dataset.upgradeIndex);
    const valid = (array, i) => Number.isInteger(i) && i >= 0 && i < array.length;
    const entryIndex = (array, entryId, fallback) => {
      const byId = entryId ? array.findIndex((entry) => entry.id === entryId) : -1;
      return byId >= 0 ? byId : fallback;
    };
    const move = (array, i, delta) => {
      if (!valid(array, i) || !valid(array, i + delta)) return;
      [array[i], array[i + delta]] = [array[i + delta], array[i]];
    };
    const effectId = button.dataset.effectId ?? "";
    const upgradeId = button.dataset.upgradeId ?? "";
    const effectIndex = entryIndex(mechanics.effects, effectId, index);
    const selectedUpgradeIndex = entryIndex(mechanics.upgrades, upgradeId, Number.isInteger(upgradeIndex) ? upgradeIndex : index);
    const selectedUpgrade = mechanics.upgrades[selectedUpgradeIndex];
    const nestedEffectIndex = selectedUpgrade
      ? entryIndex(selectedUpgrade.effects ?? [], effectId, index)
      : -1;
    let createdKey = null;
    switch (action) {
      case "add-effect": {
        const effect = createSpellEffect();
        mechanics.effects.push(effect);
        createdKey = `effect:${effect.id}`;
        break;
      }
      case "remove-effect": if (valid(mechanics.effects, effectIndex)) mechanics.effects.splice(effectIndex, 1); break;
      case "move-effect-up": move(mechanics.effects, effectIndex, -1); break;
      case "move-effect-down": move(mechanics.effects, effectIndex, 1); break;
      case "add-upgrade": {
        const upgrade = { id: foundry.utils.randomID(), name: "", description: "", manaCost: 0, applications: 1, maxApplications: 1, durationTurnsIncrease: 0, effects: [] };
        mechanics.upgrades.push(upgrade);
        createdKey = `upgrade:${upgrade.id}`;
        break;
      }
      case "remove-upgrade": if (valid(mechanics.upgrades, selectedUpgradeIndex)) mechanics.upgrades.splice(selectedUpgradeIndex, 1); break;
      case "move-upgrade-up": move(mechanics.upgrades, selectedUpgradeIndex, -1); break;
      case "move-upgrade-down": move(mechanics.upgrades, selectedUpgradeIndex, 1); break;
      case "add-upgrade-effect": if (valid(mechanics.upgrades, selectedUpgradeIndex)) {
        const effect = createSpellEffect();
        mechanics.upgrades[selectedUpgradeIndex].effects.push(effect);
        createdKey = `upgrade:${mechanics.upgrades[selectedUpgradeIndex].id}:${effect.id}`;
      } break;
      case "remove-upgrade-effect": if (selectedUpgrade && valid(selectedUpgrade.effects, nestedEffectIndex)) selectedUpgrade.effects.splice(nestedEffectIndex, 1); break;
      case "move-upgrade-effect-up": if (selectedUpgrade) move(selectedUpgrade.effects, nestedEffectIndex, -1); break;
      case "move-upgrade-effect-down": if (selectedUpgrade) move(selectedUpgrade.effects, nestedEffectIndex, 1); break;
      default: return;
    }
    this._uiState.activeTab = this.tabGroups.primary ?? this._uiState.activeTab;
    await this.item.update(update, { render: false });
    await this.render();
    if (createdKey) requestAnimationFrame(() => [...this.element.querySelectorAll("[data-spell-card]")].find((entry) => entry.dataset.spellCard === createdKey)?.scrollIntoView({ block: "nearest" }));
  }
}
