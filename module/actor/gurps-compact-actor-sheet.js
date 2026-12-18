import { GurpsActorSheet } from "./gurps-actor-sheet.js";
import { buildCompactBodyMap } from "../utils/compact-body-map.mjs";
import { getStateEffectGroups, isManualStateEffectMode, isStateEffectGroupDesired } from "../utils/state-effect-groups.mjs";

const TextEditorImpl = foundry?.applications?.ux?.TextEditor?.implementation ?? foundry?.applications?.ux?.TextEditor ?? TextEditor;

/** A condensed operational view of the same character document. */
export class GurpsCompactActorSheet extends GurpsActorSheet {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["gum", "sheet", "actor", "character", "compact-actor-sheet"],
      template: "systems/gum/templates/actors/compact-character.hbs",
      width: 740,
      height: 460,
      minWidth: 740,
      minHeight: 460,
      resizable: true,
      tabs: [{ navSelector: ".compact-sheet-tabs", contentSelector: ".compact-sheet-body", initial: "general" }]
    }, { inplace: false });
  }

  async getData(options) {
    const context = await super.getData(options);
    const attributes = this.actor.system?.attributes || {};
    const signed = value => {
      const numeric = Number(value) || 0;
      return `${numeric > 0 ? "+" : ""}${numeric}`;
    };
    const attribute = (key, label) => {
      const stat = attributes[key] || {};
      const parts = [`${game.i18n.localize("GUM.CompactSheet.BaseAbbrev")} ${stat.value ?? 0}`];
      if (Number(stat.mod)) parts.push(`${game.i18n.localize("GUM.CompactSheet.ModifierAbbrev")} ${signed(stat.mod)}`);
      if (Number(stat.passive)) parts.push(`${game.i18n.localize("GUM.CompactSheet.PassiveAbbrev")} ${signed(stat.passive)}`);
      if (Number(stat.temp)) parts.push(`${game.i18n.localize("GUM.CompactSheet.TemporaryAbbrev")} ${signed(stat.temp)}`);
      const overridden = stat.override !== null && stat.override !== undefined;
      if (overridden) parts.push(`${game.i18n.localize("GUM.CompactSheet.OverrideAbbrev")} ${stat.override}`);
      const final = stat.final ?? stat.value ?? 0;
      const breakdown = parts.join(" · ");
      return {
        key,
        label,
        final,
        breakdown,
        tooltip: game.i18n.format("GUM.CompactSheet.AttributeBreakdown", { label, final, breakdown }),
        overridden
      };
    };

    context.compactAttributeRows = [
      [attribute("st", "ST"), attribute("iq", "IQ")],
      [attribute("dx", "DX"), attribute("vont", game.i18n.localize("GUM.CompactSheet.WillAbbrev"))],
      [attribute("ht", "HT"), attribute("per", game.i18n.localize("GUM.CompactSheet.PerAbbrev"))]
    ];
    context.compactBodyMap = buildCompactBodyMap({
      profileId: context.bodyProfileId,
      order: context.hitLocationOrder,
      definitions: context.hitLocations,
      drLocations: this.actor.system?.combat?.dr_locations || {}
    });
    context.compactBodyMap.coreNode = context.compactBodyMap.nodes.find(node => node.core)
      || context.compactBodyMap.nodes[0]
      || { value: 0, tooltip: game.i18n.localize("GUM.CompactSheet.DamageResistance") };

    const flattenEquipment = roots => {
      const rows = [];
      const visited = new Set();
      const visit = (item, depth = 0) => {
        if (!item || visited.has(item.id)) return;
        visited.add(item.id);
        rows.push({
          id: item.id,
          name: item.name,
          img: item.img,
          system: item.system,
          indentStyle: `--compact-equipment-indent:${depth * 12}px;`,
          quantity: Number(item.system?.quantity) || 1
        });
        for (const child of item.system?.container_children || []) visit(child, depth + 1);
      };
      for (const item of roots || []) visit(item);
      return rows;
    };
    const prepareStateControls = item => getStateEffectGroups(item)
      .filter(group => isManualStateEffectMode(group.mode))
      .map(group => ({
        id: group.id,
        name: group.name,
        mode: group.mode,
        active: isStateEffectGroupDesired(group, item.system)
          && Boolean(item.system?.stateEffectGroups?.[group.id]?.activationId)
      }));
    context.compactEquipment = {
      equipped: flattenEquipment(context.equipmentInUse),
      carried: flattenEquipment(context.equipmentCarried),
      stored: flattenEquipment(context.equipmentStored)
    };
    const prepareCompactEquipment = (items, location) => items.map(item => {
      const resolution = item.system?.equipmentResolution || {};
      const usesCharges = resolution.uses?.mode === "charges";
      return {
        ...item,
        location,
        favorite: item.system?.favorite_in_combat === true,
        stateControls: prepareStateControls(item),
        canConsume: item.system?.is_consumable === true || usesCharges,
        usesCharges,
        usesRemaining: item.system?.effectiveUsesRemaining ?? resolution.uses?.remaining ?? 0,
        usesMax: item.system?.effectiveUsesMax ?? resolution.uses?.max ?? 0
      };
    });
    context.compactEquipment.equipped = prepareCompactEquipment(context.compactEquipment.equipped, "equipped");
    context.compactEquipment.carried = prepareCompactEquipment(context.compactEquipment.carried, "carried");
    context.compactEquipment.stored = prepareCompactEquipment(context.compactEquipment.stored, "stored");
    context.compactEquipment.all = [
      ...context.compactEquipment.equipped,
      ...context.compactEquipment.carried,
      ...context.compactEquipment.stored
    ];
    context.compactEquipment.favorites = context.compactEquipment.all.filter(item => item.favorite);
    const defenseAvailable = value => value !== null && value !== undefined && value !== "" && value !== 0 && value !== "0";
    const attackRecords = (context.attackGroups || []).flatMap(group => (group.attacks || []).map(attack => ({ group, attack })));
    const eligibleDefenseRecords = attackRecords.filter(({ attack }) => defenseAvailable(attack.final_parry) || defenseAvailable(attack.final_block));
    const selection = this._compactDefenseSelection;
    const selectedDefenseRecord = eligibleDefenseRecords.find(({ attack }) => (
      String(attack.itemId) === String(selection?.itemId)
      && String(attack.id) === String(selection?.attackId)
    )) || eligibleDefenseRecords[0] || null;
    this._compactDefenseSelection = selectedDefenseRecord ? {
      itemId: selectedDefenseRecord.attack.itemId,
      attackId: selectedDefenseRecord.attack.id
    } : null;
    const prepareAttack = attack => ({
      ...attack,
      hasActiveDefense: defenseAvailable(attack.final_parry) || defenseAvailable(attack.final_block),
      selectedForDefense: selectedDefenseRecord
        && String(attack.itemId) === String(selectedDefenseRecord.attack.itemId)
        && String(attack.id) === String(selectedDefenseRecord.attack.id)
    });
    context.compactAttackGroups = (context.attackGroups || []).map(group => {
      const orderedAttacks = [...group.attacks];
      const selectedIndex = orderedAttacks.findIndex(attack => selectedDefenseRecord
        && String(attack.itemId) === String(selectedDefenseRecord.attack.itemId)
        && String(attack.id) === String(selectedDefenseRecord.attack.id));
      if (selectedIndex > 0) orderedAttacks.unshift(orderedAttacks.splice(selectedIndex, 1)[0]);
      return {
        ...group,
        stateControls: prepareStateControls(this.actor.items.get(group.id)),
        stateId: `compact-action-${group.id}`,
        attackCount: orderedAttacks.length,
        primaryAttack: prepareAttack(orderedAttacks[0]),
        additionalAttacks: orderedAttacks.slice(1).map(prepareAttack),
        hasAdditionalAttacks: orderedAttacks.length > 1
      };
    });
    context.compactDefenseMode = selectedDefenseRecord ? {
      itemId: selectedDefenseRecord.attack.itemId,
      attackId: selectedDefenseRecord.attack.id,
      attackType: selectedDefenseRecord.attack.attack_type,
      label: `${selectedDefenseRecord.group.name} — ${selectedDefenseRecord.attack.name}`,
      parry: selectedDefenseRecord.attack.final_parry,
      block: selectedDefenseRecord.attack.final_block,
      hasParry: defenseAvailable(selectedDefenseRecord.attack.final_parry),
      hasBlock: defenseAvailable(selectedDefenseRecord.attack.final_block)
    } : null;

    const enrich = source => TextEditorImpl.enrichHTML(source || "", {
      secrets: this.actor.isOwner,
      relativeTo: this.actor,
      async: true
    });
    const traits = [
      ...(context.itemsByType?.advantage || []),
      ...(context.itemsByType?.disadvantage || [])
    ].filter(item => item.system?.favorite_in_combat === true);
    context.compactTraits = await Promise.all(traits.map(async item => ({
      id: item.id,
      name: item.name,
      type: item.type,
      equipmentGrantLabel: item.equipmentGrantLabel,
      stateControls: prepareStateControls(item),
      selfControlRoll: item.system?.self_control_roll,
      description: await enrich(item.system?.chat_description || item.system?.description || item.system?.characteristics)
    })));
    context.compactSkills = (context.itemsByType?.skill || [])
      .map(item => ({
        id: item.id,
        name: item.name,
        favorite: item.system?.favorite_in_combat === true,
        stateControls: prepareStateControls(item),
        finalNh: item.tree_final_nh ?? item.system?.tree_final_nh ?? item.system?.final_nh ?? "—",
        baseAttribute: item.skillListDisplay?.baseAttribute || item.system?.attribute || ""
      })).sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));
    context.compactAbilities = await Promise.all([
      ...(context.itemsByType?.spell || []),
      ...(context.itemsByType?.power || [])
    ].map(async item => ({
      id: item.id,
      name: item.name,
      type: item.type,
      equipmentGrantLabel: item.equipmentGrantLabel,
      stateControls: prepareStateControls(item),
      finalNh: item.system?.final_nh ?? "—",
      damageFormula: item.system?.damage?.formula || item.system?.damage_formula || "",
      damageType: item.system?.damage?.type || item.system?.damage_type || "",
      meta: item.type === "spell"
        ? [
            item.system?.casting_time ? `${game.i18n.localize("GUM.Spells.Time")} ${item.system.casting_time}` : "",
            item.system?.duration || "",
            item.system?.mana_cost ? `${game.i18n.localize("GUM.Spells.Mana")} ${item.system.mana_cost}${item.system?.mana_maint ? `/${item.system.mana_maint}` : ""}` : ""
          ].filter(Boolean).join(" · ")
        : [
            item.system?.activation_time ? `${game.i18n.localize("GUM.Powers.Time")} ${item.system.activation_time}` : "",
            item.system?.duration || "",
            item.system?.activation_cost ? `${game.i18n.localize("GUM.Powers.Cost")} ${item.system.activation_cost}${item.system?.maint_cost ? `/${item.system.maint_cost}` : ""}` : ""
          ].filter(Boolean).join(" · "),
      description: await enrich(item.system?.chat_description || item.system?.description)
    })));
    context.compactSpells = context.compactAbilities.filter(item => item.type === "spell");
    context.compactPowers = context.compactAbilities.filter(item => item.type === "power");
    context.compactCombatMeters = context.preparedCombatMeters || [];
    context.compactEnergyReserves = [
      ...Object.entries(context.spellReserves || {}).map(([id, reserve]) => ({
        id,
        reserveType: "spell",
        ...reserve
      })),
      ...Object.entries(context.powerReserves || {}).map(([id, reserve]) => ({
        id,
        reserveType: "power",
        ...reserve
      }))
    ].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    context.hasCompactResources = context.compactCombatMeters.length > 0
      || context.compactEnergyReserves.length > 0;
    context.compactConditionCount = (context.temporaryEffects?.length || 0)
      + (context.permanentEffects?.length || 0);
    return context;
  }

  activateListeners(html) {
    super.activateListeners(html);

    // The complete sheet also owns a primary tab controller. Keeping the
    // compact navigation explicit prevents its Info state from being reused
    // when the Conditions tab is selected on this alternate presentation.
    html.on("click", ".compact-sheet-tabs [data-tab]", event => {
      event.preventDefault();
      const tab = event.currentTarget.dataset.tab;
      if (!tab) return;

      html.find(".compact-sheet-tabs [data-tab]").removeClass("active");
      event.currentTarget.classList.add("active");
      html.find(".compact-sheet-body > .tab").removeClass("active");
      html.find(`.compact-sheet-body > .tab[data-tab="${tab}"]`).addClass("active");
      this._compactActiveTab = tab;
    });

    const applyEquipmentFilter = () => {
      const filter = this._compactEquipmentFilter || "all";
      const query = String(this._compactEquipmentQuery || "").trim().toLocaleLowerCase();
      html.find(".compact-equipment-list .compact-inventory-row").each((_, row) => {
        const matchesLocation = filter === "all" || row.dataset.location === filter;
        const matchesQuery = !query || String(row.dataset.search || "").toLocaleLowerCase().includes(query);
        row.hidden = !(matchesLocation && matchesQuery);
      });
    };
    html.on("click", ".compact-equipment-filter", event => {
      event.preventDefault();
      this._compactEquipmentFilter = event.currentTarget.dataset.filter || "all";
      html.find(".compact-equipment-filter").removeClass("is-active");
      event.currentTarget.classList.add("is-active");
      applyEquipmentFilter();
    });
    html.on("input", ".compact-equipment-search", event => {
      this._compactEquipmentQuery = event.currentTarget.value;
      applyEquipmentFilter();
    });
    html.on("click", ".compact-equipment-favorite", async event => {
      event.preventDefault();
      event.stopPropagation();
      const itemId = event.currentTarget.closest(".item")?.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (!item) return;
      await item.update({ "system.favorite_in_combat": item.system?.favorite_in_combat !== true });
    });
    html.on("click", ".compact-skill-favorite", async event => {
      event.preventDefault();
      event.stopPropagation();
      const itemId = event.currentTarget.closest(".item")?.dataset.itemId;
      const item = this.actor.items.get(itemId);
      if (!item) return;
      await item.update({ "system.favorite_in_combat": item.system?.favorite_in_combat !== true });
    });
    html.on("click", ".compact-defense-source-select", event => {
      event.preventDefault();
      event.stopPropagation();
      this._compactDefenseSelection = {
        itemId: event.currentTarget.dataset.itemId,
        attackId: event.currentTarget.dataset.attackId
      };
      this.render(false);
    });
    const activeEquipmentFilter = this._compactEquipmentFilter || "all";
    html.find(".compact-equipment-filter").removeClass("is-active");
    html.find(`.compact-equipment-filter[data-filter="${activeEquipmentFilter}"]`).addClass("is-active");
    html.find(".compact-equipment-search").val(this._compactEquipmentQuery || "");
    applyEquipmentFilter();
  }
}
