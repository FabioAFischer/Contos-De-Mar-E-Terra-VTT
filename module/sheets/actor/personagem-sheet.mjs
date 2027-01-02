import { ATTRIBUTE_DEFINITIONS, ITEM_TYPES, SKILL_LABELS } from "../../config/constants.mjs";
import { DAMAGE_TYPES, WEAPON_COMBAT_SKILLS, WEAPON_QUALITIES } from "../../config/weapon-config.mjs";
import { FOCUS_CHARACTERISTICS, FOCUS_CORES } from "../../config/focus-config.mjs";
import { ARMOR_CATEGORIES, ARMOR_CHARACTERISTICS, ARMOR_ELEMENTS, ARMOR_REDUCTION_RULES } from "../../config/armor-config.mjs";
import { ABILITY_CATEGORIES } from "../../config/ability-config.mjs";
import { calculateCharacterDerivedData, calculateSkillTotals, validateSkillChange } from "../../services/character-calculations.mjs";
import { findSkillDefinition } from "../../services/skill-roll-service.mjs";
import { resolveItemRollSkill, rollItemSkill } from "../../services/item-roll-service.mjs";
import { getDraummaModifierSources, getDraummaSkillModifier } from "../../services/ability-da-draumma-service.mjs";
import { openSkillRollDialog } from "../../dialogs/skill-roll-dialog.mjs";
import { startWeaponAttack, startThrownWeaponAttack, startCombinedWeaponAttack } from "../../services/combat-attack-service.mjs";
import { canRecover } from "../../services/weapon-characteristics-service.mjs";
import { recoverWeapon, reloadWeapon } from "../../services/item-action-service.mjs";
import { calculateConditionMovement } from "../../services/combat-condition-service.mjs";
import { getAbilityDaEffects, activateAbilityDaEffect, activateNorisAbilityAction, toggleAbilityDaEffect } from "../../services/ability-da-service.mjs";
import { CombatActionService } from "../../services/combat-action-service.mjs";
import { actorHasEmpunhaduraDoMaisForte, resolveEffectiveWeaponWielding, validateCombinedWeaponAttack } from "../../services/weapon-wielding-service.mjs";
import { NORIS_FRENZY_ID, NORIS_FRENZY_MAX } from "../../services/ability-da-noris-service.mjs";
import { endConcentration, getActiveSpellConcentration, maintainConcentration, openSpellCastingDialog } from "../../services/spell-casting-service.mjs";
import { setOwnedFocusEquipped } from "../../services/focus-equipment-service.mjs";
import { getActiveBarriers } from "../../services/spell-barrier-service.mjs";
import { getActiveSpellModifiers } from "../../services/spell-modifier-service.mjs";
import { durationRemaining } from "../../services/spell-effect-duration-service.mjs";
import { getActiveSummons } from "../../services/spell-summon-service.mjs";
import { canUseCommonAbility, executeCommonAbility, executeCommonAbilityGroup, executeCommonAbilityPassiveManual, executeCommonAbilityReaction, getCommonAbilityActivationDefinition, getCommonAbilityActivationType, getCommonAbilityGroups, getCommonAbilityOperationDefinition, getCommonAbilityPassiveUnsupportedOperations, getCommonAbilityReactionAvailability, getCommonAbilityResolutions, isCommonAbilityPassive, isCommonAbilityTestConfigured, toggleCommonAbility } from "../../services/common-ability-service.mjs";

function getSheetCombatant(actor) {
  const combat = globalThis.game?.combat;
  if (!combat?.started || !actor) return null;
  const tokenId = actor.token?.document?.id ?? actor.token?.id ?? null;
  if (tokenId) return combat.combatants.find((entry) => entry.tokenId === tokenId) ?? null;
  return combat.combatants.find((entry) => entry.actor === actor || entry.actor?.uuid === actor.uuid) ?? null;
}

function prepareFocusItemContext(actor, item, hands) {
  const system = item.system;
  const use = hands.mainHand === item.id && hands.offHand === item.id
    ? "duasMaos"
    : "semEmpunhadura";
  const useOptions = ["semEmpunhadura", "duasMaos"].map((key) => ({
    key,
    label: game.i18n.localize(`CMET.Inventory.FocusUse.${key === "duasMaos" ? "TwoHands" : "NoGrip"}`),
    selected: use === key
  }));
  const core = FOCUS_CORES.find(({ key }) => key === system.core);
  const detailLabel = FOCUS_CHARACTERISTICS.filter(({ key }) => system.characteristics?.[key]?.enabled === true).map(({ key, label, parameters }) => {
    const values = parameters.map(({ key: parameter }) => {
      const value = system.characteristics?.[key]?.[parameter];
      if (parameter === "spellId") return actor.items.get(value)?.name ?? "";
      if (value === "" || value === null || value === undefined || Number(value) === 0) return "";
      if (parameter === "spaces") return `${value} ${game.i18n.localize("CMET.Weapon.Fields.Spaces")}`;
      if (parameter === "durationTurns") return `${value} ${game.i18n.localize("CMET.Focus.Fields.Turns")}`;
      return String(value);
    }).filter(Boolean);
    return `${game.i18n.localize(label)}${values.length ? ` (${values.join(", ")})` : ""}`;
  });
  return {
    id: item.id,
    name: item.name,
    img: item.img,
    firstMeta: core ? game.i18n.localize(core.label) : system.core,
    secondMeta: system.core === "gematico" && system.gemAffinity ? system.gemAffinity : "",
    detailLabel: detailLabel.join(" • "),
    equipped: system.equipped === true,
    focusUse: use,
    focusUseOptions: useOptions
  };
}

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ActorSheetV2 } = foundry.applications.sheets;

