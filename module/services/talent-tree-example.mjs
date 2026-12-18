const demoId = "leadership-v1";
const armorDemoId = "armor-upgrades-v2";
const creating = new Map();

export function createLeadershipTree() {
  return createExample(demoId, buildLeadershipTree);
}

export function createArmorUpgradeTree() {
  return createExample(armorDemoId, buildArmorUpgradeTree);
}

function createExample(id, build) {
  if (!game.user.isGM) return null;
  const existing = game.items.find(item => item.type === "talent_tree" && item.getFlag("gum", "talentDemo") === id);
  if (existing) return existing;
  if (!creating.has(id)) creating.set(id, build().finally(() => creating.delete(id)));
  return creating.get(id);
}

async function buildLeadershipTree() {
  const pt = game.i18n.lang.startsWith("pt");
  const translate = (portuguese, english) => pt ? portuguese : english;
  const title = translate("Liderança", "Leadership");
  const folder = await Folder.create({ name: title, type: "Item", color: "#8c6c35" });
  const created = [];
  const ownership = { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER };
  try {
    const effect = await Item.create({
      name: translate("Último Esforço · +2 ST", "Last Effort · +2 ST"), type: "effect",
      folder: folder.id, img: "icons/svg/aura.svg", ownership,
      system: {
        actions: [{ type: "attribute", path: "system.attributes.st.passive", operation: "ADD", value: "2", value_mode: "fixed" }],
        duration: { value: 1, unit: "turns", inCombat: true, isPermanent: false, startMode: "apply", endMode: "turnEnd" }
      }
    });
    created.push(effect.id);
    const entries = [
      { id: "voice", name: translate("Voz de Comando", "Voice of Command"), type: "advantage", img: "icons/svg/sound.svg", points: 2, tierId: "start",
        description: translate("Ajuda a transmitir ordens sob pressão.", "Helps you give orders under pressure.") },
      { id: "presence", name: translate("Presença Firme", "Steady Presence"), type: "advantage", img: "icons/svg/shield.svg", points: 3, tierId: "start",
        description: translate("Ajuda a manter a calma sob pressão.", "Helps you stay calm under pressure.") },
      { id: "order", name: translate("Ordem Coordenada", "Coordinated Order"), type: "power", img: "icons/svg/target.svg", points: 3, tierId: "trained", requires: "voice",
        description: translate("Ajuda um aliado a executar uma manobra combinada.", "Helps an ally execute a coordinated maneuver.") },
      { id: "effort", name: translate("Último Esforço", "Last Effort"), type: "power", img: "icons/svg/aura.svg", points: 4, tierId: "trained", requires: "presence",
        description: translate("Ao ativar, receba +2 de ST por um turno.", "When activated, gain +2 ST for one turn.") },
      { id: "command", name: translate("Comando de Campo", "Field Command"), type: "advantage", img: "icons/svg/sword.svg", points: 0, tierId: "veteran", requires: "order", level: 2,
        description: translate("Amplia a capacidade de coordenar o grupo.", "Improves your ability to coordinate the group.") },
      { id: "rescue", name: translate("Ninguém Fica para Trás", "Leave No One Behind"), type: "power", img: "icons/svg/angel.svg", points: 5, tierId: "veteran", requires: "effort",
        description: translate("Ajuda um aliado a se recompor em combate.", "Helps an ally recover in combat.") }
    ];
    const nodes = [];
    for (const entry of entries) {
      const system = { description: `<p>${entry.description}</p>`, points: entry.points };
      if (entry.level) Object.assign(system, { can_level: true, points_per_level: 3, level: 1 });
      if (entry.type === "power") Object.assign(system, { points_skill: 0, auto_points: false, skill_level: 0, activation_cost: "0", maint_cost: "0" });
      if (entry.id === "effort") {
        system.useEventEffects = { effort: { id: "effort", effectUuid: effect.uuid, recipient: "self", useEventTrigger: "activate" } };
        system.duration = translate("1 turno", "1 turn");
      }
      const source = await Item.create({ name: entry.name, type: entry.type, img: entry.img, folder: folder.id, ownership, system });
      created.push(source.id);
      const { name, type, img, system: data, effects } = source.toObject();
      nodes.push({ id: entry.id, tierId: entry.tierId, requires: entry.requires ? [entry.requires] : [], level: entry.level ?? null,
        sourceUuid: source.uuid, reward: { name, type, img, system: data, effects } });
    }
    return await Item.create({
      name: title, type: "talent_tree", img: "icons/svg/sound.svg", folder: folder.id, ownership,
      flags: { gum: { talentDemo: demoId } }, system: {
        mode: "points", selfEnroll: true, tiers: [
          { id: "start", threshold: 0 }, { id: "trained", threshold: 5 }, { id: "veteran", threshold: 9 }
        ], nodes
      }
    });
  } catch (error) {
    if (created.length) await Item.deleteDocuments(created);
    await folder.delete();
    throw error;
  }
}

