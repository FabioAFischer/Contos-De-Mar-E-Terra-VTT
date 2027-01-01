import { FOCUS_CHARACTERISTICS, FOCUS_CORES } from "../../config/focus-config.mjs";
import { CmetTabbedItemSheet } from "./tabbed-item-sheet.mjs";

export class FocoConjuracaoSheet extends CmetTabbedItemSheet {
  static DEFAULT_OPTIONS = {
    classes: ["cmet-sheet", "cmet-item-sheet", "cmet-configured-item-sheet", "cmet-focus-sheet"],
    position: { width: 620, height: 680 },
    form: { closeOnSubmit: false, submitOnChange: false }
  };

  static PARTS = { main: { template: "systems/contos-de-mar-e-terra/templates/item/foco-conjuracao-sheet.hbs", root: true } };

  static TABS = {
    primary: {
      initial: "configuracao",
      tabs: [{ id: "configuracao", label: "CMET.Focus.Tabs.Configuration" }]
    }
  };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const system = this.item.system;
    const actorItems = this.item.parent?.documentName === "Actor"
      ? [...(this.item.parent.items?.contents ?? this.item.parent.items ?? [])]
      : [];
    const spells = actorItems.filter((item) => item.type === "magia").map((item) => ({ id: item.id, name: item.name }));
    const configuredSpellId = system.characteristics?.truque?.spellId ?? "";
    if (configuredSpellId && !spells.some(({ id }) => id === configuredSpellId)) {
      spells.push({ id: configuredSpellId, name: game.i18n.format("CMET.Focus.Fields.UnavailableSpell", { id: configuredSpellId }) });
    }
    const spellOptions = [
      { id: "", name: game.i18n.localize("CMET.Focus.Fields.NoSpell"), selected: !configuredSpellId },
      ...spells.map(({ id, name }) => ({ id, name, selected: id === configuredSpellId }))
    ];

    return {
      ...context,
      item: this.item,
      system,
      cores: FOCUS_CORES.map((entry) => ({ ...entry, label: game.i18n.localize(entry.label), selected: entry.key === system.core })),
      coreDescription: game.i18n.localize(FOCUS_CORES.find(({ key }) => key === system.core)?.description ?? ""),
      showGemAffinity: FOCUS_CORES.find(({ key }) => key === system.core)?.hasAffinity === true,
      spellOptions,
      characteristics: FOCUS_CHARACTERISTICS.map((entry) => ({
        ...entry,
        label: game.i18n.localize(entry.label),
        enabled: system.characteristics?.[entry.key]?.enabled === true,
        parameters: entry.parameters.map((parameter) => ({
          ...parameter,
          label: game.i18n.localize(parameter.label),
          suffix: parameter.suffix ? game.i18n.localize(parameter.suffix) : "",
          value: system.characteristics?.[entry.key]?.[parameter.key] ?? parameter.initial ?? "",
          options: parameter.key === "spellId" ? spellOptions : []
        }))
      }))
    };
  }
}
