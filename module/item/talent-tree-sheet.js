import { equipmentReplacementOptions, explicitTalentPrerequisiteIds, itemTalentBudget, hasNegativeTalentCost, prepareTalentReward,
  talentRewardLevel, talentRewardTypes, talentPrerequisiteOptions, unsupportedTalentReward, usesItemTalentBudgets, validateTalentDefinition } from "../utils/talent-tree.mjs";
import { EQUIPMENT_UPGRADE_ATTACK_TYPES, EQUIPMENT_UPGRADE_DAMAGE_TRIGGER, EQUIPMENT_UPGRADE_EFFECT_TRIGGERS } from "../utils/equipment-upgrade-effect.mjs";
import { isPersistentStateEffectAction, STATE_EFFECT_MODES } from "../utils/state-effect-groups.mjs";
import { EQUIPMENT_ABILITY_TYPES } from "../services/equipment-ability-service.mjs";
import { TALENT_ACTIVATION_OUTCOMES, TALENT_ACTIVATION_RECIPIENTS, TRAIT_TALENT_EFFECT_MODES, usesLinkedTalentEffects, usesTalentActivationEffects } from "../utils/trait-talent.mjs";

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
    return {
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
    const form = this.form;
    const { system } = this.draft;
    this.draft.name = form.elements.name.value.trim();
    system.mode = form.elements.mode.value;
    if (!form.elements.scope.disabled) system.scope = form.elements.scope.value;
    system.selfEnroll = form.elements.selfEnroll.checked;
    for (const tier of system.tiers) tier.threshold = Number(form.elements[`threshold-${tier.id}`].value);
    for (const node of system.nodes) {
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

  activateListeners(html) {
    super.activateListeners(html);
    if (!this.isEditable || !game.user.isGM) return;
    html.on("input", "[data-talent-price-field]", event => {
      this.#readForm();
      const node = this.draft.system.nodes.find(entry => entry.id === event.currentTarget.dataset.talentPriceField);
      if (node) html.find(`[data-cost="${node.id}"]`).text(this.#cost(node));
    });
    html.on("change", ".talent-tier-select, [name=scope], [name=mode], [data-upgrade-budget], [data-upgrade-effect-trigger], [data-upgrade-energy-source], [data-talent-replacement]", () => {
      this.#readForm();
      this.render();
    });
    html.on("change", "[data-add-prerequisite]", event => {
      this.#readForm();
      const { value, dataset } = event.currentTarget;
      const { nodes, tiers } = this.draft.system;
      const node = nodes.find(entry => entry.id === dataset.addPrerequisite);
      if (!node || !talentPrerequisiteOptions(node, tiers, nodes).some(entry => entry.id === value)) return;
      node.requires = [...explicitTalentPrerequisiteIds(node), value];
      this.render();
    });
    html.on("click", "[data-edit-talent]", async event => {
      event.preventDefault();
      if (this._submitting) return;
      this.#readForm();
      const { editTalent, id, prerequisite } = event.currentTarget.dataset;
      const { system } = this.draft;
      if (editTalent === "tier") {
        system.tiers.push({ id: foundry.utils.randomID(), threshold: system.tiers.at(-1)?.threshold ?? 0 });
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
        const reward = this.#snapshot(source);
        if (system.scope === "actor" && hasNegativeTalentCost({ ...node, reward })) return ui.notifications.warn(t("NegativeCost"));
        node.reward = reward;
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
      this.#readForm();
      const drag = dragData(event.originalEvent ?? event);
      if (drag.type !== "Item" || !drag.uuid) return;
      const source = await fromUuid(drag.uuid).catch(() => null);
      const { scope } = this.draft.system;
      const linkedNodeId = event.currentTarget.dataset.traitEffectDrop;
      if (linkedNodeId) {
        const node = this.draft.system.nodes.find(entry => entry.id === linkedNodeId);
        if (!usesLinkedTalentEffects(scope) || node?.reward.type !== "modifier" || source?.type !== "effect" || source.parent) {
          return ui.notifications.warn(t(unsupportedTalentReward(scope)));
        }
        node.linkedEffect = { uuid: source.uuid, name: source.name, img: source.img };
        this.render();
        return;
      }
      if (!source || source.parent || !talentRewardTypes(scope).includes(source.type)) {
        return ui.notifications.warn(t(unsupportedTalentReward(scope)));
      }
      const tierId = event.currentTarget.dataset.talentDrop;
      const reward = this.#snapshot(source);
      if (scope === "actor" && hasNegativeTalentCost({ reward })) return ui.notifications.warn(t("NegativeCost"));
      this.draft.system.nodes.push({
        id: foundry.utils.randomID(), tierId, requires: [], sourceUuid: source.uuid,
        level: null, reward, ...(scope === "equipment" && reward.type === "disadvantage" ? { budget: "quantity" } : {})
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
    const error = validateTalentDefinition(system.tiers, system.nodes, system.scope, system.mode);
    if (error) return ui.notifications.warn(t(error));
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
    if (!name) return ui.notifications.warn(t("MissingName"));
    for (const node of system.nodes) node.requires = explicitTalentPrerequisiteIds(node);
    const update = { name, system };
    if (!this.item.pack && system.selfEnroll) update["ownership.default"] = Math.max(this.item.ownership.default, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER);
    await this.item.update(update);
    this.draft = null;
    ui.notifications.info(t("Saved"));
    this.render();
  }
}
