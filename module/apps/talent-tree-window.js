import { GumPreviewDialog } from "./preview-dialog.js";
import { evaluateTalentDraft, prepareTalentReward, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
import {
  adjustTalentBudget, canBuyItemTalents, canConfigureTalentEquipment, detachLibraryItemTree, enrollInTalentTree, findEquivalentTalentItem, getEnrolledTalentTree, isSingleTalentEquipment, linkTalentItem,
  listTalentTrees, purchaseTalents, revokeTalent, talentEnrollments, talentPurchaseSignature, talentScope
} from "../services/talent-tree-service.mjs";
import { createArmorUpgradeTree, createLeadershipTree } from "../services/talent-tree-example.mjs";
import { drawTalentConnections, layoutTalentTier } from "./talent-tree-graph.mjs";
import { EQUIPMENT_UPGRADE_DAMAGE_TRIGGER, prepareEquipmentUpgradeEffect } from "../utils/equipment-upgrade-effect.mjs";
import { EQUIPMENT_ABILITY_TYPES, equipmentAbilityOrigin } from "../services/equipment-ability-service.mjs";
import { traitTalentCostPreview, usesLinkedTalentEffects } from "../utils/trait-talent.mjs";

const t = (key, data) => data ? game.i18n.format(`GUM.Talents.${key}`, data) : game.i18n.localize(`GUM.Talents.${key}`);
const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
const stateIcons = { blocked: "fa-lock", available: "fa-circle", selected: "fa-check", acquired: "fa-circle-check" };

export class TalentTreeWindow extends Application {
  constructor(subject) {
    super();
    this.subject = subject;
    this.scope = talentScope(subject);
    this.equipment = this.scope === "equipment";
    this.linkedEffects = usesLinkedTalentEffects(this.scope);
    this.previewsTraitCost = this.linkedEffects && this.scope !== "spell";
    this.power = this.scope === "power";
    this.itemTree = this.scope !== "actor";
    this.subjectUpdateHook = this.itemTree ? "updateItem" : "updateActor";
    this.drafts = new Map();
    this.inspectedTalents = new Map();
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["gum", "gum-talents"],
      template: "systems/gum/templates/apps/talent-trees.hbs",
      width: 880,
      height: 720,
      resizable: true,
      scrollY: [".talent-tree-scroll"]
    });
  }

  static titleKey(scope) {
    return { trait: "TraitTitle", power: "PowerTitle", spell: "SpellTitle", equipment: "UpgradeTitle" }[scope] ?? "Title";
  }

  get title() { return `${t(TalentTreeWindow.titleKey(this.scope))} · ${this.subject.name}`; }

  async getData() {
    const enrollments = talentEnrollments(this.subject);
    this.activeUuid = enrollments.some(record => record.uuid === this.activeUuid) ? this.activeUuid : enrollments[0]?.uuid;
    const definitions = await Promise.all(enrollments.map(record => getEnrolledTalentTree(this.subject, record)));
    const tabs = enrollments.map((record, index) => ({ name: definitions[index]?.name || record.name, uuid: record.uuid,
      active: record.uuid === this.activeUuid }));
    const index = enrollments.findIndex(record => record.uuid === this.activeUuid);
    const tree = definitions[index];
    const record = enrollments[index];
    const canBuy = !this.itemTree || canBuyItemTalents(this.subject);
    const library = this.itemTree && canConfigureTalentEquipment(this.subject);
    const context = { tabs, unavailable: record && !tree, gm: game.user.isGM, picking: this.picking,
      equipment: this.equipment, linkedEffects: this.linkedEffects, itemTree: this.itemTree, canBuy, library, canEnroll: canBuy || library,
      createTreeLabel: t({ power: "CreatePowerTree", spell: "CreateSpellTree" }[this.scope] ?? "CreateTraitTree"),
      canDetach: library && record && !record.acquisitions.length && !Object.values(record.grants).some(Boolean),
      canEditTree: game.user.isGM && typeof tree?.update === "function" };
    if (this.picking) {
      context.catalog = (await listTalentTrees(talentScope(this.subject))).filter(item => !enrollments.some(entry => entry.uuid === item.uuid));
      return context;
    }
    if (!tree) return context;
    const ids = this.drafts.get(tree.uuid) || [];
    const plan = evaluateTalentDraft(tree.system, record, ids);
    const traitCost = this.#traitCost(plan);
    const names = this.#talentNames(tree, record);
    const { mode } = tree.system;
    const quantity = mode === "quantity";
    const mixed = mode === "mixed";
    const units = mixed ? t("ModeMixed") : this.#units(mode);
    const thresholdLabel = mixed ? "ThresholdUpgrades" : quantity ? (this.itemTree ? "ThresholdChoices" : "ThresholdQuantity") : "ThresholdPoints";
    const budgets = Object.entries(plan.budgets).map(([budget, amounts]) => ({ budget, label: this.#units(budget), ...amounts }));
    const tiers = tree.system.tiers.map((tier, index) => {
      const nodes = tree.system.nodes.filter(node => node.tierId === tier.id);
      const { connections, laneCount } = layoutTalentTier(nodes);
      return {
        label: t("Tier", { number: index + 1 }), index,
        threshold: tier.threshold ? t(thresholdLabel, { amount: tier.threshold }) : t("StartingTier"),
        laneSpace: laneCount * 9,
        nodes: nodes.map(node => {
          const status = plan.status.get(node.id);
          const reason = this.#reason(status, mode, names);
          const level = status.state === "acquired" ? status.level : node.level ?? talentRewardLevel(node.reward);
          const canLink = !this.itemTree && game.user.isGM && status.state !== "acquired" && status.reason !== "ExclusiveTalent"
            && this.subject.items.some(item => item.type === node.reward.type && !equipmentAbilityOrigin(item));
          const requested = ids.includes(node.id);
          const points = quantity ? status.points : status.cost;
          const price = this.itemTree && status.cost != null ? this.#upgradePrice(status.budget, status.cost, status.state === "acquired")
            : !this.itemTree && points != null ? t("PointBadge", { points }) : null;
          const requirements = talentPrerequisiteIds(node);
          const stateLabel = status.replacedBy ? t("TalentReplaced") : t(`State.${status.state}`);
          const replacement = this.equipment ? status.replaces ?? (status.state !== "acquired" ? node.replaces : null) : null;
          const replacementLabel = replacement && t("TalentReplacesName", { name: names.get(replacement) ?? replacement });
          const group = status.exclusiveGroup ?? node.exclusiveGroup;
          const exclusiveLabel = typeof group === "string" && group.trim()
            ? t("TalentExclusiveGroupName", { name: group.trim() }) : null;
          const levelLabel = level != null && level !== "" ? `${t("Level")} ${level}` : null;
          const effect = status.state === "acquired" ? status.effect : this.linkedEffects
            ? prepareTalentReward(node, this.scope)?.effect : node.reward.type === "effect" && prepareEquipmentUpgradeEffect(node);
          const activationLabel = effect ? this.#effectActivation(effect, node.reward)
            : this.equipment && EQUIPMENT_ABILITY_TYPES.includes(node.reward.type) ? t("UpgradeTrigger.equipped") : null;
          return { id: node.id, name: node.reward.name, img: node.reward.img, tierId: tier.id,
            state: status.state, requested, canLink, requirements, reason, levelLabel, stateLabel, activationLabel, replacementLabel, exclusiveLabel,
            price, connections: JSON.stringify(connections.get(node.id)),
            acquired: status.state === "acquired" && !status.replacedBy,
            stateIcon: status.replacedBy ? "fa-arrow-right-arrow-left" : stateIcons[status.state],
            tooltip: [node.reward.name, levelLabel, activationLabel, replacementLabel, exclusiveLabel,
              this.itemTree ? price : status.cost == null ? null : `${status.cost} ${units}`, reason || stateLabel,
              !this.itemTree && quantity && points != null ? t("ItemCost", { points }) : null,
              requirements.length && !status.missing ? this.#requires(requirements, names) : null].filter(Boolean).join("\n") };
        })
      };
    });
    const nodes = tiers.flatMap(tier => tier.nodes);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const dependents = new Map(nodes.map(node => [node.id, []]));
    for (const node of nodes) {
      for (const required of node.requirements) dependents.get(required)?.push(node.id);
    }
    const active = this.inspectedTalents.get(tree.uuid);
    const inspectedId = byId.has(active) ? active : nodes[0]?.id;
    if (inspectedId) this.inspectedTalents.set(tree.uuid, inspectedId);
    const relationships = nodes.map(node => {
      const describe = id => {
        const linked = byId.get(id);
        return { id, name: linked?.name ?? id, known: Boolean(linked), sameTier: linked?.tierId === node.tierId };
      };
      const outgoing = dependents.get(node.id);
      if (outgoing.length) node.tooltip += `\n${t("RequiredByList", { names: this.#formatNames(outgoing, names) })}`;
      return { ...node, inspected: node.id === inspectedId, prerequisites: node.requirements.map(describe),
        dependents: outgoing.map(describe) };
    });
    return { ...context, tree, tiers, units, mixed, budgets, canRemoveBudget: budgets.some(({ available }) => available >= 1),
      budgetOptions: Object.fromEntries(budgets.map(({ budget, label }) => [budget, label])), budgetToAdjust: this.budgetToAdjust,
      hasDraft: ids.length > 0, valid: canBuy && plan.valid && plan.pending.size > 0 && (!this.previewsTraitCost || Boolean(traitCost)),
      traitCostPreview: traitCost ? this.#costDescription(traitCost) : null,
      maxNodes: Math.max(1, ...tiers.map(tier => tier.nodes.length)), relationships,
      feedback: this.feedback || (this.previewsTraitCost && plan.valid && plan.pending.size && !traitCost ? t("InvalidTraitTalent") : ""),
      archived: record.acquisitions.filter(entry => !byId.has(entry.nodeId)) };
  }

  #traitCost(plan) {
    if (!this.previewsTraitCost || !plan.valid || !plan.pending.size) return null;
    try { return traitTalentCostPreview(this.subject, plan.pending); } catch { return null; }
  }

  #costDescription(cost) {
    if (!this.power) return t("TraitCostPreview", cost);
    const mode = t(`PowerAcquisition.${cost.mode}`);
    const acquisition = t("PowerAcquisitionPreview", { ...cost, mode });
    return cost.skillPoints ? `${acquisition} · ${t("PowerTotalPreview", cost)}` : acquisition;
  }

  #effectActivation(effect, reward) {
    const recipient = effect.recipient && game.i18n.localize(effect.recipient === "self" ? "GUM.ItemEffects.Self" : "GUM.ItemEffects.Target");
    return [this.linkedEffects && reward.type === "modifier" ? effect.name : null, t(`UpgradeTrigger.${effect.trigger}`), recipient]
      .filter(Boolean).join(" · ");
  }

  #reason(status, mode, names) {
    if (status.replacedBy) return t("TalentReplacedBy", { name: names.get(status.replacedBy) ?? status.replacedBy });
    if (status.conflict) return t(status.reason, { name: names.get(status.conflict) ?? status.conflict });
    if (status.missing) return this.#requires(status.missing, names);
    if (status.reason === "NeedsInvestment" && mode === "mixed") return t("NeedsUpgrades", { amount: status.amount });
    const budget = status.reason === "NeedsBalance" ? status.budget ?? mode : mode;
    return status.reason ? t(status.reason, { units: this.#units(budget), amount: status.amount }) : "";
  }

  #talentNames(tree, record) {
    const names = new Map(record.acquisitions.map(entry => [entry.nodeId, entry.name]));
    const acquired = new Map(record.acquisitions.map(entry => [entry.nodeId, entry]));
    for (const node of tree.system.nodes) {
      const entry = acquired.get(node.id);
      const name = entry?.name ?? node.reward.name;
      const level = entry?.level ?? node.level ?? talentRewardLevel(node.reward);
      names.set(node.id, this.equipment && node.reward.type === "eqp_modifier" && level != null
        ? `${name} · ${t("Level")} ${level}` : name);
    }
    return names;
  }

  #requires(ids, names) {
    return t("NeedsTalent", { name: this.#formatNames(ids, names) });
  }

  #formatNames(ids, names) {
    return new Intl.ListFormat(game.i18n.lang).format(ids.map(id => names.get(id) || id));
  }

  #units(mode) {
    return t(mode === "quantity" ? "Quantity" : "Points");
  }

  #upgradePrice(budget, amount, acquired = false) {
    const price = budget === "quantity" ? amount === 1 ? t("OneChoice") : t("ChoiceCost", { amount })
      : t("PointBadge", { points: amount });
    return acquired ? t("PaidUpgradeCost", { price }) : price;
  }

  activateListeners(html) {
    super.activateListeners(html);
    this.subjectHook ??= Hooks.on(this.subjectUpdateHook, subject => {
      if (subject.uuid === this.subject.uuid && this.rendered && !this.busy) this.render();
    });
    this.treeHook ??= Hooks.on("updateItem", item => {
      if (item.type === "talent_tree" && this.rendered && !this.busy) this.render();
    });
    html.on("contextmenu", "[data-talent-node]", event => {
      event.preventDefault();
      void this.#run(() => this.#preview(event.currentTarget.dataset.talentNode), false);
    });
    html.on("click", "[data-talent-action]", event => {
      event.preventDefault();
      const { talentAction, id } = event.currentTarget.dataset;
      if (talentAction === "inspect") return;
      void this.#run(() => this.#act(talentAction, id), !["details", "edit"].includes(talentAction));
    });
    this.#bindGraph(html);
    // Keep keyboard focus on the same control when a selection redraws the tree.
    if (this.focusNode) html.find(`[data-talent-node="${this.focusNode}"]`).trigger("focus");
    this.focusNode = null;
  }

  #bindGraph(html) {
    this.boardResize?.disconnect();
    const board = html.find(".talent-board")[0];
    if (!board) return;
    const canvas = board.querySelector(".talent-connections");
    const nodes = Array.from(board.querySelectorAll("[data-talent-id]"), element => ({
      id: element.dataset.talentId, element,
      card: element.querySelector("[data-talent-node]"), tier: Number(element.closest("[data-talent-tier]").dataset.talentTier),
      connections: JSON.parse(element.dataset.talentConnections)
    }));
    const byId = new Map(nodes.map(node => [node.id, node]));
    const panels = html.find("[data-talent-inspection]").toArray();
    const treeUuid = this.activeUuid;
    let active = this.inspectedTalents.get(treeUuid);
    const draw = () => drawTalentConnections(canvas, nodes, active);
    const highlight = id => {
      active = id;
      const required = new Set(byId.get(id)?.connections.map(edge => edge.source));
      for (const node of nodes) {
        node.element.dataset.talentRelation = node.id === id ? "active" : required.has(node.id) ? "incoming"
          : node.connections.some(edge => edge.source === id) ? "outgoing" : "";
      }
      draw();
    };
    const inspect = id => {
      this.inspectedTalents.set(treeUuid, id);
      for (const panel of panels) panel.hidden = panel.dataset.talentInspection !== id;
      highlight(id);
    };
    html.on("mouseenter", "[data-talent-id]", event => inspect(event.currentTarget.dataset.talentId));
    html.on("focusin", "[data-talent-id]", event => inspect(event.currentTarget.dataset.talentId));
    html.on("click", "[data-talent-node]", event => inspect(event.currentTarget.dataset.talentNode));
    html.on("click", '[data-talent-action="inspect"]', event => {
      const node = byId.get(event.currentTarget.dataset.id);
      if (!node) return;
      inspect(node.id);
      node.card.scrollIntoView({ block: "nearest", inline: "nearest" });
      node.card.focus({ preventScroll: true });
    });
    this.boardResize = new ResizeObserver(draw);
    this.boardResize.observe(board);
    highlight(active);
  }

  async #run(action, redraw) {
    if (this.busy) return;
    this.busy = true;
    try {
      const error = await action();
      if (error) ui.notifications.warn(t(error));
    } catch (error) {
      console.error("GUM | Talent tree", error);
      ui.notifications.error(t("OperationFailed"));
    } finally {
      this.busy = false;
      if (redraw && this.rendered) this.render();
    }
  }

  async #act(action, id) {
    this.feedback = "";
    if (action === "browse" || action === "back" || action === "tab") {
      this.picking = action === "browse";
      if (action === "tab") this.activeUuid = id;
      return;
    }
    if (action === "sample" || action === "enroll") {
      if (this.equipment && !isSingleTalentEquipment(this.subject) && !canConfigureTalentEquipment(this.subject)) return "SingleEquipment";
      const sample = this.equipment ? createArmorUpgradeTree : createLeadershipTree;
      const uuid = action === "sample" ? (await sample())?.uuid : id;
      if (!uuid) return "TreeUnavailable";
      const error = await enrollInTalentTree(this.subject, uuid);
      if (error) return error;
      this.activeUuid = uuid;
      this.picking = false;
      return;
    }
    if (action === "create-upgrades" && this.itemTree && game.user.isGM) {
      const name = t({ power: "NewPowerTree", spell: "NewSpellTree", trait: "NewTraitTree" }[this.scope] ?? "NewUpgradeTree");
      const tree = await Item.create({ type: "talent_tree", name,
        system: this.linkedEffects ? { scope: this.scope, mode: "quantity" } : { scope: "equipment" } });
      tree?.sheet?.render(true);
      return;
    }
    const uuid = this.activeUuid;
    if (action === "detach-library-tree") return detachLibraryItemTree(this.subject, uuid);
    const record = talentEnrollments(this.subject).find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(this.subject, record);
    if (!tree) return "TreeUnavailable";
    const drafts = this.drafts.get(uuid) || [];
    if (action === "details") return this.#preview(id, tree);
    if (action === "edit" && game.user.isGM) { tree.sheet?.render(true); return; }
    if (action === "cancel") { this.drafts.delete(uuid); return; }
    if (action === "grant" || action === "remove-budget") {
      const amount = Number(this.element.find("[name=talent-budget]").val());
      if (!Number.isSafeInteger(amount) || amount <= 0) return "InvalidGrant";
      const budget = tree.system.mode === "mixed" ? this.element.find("[name=talent-budget-kind]").val() : tree.system.mode;
      this.budgetToAdjust = budget;
      return adjustTalentBudget(this.subject, uuid, action === "grant" ? amount : -amount, budget);
    }
    if (action === "link" && !this.itemTree && game.user.isGM) {
      const node = tree.system.nodes.find(entry => entry.id === id);
      const itemIds = new Set(talentEnrollments(this.subject).flatMap(entry => entry.acquisitions.map(acquisition => acquisition.itemId)));
      const items = this.subject.items.filter(item => item.type === node?.reward.type && !equipmentAbilityOrigin(item) && !itemIds.has(item.id));
      if (!items.length) return "NoLinkableItems";
      const proposed = findEquivalentTalentItem(this.subject, node)?.id;
      const options = items.map(item => `<option value="${escape(item.id)}" ${item.id === proposed ? "selected" : ""}>${escape(item.name)}</option>`).join("");
      const itemId = await Dialog.prompt({ title: t("LinkExisting"), rejectClose: false,
        content: `<label>${escape(t("ChooseEquivalent", { name: node.reward.name }))}<select name="talent-link">${options}</select></label>`,
        callback: html => html.find("[name=talent-link]").val() });
      if (itemId) return linkTalentItem(this.subject, uuid, id, itemId);
      return;
    }
    if (action === "revoke") {
      const replacement = this.equipment && record.acquisitions.find(entry => entry.nodeId === id)?.replaces;
      const message = replacement ? "RevokeReplacementConfirm" : this.linkedEffects ? "RevokeTraitConfirm" : this.equipment ? "RevokeUpgradeConfirm" : "RevokeConfirm";
      const confirmed = await Dialog.confirm({ title: t("Revoke"), content: `<p>${escape(t(message))}</p>`, defaultYes: false });
      if (confirmed) return revokeTalent(this.subject, uuid, id);
      return;
    }
    if (this.itemTree && !canBuyItemTalents(this.subject)) {
      if (action === "toggle" && canConfigureTalentEquipment(this.subject)) return;
      return this.linkedEffects ? "LibraryTraitTree" : this.subject.parent ? "SingleEquipment" : "LibraryUpgradeTree";
    }
    const plan = evaluateTalentDraft(tree.system, record, drafts);
    if (action === "toggle") {
      this.focusNode = id;
      if (drafts.includes(id)) {
        const next = drafts.filter(entry => entry !== id);
        this.drafts.set(uuid, next);
        if (!evaluateTalentDraft(tree.system, record, next).valid) this.feedback = t("DraftDependency");
      } else {
        const node = tree.system.nodes.find(entry => entry.id === id);
        const status = plan.status.get(id);
        if (status?.state === "available" && ((this.equipment && node.replaces) || !findEquivalentTalentItem(this.subject, node))) {
          this.drafts.set(uuid, [...drafts, id]);
        }
        else if (status) this.feedback = status.state === "available" ? t(this.linkedEffects ? "EquivalentTraitTalent" : !this.equipment ? "EquivalentItem" : node.reward.type === "effect" ? "EquivalentEquipmentEffect"
          : EQUIPMENT_ABILITY_TYPES.includes(node.reward.type) ? "EquivalentEquipmentAbility" : "EquivalentEquipmentModifier")
          : this.#reason(status, tree.system.mode,
            this.#talentNames(tree, record)) || t(`State.${status.state}`);
      }
      return;
    }
    if (action === "buy" && plan.valid && plan.pending.size) {
      const traitCost = this.#traitCost(plan);
      if (this.previewsTraitCost && !traitCost) return "InvalidTraitTalent";
      const names = this.#talentNames(tree, record);
      const items = [...plan.pending.values()].map(({ reward, points, effect, ability, payment, replaces }) => {
        const level = talentRewardLevel(reward);
        const details = [reward.name];
        if (level != null && level !== "") details.push(`${t("Level")} ${level}`);
        if (effect) details.push(this.#effectActivation(effect, reward));
        if (ability) details.push(t("UpgradeTrigger.equipped"));
        if (replaces) details.push(t("TalentReplacesName", { name: names.get(replaces) ?? replaces }));
        if (payment) details.push(this.#upgradePrice(payment.budget, payment.amount));
        else if (points != null) details.push(t("PointBadge", { points }));
        return `<li>${escape(details.join(" · "))}</li>`;
      }).join("");
      const review = Object.entries(plan.budgets).map(([budget, { drafted, balance }]) =>
        `<p>${escape(t("ReviewSpend", { amount: drafted, units: this.#units(budget), balance }))}</p>`).join("");
      const cost = traitCost ? `<p>${escape(this.#costDescription(traitCost))}</p>` : "";
      const confirmed = await Dialog.confirm({ title: t("Review"), content: `${review}${cost}<ul>${items}</ul>`, defaultYes: false });
      if (!confirmed) return;
      const error = await purchaseTalents(this.subject, uuid, drafts, talentPurchaseSignature(tree.system.mode, plan.pending, traitCost ?? undefined));
      if (!error) this.drafts.delete(uuid);
      return error;
    }
  }

  async #preview(id, tree = null) {
    const record = talentEnrollments(this.subject).find(entry => entry.uuid === this.activeUuid);
    if (!tree && record) tree = await getEnrolledTalentTree(this.subject, record);
    const node = tree?.system.nodes.find(entry => entry.id === id);
    if (!node) return "InvalidTalent";
    const acquisition = record?.acquisitions.find(entry => entry.nodeId === id && entry.ability);
    const previewNode = acquisition ? { reward: acquisition.ability.reward, energy: acquisition.ability.energy,
      level: acquisition.level, points: acquisition.points } : node;
    const prepared = prepareTalentReward(previewNode, tree.system.scope);
    if (!prepared) return "InvalidTalent";
    const level = talentRewardLevel(prepared.reward);
    const extraTags = prepared.reward.type === "skill" || level == null || level === "" ? [] : [{ label: t("Level"), value: level }];
    if (this.linkedEffects) {
      const { status } = evaluateTalentDraft(tree.system, record, []);
      const { cost, budget, state } = status.get(id);
      if (cost != null) {
        extraTags.push({ label: t("TreePurchase"), value: this.#upgradePrice(budget, cost, state === "acquired") });
      }
    }
    if (prepared.ability) {
      extraTags.push({ label: t("UpgradeActivation"), value: t("UpgradeTrigger.equipped") });
      const { source, cost } = prepared.ability.energy;
      if (["spell", "power"].includes(prepared.reward.type)) {
        const label = t({ native: "AbilityEnergyNative", fp: "AbilityEnergyFP", charges: "AbilityEnergyCharges" }[source]);
        extraTags.push({ label: t("AbilityEnergy"), value: cost ? `${label} · ${cost}` : label });
      }
    }
    if (prepared.effect) {
      const { trigger, attackType, attackMode, minInjury, chance } = prepared.effect;
      extraTags.push({ label: t("UpgradeActivation"), value: this.#effectActivation(prepared.effect, prepared.reward) });
      if (trigger === EQUIPMENT_UPGRADE_DAMAGE_TRIGGER) extraTags.push(
        { label: t("UpgradeAttackScope"), value: [t(`UpgradeAttackType.${attackType}`), attackMode].filter(Boolean).join(" · ") },
        { label: game.i18n.localize("GUM.ItemEffects.Injury"), value: minInjury },
        { label: game.i18n.localize("GUM.ItemEffects.Chance"), value: `${chance}%` }
      );
    }
    const tags = GumPreviewDialog.buildItemTags(prepared.reward, {
      characterPointCost: this.linkedEffects ? null : this.equipment ? acquisition?.itemPoints ?? prepared.itemPoints : prepared.points,
      characterPointLabel: this.equipment ? t("ItemPointValue") : undefined, extraTags
    });
    await GumPreviewDialog.showItem(prepared.reward, { actor: this.itemTree ? this.subject.actor : this.subject, sendToChat: false, tags });
  }

  async close(options) {
    this.boardResize?.disconnect();
    if (this.subjectHook != null) Hooks.off(this.subjectUpdateHook, this.subjectHook);
    if (this.treeHook != null) Hooks.off("updateItem", this.treeHook);
    this.subjectHook = this.treeHook = null;
    this.drafts.clear();
    this.inspectedTalents.clear();
    this.picking = false;
    this.feedback = "";
    return super.close(options);
  }
}
