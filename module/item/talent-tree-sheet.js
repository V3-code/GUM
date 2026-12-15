import { prepareTalentReward, TALENT_REWARD_TYPES, validateTalentDefinition } from "../utils/talent-tree.mjs";

const { ItemSheet } = foundry.appv1.sheets;
const t = key => game.i18n.localize(`GUM.Talents.${key}`);
const dragData = event => (foundry.applications.ux.TextEditor.implementation ?? foundry.applications.ux.TextEditor)
  .getDragEventData(event);

export class TalentTreeSheet extends ItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["gum", "sheet", "item", "gum-talent-sheet"],
      template: "systems/gum/templates/items/talent-tree-sheet.hbs",
      width: 750,
      height: 690,
      resizable: true,
      closeOnSubmit: false,
      submitOnChange: false,
      scrollY: [".talent-editor-tiers"]
    });
  }

  async getData(options) {
    const context = await super.getData(options);
    this.draft ??= this.item.toObject();
    const { name, system } = this.draft;
    const tierOptions = Object.fromEntries(system.tiers.map((tier, index) => [tier.id, game.i18n.format("GUM.Talents.Tier", { number: index + 1 })]));
    return {
      ...context, name, system, tierOptions, canEdit: this.isEditable && game.user.isGM,
      modes: { points: t("Points"), quantity: t("Quantity") },
      tiers: system.tiers.map((tier, index) => ({
        ...tier, number: index + 1,
        nodes: system.nodes.filter(node => node.tierId === tier.id).map(node => ({
          ...node, cost: this.#cost(node),
          alternatives: Object.fromEntries(system.nodes.filter(other => other.id !== node.id)
            .map(other => [other.id, other.reward.name]))
        }))
      }))
    };
  }

  #cost(node) {
    try { return prepareTalentReward(node)?.points ?? "—"; } catch { return "—"; }
  }

  #readForm() {
    const form = this.form;
    const { system } = this.draft;
    this.draft.name = form.elements.name.value.trim();
    system.mode = form.elements.mode.value;
    system.selfEnroll = form.elements.selfEnroll.checked;
    for (const tier of system.tiers) tier.threshold = Number(form.elements[`threshold-${tier.id}`].value);
    for (const node of system.nodes) {
      const level = form.elements[`level-${node.id}`]?.value;
      if (level !== undefined) node.level = level === "" ? null : Number(level);
      node.requires = form.elements[`requires-${node.id}`].value;
      node.tierId = form.elements[`tier-${node.id}`]?.value ?? node.tierId;
    }
  }

  activateListeners(html) {
    super.activateListeners(html);
    if (!this.isEditable || !game.user.isGM) return;
    html.on("change", ".talent-editor-level", () => {
      this.#readForm();
      for (const node of this.draft.system.nodes) html.find(`[data-cost="${node.id}"]`).text(this.#cost(node));
    });
    html.on("change", ".talent-tier-select", () => {
      this.#readForm();
      this.render();
    });
    html.on("click", "[data-edit-talent]", async event => {
      event.preventDefault();
      if (this._submitting) return;
      this.#readForm();
      const { editTalent, id } = event.currentTarget.dataset;
      const { system } = this.draft;
      if (editTalent === "tier") {
        system.tiers.push({ id: foundry.utils.randomID(), threshold: system.tiers.at(-1)?.threshold ?? 0 });
      } else if (editTalent === "remove-tier") {
        if (system.nodes.some(node => node.tierId === id)) return ui.notifications.warn(t("TierNotEmpty"));
        system.tiers = system.tiers.filter(tier => tier.id !== id);
      } else if (editTalent === "remove-node") {
        system.nodes = system.nodes.filter(node => node.id !== id);
        for (const node of system.nodes) if (node.requires === id) node.requires = "";
      } else if (editTalent === "refresh") {
        const node = system.nodes.find(entry => entry.id === id);
        const source = await fromUuid(node.sourceUuid).catch(() => null);
        if (!source) return ui.notifications.warn(t("MissingSource"));
        node.reward = this.#snapshot(source);
      }
      this.render();
    });
    html.on("dragover drop", "[data-talent-drop]", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "drop" || this._submitting) return;
      this.#readForm();
      const drag = dragData(event.originalEvent ?? event);
      if (drag.type !== "Item" || !drag.uuid) return;
      const source = await fromUuid(drag.uuid).catch(() => null);
      if (!source || source.parent || !TALENT_REWARD_TYPES.includes(source.type)) {
        return ui.notifications.warn(t("UnsupportedReward"));
      }
      const tierId = event.currentTarget.dataset.talentDrop;
      this.draft.system.nodes.push({
        id: foundry.utils.randomID(), tierId, requires: "", sourceUuid: source.uuid,
        level: null, reward: this.#snapshot(source)
      });
      this.render();
    });
  }

  #snapshot(source) {
    const { name, type, img, system, effects } = source.toObject();
    return { name, type, img, system, effects };
  }

  async _updateObject() {
    if (!game.user.isGM || !this.isEditable) return;
    this.#readForm();
    const { name, system } = this.draft;
    const error = validateTalentDefinition(system.tiers, system.nodes);
    if (error) return ui.notifications.warn(t(error));
    if (!name) return ui.notifications.warn(t("MissingName"));
    const update = { name, system };
    if (!this.item.pack && system.selfEnroll) update["ownership.default"] = Math.max(this.item.ownership.default, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER);
    await this.item.update(update);
    this.draft = null;
    ui.notifications.info(t("Saved"));
    this.render();
  }
}
