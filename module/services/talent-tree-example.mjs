const demoId = "leadership-v1";
let creating;

export function createLeadershipTree() {
  if (!game.user.isGM) return null;
  creating ??= buildLeadershipTree().finally(() => { creating = null; });
  return creating;
}

async function buildLeadershipTree() {
  const existing = game.items.find(item => item.type === "talent_tree" && item.getFlag("gum", "talentDemo") === demoId);
  if (existing) return existing;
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