async function buildArmorUpgradeTree() {
  const pt = game.i18n.lang.startsWith("pt");
  const label = (portuguese, english) => pt ? portuguese : english;
  const title = label("Aperfeiçoamentos de Armadura · Valor dos Itens", "Armor Upgrades · Item Values");
  const folder = await Folder.create({ name: title, type: "Item", color: "#8c6c35" });
  const created = [];
  const ownership = { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER };
  try {
    const effect = await Item.create({
      name: label("Forro Encantado · +1 HT", "Enchanted Lining · +1 HT"), type: "effect",
      folder: folder.id, img: "icons/svg/aura.svg", ownership,
      system: { actions: [{ type: "attribute", path: "system.attributes.ht.passive", operation: "ADD", value: "1", value_mode: "fixed" }] }
    });
    created.push(effect.id);
    const entries = [
      { id: "joints", name: label("Reforço das Juntas", "Joint Reinforcement"), icon: "shield", tierId: "initial", points: 1,
        features: [{ type: "equipment_dr", location: "all", damage_type: "base", operation: "add", value: 1 }],
        description: label("Aumenta a RD básica em 1 nas localizações que a armadura já protege.", "Adds 1 DR to locations already protected by the armor.") },
      { id: "fit", name: label("Ajuste de Encaixe", "Tailored Fit"), icon: "upgrade", tierId: "initial", points: 1, weight: "-10%",
        description: label("Reduz o peso em 10%.", "Reduces weight by 10%.") },
      { id: "plates", name: label("Placas Adicionais", "Additional Plates"), icon: "shield", tierId: "workshop", points: 2, requires: ["joints"], weight: "+2 kg", cost: "+0.5 CF",
        features: [{ type: "equipment_dr", location: "all", damage_type: "base", operation: "add", value: 2 }],
        description: label("Aumenta a RD básica em 2 nas localizações protegidas e acrescenta 2 kg e +0,5 CF.", "Adds 2 DR to protected locations, 2 kg and +0.5 CF.") },
      { id: "motion", name: label("Articulação Trabalhada", "Articulated Construction"), icon: "clockwork", tierId: "workshop", points: 2, requires: ["fit"], weight: "-5%",
        description: label("Reduz o peso em mais 5% sobre o peso original.", "Reduces weight by an additional 5% of the original weight.") },
      { id: "lining", name: label("Forro Encantado", "Enchanted Lining"), icon: "aura", tierId: "masterwork", points: 2, requires: ["motion"],
        features: [{ type: "granted_effect", effect_uuid: effect.uuid, effect_name: effect.name,
          effect_img: effect.img, effect_domain: "wearer", lifecycle: "while_equipped" }],
        description: label("O portador recebe +1 de HT enquanto usa a armadura.", "The wearer gains +1 HT while the armor is equipped.") }
    ];
    const nodes = [];
    for (const entry of entries) {
      const source = await Item.create({
        name: entry.name, type: "eqp_modifier", img: `icons/svg/${entry.icon}.svg`, folder: folder.id, ownership,
        system: {
          description: `<p>${entry.description}</p>`, enabled: true, level: 1, points: entry.points, adjustment_schema: 1,
          cost_adjustment: entry.cost ?? "0 CF", cost_factor: entry.cost ? 0.5 : 0, weight_mod: entry.weight ?? "x1",
          cost_adjustment_data: { expression: entry.cost ?? "0 CF", stage: "base" },
          weight_adjustment_data: { expression: entry.weight ?? "x1", stage: entry.weight?.endsWith("%") ? "original" : "final" },
          features_data: Object.fromEntries((entry.features ?? []).map(feature => [entry.id, { ...feature, id: entry.id, label: entry.name, enabled: true }]))
        }
      });
      created.push(source.id);
      const { name, type, img, system } = source.toObject();
      nodes.push({ id: entry.id, tierId: entry.tierId, requires: entry.requires ?? [], level: 1,
        sourceUuid: source.uuid, reward: { name, type, img, system } });
    }
    return await Item.create({
      name: title, type: "talent_tree", img: "icons/svg/shield.svg", folder: folder.id, ownership,
      flags: { gum: { talentDemo: armorDemoId } }, system: {
        scope: "equipment", mode: "points", selfEnroll: false,
        tiers: [{ id: "initial", threshold: 0 }, { id: "workshop", threshold: 1 }, { id: "masterwork", threshold: 3 }], nodes
      }
    });
  } catch (error) {
    if (created.length) await Item.deleteDocuments(created);
    await folder.delete();
    throw error;
  }
}
