import { CmetItemSheet } from "./item-sheet.mjs";

export class CmetTabbedItemSheet extends CmetItemSheet {
  constructor(...args) {
    super(...args);
    this._uiState = { scrollByTab: { configuracao: 0, descricao: 0 } };
    this._onScroll = (event) => {
      if (this._restoringScroll) return;
      this._uiState.scrollByTab[this.tabGroups.primary ?? "configuracao"] = event.currentTarget.scrollTop;
    };
  }

  static TABS = {
    primary: {
      initial: "configuracao",
      tabs: [
        { id: "configuracao", label: "CMET.Weapon.Tabs.Configuration" },
        { id: "descricao", label: "CMET.Weapon.Tabs.Description" }
      ]
    }
  };

  async _preRender(context, options) {
    if (this._uiState.activeTab) this.tabGroups.primary = this._uiState.activeTab;
    this.#captureScroll();
    this._scrollContainer?.removeEventListener("scroll", this._onScroll);
    this._scrollContainer = null;
    this._renderListeners?.abort();
    await super._preRender(context, options);
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const content = this.element.querySelector(".window-content");
    if (content) {
      this._scrollContainer = content;
      content.addEventListener("scroll", this._onScroll, { passive: true });
      this.#restoreScroll(this.tabGroups.primary ?? "configuracao");
    }
    this._renderListeners = new AbortController();
    this.#synchronizeTabAria(this.tabGroups.primary ?? "configuracao");
    this._fieldEditQueue = this._fieldEditQueue ?? Promise.resolve();
    this.element.addEventListener("change", (event) => {
      this._fieldEditQueue = this._fieldEditQueue.catch(() => {}).then(() => this._onFieldChange(event));
    }, { signal: this._renderListeners.signal });
  }

  _onClickTab(event) {
    const button = event.target?.closest?.('button[data-action="tab"][data-group="primary"][data-tab]');
    if (!button || event.button !== 0) return;
    event.preventDefault();
    const tab = button.dataset.tab;
    Promise.resolve(this._fieldEditQueue)
      .then(() => this._resolutionEditQueue)
      .then(() => this.changeTab(tab, "primary", {
        event,
        navElement: this.element.querySelector('.tabs[data-group="primary"]')
      }))
      .catch((error) => {
        console.error("CMET | Falha ao salvar antes de trocar de aba", error);
        ui.notifications.error(game.i18n.localize("CMET.Ability.Resolutions.Notifications.UpdateFailed"));
      });
  }

  changeTab(tab, group, options) {
    if (group === "primary" && tab !== this.tabGroups.primary) this.#captureScroll();
    super.changeTab(tab, group, options);
    if (group === "primary") {
      this._uiState.activeTab = tab;
      this.#synchronizeTabAria(tab);
      this.#restoreScroll(tab);
    }
  }

  #synchronizeTabAria(activeTab) {
    const root = this.element;
    if (!root) return;
    for (const button of root.querySelectorAll('button[data-group="primary"][data-tab]')) {
      const active = button.dataset.tab === activeTab;
      button.removeAttribute("aria-pressed");
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
  }

  #captureScroll() {
    if (!this._scrollContainer || this._restoringScroll) return;
    this._uiState.scrollByTab[this.tabGroups.primary ?? "configuracao"] = this._scrollContainer.scrollTop;
  }

  #restoreScroll(tab) {
    const content = this._scrollContainer;
    if (!content) return;
    const saved = this._uiState.scrollByTab[tab] ?? 0;
    const restoreId = this._restoreId = (this._restoreId ?? 0) + 1;
    this._restoringScroll = true;
    requestAnimationFrame(() => {
      if (this._restoreId !== restoreId || this._scrollContainer !== content) return;
      content.scrollTop = saved;
      requestAnimationFrame(() => {
        if (this._restoreId === restoreId) this._restoringScroll = false;
      });
    });
  }

  async _onFieldChange(event) {
    const input = event.target.closest("[name]");
    if (!input) return;
    const path = input.name;
    const value = input.type === "checkbox" ? input.checked : input.type === "number" ? (input.value === "" ? 0 : Number(input.value)) : input.value;
    const update = path === "name" ? { name: value } : { [path]: value };
    this.#captureScroll();
    await this.item.update(update, { render: false });
    if (input.matches("[data-parameter-toggle]")) await this.render();
  }
}
