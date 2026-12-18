import { reviewTreeVersion, reviewRevocation, chooseLinkedItem, chooseTalentAction, confirmTalentAction, showTalentReport, reviewTalentPurchase } from "./talent-admin-dialog.js";
import { normalizePurposeSearch } from "../utils/roll-purposes.mjs";
import { adminBudgets, adminOptions, applyTalentAdmin, planTalentAdmin, versionChanges } from "../services/talent-administration.mjs";
import { inspectTalentTrees, talentDifferences } from "../services/talent-integrity.mjs";
import { savedTalentEffect } from "../services/talent-effect.mjs";
import { GumPreviewDialog } from "./preview-dialog.js";
import { talentAcquisitionPayment, prepareTalentReward, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
import {
  adjustTalentBudget, evaluateSubjectTalents, canBuyItemTalents, canConfigureTalentEquipment, enrollInTalentTree, findEquivalentTalentItem, getEnrolledTalentTree, isSingleTalentEquipment, linkTalentItem,
  isManagedTalentItem, listTalentTrees, previewCatalogTree, purchaseTalents, revokeTalent, talentEnrollments, talentPurchaseSignature, talentReview, talentScope, talentVersionState, syncTalentDefinition
} from "../services/talent-tree-service.mjs";
import { createArmorUpgradeTree, createLeadershipTree } from "../services/talent-tree-example.mjs";
import { decorateTalentTree, drawTalentConnections, layoutTalentTier } from "./talent-tree-graph.mjs";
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
      width: 960,
      height: 770,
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
    const states = await Promise.all(enrollments.map(record => talentVersionState(this.subject, record)));
    const definitions = states.map(state => state.tree);
    const tabs = enrollments.map((record, index) => ({ name: definitions[index]?.name || record.name, uuid: record.uuid,
      active: record.uuid === this.activeUuid, canDetach: adminOptions(this.subject, record).some(o => o.action === "detach") }));
    const index = enrollments.findIndex(record => record.uuid === this.activeUuid);
    const tree = definitions[index];
    const record = enrollments[index];
    const canBuy = !this.itemTree || canBuyItemTalents(this.subject);
    const library = this.itemTree && canConfigureTalentEquipment(this.subject);
    const context = { scope: this.scope, heading: t(TalentTreeWindow.titleKey(this.scope)), tabs, unavailable: record && !tree, gm: game.user.isGM, picking: this.picking,
      equipment: this.equipment, linkedEffects: this.linkedEffects, itemTree: this.itemTree, canBuy, library, canEnroll: canBuy || library,
      createTreeLabel: t({ power: "CreatePowerTree", spell: "CreateSpellTree" }[this.scope] ?? "CreateTraitTree"),
      canManage: !this.picking && Boolean(adminOptions(this.subject, record).length),
      canEditTree: game.user.isGM && typeof states[index]?.live?.update === "function" };
    if (this.picking) {
      context.catalog = (await listTalentTrees(talentScope(this.subject))).filter(item => !enrollments.some(entry => entry.uuid === item.uuid));
      this.catalogRows = context.catalog.map(row => ({ ...row, key: normalizePurposeSearch(row.name) }));
      this.catalogCanEnroll = context.canEnroll;
      return context;
    }
    if (!tree) return { ...context, unavailableName: record?.name, subjectName: this.subject.name };
    const state = states[index];
    context.version = state.version;
    context.localCopy = !state.live && !tree.recovery;
    context.recovery = tree.recovery;
    context.canSync = game.user.isGM && (state.changed || state.needsBackup);
    context.syncLabel = t(record.definition && state.changed ? "UpdateVersion" : "SaveVersion");
    context.syncProblem = state.problem && t(state.problem);
    const effects = record.acquisitions.filter(entry => entry.effect?.effectUuid);
    const warnings = await Promise.all(effects.map(async entry => {
      const source = await fromUuid(entry.effect.effectUuid).catch(() => null);
      if (source?.type === "effect") return null;
      const recovered = Boolean(savedTalentEffect(record, entry));
      return { recovered, text: t(recovered ? "RecoveredEffect" : "UnavailableEffect", { name: entry.name }) };
    }));
    context.effectWarnings = warnings.filter(Boolean);
    context.hasNotices = context.localCopy || context.effectWarnings.length || (context.gm && context.syncProblem);
    const ids = this.drafts.get(tree.uuid) || [];
    const plan = evaluateSubjectTalents(this.subject, tree.system, record, ids);
    const traitCost = this.#traitCost(plan);
    const names = this.#talentNames(tree, record);
    const { mode } = tree.system;
    const quantity = mode === "quantity";
    const mixed = mode === "mixed";
    const thresholdLabel = mixed ? "ThresholdUpgrades" : quantity ? (this.itemTree ? "ThresholdChoices" : "ThresholdQuantity") : "ThresholdPoints";
    const budgets = Object.entries(plan.budgets).map(([budget, amounts]) => ({ budget, label: this.#units(budget), ...amounts,
      total: amounts.available + amounts.spent, invested: amounts.spent + amounts.drafted }));
    if (mixed) budgets.reverse();
    const differences = talentDifferences(this.subject, record);
    const acquiredNames = new Map(record.acquisitions.map(entry => [entry.nodeId, entry.name]));
    const tiers = tree.system.tiers.map((tier, index) => {
      const nodes = tree.system.nodes.filter(node => node.tierId === tier.id);
      const { connections } = layoutTalentTier(nodes);
      return {
        label: t("Tier", { number: index + 1 }), index,
        threshold: tier.threshold ? t(this.equipment && mixed ? "UpgradesCount" : thresholdLabel, { amount: tier.threshold }) : t("StartingTier"),
        nodes: nodes.map(node => {
          const status = plan.status.get(node.id);
          const reason = this.#reason(status, mode, names);
          const level = status.state === "acquired" ? status.level : node.level ?? talentRewardLevel(node.reward);
          const canLink = !plan.problem && !this.itemTree && game.user.isGM && status.state !== "acquired" && status.reason !== "ExclusiveTalent"
            && this.subject.items.some(item => item.type === node.reward.type && !equipmentAbilityOrigin(item));
          const requested = ids.includes(node.id);
          const price = status.cost == null ? null : this.#upgradePrice(status.budget ?? mode, status.cost);
          // A character choice buys an item whose native cost is independent of that choice.
          const itemPrice = !this.itemTree && status.points != null && (quantity || status.cost !== status.points)
            ? t("PointBadge", { points: status.points }) : null;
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
            acquiredName: acquiredNames.get(node.id) !== node.reward.name ? acquiredNames.get(node.id) : null,
            difference: differences.get(node.id), state: status.state, requested, canLink, requirements, reason, levelLabel, stateLabel, activationLabel, replacementLabel, exclusiveLabel,
            replacement, group, replacedBy: status.replacedBy, level, price, itemPrice, connections: JSON.stringify(connections.get(node.id)),
            acquired: status.state === "acquired" && !status.replacedBy,
            stateIcon: status.replacedBy ? "fa-arrow-right-arrow-left" : stateIcons[status.state],
            tooltip: [node.reward.name, levelLabel, activationLabel, replacementLabel, exclusiveLabel,
              price, reason || stateLabel, itemPrice ? t("ItemCost", { points: status.points }) : null,
              requirements.length && !status.missing ? this.#requires(requirements, names) : null].filter(Boolean).join("\n") };
        })
      };
    });
    const nodes = tiers.flatMap(tier => tier.nodes);
    const byId = new Map(nodes.map(node => [node.id, node]));
    decorateTalentTree(tiers, byId, plan.pending);
    for (const node of nodes) {
      const status = plan.status.get(node.id);
      node.excluded = status.reason === "ExclusiveTalent";
      if (node.retired) {
        node.stateIcon = "fa-angles-down";
        node.stateLabel = t("TalentReplaced");
      } else if (node.excluded) {
        node.stateIcon = "fa-xmark";
        node.stateLabel = t("Excluded");
      }
      node.marker = node.state === "available" ? "far fa-circle" : "fas " + node.stateIcon;
      node.peerIds = JSON.stringify(node.peers ?? []);
      if (node.retired || status.missing || (node.excluded && node.peers?.includes(status.conflict))) node.reason = "";
    }
    const changes = ids.map(id => ({ ...byId.get(id), id, name: names.get(id) ?? id, included: plan.pending.has(id) }));
    if (!changes.length) this.openDrawer = null;
    Object.assign(context, {
      changes, expanded: this.openDrawer === tree.uuid,
      changeLabel: changes.length ? changes.length === 1 ? t("OneChange") : t("Changes", { count: changes.length }) : t("NoChanges")
    });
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
        return { id, met: linked?.satisfied, img: linked?.img, numeral: linked?.numeral, distant: Math.abs(linked?.row - node.row) > 1,
          name: linked?.name ?? names.get(id) ?? id, known: Boolean(linked), sameTier: linked?.tierId === node.tierId };
      };
      const outgoing = dependents.get(node.id);
      if (outgoing.length) node.tooltip += `\n${t("RequiredByList", { names: this.#formatNames(outgoing, names) })}`;
      const sections = [];
      const add = (key, icon, ids) => {
        if (ids?.length) sections.push({ key, title: t(key), icon, entries: ids.map(describe),
          requirements: key === "Prerequisites", group: key === "Excludes" ? node.group : null });
      };
      add("Prerequisites", "fa-arrow-right", node.requirements);
      if (node.replacement) add("Replaces", "fa-angles-down", [node.replacement]);
      add("Evolves", "fa-angles-up", node.evolutions);
      if (node.replacedBy) add("ReplacedBy", "fa-angles-down", [node.replacedBy]);
      add("Unlocks", "fa-arrow-up-right-from-square", outgoing.filter(id => byId.get(id).replacement !== node.id));
      add("Excludes", "fa-diamond", node.peers);
      return { ...node, inspected: node.id === inspectedId, sections };
    });
    const archived = record.acquisitions.filter(entry => !byId.has(entry.nodeId)).map(entry => {
      const item = entry.itemId && this.subject.items?.get?.(entry.itemId);
      const payment = talentAcquisitionPayment(entry, record, mode);
      const difference = differences.get(entry.nodeId);
      const labels = [
        entry.level != null && t("AcquiredLevel") + " " + entry.level,
        entry.linkedName && entry.linkedName !== entry.name && entry.linkedName,
        difference?.nameChanged && difference.currentName,
        difference?.levelChanged && t("CurrentLevel") + " " + difference.currentLevel
      ].filter(Boolean);
      return { nodeId: entry.nodeId, name: entry.name || item?.name || entry.nodeId,
        img: item?.img || entry.ability?.reward?.img || entry.effect?.img,
        detail: labels.join(" · "), missing: difference?.missing,
        price: entry.waived ? t("LinkedFree") : this.#upgradePrice(payment.budget, payment.amount, true) };
    });
    return { ...context, tree, tiers, mixed, budgets, archived, hasNodes: nodes.length > 0,
      showPurchase: !library && (nodes.length > 0 || ids.length > 0), canRemoveBudget: budgets.some(({ available }) => available >= 1),
      budgetOptions: Object.fromEntries(budgets.map(({ budget, label }) => [budget, label])), budgetToAdjust: this.budgetToAdjust,
      hasDraft: ids.length > 0, valid: canBuy && plan.valid && plan.pending.size > 0 && (!this.previewsTraitCost || Boolean(traitCost)),
      traitCostPreview: traitCost ? this.#costDescription(traitCost) : null,
      maxNodes: Math.max(1, ...tiers.map(tier => tier.nodes.length)), relationships,
      feedback: this.feedback || (plan.missingItem && t("MissingTalentNamed", { name: plan.missingItem })) || (plan.problem && t(plan.problem)) || (this.previewsTraitCost && plan.valid && plan.pending.size && !traitCost ? t("InvalidTraitTalent") : ""),
    };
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
      if (!this.rendered || this.busy) return;
      const ownedReward = !this.itemTree && item.parent?.uuid === this.subject.uuid && isManagedTalentItem(item);
      const grantedAbility = this.equipment && item.parent?.uuid === this.subject.parent?.uuid
        && equipmentAbilityOrigin(item)?.equipmentId === this.subject.id;
      if (item.type === "talent_tree" || ownedReward || grantedAbility) this.render();
    });
    html.on("contextmenu", "[data-detach-tree]", event => {
      event.preventDefault();
      const uuid = event.currentTarget.dataset.id;
      const record = talentEnrollments(this.subject).find(entry => entry.uuid === uuid);
      void this.#run(() => this.#administer(uuid, record, true), true);
    });
    html.on("contextmenu", "[data-talent-node]", event => {
      event.preventDefault();
      void this.#run(() => this.#preview(event.currentTarget.dataset.talentNode), false);
    });
    html.on("click", "[data-talent-action]", event => {
      event.preventDefault();
      const { talentAction, id } = event.currentTarget.dataset;
      if (talentAction === "changes") {
        const open = this.openDrawer !== this.activeUuid;
        this.openDrawer = open ? this.activeUuid : null;
        html.find(".upgrade-drawer").prop("hidden", !open);
        event.currentTarget.setAttribute("aria-expanded", String(open));
        return;
      }
      if (talentAction === "inspect") return;
      void this.#run(() => this.#act(talentAction, id), !["details", "edit"].includes(talentAction));
    });
    this.#bindCatalog(html);
    this.#bindGraph(html);
    // Keep keyboard focus on the same control when a selection redraws the tree.
    if (this.focusNode) html.find(`[data-talent-node="${this.focusNode}"]`).trigger("focus");
    this.focusNode = null;
  }

  #bindCatalog(html) {
    const panel = html.find(".talent-catalog")[0];
    if (!panel) return;
    const search = panel.querySelector("input");
    const list = panel.querySelector(".tc-list");
    const preview = panel.querySelector(".tc-preview");
    const add = panel.querySelector(".tc-add");
    const more = panel.querySelector(".tc-more");
    let limit = 15, request = 0;
    const inspect = async row => {
      const token = ++request;
      const uuid = row.dataset.uuid;
      for (const button of list.children) button.setAttribute("aria-pressed", String(button === row));
      add.disabled = true;
      preview.textContent = "…";
      const tree = await previewCatalogTree(uuid, this.scope).catch(() => null);
      if (token !== request || !panel.isConnected) return;
      if (!tree) {
        preview.textContent = t("TreeUnavailable");
        return;
      }
      const { tiers, nodes, mode } = tree.system;
      const modeLabel = t(mode === "quantity" ? "ModeQuantity" : mode === "mixed" ? "ModeMixed" : "ModePoints");
      const body = tiers.map((tier, i) => {
        const talents = nodes.filter(n => n.tierId === tier.id).map(n => {
          const level = n.level ?? talentRewardLevel(n.reward);
          const note = level == null ? "" : escape(t("Level") + " " + level);
          return `<div><img alt="" src="${escape(n.reward.img)}"><span>${escape(n.reward.name)}</span><small>${note}</small></div>`;
        });
        return `<section><b>${escape(t("Tier", { number: i + 1 }))}</b>${talents.join("") || escape(t("EmptyTier"))}</section>`;
      });
      preview.innerHTML = `<strong>${escape(tree.name)}</strong><small>${escape(modeLabel)} · ${escape(t("EditorCount", { tiers: tiers.length, talents: nodes.length }))}</small>${body.join("")}`;
      preview.scrollTop = 0;
      add.dataset.id = uuid;
      add.disabled = !this.catalogCanEnroll;
    };
    const draw = (append = false) => {
      if (!append) {
        ++request;
        add.disabled = true;
        preview.textContent = t("CatalogHint");
        list.replaceChildren();
      }
      const terms = normalizePurposeSearch(search.value).split(/\s+/);
      const matches = this.catalogRows.filter(row => terms.every(term => row.key.includes(term)));
      list.insertAdjacentHTML("beforeend", matches.slice(list.childElementCount, limit).map(row =>
        `<button type="button" data-uuid="${escape(row.uuid)}" aria-pressed="false" title="${escape(t("PreviewHint"))}">
          <img loading="lazy" alt="" src="${escape(row.img)}"><span>${escape(row.name)}
          <small><i class="fas ${row.fromPack ? "fa-book" : "fa-folder"}"></i> ${escape(row.origin || t("WorldSource"))}</small></span>
          <i class="fas fa-chevron-right"></i></button>`).join(""));
      panel.querySelector(".tc-empty").hidden = !!matches.length;
      preview.closest("aside").hidden = !matches.length;
      panel.querySelector(".tc-add").hidden = !matches.length;
      more.hidden = matches.length <= limit;
    };
    for (const eventName of ["click", "contextmenu"]) list.addEventListener(eventName, event => {
      const row = event.target.closest("[data-uuid]");
      if (!row) return;
      event.preventDefault();
      void inspect(row);
    });
    more.addEventListener("click", () => { limit += 15; draw(true); });
    search.addEventListener("input", () => {
      limit = 15;
      this.catalogQuery = search.value;
      list.parentElement.scrollTop = 0;
      draw();
    });
    search.value = this.catalogQuery ?? "";
    draw();
    search.focus({ preventScroll: true });
  }

  #bindGraph(html) {
    this.boardResize?.disconnect();
    const board = html.find(".talent-board")[0];
    if (!board) return;
    const canvas = board.querySelector(".talent-connections");
    const nodes = Array.from(board.querySelectorAll("[data-talent-id]"), element => ({
      id: element.dataset.talentId, element,
      card: element.querySelector("[data-talent-node]"), peers: JSON.parse(element.dataset.peers || "[]"), tier: Number(element.closest("[data-talent-tier]").dataset.talentTier),
      connections: JSON.parse(element.dataset.talentConnections)
    }));
    const byId = new Map(nodes.map(node => [node.id, node]));
    const panels = html.find("[data-talent-inspection]").toArray();
    const treeUuid = this.activeUuid;
    const pinned = () => this.pinnedTree === treeUuid;
    let active = !pinned() ? null : this.inspectedTalents.get(treeUuid);
    const refreshPin = () => {
      for (const button of html.find("[data-pin-upgrade]").toArray()) {
        const selected = pinned() && button.dataset.pinUpgrade === active;
        button.setAttribute("aria-pressed", String(selected));
        button.querySelector("span").textContent = t(selected ? "Unpin" : "Pin");
      }
    };
    const draw = () => drawTalentConnections(canvas, nodes, active);
    const highlight = id => {
      active = id;
      board.classList.toggle("inspecting", id != null);
      const required = new Set(byId.get(id)?.connections.map(edge => edge.source));
      for (const node of nodes) {
        node.element.dataset.talentRelation = node.id === id ? "active" : required.has(node.id) ? "incoming"
          : node.connections.some(edge => edge.source === id) ? "outgoing"
          : byId.get(id)?.peers.includes(node.id) ? "peer" : "";
      }
      draw();
    };
    const inspect = id => {
      if (id === active) return;
      if (panels.length) panels[0].parentElement.scrollTop = 0;
      this.inspectedTalents.set(treeUuid, id);
      for (const panel of panels) panel.hidden = panel.dataset.talentInspection !== id;
      highlight(id);
      if (pinned()) refreshPin();
    };
    html.on("mouseenter focusin", "[data-talent-id]", event => {
      if (!pinned()) inspect(event.currentTarget.dataset.talentId);
    });
    refreshPin();
    html.on("mouseleave focusout", "[data-talent-id]", event => {
      if (!pinned() && active === event.currentTarget.dataset.talentId) highlight(null);
    });
    html.on("click", "[data-pin-upgrade]", event => {
      event.preventDefault();
      this.pinnedTree = pinned() ? null : treeUuid;
      highlight(pinned() ? event.currentTarget.dataset.pinUpgrade : null);
      refreshPin();
    });
    html.on("keydown", event => {
      if (event.key !== "Escape" || !pinned()) return;
      event.preventDefault();
      event.stopPropagation();
      this.pinnedTree = null;
      highlight(null);
      refreshPin();
    });
    html.on("click", "[data-talent-node]", event => inspect(event.currentTarget.dataset.talentNode));
    html.on("click", '[data-talent-action="inspect"]', event => {
      const node = byId.get(event.currentTarget.dataset.id);
      if (!node) return;
      this.pinnedTree = treeUuid;
      inspect(node.id);
      refreshPin();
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

  async #administer(uuid, record, direct = false) {
    if (!game.user.isGM) return "NoPermission";
    const options = adminOptions(this.subject, record);
    if (!options.length) return "NoPermission";
    const selected = direct ? options.find(option => option.action === "detach")
      : await chooseTalentAction(this.subject, record, options);
    if (!selected) return;
    const { action, id } = selected;
    const plan = planTalentAdmin(this.subject, uuid, action, id);
    if (plan.error) return plan.error;
    if (!await confirmTalentAction(this.subject, plan, Boolean(this.drafts.get(uuid)?.length))) return;
    const error = await applyTalentAdmin(this.subject, uuid, action, id, plan.token);
    if (error) return error;
    this.drafts.delete(uuid);
    this.inspectedTalents.delete(uuid);
    if (action === "detach" && this.activeUuid === uuid) this.activeUuid = null;
    if (this.openDrawer === uuid) this.openDrawer = null;
    if (this.pinnedTree === uuid) this.pinnedTree = null;
    ui.notifications.info(t("AdminDone"));
  }

  async #act(action, id) {
    this.feedback = "";
    if (action === "diagnose") {
      if (!game.user.isGM) return "NoPermission";
      const report = await inspectTalentTrees(this.subject);
      await showTalentReport(this.subject, report);
      return;
    }
    if (action === "browse" || action === "back" || action === "tab") {
      this.picking = action === "browse";
      this.catalogQuery = "";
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
    const record = talentEnrollments(this.subject).find(entry => entry.uuid === uuid);
    if (action === "manage") return this.#administer(uuid, record);
    const state = record && await talentVersionState(this.subject, record);
    const tree = state?.tree;
    if (!tree) return "TreeUnavailable";
    const drafts = this.drafts.get(uuid) || [];
    const expected = talentReview(tree, record);
    if (action === "details") return this.#preview(id, tree);
    if (action === "sync" && game.user.isGM) {
      if (!state.live || (!state.changed && !state.needsBackup)) return "DraftChanged";
      const price = value => value.amount == null ? "—" : this.#upgradePrice(value.budget, value.amount);
      const changes = versionChanges(record, state.live).map(row => ({
        ...row, price: row.from ? price(row.from) + " → " + price(row.to) : ""
      }));
      const spent = adminBudgets(record).map(row => price({ budget: row.budget, amount: row.spent })).join(" · ");
      const mode = value => t({ points: "ModePoints", quantity: "ModeQuantity", mixed: "ModeMixed" }[value]);
      const transition = tree.system.mode !== state.live.system.mode
        ? ` ${mode(tree.system.mode)} → ${mode(state.live.system.mode)}.` : "";
      const confirmed = await reviewTreeVersion(this.subject, record, state, changes, spent, transition);
      if (state.problem || !confirmed) return;
      const error = await syncTalentDefinition(this.subject, uuid, expected, state.target);
      if (!error) this.drafts.delete(uuid);
      return error;
    }
    if (action === "edit" && game.user.isGM) { state.live?.sheet?.render(true); return; }
    if (action === "cancel") { this.drafts.delete(uuid); return; }
    if (action === "grant" || action === "remove-budget") {
      const amount = Number(this.element.find("[name=talent-budget]").val());
      if (!Number.isSafeInteger(amount) || amount <= 0) return "InvalidGrant";
      const budget = tree.system.mode === "mixed" ? this.element.find("[name=talent-budget-kind]").val() : tree.system.mode;
      this.budgetToAdjust = budget;
      return adjustTalentBudget(this.subject, uuid, action === "grant" ? amount : -amount, budget, expected);
    }
    if (action === "link" && !this.itemTree && game.user.isGM) {
      const node = tree.system.nodes.find(entry => entry.id === id);
      const itemIds = new Set(talentEnrollments(this.subject).flatMap(entry => entry.acquisitions.map(acquisition => acquisition.itemId)));
      const items = this.subject.items.filter(item => item.type === node?.reward.type && !equipmentAbilityOrigin(item) && !itemIds.has(item.id));
      if (!items.length) return "NoLinkableItems";
      const proposed = findEquivalentTalentItem(this.subject, node)?.id;
      const itemId = await chooseLinkedItem(this.subject, node, items, proposed);
      if (itemId) return linkTalentItem(this.subject, uuid, id, itemId, expected);
      return;
    }
    if (action === "revoke") {
      const entry = record.acquisitions.find(row => row.nodeId === id);
      if (!entry) return "TreeUnavailable";
      const paid = talentAcquisitionPayment(entry, record, tree.system.mode);
      const refund = this.#upgradePrice(paid.budget, entry.waived ? 0 : paid.amount);
      const previous = entry.replaces && (record.acquisitions.find(row => row.nodeId === entry.replaces)?.name
        || entry.previousModifier?.name || entry.replaces);
      const confirmed = await reviewRevocation(this.subject, tree, entry, refund, previous, !this.itemTree && !entry.created);
      if (confirmed) return revokeTalent(this.subject, uuid, id, expected);
      return;
    }
    if (this.itemTree && !canBuyItemTalents(this.subject)) {
      if (action === "toggle" && canConfigureTalentEquipment(this.subject)) return;
      return this.linkedEffects ? "LibraryTraitTree" : this.subject.parent ? "SingleEquipment" : "LibraryUpgradeTree";
    }
    const plan = evaluateSubjectTalents(this.subject, tree.system, record, drafts);
    if (action === "toggle" || (action === "withdraw" && drafts.includes(id))) {
      if (action === "toggle") this.focusNode = id;
      if (drafts.includes(id)) {
        const next = drafts.filter(entry => entry !== id);
        const updated = evaluateSubjectTalents(this.subject, tree.system, record, next);
        this.drafts.set(uuid, next.filter(key => updated.pending.has(key)));
        if (!updated.valid) this.feedback = t(updated.problem ?? "RemovedInvalid");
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
        const details = [];
        if (level != null && level !== "") details.push(`${t("Level")} ${level}`);
        if (effect) details.push(this.#effectActivation(effect, reward));
        if (ability) details.push(t("UpgradeTrigger.equipped"));
        if (!this.itemTree && tree.system.mode === "quantity" && points != null) details.push(t("ItemCost", { points }));
        return { reward, details, price: payment ? this.#upgradePrice(payment.budget, payment.amount) : "",
          replacement: replaces && t("TalentReplacesName", { name: names.get(replaces) ?? replaces }) };
      });
      const cost = traitCost ? this.#costDescription(traitCost) : "";
      const signature = talentPurchaseSignature(tree.system.mode, plan.pending, traitCost ?? undefined);
      const confirmed = await reviewTalentPurchase(this.subject, tree, plan.budgets, items, cost);
      if (!confirmed) return;
      const error = await purchaseTalents(this.subject, uuid, drafts, signature, expected);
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
      const { status } = evaluateSubjectTalents(this.subject, tree.system, record, []);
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
    this.openDrawer = null;
    this.pinnedTree = null;
    this.inspectedTalents.clear();
    this.picking = false;
    this.feedback = "";
    return super.close(options);
  }
}
