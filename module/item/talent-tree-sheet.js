import { coordinateTalents } from "../services/talent-coordinator.mjs";
import { directoryNode, TalentDirectory } from "./talent-directory.mjs";
import { GumPreviewDialog } from "../apps/preview-dialog.js";
import { editorTypeName, editorView, editorPrice, moveEditorTalent } from "./talent-editor.mjs";
import { drawTalentConnections } from "../apps/talent-tree-graph.mjs";
import { canonical, talentRewardSnapshot } from "../services/talent-tree-service.mjs";
import { evaluateTalentDraft, equipmentReplacementOptions, explicitTalentPrerequisiteIds, itemTalentBudget, hasNegativeTalentCost, prepareTalentReward,
  talentRewardLevel, talentRewardTypes, talentPrerequisiteOptions, unsupportedTalentReward, usesItemTalentBudgets, validateTalentDefinition } from "../utils/talent-tree.mjs";
import { EQUIPMENT_UPGRADE_ATTACK_TYPES, EQUIPMENT_UPGRADE_DAMAGE_TRIGGER, EQUIPMENT_UPGRADE_EFFECT_TRIGGERS } from "../utils/equipment-upgrade-effect.mjs";
import { isPersistentStateEffectAction, STATE_EFFECT_MODES } from "../utils/state-effect-groups.mjs";
import { EQUIPMENT_ABILITY_TYPES } from "../services/equipment-ability-service.mjs";
import { TALENT_ACTIVATION_OUTCOMES, TALENT_ACTIVATION_RECIPIENTS, TRAIT_TALENT_EFFECT_MODES, usesLinkedTalentEffects, usesTalentActivationEffects } from "../utils/trait-talent.mjs";

const { ItemSheet } = foundry.appv1.sheets;
const t = key => game.i18n.localize(`GUM.Talents.${key}`);
const dragData = event => (foundry.applications.ux.TextEditor.implementation ?? foundry.applications.ux.TextEditor)
  .getDragEventData(event);

// Ignore unrelated changes such as the image, folder and document metadata.
const definitionKey = ({ name, system }) => canonical([name, system]);