export class PersonagemSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  constructor(...args) {
    super(...args);
    this._uiState = {
      activeTab: "atributos",
      scrollByTab: { atributos: 0, equipamentos: 0, inventario: 0, habilidades: 0, magias: 0, biografia: 0 }
    };
  }

  static DEFAULT_OPTIONS = { classes: ["cmet-sheet", "cmet-actor-sheet"], position: { width: 900, height: 660 }, form: { closeOnSubmit: false, submitOnChange: false } };
  static PARTS = { main: { template: "systems/contos-de-mar-e-terra/templates/actor/personagem-sheet.hbs", root: true } };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const items = this.actor.items.contents;
    const hands = this.actor.system.hands ?? { mainHand: "", offHand: "", mainHandGrip: "duasMaos", offHandGrip: "umaMao" };
    const groupedItems = {
      equipamentos: items.filter((item) => item.type === ITEM_TYPES.EQUIPAMENTO).map((item) => ({
        id: item.id, name: item.name, img: item.img, firstMeta: "", secondMeta: "", detailLabel: item.system.description || ""
      })),
      armas: items.filter((item) => item.type === ITEM_TYPES.ARMA).map((item) => {
        const system = item.system;
        const roll = resolveItemRollSkill(item);
        const hand = hands.mainHand === item.id ? "mainHand" : hands.offHand === item.id ? "offHand" : "mainHand";
        const wielding = resolveEffectiveWeaponWielding({ actor: this.actor, item, hand });
        const quality = WEAPON_QUALITIES.find(({ key }) => key === wielding.effectiveQuality);
        const combatSkill = WEAPON_COMBAT_SKILLS.find(({ key }) => key === system.combatSkill);
        // Os controles dependem da perícia configurada, não das parcelas de dano.
        // A validade mecânica continua sendo verificada pelos serviços ao clicar.
        const hasCombatSkill = Boolean(system.combatSkill);
        const damageParts = Array.isArray(system.damage) ? system.damage : [];
        const damageTypesLabel = damageParts.map(({ nature, type }) => {
          const natureLabel = nature === "magical" ? game.i18n.localize("CMET.DamageNatures.Magical") : game.i18n.localize("CMET.DamageNatures.Physical");
          const typeEntry = DAMAGE_TYPES.find(({ key }) => key === type);
          return `${natureLabel} / ${typeEntry ? game.i18n.localize(typeEntry.label) : type}`;
        }).join(", ");
            const range = system.characteristics?.alcance ?? { enabled: false, spaces: 0 };
        const pull = system.characteristics.puxar;
        const weaponUse = hands.mainHand === item.id
          ? (system.characteristics?.duasMaos?.enabled && hands.mainHandGrip === "duasMaos" ? "duasMaos" : "mainHand")
          : hands.offHand === item.id ? "offHand" : system.equipped ? "equipped" : "unequipped";
        const weaponUseOptions = [
          { key: "unequipped", label: "CMET.Inventory.WeaponUse.Unequipped" },
          { key: "equipped", label: "CMET.Inventory.WeaponUse.EquippedUnassigned" }
        ];
        const isTwoHanded = system.characteristics?.duasMaos?.enabled === true;
        const currentMainWeapon = this.actor.items.get(hands.mainHand);
        const currentMainCanShareHands = !currentMainWeapon || resolveEffectiveWeaponWielding({ actor: this.actor, item: currentMainWeapon, hand: "mainHand" }).usesOneHand === true;
        if (!isTwoHanded || actorHasEmpunhaduraDoMaisForte(this.actor)) {
          weaponUseOptions.push({ key: "mainHand", label: "CMET.Inventory.WeaponUse.MainHand" });
        }
        if (isTwoHanded && (!hands.offHand || hands.offHand === item.id)) weaponUseOptions.push({ key: "duasMaos", label: "CMET.Inventory.WeaponUse.TwoHands" });
        else if (!isTwoHanded && (currentMainCanShareHands || weaponUse === "offHand")) weaponUseOptions.push({ key: "offHand", label: "CMET.Inventory.WeaponUse.OffHand" });
        if (!weaponUseOptions.some(({ key }) => key === weaponUse)) {
          weaponUseOptions.push({ key: weaponUse, label: weaponUse === "offHand" ? "CMET.Inventory.WeaponUse.OffHand" : "CMET.Inventory.WeaponUse.MainHand", legacy: true });
        }
        return {
          id: item.id,
          name: item.name,
          img: item.img,
          equipped: system.equipped,
          weaponUse,
          weaponUseOptions: weaponUseOptions.map((entry) => ({ ...entry, label: game.i18n.localize(entry.label), selected: entry.key === weaponUse })),
          weaponUseNote: (isTwoHanded && hands.offHand && hands.offHand !== item.id) || (!isTwoHanded && hands.mainHand && !currentMainCanShareHands && hands.offHand !== item.id)
            ? game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand")
            : "",
          combinedAttackAvailable: hands.mainHand === item.id && validateCombinedWeaponAttack({ actor: this.actor, main: this.actor.items.get(hands.mainHand), off: this.actor.items.get(hands.offHand) }).valid,
          firstMeta: quality ? game.i18n.localize(quality.label) : "",
          secondMeta: combatSkill ? game.i18n.localize(combatSkill.label) : "",
          sideLabel: damageParts.map(({ formula }) => formula).filter(Boolean).join(" + "),
          detailLabel: [damageTypesLabel, range.enabled ? `${game.i18n.localize("CMET.WeaponCharacteristics.Alcance")} ${range.spaces}` : "", wielding.exceptionActive ? game.i18n.localize("CMET.Weapon.Grip.QualityReduced") : ""].filter(Boolean).join(" • "),
          canRoll: hasCombatSkill,
          canAttack: hasCombatSkill,
          canPull: hasCombatSkill && pull?.enabled === true,
          canRearStrike: hasCombatSkill && system.characteristics.golpeDeRetaguarda?.enabled === true,
          loaded: system.loaded !== false,
          thrown: system.thrown === true,
          canReload: system.characteristics.recarregar?.enabled === true && system.loaded === false,
          canRecover: canRecover(item),
          canThrow: item.system.characteristics.arremessavel?.enabled === true && system.thrown !== true,
          stateLabel: system.thrown
            ? game.i18n.localize("CMET.Weapon.States.Thrown")
            : system.characteristics.recarregar?.enabled === true
              ? (system.loaded === false ? game.i18n.localize("CMET.Weapon.States.Unloaded") : game.i18n.localize("CMET.Weapon.States.Loaded"))
              : "",
          rollSkillKey: roll?.skillKey ?? "",
          rollSkillLabel: roll?.skillLabel ?? (combatSkill ? game.i18n.localize(combatSkill.label) : system.combatSkill ?? "")
        };
      }),
      armaduras: items.filter((item) => item.type === ITEM_TYPES.ARMADURA).map((item) => {
        const system = item.system;
        const quality = WEAPON_QUALITIES.find(({ key }) => key === system.quality);
        const category = ARMOR_CATEGORIES.find(({ key }) => key === system.category);
        const detailLabel = ARMOR_CHARACTERISTICS.filter(({ key }) => system.characteristics?.[key]?.enabled === true).map(({ key, label }) => {
          const characteristic = system.characteristics[key];
          const name = game.i18n.localize(label);
          if (key === "revestimento") {
            const element = ARMOR_ELEMENTS.find(({ key: elementKey }) => elementKey === characteristic.element);
            return `${name}: ${element ? `${game.i18n.localize(element.label)} ` : ""}${characteristic.reduction}`;
          }
          if (key === "discreto") return `${name} +${characteristic.bonus}`;
          return `${name} ${characteristic.reduction}`;
        }).join(" • ");
        return {
          id: item.id,
          name: item.name,
          img: item.img,
          equipped: system.equipped,
          firstMeta: quality ? game.i18n.localize(quality.label) : "",
          secondMeta: category ? game.i18n.localize(category.label) : "",
          detailLabel,
          sideLabel: ""
        };
      }),
      focos: items.filter((item) => item.type === ITEM_TYPES.FOCO_CONJURACAO).map((item) => prepareFocusItemContext(this.actor, item, hands)),
      habilidades: items.filter((item) => item.type === ITEM_TYPES.HABILIDADE).map((item) => {
        const category = ABILITY_CATEGORIES.find(({ key }) => key === item.system.category);
        const roll = resolveItemRollSkill(item);
        const activation = getCommonAbilityActivationDefinition(item);
        const activationType = getCommonAbilityActivationType(item);
        const passive = isCommonAbilityPassive(item);
        const canUse = canUseCommonAbility(item);
        const resolutions = getCommonAbilityResolutions(item);
        const resolutionGroups = isCommonAbilityTestConfigured(item) || activationType === "reativa"
          ? []
          : getCommonAbilityGroups(item, { availableOnly: true }).filter(({ operations }) => operations.every((operation) => (operation.trigger ?? "activation") === "activation")).map(({ name }) => ({ name }));
        const manualResolutionGroups = activationType === ""
          ? getCommonAbilityGroups(item, { availableOnly: true })
            .filter(({ operations }) => operations.every((operation) => operation.type === "manual" && (operation.trigger ?? "activation") === "activation"))
            .map(({ name }) => ({ name }))
          : [];
        const resolutionSummary = resolutions.length
          ? `${resolutions.length} ${game.i18n.localize("CMET.Ability.Resolutions.Summary")}`
          : "";
        const passiveUnsupported = passive ? getCommonAbilityPassiveUnsupportedOperations(item) : [];
        const passiveResolutionNote = passive && passiveUnsupported.length ? game.i18n.localize("CMET.Ability.Resolutions.PassiveNote") : "";
        const reactionAvailability = getCommonAbilityReactionAvailability({ actor: this.actor, item });
        const meta = [category ? game.i18n.localize(category.label) : "", item.system.path, `${item.system.cost} ${game.i18n.localize("CMET.Ability.Fields.Points")}`].filter(Boolean);
        const detailSections = [
          { label: game.i18n.localize("CMET.Ability.Fields.Requirements"), text: item.system.requirements || game.i18n.localize("CMET.Ability.Fields.None") },
          { label: game.i18n.localize("CMET.Ability.Fields.Description"), text: item.system.description },
          resolutionSummary ? { label: game.i18n.localize("CMET.Ability.Resolutions.Summary"), text: resolutions.map((resolution) => [resolution.name || game.i18n.localize(getCommonAbilityOperationDefinition(resolution).label), resolution.description].filter(Boolean).join(": ")).join("\n") } : null,
          passiveResolutionNote ? { label: game.i18n.localize("CMET.Ability.Fields.ActivationType"), text: passiveResolutionNote } : null
        ].filter((section) => section?.text);
        return {
          id: item.id,
          name: item.name,
          img: item.img,
          itemType: item.type,
          isDa: false,
          firstMeta: meta.join(" • "),
          secondMeta: game.i18n.localize(activation.label),
          metaTitle: [...meta, game.i18n.localize(activation.label)].join(" • "),
          detailSections,
          resolutionCount: resolutions.length,
          sideLabel: "",
          activationType,
          activationLabel: game.i18n.localize(activation.label),
          showExecute: !passive && activationType !== "reativa" && activationType !== "",
          canExecute: !passive && activationType !== "reativa" && activationType !== "" && canUse,
          showManualResolutionGroups: manualResolutionGroups.length > 0,
          canResolveManual: manualResolutionGroups.length > 0 && canUse,
          manualResolutionGroups,
          showReaction: reactionAvailability.available,
          canReact: reactionAvailability.available,
          showPassiveManual: passive && passiveUnsupported.length > 0,
          canPassiveManual: passive && passiveUnsupported.length > 0 && canUse,
          passiveUnsupportedCount: passiveUnsupported.length,
          showPassiveToggle: passive,
          canToggle: passive && canUse,
          active: item.system.active === true,
          resolutionGroups,
          canRoll: false,
          rollSkillKey: roll?.skillKey ?? "",
          rollSkillLabel: roll?.skillLabel ?? ""
        };
      }),
      habilidadesDa: items.filter((item) => item.type === ITEM_TYPES.HABILIDADE_DA).map((item) => ({
        id: item.id,
        name: item.name,
        img: item.img,
        itemType: item.type,
        isDa: true,
        firstMeta: item.system.origin || game.i18n.localize("CMET.AbilityDa.Fields.NoOrigin"),
        secondMeta: game.i18n.localize(`CMET.AbilityDa.Activation.${item.system.activationType === "ativa" ? "Active" : item.system.activationType === "reativa" ? "Reactive" : "Passive"}`),
        detailLabel: [item.system.category, item.system.description].filter(Boolean).join(" • "),
        effects: getAbilityDaEffects(item).map((effect) => ({ id: effect.id, name: effect.name || game.i18n.localize("CMET.AbilityDa.Actions.UntitledEffect"), activationType: effect.activationType, active: effect.active === true, canActivate: effect.enabled !== false && (["ativa", "reativa"].includes(effect.activationType) || effect.activationType === "passiva") && !(effect.operations ?? []).some((operation) => ["norisFistsAttack", "norisHalfMoonAttack"].includes(operation.type)), actions: (effect.operations ?? []).filter((operation) => ["norisFistsAttack", "norisHalfMoonAttack"].includes(operation.type)).map((operation) => ({ type: operation.type, label: operation.type === "norisFistsAttack" ? "CMET.AbilityDa.Noris.FistsAttackAction" : "CMET.AbilityDa.Noris.HalfMoonAttackAction" })) }))
      })),
      magias: items.filter((item) => item.type === ITEM_TYPES.MAGIA).map((item) => {
        const school = item.system.school;
        const roll = resolveItemRollSkill(item);
        const schoolLabel = ATTRIBUTE_DEFINITIONS.find(({ key }) => key === "magia").skills.includes(school) ? game.i18n.localize(`CMET.Spell.Schools.${school}`) : "";
        return {
          id: item.id,
          name: item.name,
          img: item.img,
          firstMeta: schoolLabel,
          secondMeta: `${item.system.manaCost} ${game.i18n.localize("CMET.Spell.Fields.ManaUnit")}`,
          detailLabel: [item.system.range, item.system.duration].filter(Boolean).join(" • "),
          sideLabel: "",
          canRoll: Boolean(roll),
          canCast: Boolean(roll) || Number.isFinite(Number(this.actor.system.ataqueMagico ?? this.actor.system.attributes?.ataqueMagico?.value)),
          concentrationLabel: item.system.mechanics?.concentration?.required
            ? `${game.i18n.localize("CMET.Spell.Fields.Concentration")}: ${item.system.mechanics.concentration.turns || "∞"}`
            : "",
          rollSkillKey: roll?.skillKey ?? "",
          rollSkillLabel: roll?.skillLabel ?? ""
        };
      })
    };
    const attributes = ATTRIBUTE_DEFINITIONS.map((definition) => {
      const attribute = this.actor.system.attributes[definition.key];
      const totals = calculateSkillTotals(attribute, definition.skills);
      return { ...definition, label: game.i18n.localize(definition.label), value: attribute.value, ...totals, distributionSummary: game.i18n.format("CMET.Fields.DistributionSummary", { distributed: totals.skillsTotal, total: totals.poolTotal }), availableSummary: game.i18n.format("CMET.Fields.AvailableSummary", { available: Math.max(0, totals.remainingPoints) }), invalid: totals.remainingPoints < 0, exceeded: Math.abs(totals.remainingPoints), available: totals.remainingPoints > 0, skills: definition.skills.map((key) => ({ key, label: SKILL_LABELS[key], value: attribute.skills[key] })) };
    });
    const derived = calculateCharacterDerivedData(this.actor.system);
    const resources = {
      vida: { label: "Vida", value: this.actor.system.resources.vida.value, max: derived.vidaMax },
      mana: { label: "Mana", value: this.actor.system.resources.mana.value, max: derived.manaMax },
      sanidade: { label: "Sanidade", value: this.actor.system.resources.sanidade.value, max: derived.sanidadeMax },
      frenzy: (() => {
        const hasFrenzy = items.some((item) => item.type === ITEM_TYPES.HABILIDADE_DA && (item.system.effects ?? []).some((effect) => (effect.operations ?? []).some((operation) => operation.type === "norisFrenzy")));
        const resource = (this.actor.system.resources.custom ?? []).find((entry) => entry.id === NORIS_FRENZY_ID);
        return { visible: hasFrenzy, label: game.i18n.localize("CMET.Fields.Frenzy"), value: Math.min(NORIS_FRENZY_MAX, Math.max(0, Number(resource?.current) || 0)), max: NORIS_FRENZY_MAX, percentage: Math.min(100, Math.max(0, ((Number(resource?.current) || 0) / NORIS_FRENZY_MAX) * 100)) };
      })(),
      movimento: calculateConditionMovement(derived.movimento, this.actor),
      actions: this.actor.system.actions.max
    };
    const customResources = Array.isArray(this.actor.system.resources.custom) ? this.actor.system.resources.custom : [];
    const activeConcentration = getActiveSpellConcentration(this.actor);
    const activeSpellFlag = this.actor.getFlag?.(game.system.id, "spellEffects");
    const activeSpells = (Array.isArray(activeSpellFlag) ? activeSpellFlag : []).map((spell) => ({
      ...spell,
      durationLabel: spell.durationExpiresAt ? `${Math.max(0, Math.ceil((Number(spell.durationExpiresAt) - Number(game.time?.worldTime ?? 0)) / 60))} min` : ""
    }));
    const activeSummons = getActiveSummons({ actor: this.actor }).map((summon) => ({ ...summon, itemName: summon.modelName, quantity: summon.tokenIds?.length ?? 0 }));
    const temporarySpellEffects = [
      ...getActiveBarriers(this.actor).map((barrier) => ({
        kind: "barrier",
        itemName: barrier.sourceItemName,
        current: barrier.current,
        maximum: barrier.maximum,
        duration: durationRemaining(barrier.duration)
      })),
      ...getActiveSpellModifiers(this.actor).map((modifier) => ({
        kind: "modifier",
        itemName: modifier.sourceItemName,
        value: modifier.value,
        label: game.i18n.localize(ARMOR_REDUCTION_RULES[modifier.characteristic]?.label ?? modifier.propertyKey),
        duration: durationRemaining(modifier.duration)
      }))
    ];
    const knownLanguages = Array.isArray(this.actor.system.identity.idiomas) ? this.actor.system.identity.idiomas : [];
    const languagesSkill = Number(this.actor.system.attributes.mental.skills.linguas) || 0;
    const additionalLanguages = Math.floor(Math.max(0, languagesSkill - 10) / 10);
    const { habilidadesDa, ...itemsWithoutSeparateDaList } = groupedItems;
    return { ...context, actor: this.actor, attributes, derived, resources, customResources, activeConcentration, activeSpells, activeSummons, temporarySpellEffects, hands, knownLanguages, additionalLanguages, languageAllowanceLabel: game.i18n.format("CMET.CharacterLanguages.SkillAllowance", { count: additionalLanguages }), ...itemsWithoutSeparateDaList, habilidades: [...groupedItems.habilidades, ...habilidadesDa] };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    this._renderListeners?.abort();
    this._renderListeners = new AbortController();
    this.element.addEventListener("click", (event) => {
      Promise.resolve(this.#onClick(event)).catch(() => {
        ui.notifications.error(game.i18n.localize("CMET.CombatAttack.Notifications.AttackUnavailable"));
      });
    }, { signal: this._renderListeners.signal });
    this.element.addEventListener("change", (event) => {
      Promise.resolve(this.#onChange(event)).catch(() => ui.notifications.error(game.i18n.localize("CMET.Notifications.UpdateFailed")));
    }, { signal: this._renderListeners.signal });
    this.element.addEventListener("dragstart", (event) => {
      const dragTarget = event.target.closest("[data-item-drag]");
      if (!dragTarget || !this.element.contains(dragTarget)) return;
      const row = dragTarget.closest("[data-item-id]");
      const itemId = row?.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (!item?.toDragData || !event.dataTransfer) return;
      event.dataTransfer.effectAllowed = "copy";
      const dragData = item.toDragData();
      const effectId = dragTarget.closest("[data-da-effect-id]")?.dataset.daEffectId;
      event.dataTransfer.setData("text/plain", JSON.stringify(effectId ? { ...dragData, effectId } : dragData));
    }, { signal: this._renderListeners.signal });
    this.#restoreUiState();
  }

  #restoreUiState() {
    const { activeTab } = this._uiState;
    this.element.querySelectorAll("[data-tab]").forEach((element) => element.classList.toggle("active", element.dataset.tab === activeTab));
    this.element.querySelectorAll("[data-tab-content]").forEach((element) => { element.hidden = element.dataset.tabContent !== activeTab; });
    const scrollContainer = this.element.querySelector(`[data-tab-content="${activeTab}"]`);
    if (scrollContainer) {
      if (!scrollContainer.dataset.cmetScrollBound) {
        scrollContainer.addEventListener("scroll", () => {
          if (!this._restoringScroll) this._uiState.scrollByTab[activeTab] = scrollContainer.scrollTop;
        }, { passive: true });
        scrollContainer.dataset.cmetScrollBound = "true";
      }
      const savedScroll = this._uiState.scrollByTab[activeTab] ?? 0;
      const restoreId = this._restoreId = (this._restoreId ?? 0) + 1;
      this._restoringScroll = true;
      requestAnimationFrame(() => {
        if (this._restoreId !== restoreId) return;
        scrollContainer.scrollTop = savedScroll;
        requestAnimationFrame(() => {
          if (this._restoreId === restoreId) this._restoringScroll = false;
        });
      });
    }
  }

  #saveScrollPosition() {
    const container = this.element.querySelector(`[data-tab-content="${this._uiState.activeTab}"]`);
    if (container && !this._restoringScroll) this._uiState.scrollByTab[this._uiState.activeTab] = container.scrollTop;
  }

  async #onChange(event) {
    const passiveToggle = event.target.closest('[data-action="toggle-common-ability"]');
    if (passiveToggle) {
      const item = this.actor.items.get(passiveToggle.closest("[data-item-id]")?.dataset.itemId);
      if (item?.type !== ITEM_TYPES.HABILIDADE) return;
      event.preventDefault();
      this.#saveScrollPosition();
      return toggleCommonAbility({ item, active: passiveToggle.checked });
    }
    const equippedInput = event.target.closest("[data-item-equipped]");
    if (equippedInput) {
      const item = this.actor.items.get(equippedInput.closest("[data-item-id]")?.dataset.itemId);
      if (!item || ![ITEM_TYPES.ARMA, ITEM_TYPES.ARMADURA, ITEM_TYPES.FOCO_CONJURACAO].includes(item.type)) return;
      this.#saveScrollPosition();
      if (item.type === ITEM_TYPES.FOCO_CONJURACAO) {
        event.preventDefault();
        return this.#setFocusEquipped(item, equippedInput.checked);
      }
      return item.update({ "system.equipped": equippedInput.checked });
    }
    const focusUseInput = event.target.closest("[data-focus-use]");
    if (focusUseInput) {
      const item = this.actor.items.get(focusUseInput.closest("[data-item-id]")?.dataset.itemId);
      if (item?.type !== ITEM_TYPES.FOCO_CONJURACAO) return;
      event.preventDefault();
      this.#saveScrollPosition();
      return this.#setFocusGrip(item, focusUseInput.value);
    }
    const weaponUseInput = event.target.closest("[data-weapon-use]");
    if (weaponUseInput) {
      const item = this.actor.items.get(weaponUseInput.closest("[data-item-id]")?.dataset.itemId);
      if (item?.type !== ITEM_TYPES.ARMA) return;
      event.preventDefault();
      this.#saveScrollPosition();
      return this.#setWeaponUse(item, weaponUseInput.value);
    }
    const input = event.target.closest("[name]");
    if (!input) return;
    event.preventDefault();
    const path = input.name;
    const value = input.type === "number" ? Number(input.value) : input.value;
    if (path === "name") return this.actor.update({ name: value });
    if (!path.startsWith("system.")) return;
    if (["system.hands.mainHand", "system.hands.offHand", "system.hands.mainHandGrip", "system.hands.offHandGrip"].includes(path)) {
      const hands = this.actor.system.hands ?? { mainHand: "", offHand: "" };
      if (path.endsWith("Grip")) {
        const main = this.actor.items.get(hands.mainHand);
        if (path.endsWith("mainHandGrip") && value === "umaMao" && (!main || !resolveEffectiveWeaponWielding({ actor: this.actor, item: main, hand: "mainHand", gripMode: value }).hasEmpunhaduraDoMaisForte)) {
          ui.notifications.warn(game.i18n.localize("CMET.Notifications.EmpunhaduraUnavailable"));
          return this.render();
        }
        if (path.endsWith("mainHandGrip") && value === "duasMaos" && hands.offHand) {
          ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand"));
          return this.render();
        }
        return this.actor.update({ [path]: value });
      }
      const other = path.endsWith("mainHand") ? "offHand" : "mainHand";
      if (value && value === hands[other]) {
        ui.notifications.warn(game.i18n.localize("CMET.Notifications.DuplicateHandWeapon"));
        return this.render();
      }
      const nextHands = { ...hands, [path.endsWith("mainHand") ? "mainHand" : "offHand"]: value };
      const main = this.actor.items.get(nextHands.mainHand);
      const off = this.actor.items.get(nextHands.offHand);
      const hasEmpunhadura = actorHasEmpunhaduraDoMaisForte(this.actor);
      const mainNeedsTwoHands = main?.system?.characteristics?.duasMaos?.enabled === true;
      const offNeedsTwoHands = off?.system?.characteristics?.duasMaos?.enabled === true;
      if (mainNeedsTwoHands && nextHands.offHand && !hasEmpunhadura) {
        ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand"));
        return this.render();
      }
      if (offNeedsTwoHands && !hasEmpunhadura) {
        ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresMainHand"));
        return this.render();
      }
      if (game.combat?.started && hands[path.endsWith("mainHand") ? "mainHand" : "offHand"] !== value) {
        const combatant = getSheetCombatant(this.actor);
        if (!combatant || game.combat.combatant?.id !== combatant.id) {
          ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.NotActiveTurn"));
          return this.render();
        }
        try { await CombatActionService.spendAction(combatant); } catch { ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.ActionInsufficient")); return this.render(); }
      }
      const updates = { [path]: value };
      if (hasEmpunhadura && nextHands.mainHand && nextHands.offHand && mainNeedsTwoHands && nextHands.mainHandGrip !== "umaMao") {
        updates["system.hands.mainHandGrip"] = "umaMao";
      }
      return this.actor.update(updates);
    }
    const parts = path.split(".");
    if (input.dataset.frenzyResource === "true") {
      const custom = foundry.utils.deepClone(this.actor.system.resources.custom ?? []);
      const resource = custom.find((entry) => entry.id === NORIS_FRENZY_ID);
      if (resource) resource.current = Math.min(NORIS_FRENZY_MAX, Math.max(0, value));
      return this.actor.update({ "system.resources.custom": custom });
    }
    if (parts[1] === "attributes" && parts[3] === "skills") {
      const definition = ATTRIBUTE_DEFINITIONS.find(({ key }) => key === parts[2]);
      const result = validateSkillChange(this.actor.system, parts[2], parts[4], value, definition.skills);
      if (!result.valid) { ui.notifications.warn(game.i18n.localize("CMET.Notifications.SkillPoolExceeded")); return this.render(); }
      return this.actor.update({ [path]: result.value });
    }
    if (parts[1] === "identity" && parts[2] === "idiomas") {
      const languages = foundry.utils.deepClone(this.actor.system.identity.idiomas ?? []);
      const index = Number(parts[3]);
      if (!Number.isInteger(index) || index < 0) return;
      while (languages.length <= index) languages.push("");
      languages[index] = value;
      return this.actor.update({ "system.identity.idiomas": languages });
    }
    if (parts[1] === "attributes" && parts[3] === "value") {
      const nextSystem = foundry.utils.deepClone(this.actor.system);
      nextSystem.attributes[parts[2]].value = Math.max(0, value);
      const nextDerived = calculateCharacterDerivedData(nextSystem);
      const resourceUpdates = {};
      for (const [key, max] of [["vida", nextDerived.vidaMax], ["mana", nextDerived.manaMax], ["sanidade", nextDerived.sanidadeMax]]) {
        const current = this.actor.system.resources[key].value;
        if (current > max) resourceUpdates[`system.resources.${key}.value`] = max;
      }
      return this.actor.update({ [path]: nextSystem.attributes[parts[2]].value, ...resourceUpdates });
    }
    if (parts[1] === "resources" && parts[2] === "custom") return this.actor.update({ [path]: Math.max(0, value) });
    if (parts[1] === "resources") {
      const max = calculateCharacterDerivedData(this.actor.system)[`${parts[2]}Max`];
      return this.actor.update({ [path]: Math.min(Math.max(0, value), max) });
    }
    return this.actor.update({ [path]: value });
  }

  async #setWeaponUse(item, use) {
    const hands = this.actor.system.hands ?? { mainHand: "", offHand: "", mainHandGrip: "duasMaos", offHandGrip: "umaMao" };
    const nextHands = { ...hands, mainHand: hands.mainHand === item.id ? "" : hands.mainHand, offHand: hands.offHand === item.id ? "" : hands.offHand };
    const twoHanded = item.system.characteristics?.duasMaos?.enabled === true;
    const hasGripException = actorHasEmpunhaduraDoMaisForte(this.actor);
    const updates = {};

    if (use === "mainHand") {
      if (twoHanded && !hasGripException) {
        ui.notifications.warn(game.i18n.localize("CMET.Notifications.EmpunhaduraUnavailable"));
        return this.render();
      }
      nextHands.mainHand = item.id;
      if (twoHanded) nextHands.mainHandGrip = "umaMao";
    } else if (use === "duasMaos") {
      if (!twoHanded) return this.render();
      if (nextHands.offHand) {
        ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand"));
        return this.render();
      }
      nextHands.mainHand = item.id;
      nextHands.mainHandGrip = "duasMaos";
    } else if (use === "offHand") {
      if (twoHanded) return this.render();
      const main = this.actor.items.get(nextHands.mainHand);
      if (main?.system?.characteristics?.duasMaos?.enabled === true) {
        if (!hasGripException) {
          ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand"));
          return this.render();
        }
        if (nextHands.mainHandGrip !== "umaMao") {
          ui.notifications.warn(game.i18n.localize("CMET.Notifications.WeaponRequiresFreeHand"));
          return this.render();
        }
      }
      nextHands.offHand = item.id;
    } else if (use !== "unequipped" && use !== "equipped") {
      return this.render();
    }

    if (use === "unequipped") updates["system.equipped"] = false;
    else updates["system.equipped"] = true;

    const handChanged = hands.mainHand !== nextHands.mainHand || hands.offHand !== nextHands.offHand;
    if (game.combat?.started && handChanged) {
      const combatant = getSheetCombatant(this.actor);
      if (!combatant || game.combat.combatant?.id !== combatant.id) {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.NotActiveTurn"));
        return this.render();
      }
      try { await CombatActionService.spendAction(combatant); } catch {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.ActionInsufficient"));
        return this.render();
      }
    }

    await item.update(updates);
    return this.actor.update({
      "system.hands.mainHand": nextHands.mainHand,
      "system.hands.offHand": nextHands.offHand,
      "system.hands.mainHandGrip": nextHands.mainHandGrip,
      "system.hands.offHandGrip": nextHands.offHandGrip
    });
  }

  async #setFocusEquipped(item, equipped) {
    const hands = this.actor.system.hands ?? { mainHand: "", offHand: "" };
    const nextHands = equipped ? hands : {
      ...hands,
      mainHand: hands.mainHand === item.id ? "" : hands.mainHand,
      offHand: hands.offHand === item.id ? "" : hands.offHand
    };
    const handChanged = hands.mainHand !== nextHands.mainHand || hands.offHand !== nextHands.offHand;
    if (handChanged && game.combat?.started) {
      const combatant = getSheetCombatant(this.actor);
      if (!combatant || game.combat.combatant?.id !== combatant.id) {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.NotActiveTurn"));
        return this.render();
      }
      try { await CombatActionService.spendAction(combatant); } catch {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.ActionInsufficient"));
        return this.render();
      }
    }
    await setOwnedFocusEquipped(this.actor, item.id, equipped);
    if (handChanged) {
      return this.actor.update({
        "system.hands.mainHand": nextHands.mainHand,
        "system.hands.offHand": nextHands.offHand
      });
    }
  }

  async #setFocusGrip(item, use) {
    if (!["semEmpunhadura", "duasMaos"].includes(use)) return this.render();
    if (use === "duasMaos" && item.system?.equipped !== true) {
      ui.notifications.warn(game.i18n.localize("CMET.Focus.Notifications.EquipBeforeGrip"));
      return this.render();
    }
    const hands = this.actor.system.hands ?? { mainHand: "", offHand: "" };
    const nextHands = {
      ...hands,
      mainHand: hands.mainHand === item.id ? "" : hands.mainHand,
      offHand: hands.offHand === item.id ? "" : hands.offHand
    };
    if (use === "duasMaos") {
      if ((nextHands.mainHand && nextHands.mainHand !== item.id) || (nextHands.offHand && nextHands.offHand !== item.id)) {
        ui.notifications.warn(game.i18n.localize("CMET.Focus.Notifications.HandsOccupied"));
        return this.render();
      }
      nextHands.mainHand = item.id;
      nextHands.offHand = item.id;
    }
    const handChanged = hands.mainHand !== nextHands.mainHand || hands.offHand !== nextHands.offHand;
    if (game.combat?.started && handChanged) {
      const combatant = getSheetCombatant(this.actor);
      if (!combatant || game.combat.combatant?.id !== combatant.id) {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.NotActiveTurn"));
        return this.render();
      }
      try { await CombatActionService.spendAction(combatant); } catch {
        ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.ActionInsufficient"));
        return this.render();
      }
    }
    return this.actor.update({
      "system.hands.mainHand": nextHands.mainHand,
      "system.hands.offHand": nextHands.offHand
    });
  }

  async #onClick(event) {
    const tab = event.target.closest("[data-tab]");
    if (tab) {
      event.preventDefault();
      this.#saveScrollPosition();
      this._uiState.activeTab = tab.dataset.tab;
      this.#restoreUiState();
      return;
    }
    const action = event.target.closest("[data-action]");
    if (!action) return;
    if (action.dataset.action === "toggle-common-ability") return;
    if (action.dataset.action === "editImage") return;
    event.preventDefault();
    event.stopPropagation();
    if (action.dataset.action === "roll-skill") {
      const skillKey = action.dataset.skillKey;
      const definition = findSkillDefinition(skillKey);
      const baseValue = definition && this.actor.system.attributes[definition.key].skills[skillKey];
      if (!definition || !Number.isFinite(Number(baseValue))) {
        ui.notifications.warn(game.i18n.localize("CMET.Rolling.InvalidSkill"));
        return;
      }
      return openSkillRollDialog({ actor: this.actor, skillKey, skillLabel: action.dataset.skillLabel, baseValue, initialModifier: getDraummaSkillModifier(this.actor, skillKey), context: { modifierSources: getDraummaModifierSources(this.actor, skillKey) } });
    }
    const item = action.dataset.itemId ? this.actor.items.get(action.dataset.itemId) : null;
    if (["attackItem", "pullItem", "rearStrikeItem", "throwItem", "reloadItem", "recoverItem", "open-item", "delete-item"].includes(action.dataset.action) && !item) {
      ui.notifications.warn(game.i18n.localize("CMET.CombatAttack.Notifications.ItemUnavailable"));
      return;
    }
    if (action.dataset.action === "execute-common-ability" && item?.type === ITEM_TYPES.HABILIDADE) return executeCommonAbility({ actor: this.actor, item });
    if (action.dataset.action === "execute-common-ability-group" && item?.type === ITEM_TYPES.HABILIDADE) return executeCommonAbilityGroup({ actor: this.actor, item, groupName: action.dataset.groupName });
    if (action.dataset.action === "react-common-ability" && item?.type === ITEM_TYPES.HABILIDADE) return executeCommonAbilityReaction({ actor: this.actor, item });
    if (action.dataset.action === "execute-common-ability-passive-manual" && item?.type === ITEM_TYPES.HABILIDADE) return executeCommonAbilityPassiveManual({ actor: this.actor, item });
    if (action.dataset.action === "rollItemSkill" && item) return rollItemSkill({ actor: this.actor, item });
    if (action.dataset.action === "castSpell" && item?.type === ITEM_TYPES.MAGIA) return openSpellCastingDialog({ actor: this.actor, item });
    if (action.dataset.action === "maintain-concentration") return maintainConcentration({ actor: this.actor });
    if (action.dataset.action === "end-concentration") return endConcentration(this.actor);
    if (action.dataset.action === "attackItem" && item) return startWeaponAttack({ actor: this.actor, item });
    if (action.dataset.action === "pullItem" && item) return startWeaponAttack({ actor: this.actor, item, attackMode: "pull" });
    if (action.dataset.action === "rearStrikeItem" && item) return startWeaponAttack({ actor: this.actor, item, attackMode: "golpeDeRetaguarda" });
    if (action.dataset.action === "throwItem" && item) return startThrownWeaponAttack({ actor: this.actor, item });
    if (action.dataset.action === "combinedAttack") return startCombinedWeaponAttack({ actor: this.actor });
    if (action.dataset.action === "reloadItem" && item) return this.#reloadWeapon(item);
    if (action.dataset.action === "recoverItem" && item) return this.#recoverWeapon(item);
    if (action.dataset.action === "activate-da-effect" && item?.type === ITEM_TYPES.HABILIDADE_DA) {
      const effect = getAbilityDaEffects(item, { includeDisabled: true }).find((entry) => entry.id === action.dataset.effectId);
    return effect?.activationType === "passiva"
      ? toggleAbilityDaEffect({ actor: this.actor, item, effectId: action.dataset.effectId, token: canvas.tokens.controlled.find((token) => token.actor?.id === this.actor.id) })
      : activateAbilityDaEffect({ actor: this.actor, item, effectId: action.dataset.effectId, context: { originToken: canvas.tokens.controlled.find((token) => token.actor?.id === this.actor.id) } });
    }
    if (action.dataset.action === "execute-da-operation" && item?.type === ITEM_TYPES.HABILIDADE_DA) {
      return activateNorisAbilityAction({ actor: this.actor, item, effectId: action.dataset.effectId, operationType: action.dataset.operationType, context: { originToken: canvas.tokens.controlled.find((token) => token.actor?.id === this.actor.id) } });
    }
    if (action.dataset.action === "open-item" && item) return item.sheet.render(true);
    if (action.dataset.action === "delete-item" && item) return item.delete();
    if (action.dataset.action === "create-item") {
      const type = action.dataset.itemType;
      if (!Object.values(ITEM_TYPES).includes(type)) return;
      const [created] = await this.actor.createEmbeddedDocuments("Item", [{ name: game.i18n.localize(`CMET.ItemTypes.${type}`), type }]);
      return created.sheet.render(true);
    }
    if (action.dataset.action === "create-ability") return this.#createAbility();
    if (action.dataset.action === "create-custom-resource") {
      const custom = foundry.utils.deepClone(this.actor.system.resources.custom ?? []);
      custom.push({ id: foundry.utils.randomID(), name: game.i18n.localize("CMET.AbilityDa.Resources.New"), current: 0, initial: 0, max: 0, resetRule: "manual", description: "", enabled: true });
      return this.actor.update({ "system.resources.custom": custom });
    }
    if (action.dataset.action === "add-known-language") {
      const languages = foundry.utils.deepClone(this.actor.system.identity.idiomas ?? []);
      languages.push("");
      return this.actor.update({ "system.identity.idiomas": languages });
    }
    if (action.dataset.action === "remove-known-language") {
      const languages = foundry.utils.deepClone(this.actor.system.identity.idiomas ?? []);
      const index = Number(action.dataset.languageIndex);
      if (!Number.isInteger(index) || index < 0 || index >= languages.length) return;
      languages.splice(index, 1);
      return this.actor.update({ "system.identity.idiomas": languages });
    }
    if (action.dataset.action === "delete-custom-resource") {
      const custom = foundry.utils.deepClone(this.actor.system.resources.custom ?? []);
      custom.splice(Number(action.dataset.resourceIndex), 1);
      return this.actor.update({ "system.resources.custom": custom });
    }
  }

  async #reloadWeapon(item) {
    return reloadWeapon({ actor: this.actor, item });
  }

  async #recoverWeapon(item) {
    return recoverWeapon({ actor: this.actor, item });
  }

  async #createAbility() {
    const { DialogV2 } = foundry.applications.api;
    const type = await DialogV2.wait({
      window: { title: game.i18n.localize("CMET.Ability.Create") },
      content: `<p>${game.i18n.localize("CMET.Ability.CreateChoice")}</p>`,
      buttons: [
        { action: ITEM_TYPES.HABILIDADE, label: game.i18n.localize("CMET.Ability.CreateCommon"), type: "button", callback: () => ITEM_TYPES.HABILIDADE },
        { action: ITEM_TYPES.HABILIDADE_DA, label: game.i18n.localize("CMET.Ability.CreateDa"), type: "button", callback: () => ITEM_TYPES.HABILIDADE_DA },
        { action: "cancel", label: game.i18n.localize("CMET.Hotbar.Actions.Cancel"), type: "button", callback: () => null }
      ]
    });
    if (![ITEM_TYPES.HABILIDADE, ITEM_TYPES.HABILIDADE_DA].includes(type)) return null;
    const [created] = await this.actor.createEmbeddedDocuments("Item", [{ name: game.i18n.localize(`CMET.ItemTypes.${type}`), type }]);
    return created.sheet.render(true);
  }
}
