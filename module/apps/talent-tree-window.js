import { GumPreviewDialog } from "./preview-dialog.js";
import { evaluateTalentDraft, prepareTalentReward, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
import {
  adjustTalentBudget, enrollInTalentTree, findEquivalentTalentItem, getTalentTree, linkTalentItem,
  listTalentTrees, purchaseTalents, revokeTalent, talentEnrollments, talentPurchaseSignature
} from "../services/talent-tree-service.mjs";
import { createLeadershipTree } from "../services/talent-tree-example.mjs";

const t = (key, data) => data ? game.i18n.format(`GUM.Talents.${key}`, data) : game.i18n.localize(`GUM.Talents.${key}`);
const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
const stateIcons = { blocked: "fa-lock", available: "fa-circle", selected: "fa-check", acquired: "fa-circle-check" };

export class TalentTreeWindow extends Application {
  constructor(actor) {
    super();
    this.actor = actor;
    this.drafts = new Map();
  }

  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["gum", "gum-talents"],
      template: "systems/gum/templates/apps/talent-trees.hbs",
      width: 680,
      height: 660,
      resizable: true,
      scrollY: [".talent-tree-scroll"]
    });
  }

  get title() { return `${t("Title")} · ${this.actor.name}`; }

  async getData() {
    const enrollments = talentEnrollments(this.actor);
    this.activeUuid = enrollments.some(record => record.uuid === this.activeUuid) ? this.activeUuid : enrollments[0]?.uuid;
    const definitions = await Promise.all(enrollments.map(record => getTalentTree(record.uuid)));
    const tabs = enrollments.map((record, index) => ({ name: definitions[index]?.name || record.name, uuid: record.uuid,
      active: record.uuid === this.activeUuid }));
    const index = enrollments.findIndex(record => record.uuid === this.activeUuid);
    const tree = definitions[index];
    const record = enrollments[index];
    const context = { tabs, unavailable: record && !tree, gm: game.user.isGM, picking: this.picking };
    if (this.picking) {
      context.catalog = (await listTalentTrees()).filter(item => !enrollments.some(entry => entry.uuid === item.uuid));
      return context;
    }
    if (!tree) return context;
    const ids = this.drafts.get(tree.uuid) || [];
    const plan = evaluateTalentDraft(tree.system, record, ids);
    const names = new Map(tree.system.nodes.map(node => [node.id, node.reward.name]));
    const quantity = tree.system.mode === "quantity";
    const units = t(quantity ? "Quantity" : "Points");
    const tiers = tree.system.tiers.map(tier => ({
      label: tier.threshold ? t(quantity ? "ThresholdQuantity" : "ThresholdPoints", { amount: tier.threshold }) : t("StartingTier"),
      nodes: tree.system.nodes.filter(node => node.tierId === tier.id).map(node => {
        const status = plan.status.get(node.id);
        const reason = this.#reason(status, units, names);
        const requirements = talentPrerequisiteIds(node);
        const level = status.state === "acquired" ? status.level : node.level ?? talentRewardLevel(node.reward);
        const canLink = game.user.isGM && status.state !== "acquired" && this.actor.items.some(item => item.type === node.reward.type);
        const requested = ids.includes(node.id);
        const points = quantity ? status.points : status.cost;
        return { id: node.id, name: node.reward.name, img: node.reward.img, state: status.state, requested, canLink,
          price: points == null ? null : t("PointBadge", { points }), dependencies: JSON.stringify(requirements),
          acquired: status.state === "acquired", stateIcon: stateIcons[status.state],
          tooltip: [node.reward.name, level != null && level !== "" ? `${t("Level")} ${level}` : null,
            status.cost == null ? null : `${status.cost} ${units}`, reason || t(`State.${status.state}`),
            quantity && points != null ? t("ItemCost", { points }) : null,
            requirements.length && !status.missing ? this.#requires(requirements, names) : null].filter(Boolean).join("\n") };
      })
    }));
    return { ...context, tree, tiers, units, drafted: plan.drafted, balance: plan.balance,
      available: plan.balance + plan.drafted, canRemoveBudget: plan.balance + plan.drafted >= 1,
      hasDraft: ids.length > 0, valid: plan.valid && plan.pending.size > 0,
      feedback: this.feedback, archived: record.acquisitions.filter(entry => !names.has(entry.nodeId)) };
  }

  #reason(status, units, names) {
    if (status.missing) return this.#requires(status.missing, names);
    return status.reason ? t(status.reason, { units, amount: status.amount }) : "";
  }

  #requires(ids, names) {
    const list = new Intl.ListFormat(game.i18n.lang).format(ids.map(id => names.get(id) || id));
    return t("NeedsTalent", { name: list });
  }

  activateListeners(html) {
    super.activateListeners(html);
    this.actorHook ??= Hooks.on("updateActor", actor => {
      if (actor.uuid === this.actor.uuid && this.rendered && !this.busy) this.render();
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
      void this.#run(() => this.#act(talentAction, id), !["details", "edit"].includes(talentAction));
    });
    // Keep keyboard focus on the same control when a selection redraws the tree.
    if (this.focusNode) html.find(`[data-talent-node="${this.focusNode}"]`).trigger("focus");
    this.focusNode = null;
    this.boardResize?.disconnect();
    const board = html.find(".talent-board")[0];
    if (board) {
      this.boardResize = new ResizeObserver(() => this.#connectNodes(board));
      this.boardResize.observe(board);
    }
  }

  #connectNodes(board) {
    const overlay = board.querySelector(".talent-connections");
    const origin = overlay.getBoundingClientRect();
    const nodes = [...board.querySelectorAll("[data-talent-id]")];
    const byId = new Map(nodes.map(node => [node.dataset.talentId, node]));
    const links = [];
    for (const node of nodes) {
      const end = node.querySelector(".talent-node-icon").getBoundingClientRect();
      for (const id of JSON.parse(node.dataset.talentDependencies)) {
        const parent = byId.get(id);
        if (!parent) continue;
        const start = parent.querySelector(".talent-node-icon").getBoundingClientRect();
        const x = start.left + start.width / 2;
        const y = start.top + start.height / 2;
        const dx = end.left + end.width / 2 - x;
        const dy = end.top + end.height / 2 - y;
        const line = document.createElement("span");
        line.style.left = `${x - origin.left}px`;
        line.style.top = `${y - origin.top}px`;
        line.style.width = `${Math.hypot(dx, dy)}px`;
        line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
        links.push(line);
      }
    }
    overlay.replaceChildren(...links);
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
      const uuid = action === "sample" ? (await createLeadershipTree())?.uuid : id;
      if (!uuid) return "TreeUnavailable";
      const error = await enrollInTalentTree(this.actor, uuid);
      if (error) return error;
      this.activeUuid = uuid;
      this.picking = false;
      return;
    }
    const uuid = this.activeUuid;
    const tree = await getTalentTree(uuid);
    const record = talentEnrollments(this.actor).find(entry => entry.uuid === uuid);
    if (!tree || !record) return "TreeUnavailable";
    const drafts = this.drafts.get(uuid) || [];
    if (action === "details") return this.#preview(id, tree);
    if (action === "edit" && game.user.isGM) { tree.sheet.render(true); return; }
    if (action === "cancel") { this.drafts.delete(uuid); return; }
    if (action === "grant" || action === "remove-budget") {
      const amount = Number(this.element.find("[name=talent-budget]").val());
      if (!Number.isSafeInteger(amount) || amount <= 0) return "InvalidGrant";
      return adjustTalentBudget(this.actor, uuid, action === "grant" ? amount : -amount);
    }
    if (action === "link" && game.user.isGM) {
      const node = tree.system.nodes.find(entry => entry.id === id);
      const itemIds = new Set(talentEnrollments(this.actor).flatMap(entry => entry.acquisitions.map(acquisition => acquisition.itemId)));
      const items = this.actor.items.filter(item => item.type === node?.reward.type && !itemIds.has(item.id));
      if (!items.length) return "NoLinkableItems";
      const proposed = findEquivalentTalentItem(this.actor, node)?.id;
      const options = items.map(item => `<option value="${escape(item.id)}" ${item.id === proposed ? "selected" : ""}>${escape(item.name)}</option>`).join("");
      const itemId = await Dialog.prompt({ title: t("LinkExisting"), rejectClose: false,
        content: `<label>${escape(t("ChooseEquivalent", { name: node.reward.name }))}<select name="talent-link">${options}</select></label>`,
        callback: html => html.find("[name=talent-link]").val() });
      if (itemId) return linkTalentItem(this.actor, uuid, id, itemId);
      return;
    }
    if (action === "revoke") {
      const confirmed = await Dialog.confirm({ title: t("Revoke"), content: `<p>${escape(t("RevokeConfirm"))}</p>`, defaultYes: false });
      if (confirmed) return revokeTalent(this.actor, uuid, id);
      return;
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
        if (status?.state === "available" && !findEquivalentTalentItem(this.actor, node)) this.drafts.set(uuid, [...drafts, id]);
        else if (status) this.feedback = status.state === "available" ? t("EquivalentItem")
          : this.#reason(status, t(tree.system.mode === "quantity" ? "Quantity" : "Points"),
            new Map(tree.system.nodes.map(entry => [entry.id, entry.reward.name]))) || t(`State.${status.state}`);
      }
      return;
    }
    if (action === "buy" && plan.valid && plan.pending.size) {
      const items = [...plan.pending.values()].map(({ reward, points }) => {
        const level = talentRewardLevel(reward);
        const details = [reward.name];
        if (level != null && level !== "") details.push(`${t("Level")} ${level}`);
        if (points != null) details.push(t("PointBadge", { points }));
        return `<li>${escape(details.join(" · "))}</li>`;
      }).join("");
      const units = t(tree.system.mode === "quantity" ? "Quantity" : "Points");
      const review = t("ReviewSpend", { amount: plan.drafted, units, balance: plan.balance });
      const confirmed = await Dialog.confirm({ title: t("Review"), content: `<p>${escape(review)}</p><ul>${items}</ul>`, defaultYes: false });
      if (!confirmed) return;
      const error = await purchaseTalents(this.actor, uuid, drafts, talentPurchaseSignature(tree.system.mode, plan.pending));
      if (!error) this.drafts.delete(uuid);
      return error;
    }
  }

  async #preview(id, tree = null) {
    tree ??= await getTalentTree(this.activeUuid);
    const node = tree?.system.nodes.find(entry => entry.id === id);
    if (!node) return "InvalidTalent";
    const prepared = prepareTalentReward(node);
    if (!prepared) return "InvalidTalent";
    const level = talentRewardLevel(prepared.reward);
    const extraTags = prepared.reward.type === "skill" || level == null || level === "" ? [] : [{ label: t("Level"), value: level }];
    const tags = GumPreviewDialog.buildItemTags(prepared.reward, { characterPointCost: prepared.points, extraTags });
    await GumPreviewDialog.showItem(prepared.reward, { actor: this.actor, sendToChat: false, tags });
  }

  async close(options) {
    this.boardResize?.disconnect();
    if (this.actorHook != null) Hooks.off("updateActor", this.actorHook);
    if (this.treeHook != null) Hooks.off("updateItem", this.treeHook);
    this.actorHook = this.treeHook = null;
    this.drafts.clear();
    this.picking = false;
    this.feedback = "";
    return super.close(options);
  }
}