export class TalentTreeSheet extends ItemSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["gum", "sheet", "item", "gum-talent-sheet"],
      template: "systems/gum/templates/items/talent-tree-sheet.hbs",
      width: 990,
      height: 810,
      submitOnClose: false,
      resizable: true,
      closeOnSubmit: false,
      submitOnChange: false,
      scrollY: [".talent-editor-tiers"]
    });
  }

  folded = new Set();
  history = [];
  grants = { points: 16, quantity: 5 };
  selected = [];

  async getData(options) {
    const context = await super.getData(options);
    const current = this.item.toObject();
    const latest = definitionKey(current);
    if (!this.draft || (latest !== this.baseline && definitionKey(this.draft) === this.baseline)) {
      this.draft = current;
      this.baseline = latest;
      this.history = [];
    }
    const { name, system } = this.draft;
    const scope = system.scope ?? "actor";
    const equipment = scope === "equipment";
    const linkedEffects = usesLinkedTalentEffects(scope);
    const activationEffects = usesTalentActivationEffects(scope);
    const effectTriggers = activationEffects ? [...TRAIT_TALENT_EFFECT_MODES, ...TALENT_ACTIVATION_OUTCOMES]
      : linkedEffects ? TRAIT_TALENT_EFFECT_MODES : EQUIPMENT_UPGRADE_EFFECT_TRIGGERS;
    const itemBudgets = usesItemTalentBudgets(scope);
    const mixed = itemBudgets && system.mode === "mixed";
    const names = new Map(system.nodes.map(node => [node.id, node.reward.name]));
    const tierOptions = Object.fromEntries(system.tiers.map((tier, index) => [tier.id, game.i18n.format("GUM.Talents.Tier", { number: index + 1 })]));
    const data = {
      ...context, name, system, tierOptions, equipment, linkedEffects, spell: scope === "spell", scope,
      canEdit: this.isEditable && game.user.isGM,
      mixed,
      thresholdLabel: mixed ? t("UpgradeCountThreshold") : t("Threshold"),
      canChangeScope: !system.nodes.length && !this.item.system.nodes?.length,
      scopes: { actor: t("ActorScope"), equipment: t("EquipmentScope"), trait: t("TraitScope"), power: t("PowerScope"), spell: t("SpellScope") },
      modes: { points: t("ModePoints"), quantity: t("ModeQuantity"), ...(itemBudgets ? { mixed: t("ModeMixed") } : {}) },
      nodeBudgets: { points: t("Points"), quantity: t("Quantity") },
      effectTriggers: Object.fromEntries(effectTriggers.map(trigger => [trigger, t(`UpgradeTrigger.${trigger}`)])),
      effectRecipients: Object.fromEntries(TALENT_ACTIVATION_RECIPIENTS.map(recipient => [recipient,
        game.i18n.localize(recipient === "self" ? "GUM.ItemEffects.Self" : "GUM.ItemEffects.Target")])),
      attackTypes: Object.fromEntries(EQUIPMENT_UPGRADE_ATTACK_TYPES.map(type => [type, t(`UpgradeAttackType.${type}`)])),
      energySources: { native: t("AbilityEnergyNative"), fp: t("AbilityEnergyFP"), charges: t("AbilityEnergyCharges") },
      tiers: system.tiers.map((tier, index) => ({
        ...tier, number: index + 1,
        nodes: system.nodes.filter(node => node.tierId === tier.id).map(node => {
          const alternatives = talentPrerequisiteOptions(node, system.tiers, system.nodes);
          const equipmentModifier = equipment && node.reward.type === "eqp_modifier";
          const replacementOptions = equipmentModifier ? Object.fromEntries(equipmentReplacementOptions(node, system.tiers, system.nodes).map(candidate => [
            candidate.id, `${candidate.reward.name} · ${t("Level")} ${candidate.level ?? talentRewardLevel(candidate.reward)}`
          ])) : {};
          if (node.replaces && !Object.hasOwn(replacementOptions, node.replaces)) replacementOptions[node.replaces] = names.get(node.replaces) ?? node.replaces;
          const isEffect = node.reward.type === "effect";
          const budget = itemTalentBudget(system.mode, node);
          const gearAbility = equipment && EQUIPMENT_ABILITY_TYPES.includes(node.reward.type);
          const relativeLevel = gearAbility && ["spell", "power"].includes(node.reward.type) && !node.reward.system.can_level;
          const energy = { source: "native", cost: 1, ...node.energy };
          const effect = { trigger: linkedEffects ? STATE_EFFECT_MODES.PRESENT : STATE_EFFECT_MODES.EQUIPPED,
            attackType: "all", minInjury: 1, chance: 100, recipient: "self", ...node.effect };
          return {
            inheritedNames: scope === "actor" ? node.inheritedTrees?.map(r => r.name || r.uuid).join(", ") : null,
            inheritEnabled: node.inheritTrees !== false,
            ...node, cost: this.#cost(node), budget, effectPoints: node.points ?? 1, choiceWeight: node.choices ?? 1,
            usesChoices: itemBudgets && budget === "quantity", usesEffectPoints: itemBudgets && isEffect && budget === "points",
            hasAlternatives: alternatives.length > 0,
            showEffectTrigger: isEffect || Boolean(node.linkedEffect), traitModifier: linkedEffects && !isEffect,
            effect, damageTrigger: effect.trigger === EQUIPMENT_UPGRADE_DAMAGE_TRIGGER,
            activationTrigger: activationEffects && TALENT_ACTIVATION_OUTCOMES.includes(effect.trigger),
            gearAbility, relativeLevel, energy, fixedEnergy: energy.source !== "native",
            usesEnergy: gearAbility && ["spell", "power"].includes(node.reward.type),
            hasLevel: !isEffect && (!["advantage", "disadvantage"].includes(node.reward.type) || node.reward.system.can_level || node.level != null),
            levelLabel: t(relativeLevel || (!equipment && !linkedEffects && node.reward.type !== "advantage" && !node.reward.system.can_level) ? "RelativeLevel" : "Level"),
            equipmentModifier, replacementOptions,
            prerequisites: explicitTalentPrerequisiteIds(node).map(id => ({ id, name: names.get(id) || id })),
            alternatives: Object.fromEntries(alternatives.map(other => [other.id, other.reward.name]))
          };
        })
      }))
    };
    const picker = data.canEdit && !this.playing && data.tiers.find(tier => tier.id === this.picker);
    if (picker) {
      picker.picking = true;
      if (this.directory?.scope !== scope) this.directory = new TalentDirectory(scope);
      data.directory = { tier: picker, filters: this.directory.types.map(type => ({ type, label: editorTypeName(type) })) };
    } else this.picker = null;
    const view = editorView(system, data.tiers, this);
    this.activeId = view.active?.id;
    this.selected = view.pendingIds;
    return { ...data, ...view, dropHint: t(data.spell ? "SpellDropHint" : linkedEffects ? "TraitDropHint" : equipment ? "EquipmentDropHint" : "DropHint"), scopeLabel: data.scopes[scope], modeLabel: data.modes[system.mode],
      settings: this.settings ?? !system.nodes.length, dirty: this.history.length > 0 };
  }

  #cost(node) {
    try {
      const { scope } = this.draft.system;
      const prepared = prepareTalentReward(node, scope);
      if (prepared?.negativeCost) return t("NegativeCost");
      if (usesLinkedTalentEffects(scope)) {
        if (itemTalentBudget(this.draft.system.mode, node) !== "points" || node.reward.type === "effect") return "";
        return Number.isSafeInteger(prepared?.points) && prepared.points >= 0
          ? game.i18n.format("GUM.Talents.PointBadge", { points: prepared.points }) : t("TraitModifierPointsMissing");
      }
      if (prepared?.points != null) {
        if (scope === "equipment") {
          if (itemTalentBudget(this.draft.system.mode, node) !== "points" || node.reward.type === "effect") return "";
          return game.i18n.format("GUM.Talents.ItemValue", { points: prepared.points });
        }
        return game.i18n.format("GUM.Talents.ItemCost", { points: prepared.points });
      }
    } catch { /* Invalid item cost is marked by its placeholder. */ }
    return "—";
  }

  #readForm() {
    if (this.playing) return;
    const form = this.form;
    const { system } = this.draft;
    this.draft.name = form.elements.name.value.trim();
    system.mode = form.elements.mode.value;
    if (!form.elements.scope.disabled) system.scope = form.elements.scope.value;
    if (!usesItemTalentBudgets(system.scope) && system.mode === "mixed") system.mode = "points";
    system.selfEnroll = form.elements.selfEnroll.checked;
    for (const tier of system.tiers) tier.threshold = Number(form.elements[`threshold-${tier.id}`].value);
    for (const node of system.nodes) {
      if (node.id !== this.activeId) continue;
      const inherit = form.elements[`inherit-${node.id}`];
      if (inherit?.checked) delete node.inheritTrees;
      else if (inherit) node.inheritTrees = false;
      const level = form.elements[`level-${node.id}`]?.value;
      if (level !== undefined) node.level = level === "" ? null : Number(level);
      const points = form.elements[`points-${node.id}`]?.value;
      if (points !== undefined) node.points = points === "" ? 1 : Number(points);
      const choices = form.elements[`choices-${node.id}`]?.value;
      if (choices !== undefined) node.choices = choices === "" ? 1 : Number(choices);
      const budget = form.elements[`budget-${node.id}`]?.value;
      if (budget) node.budget = budget;
      const exclusiveGroup = form.elements[`exclusive-${node.id}`]?.value;
      if (exclusiveGroup !== undefined) node.exclusiveGroup = exclusiveGroup.trim();
      const replacement = form.elements[`replaces-${node.id}`]?.value;
      if (replacement) node.replaces = replacement;
      else if (replacement === "") delete node.replaces;
      const energySource = form.elements[`energy-source-${node.id}`]?.value;
      if (energySource) {
        const cost = form.elements[`energy-cost-${node.id}`]?.value;
        node.energy = { source: energySource, cost: cost === undefined ? node.energy?.cost ?? 1 : Number(cost) };
      }
      const trigger = form.elements[`effect-trigger-${node.id}`]?.value;
      if (trigger) {
        node.effect = { ...node.effect, trigger };
        const recipient = form.elements[`effect-recipient-${node.id}`]?.value;
        if (recipient) node.effect.recipient = recipient;
        const attack = form.elements[`effect-attack-${node.id}`];
        if (attack) Object.assign(node.effect, {
          attackType: attack.value, attackMode: form.elements[`effect-mode-${node.id}`].value.trim(),
          minInjury: Number(form.elements[`effect-injury-${node.id}`].value),
          chance: Number(form.elements[`effect-chance-${node.id}`].value)
        });
      }
      node.tierId = form.elements[`tier-${node.id}`]?.value ?? node.tierId;
    }
  }

  #remember() {
    if (this.history.length === 25) this.history.shift();
    this.history.push({ draft: foundry.utils.deepClone(this.draft), activeId: this.activeId });
  }

  #drawMap(form) {
    this.observer?.disconnect();
    const canvas = form.querySelector(".te-map canvas");
    if (!canvas) return;
    const cards = Array.from(form.querySelectorAll("[data-editor-node]"), element => ({
      id: element.dataset.editorNode, element, card: element.querySelector(".te-icon"),
      tier: Number(element.dataset.row), connections: JSON.parse(element.dataset.connections)
    }));
    const draw = () => drawTalentConnections(canvas, cards, this.activeId);
    this.observer = new ResizeObserver(draw);
    this.observer.observe(canvas.parentElement);
    requestAnimationFrame(draw);
  }

  #bindDirectory() {
    this.escapeListener?.abort();
    const panel = this.form.querySelector(".te-directory");
    if (!panel) return;
    if (!this.directoryHooks) {
      this.directoryHooks = ["createItem", "deleteItem", "updateItem"].map(name => [name, Hooks.on(name, item => {
        if (item.parent || !this.directory?.types.includes(item.type)) return;
        if (item.pack && !this.directory.sourceIds?.includes(item.pack)) return;
        this.directory?.invalidate();
        if (this.picker && this.rendered) this.render();
      })]);
    }
    if (!this.directoryHooks.some(([name]) => name === "updateSetting")) {
      this.directoryHooks.push(["updateSetting", Hooks.on("updateSetting", setting => {
        if (setting.key !== "gum.contentSources") return;
        this.directory?.invalidate();
        if (this.picker && this.rendered) this.render();
      })]);
    }
    this.escapeListener = new AbortController();
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !this.form.contains(event.target) || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.picker = null;
      this.render();
    }, { capture: true, signal: this.escapeListener.signal });
    this.directory.bind(panel, this.draft.system, {
      signal: this.escapeListener.signal,
      add: item => this.#addSource(item, this.picker, true),
      preview: item => GumPreviewDialog.showItem(item, { sendToChat: false })
    });
  }

  async close(options) {
    this.escapeListener?.abort();
    for (const [name, id] of this.directoryHooks ?? []) Hooks.off(name, id);
    this.directoryHooks = null;
    this.directory = null;
    this.picker = null;
    this.observer?.disconnect();
    return super.close(options);
  }

  activateListeners(html) {
    super.activateListeners(html);
    this.#drawMap(this.form);
    this.#bindDirectory();
    if (this.revealTier) {
      this.form.querySelector("[data-talent-drop]:last-of-type")?.scrollIntoView({ block: "nearest" });
      this.revealTier = false;
    }
    if (this.reveal) {
      const row = [...this.form.querySelectorAll("[data-editor-node]")].find(el => el.dataset.editorNode === this.activeId);
      row?.scrollIntoView({ block: "nearest", inline: "nearest" });
      this.reveal = false;
    }
    html.on("contextmenu", "[data-editor-node]", event => {
      event.preventDefault();
      const { nodes, scope } = this.draft.system;
      const node = nodes.find(n => n.id === event.currentTarget.dataset.editorNode);
      if (node) GumPreviewDialog.showItem(prepareTalentReward(node, scope)?.reward ?? node.reward, { sendToChat: false });
    });
    const writable = this.isEditable && game.user.isGM;
    html.on("click", "[data-view]", event => {
      event.preventDefault();
      const { view, id } = event.currentTarget.dataset;
      if (!writable && !["pick", "list", "map", "fold", "settings"].includes(view)) return;
      if (view === "catalog") {
        this.picker = this.picker === id ? null : id;
        this.folded.delete(id);
      } else if (["pick", "back", "play"].includes(view)) this.picker = null;
      if (view === "settings") this.settings = !(this.settings ?? !this.draft.system.nodes.length);
      if (view === "fold") this.folded.has(id) ? this.folded.delete(id) : this.folded.add(id);
      if (view === "pick") {
        this.activeId = id;
        const node = this.draft.system.nodes.find(entry => entry.id === id);
        this.folded.delete(node?.tierId);
        this.reveal = true;
      }
      if (view === "map" || view === "list") this.map = view === "map";
      if (view === "play") {
        this.playing = !this.playing;
        this.selected = [];
      }
      if (view === "toggle") this.selected = this.selected.includes(id)
        ? this.selected.filter(key => key !== id) : [...this.selected, id];
      if (view === "reset") this.selected = [];
      if (view === "undo" && this.history.length) Object.assign(this, this.history.pop());
      this.render();
    });
    if (!writable) return;
    if (this.playing) {
      html.on("change", "[data-grant]", event => {
        const field = event.currentTarget;
        this.grants[field.dataset.grant] = Math.max(0, Math.floor(Number(field.value) || 0));
        this.render();
      });
      return;
    }

    // Coalesce typing into one undo step per focus, while keeping live prices.
    let editing;
    html.on("input change", "input[name],select[name]", event => {
      const field = event.currentTarget;
      if (editing !== field) this.#remember();
      editing = field;
      this.#readForm();
      html.find(".te-undo").prop("disabled", false);
      html.find(".te-changes").text(t("PendingChanges"));
      const node = this.draft.system.nodes.find(entry => entry.id === field.dataset.talentPriceField);
      if (node) html.find("[data-cost]").text(this.#cost(node));
      if (event.type === "change") {
        editing = null;
        if (field.tagName === "SELECT") this.render();
        else {
          const { system } = this.draft;
          const plan = evaluateTalentDraft(system, { grants: this.grants, acquisitions: [] }, []);
          for (const el of this.form.querySelectorAll("[data-price]")) {
            const status = plan.status.get(el.dataset.price);
            if (status) el.textContent = editorPrice(status);
          }
        }
      }
    });
    html.on("dragstart", "[draggable=true][data-editor-node]", event => {
      event.originalEvent.dataTransfer.setData("text/plain", JSON.stringify({
        type: "gum-talent", app: this.appId, id: event.currentTarget.dataset.editorNode
      }));
    });
    html.on("change", "[data-add-prerequisite]", event => {
      const { value, dataset } = event.currentTarget;
      const { nodes, tiers } = this.draft.system;
      const node = nodes.find(entry => entry.id === dataset.addPrerequisite);
      if (!node || !talentPrerequisiteOptions(node, tiers, nodes).some(entry => entry.id === value)) return;
      this.#remember();
      node.requires = [...explicitTalentPrerequisiteIds(node), value];
      this.render();
    });
    html.on("click", "[data-edit-talent]", async event => {
      event.preventDefault();
      if (this._submitting) return;
      const { editTalent, id, prerequisite } = event.currentTarget.dataset;
      const { system } = this.draft;
      if (editTalent === "validate") return this.#checkDraft(true);
      if (editTalent !== "refresh") this.#remember();
      if (editTalent === "duplicate") {
        const index = system.nodes.findIndex(entry => entry.id === id);
        const copy = foundry.utils.deepClone(system.nodes[index]);
        copy.id = foundry.utils.randomID();
        system.nodes.splice(index + 1, 0, copy);
        this.activeId = copy.id;
        this.reveal = true;
      } else if (editTalent === "tier") {
        system.tiers.push({ id: foundry.utils.randomID(), threshold: system.tiers.at(-1)?.threshold ?? 0 });
        this.revealTier = true;
      } else if (editTalent === "remove-tier") {
        if (system.nodes.some(node => node.tierId === id)) return ui.notifications.warn(t("TierNotEmpty"));
        system.tiers = system.tiers.filter(tier => tier.id !== id);
      } else if (editTalent === "remove-node") {
        system.nodes = system.nodes.filter(node => node.id !== id);
        for (const node of system.nodes) {
          node.requires = explicitTalentPrerequisiteIds(node).filter(required => required !== id);
          if (node.replaces === id) delete node.replaces;
        }
      } else if (editTalent === "remove-prerequisite") {
        const node = system.nodes.find(entry => entry.id === id);
        node.requires = explicitTalentPrerequisiteIds(node).filter(required => required !== prerequisite);
      } else if (editTalent === "refresh") {
        const node = system.nodes.find(entry => entry.id === id);
        const source = await fromUuid(node.sourceUuid).catch(() => null);
        if (!source) return ui.notifications.warn(t("MissingSource"));
        if (!talentRewardTypes(system.scope).includes(source.type)) return ui.notifications.warn(t(unsupportedTalentReward(system.scope)));
        const { reward, inheritedTrees } = talentRewardSnapshot(source, system.scope);
        if (system.scope === "actor" && hasNegativeTalentCost({ ...node, reward })) return ui.notifications.warn(t("NegativeCost"));
        if (this.draft?.system !== system || this.playing) return;
        this.#remember();
        node.reward = reward;
        if (inheritedTrees.length) node.inheritedTrees = inheritedTrees;
        else { delete node.inheritedTrees; delete node.inheritTrees; }
      } else if (editTalent === "remove-linked-effect") {
        const node = system.nodes.find(entry => entry.id === id);
        delete node.linkedEffect;
        delete node.effect;
      }
      this.render();
    });
    html.on("dragover drop", "[data-talent-drop], [data-trait-effect-drop]", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "drop" || this._submitting) return;
      const drag = dragData(event.originalEvent ?? event);
      const tierId = event.currentTarget.dataset.talentDrop;
      if (drag.type === "gum-talent" && drag.app === this.appId && tierId) {
        this.#remember();
        moveEditorTalent(this.draft.system, drag.id, tierId, event.target.closest("[data-editor-node]")?.dataset.editorNode);
        this.folded.delete(tierId);
        this.activeId = drag.id;
        this.render();
        return;
      }
      if (drag.type !== "Item" || !drag.uuid) return;
      const draft = this.draft;
      const source = await fromUuid(drag.uuid).catch(() => null);
      if (draft !== this.draft || this.playing) return;
      const { scope } = this.draft.system;
      const linkedNodeId = event.currentTarget.dataset.traitEffectDrop;
      if (linkedNodeId) {
        const node = this.draft.system.nodes.find(entry => entry.id === linkedNodeId);
        if (!usesLinkedTalentEffects(scope) || node?.reward.type !== "modifier" || source?.type !== "effect" || source.parent) {
          return ui.notifications.warn(t(unsupportedTalentReward(scope)));
        }
        this.#remember();
        node.linkedEffect = { uuid: source.uuid, name: source.name, img: source.img };
        this.render();
        return;
      }
      this.#addSource(source, tierId);
    });
  }

  #addSource(source, tierId, keepSearching = false) {
    if (this.playing || this._submitting || !this.draft?.system.tiers.some(tier => tier.id === tierId)) return;
    const { scope } = this.draft.system;
    if (!source || source.parent || !talentRewardTypes(scope).includes(source.type)) {
      return ui.notifications.warn(t(unsupportedTalentReward(scope)));
    }
    const { reward, inheritedTrees } = talentRewardSnapshot(source, scope);
    if (scope === "actor" && hasNegativeTalentCost({ reward })) return ui.notifications.warn(t("NegativeCost"));
    this.#remember();
    const id = foundry.utils.randomID();
    if (!keepSearching) {
      this.picker = null;
      this.activeId = id;
      this.reveal = true;
    }
    this.folded.delete(tierId);
    this.draft.system.nodes.push({
      ...directoryNode(scope, reward, source.uuid, tierId, id),
      ...(inheritedTrees.length ? { inheritedTrees } : {})
    });
    this.render();
  }

  async _updateObject() {
    if (this.saving || !this.draft) return;
    this.saving = true;
    try { return await this.#checkDraft(false); }
    finally { this.saving = false; }
  }

  async #checkDraft(validateOnly) {
    if (!game.user.isGM || !this.isEditable || this.playing) return;
    const draftKey = definitionKey(this.draft);
    const { name, system } = foundry.utils.deepClone(this.draft);
    const report = {};
    const error = validateTalentDefinition(system.tiers, system.nodes, system.scope, system.mode, report);
    for (const row of this.form.querySelectorAll("[data-editor-node]")) {
      const invalid = Boolean(error && row.dataset.editorNode === report.nodeId);
      row.classList.toggle("is-invalid", invalid);
      if (invalid) {
        row.closest(".te-nodes").hidden = false;
        this.folded.delete(row.closest("[data-talent-drop]").dataset.talentDrop);
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    if (error) return ui.notifications.warn(report.name ? game.i18n.format("GUM.Talents." + error, { name: foundry.utils.escapeHTML(report.name) }) : t(error));
    if (report.warning) ui.notifications.warn(t(report.warning));
    const isActivationEffect = node => usesTalentActivationEffects(system.scope) && TALENT_ACTIVATION_OUTCOMES.includes(node.effect?.trigger);
    if (system.nodes.some(node => node.reward.type === "effect" && node.effect?.trigger !== EQUIPMENT_UPGRADE_DAMAGE_TRIGGER && !isActivationEffect(node)
      && !game.gum.getEffectActions(node.reward.system).some(isPersistentStateEffectAction))) {
      return ui.notifications.warn(t("UpgradeEffectNeedsPersistentAction"));
    }
    for (const node of system.nodes) {
      if (!usesLinkedTalentEffects(system.scope) || !node.linkedEffect) continue;
      const source = await fromUuid(node.linkedEffect.uuid).catch(() => null);
      if (source?.type !== "effect") return ui.notifications.warn(t("MissingUpgradeEffect"));
      if (!isActivationEffect(node) && !game.gum.getEffectActions(source.system).some(isPersistentStateEffectAction)) {
        return ui.notifications.warn(t("UpgradeEffectNeedsPersistentAction"));
      }
    }
    if (!name.trim()) return ui.notifications.warn(t("MissingName"));
    if (validateOnly) return report.warning ? undefined : ui.notifications.info(t("ValidRules"));
    for (const node of system.nodes) node.requires = explicitTalentPrerequisiteIds(node);
    const update = { name, system };
    if (!this.item.pack && system.selfEnroll) update["ownership.default"] = Math.max(this.item.ownership.default, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER);
    if (draftKey !== definitionKey(this.draft) || this.baseline !== definitionKey(this.item.toObject())) {
      return ui.notifications.warn(t("EditorConflict"));
    }
    const expected = definitionKey(update);
    const permission = update["ownership.default"];
    try {
      const issue = await coordinateTalents(this.item, async (check, revision) => {
        if (draftKey !== definitionKey(this.draft) || this.baseline !== definitionKey(this.item.toObject())) return "EditorConflict";
        const blocked = check();
        if (blocked) return blocked;
        if (revision) update["flags.gum.talentDefinitionRevision"] = revision;
        await this.item.update(update);
        if (revision && this.item.getFlag("gum", "talentDefinitionRevision") !== revision) return "EditorWriteFailed";
      });
      if (issue) return ui.notifications.warn(t(issue === "DraftChanged" ? "EditorConflict" : issue));
    } catch (error) {
      console.error("GUM | Talent tree save failed", error);
      return ui.notifications.error(t("EditorWriteFailed"));
    }
    if (definitionKey(this.item.toObject()) !== expected || (permission != null && !(this.item.ownership.default >= permission))) {
      return ui.notifications.error(t("EditorWriteFailed"));
    }
    this.baseline = expected;
    // A slow write must not discard edits made after the save began.
    if (definitionKey(this.draft) !== draftKey) return this.render();
    this.history = [];
    this.draft = null;
    ui.notifications.info(t("Saved"));
    this.render();
  }
}
