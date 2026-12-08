import { ATTRIBUTE_DEFINITIONS } from "../../config/constants.mjs";
import { createSpellEffect, SPELL_AREA_SHAPES, SPELL_DAMAGE_NATURES, SPELL_DAMAGE_TYPES, SPELL_DEFENSE_OUTCOMES, SPELL_DEFENSE_TYPES, SPELL_DURATION_UNITS, SPELL_OPERATION_TYPES, SPELL_RANGE_MODES, SPELL_TARGET_RELATIONS, SPELL_TARGET_TYPES } from "../../config/spell-config.mjs";
import { assignSpellArrayField } from "../../services/spell-sheet-data.mjs";
import { getConditionStatusOptions, resolveConditionKey } from "../../services/combat-condition-service.mjs";
import { CmetTabbedItemSheet } from "./tabbed-item-sheet.mjs";

const choices = (entries, selected) => entries.map((entry) => ({ ...entry, label: game.i18n.localize(entry.label), selected: entry.key === selected }));
const conditionField = (input) => {
  const raw = String(input ?? "");
  const resolution = resolveConditionKey(raw);
  const selected = resolution.key ?? (raw.trim() ? raw : "");
  const options = [
    { key: "", label: "CMET.Spell.Fields.SelectCondition" },
    ...getConditionStatusOptions()
  ];
  if (raw.trim() && !resolution.key) options.push({ key: raw, label: raw });
  return {
    conditionKey: resolution.key ?? raw,
    conditionInput: raw,
    conditionInvalid: Boolean(raw.trim() && !resolution.key),
    conditionOptions: choices(options, selected)
  };
};
const readInput = (input) => {
  if (input.type === "checkbox") return input.checked;
  if (input.type !== "number") return input.value;
  const minimum = input.min === "" ? 0 : Number(input.min);
  const value = input.value === "" ? minimum : Number(input.value);
  return Number.isFinite(value) ? Math.max(minimum, value) : minimum;
};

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
    const mechanics = this.item.system.mechanics;
    const targeting = mechanics.targeting;
    const defense = mechanics.defense;
    const durationUnit = !this.item._source?.system?.mechanics?.durationUnit && mechanics.durationTurns > 0 ? "turns" : mechanics.durationUnit;
    const decorateEffect = (effect, index, prefix) => ({
      ...effect, ...conditionField(effect.conditionKey), index, prefix, cardKey: `${prefix}:${effect.id || index}`,
      collapsed: this._collapsedCards.has(`${prefix}:${effect.id || index}`),
      operationLabel: game.i18n.localize(SPELL_OPERATION_TYPES.find((entry) => entry.key === effect.type)?.label ?? "CMET.Spell.Operations.Manual"),
      operationTypes: choices(SPELL_OPERATION_TYPES, effect.type),
      damageNatures: choices(SPELL_DAMAGE_NATURES, effect.nature),
      damageTypes: choices(SPELL_DAMAGE_TYPES, effect.damageType),
      isDamage: effect.type === "damage", isHeal: effect.type === "heal",
      isCondition: ["conditionAdd", "conditionRemove"].includes(effect.type),
      isModifier: effect.type === "modifier",
      isManual: !["damage", "heal", "conditionAdd", "conditionRemove", "modifier"].includes(effect.type)
    });
    return {
      ...context, item: this.item, system: this.item.system,
      targetTypes: choices(SPELL_TARGET_TYPES, targeting.type),
      targetRelations: choices(SPELL_TARGET_RELATIONS, targeting.relation),
      rangeModes: choices(SPELL_RANGE_MODES, targeting.rangeMode),
      areaShapes: choices(SPELL_AREA_SHAPES, targeting.areaShape),
      defenseTypes: choices(SPELL_DEFENSE_TYPES, defense.type),
      defenseOutcomes: choices(SPELL_DEFENSE_OUTCOMES, defense.successOutcome),
      durationUnits: choices(SPELL_DURATION_UNITS, durationUnit),
      showRelation: !["self", "area", "point"].includes(targeting.type),
      showCount: targeting.type === "multiple",
      showArea: targeting.type === "area",
      showRange: targeting.rangeMode === "distance",
      showDefenseSkill: defense.type === "skill",
      showDurationQuantity: ["turns", "rounds", "minutes", "hours"].includes(durationUnit),
      durationQuantity: durationUnit === "turns" ? mechanics.durationTurns : mechanics.durationValue,
      durationIsManual: ["rounds", "minutes", "hours", "special"].includes(durationUnit),
      legacyNotes: ["target", "range", "concentration", "duration"].filter((key) => this.item.system[key]).map((key) => ({ label: game.i18n.localize(`CMET.Spell.Fields.${key[0].toUpperCase()}${key.slice(1)}`), value: this.item.system[key] })),
      effects: (mechanics.effects ?? []).map((effect, index) => decorateEffect(effect, index, "effect")),
      upgrades: (mechanics.upgrades ?? []).map((upgrade, index) => ({
        ...upgrade, index, cardKey: `upgrade:${upgrade.id || index}`,
        collapsed: this._collapsedCards.has(`upgrade:${upgrade.id || index}`),
        repeatable: upgrade.maxApplications > 1,
        nestedEffects: (upgrade.effects ?? []).map((effect, effectIndex) => decorateEffect(effect, effectIndex, `upgrade:${upgrade.id || index}`))
      })),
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

  async _onFieldChange(event) {
    const input = event.target.closest("[name]");
    if (!input) return;
    const path = input.name;
    const value = readInput(input);
    const conditional = input.matches("[data-spell-conditional]");
    this.#enqueue(async () => {
      const mechanics = this.item.system.toObject().mechanics;
      if (conditional) {
        const update = this.#draftUpdate(mechanics);
        await this.item.update(update, { render: false });
        await this.render();
        return;
      }
      const array = assignSpellArrayField(mechanics, path, value);
      if (array) await this.item.update({ [`system.mechanics.${array}`]: mechanics[array] }, { render: false });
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
    if (title) title.textContent = value || game.i18n.localize(`CMET.Spell.Fields.${emptyKey}`);
  }

  #draftUpdate(mechanics) {
    const update = {};
    for (const input of this.element.querySelectorAll('[name]')) {
      const path = input.name;
      const value = readInput(input);
      if (assignSpellArrayField(mechanics, path, value)) continue;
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
      else if (upgrade.maxApplications <= 1) upgrade.maxApplications = 2;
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
    const mechanics = this.item.system.toObject().mechanics;
    const update = this.#draftUpdate(mechanics);
    const index = Number(button.dataset.index);
    const upgradeIndex = Number(button.dataset.upgradeIndex);
    const valid = (array, i) => Number.isInteger(i) && i >= 0 && i < array.length;
    const move = (array, i, delta) => {
      if (!valid(array, i) || !valid(array, i + delta)) return;
      [array[i], array[i + delta]] = [array[i + delta], array[i]];
    };
    let createdKey = null;
    switch (action) {
      case "add-effect": {
        const effect = createSpellEffect();
        mechanics.effects.push(effect);
        createdKey = `effect:${effect.id}`;
        break;
      }
      case "remove-effect": if (valid(mechanics.effects, index)) mechanics.effects.splice(index, 1); break;
      case "move-effect-up": move(mechanics.effects, index, -1); break;
      case "move-effect-down": move(mechanics.effects, index, 1); break;
      case "add-upgrade": {
        const upgrade = { id: foundry.utils.randomID(), name: "", description: "", manaCost: 0, applications: 1, maxApplications: 1, effects: [] };
        mechanics.upgrades.push(upgrade);
        createdKey = `upgrade:${upgrade.id}`;
        break;
      }
      case "remove-upgrade": if (valid(mechanics.upgrades, index)) mechanics.upgrades.splice(index, 1); break;
      case "move-upgrade-up": move(mechanics.upgrades, index, -1); break;
      case "move-upgrade-down": move(mechanics.upgrades, index, 1); break;
      case "add-upgrade-effect": if (valid(mechanics.upgrades, index)) {
        const effect = createSpellEffect();
        mechanics.upgrades[index].effects.push(effect);
        createdKey = `upgrade:${mechanics.upgrades[index].id}:${effect.id}`;
      } break;
      case "remove-upgrade-effect": if (valid(mechanics.upgrades, upgradeIndex) && valid(mechanics.upgrades[upgradeIndex].effects, index)) mechanics.upgrades[upgradeIndex].effects.splice(index, 1); break;
      case "move-upgrade-effect-up": if (valid(mechanics.upgrades, upgradeIndex)) move(mechanics.upgrades[upgradeIndex].effects, index, -1); break;
      case "move-upgrade-effect-down": if (valid(mechanics.upgrades, upgradeIndex)) move(mechanics.upgrades[upgradeIndex].effects, index, 1); break;
      default: return;
    }
    this._uiState.activeTab = this.tabGroups.primary ?? this._uiState.activeTab;
    await this.item.update(update, { render: false });
    await this.render();
    if (createdKey) requestAnimationFrame(() => [...this.element.querySelectorAll("[data-spell-card]")].find((entry) => entry.dataset.spellCard === createdKey)?.scrollIntoView({ block: "nearest" }));
  }
}
