import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const actorSheet = read("module/actor/gurps-actor-sheet.js");
const compactSheet = read("module/actor/gurps-compact-actor-sheet.js");
const main = read("scripts/main.js");
const template = read("templates/actors/compact-character.hbs");
const styles = read("styles/compact-actor-sheet.css");
const manifest = JSON.parse(read("system.json"));
const ptBr = JSON.parse(read("lang/pt-BR.json"));
const en = JSON.parse(read("lang/en.json"));

test("compact sheet is optional and does not replace the complete default", () => {
  assert.match(compactSheet, /export class GurpsCompactActorSheet extends GurpsActorSheet/);
  assert.match(compactSheet, /templates\/actors\/compact-character\.hbs/);
  assert.match(compactSheet, /width: 740/);
  assert.match(compactSheet, /height: 460/);
  assert.match(compactSheet, /minHeight: 460/);
  assert.match(main, /registerSheet\("gum", GurpsActorSheet, \{\s*types: \["character"\], makeDefault: true/s);
  assert.match(main, /registerSheet\("gum", GurpsCompactActorSheet, \{\s*types: \["character"\],\s*makeDefault: false/s);
  assert.ok(manifest.styles.includes("styles/compact-actor-sheet.css"));
});

test("compact sheet keeps one persistent sidebar and five icon-only primary views", () => {
  assert.equal((template.match(/data-tab="general"/g) || []).length, 2);
  assert.equal((template.match(/data-tab="skills"/g) || []).length, 2);
  assert.equal((template.match(/data-tab="equipment"/g) || []).length, 2);
  assert.equal((template.match(/data-tab="info"/g) || []).length, 2);
  assert.equal((template.match(/data-tab="conditions"/g) || []).length, 2);
  assert.equal((template.match(/class="item" data-tab=/g) || []).length, 5);
  assert.equal((template.match(/class="item" data-tab="[^"]+" title="\{\{localize/g) || []).length, 5);
  const tabsMarkup = template.slice(template.indexOf('class="compact-sheet-tabs'), template.indexOf("</nav>"));
  assert.doesNotMatch(tabsMarkup, /<span/);
  assert.match(template, /class="compact-sidebar"/);
  assert.match(template, /compactAttributeRows/);
  assert.match(template, /compact-rd-map/);
  assert.match(styles, /grid-template-columns: clamp\(200px, 25%, 230px\) minmax\(0, 1fr\)/);
  assert.match(styles, /box-shadow: inset 0 1px 0 #ffffff0a/);
  assert.match(styles, /\.compact-header-portrait \{[^}]*object-fit: cover;[^}]*object-position: center top;/s);
  assert.match(styles, /\.compact-sheet-body > \.tab:not\(\.active\) \{ display: none !important; \}/);
});

test("sidebar follows the operational reading order and explains final attribute values", () => {
  const positions = [
    "compact-attribute-table",
    "compact-movement-stats",
    "compact-damage-stats",
    "compact-resources",
    "compact-active-defenses",
    "compact-rd-details"
  ].map(marker => template.indexOf(marker));
  assert.ok(positions.every(position => position >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.match(template, /<small>\{\{attribute\.breakdown\}\}<\/small>/);
  assert.match(compactSheet, /AttributeBreakdown/);
  assert.doesNotMatch(template, /compact-senses-divider/);
  assert.match(template, /GUM\.CompactSheet\.BasicLiftAbbrev/);
});

test("general view separates equipped attacks, abilities and traits from the skills workspace", () => {
  assert.match(actorSheet, /context\.attackGroups = equipmentAttackGroups/);
  assert.match(actorSheet, /item\.system\.container_children = byParent\.get\(item\.id\) \|\| \[\]/);
  assert.match(actorSheet, /if \(!item \|\| visited\.has\(item\.id\)\) return/);
  assert.match(compactSheet, /context\.compactAbilities/);
  assert.match(compactSheet, /orderedAttacks\.unshift\(orderedAttacks\.splice\(selectedIndex, 1\)\[0\]\)/);
  assert.match(compactSheet, /primaryAttack: prepareAttack\(orderedAttacks\[0\]\)/);
  assert.match(compactSheet, /additionalAttacks: orderedAttacks\.slice\(1\)\.map\(prepareAttack\)/);
  assert.match(template, /class="compact-attack-group gum-details/);
  assert.match(template, /data-group-id="\{\{group\.stateId\}\}"/);
  assert.match(template, /group\.primaryAttack\.final_parry/);
  assert.match(template, /group\.primaryAttack\.final_block/);
  assert.match(template, /group\.additionalAttacks/);
  assert.match(styles, /\.compact-attack-metrics \{ display: flex;/);
  assert.match(template, /class="compact-ability-card item is-spell"/);
  assert.match(template, /class="compact-ability-card item is-power"/);
  assert.match(compactSheet, /context\.compactSpells = context\.compactAbilities\.filter/);
  assert.match(compactSheet, /context\.compactPowers = context\.compactAbilities\.filter/);
  assert.match(compactSheet, /item\.type === "spell"\)/);
  assert.match(compactSheet, /item\.type === "power"\)/);
  assert.match(compactSheet, /\]\.filter\(item => item\.system\?\.favorite_in_combat === true\)/);
  assert.match(compactSheet, /favorite: item\.system\?\.favorite_in_combat === true/);
  assert.match(compactSheet, /Number\(b\.favorite\) - Number\(a\.favorite\)/);
  assert.match(styles, /-webkit-line-clamp: 1/);
  assert.match(template, /data-attack-id="\{\{attack\.id\}\}"/);
  assert.match(template, /data-type="\{\{ability\.type\}\}"/);
  assert.match(template, /class="compact-trait item/);
  assert.match(template, /class="compact-skill item/);
  for (const collection of ["compactEquipment.favorites", "compactTraits"]) {
    assert.ok(template.includes(`{{#if ${collection}.length}}`), `missing conditional section for ${collection}`);
  }
  assert.match(template, /\{\{#if \(or compactAttackGroups\.length compactAbilities\.length\)\}\}/);
  const generalOrder = [
    "GUM.CompactSheet.Actions",
    "GUM.CompactSheet.Attacks",
    "GUM.CompactSheet.SpellsAndPowers",
    "GUM.CompactSheet.Traits",
    "GUM.CompactSheet.QuickAccess"
  ].map(marker => template.indexOf(marker));
  assert.ok(generalOrder.every(position => position >= 0));
  assert.deepEqual(generalOrder, [...generalOrder].sort((a, b) => a - b));
  const generalTab = template.slice(template.indexOf('class="tab compact-general-tab"'), template.indexOf('class="tab compact-skills-tab"'));
  assert.doesNotMatch(generalTab, /compact-skill-list/);
  assert.match(template, /class="tab compact-skills-tab"[^>]*data-tab="skills"/);
  assert.match(template, /compact-skills-tab[\s\S]*?compactSkills\.length[\s\S]*?NoSkills/);
  assert.match(template, /compact-skill-favorite \{\{#if skill\.favorite\}\}is-active/);
  assert.doesNotMatch(template, /\{\{skill\.name\}\}<\/button><span>—<\/span>/);
  assert.match(template, /aria-pressed="\{\{#if skill\.favorite\}\}true/);
  assert.match(compactSheet, /html\.on\("click", "\.compact-skill-favorite"/);
  assert.ok(template.indexOf("compactEquipment.all") > template.indexOf('class="tab compact-equipment-tab"'));
  assert.ok(template.indexOf("compactEquipment.all") < template.indexOf('class="tab compact-info-tab '));
});

test("active defenses mirror one selectable attack mode and RD collapses to torso", () => {
  assert.match(template, /class="compact-active-defenses"/);
  assert.match(template, /compactDefenseMode\.parry/);
  assert.match(template, /compactDefenseMode\.block/);
  assert.equal((template.match(/compact-defense-source-select/g) || []).length, 2);
  assert.doesNotMatch(template, /compact-attack-chevron/);
  assert.doesNotMatch(styles, /\.compact-attack-chevron/);
  assert.match(template, /compact-attack-mode-name[\s\S]*compact-attack-metrics[\s\S]*compact-defense-source-select/);
  assert.match(template, /role="checkbox"/);
  assert.doesNotMatch(template, /fa-shield-halved/);
  assert.match(styles, /\.compact-defense-source-select \{[^}]*border-radius: 50%/);
  assert.doesNotMatch(styles, /content: "✓"/);
  assert.match(template, /compact-attack-more/);
  assert.match(template, /fa-layer-group compact-attack-more/);
  assert.doesNotMatch(template, />⋯<\/span>/);
  assert.doesNotMatch(template, /class="compact-attack-count"/);
  assert.match(compactSheet, /eligibleDefenseRecords\[0\] \|\| null/);
  assert.match(compactSheet, /this\._compactDefenseSelection/);
  assert.match(compactSheet, /html\.on\("click", "\.compact-defense-source-select"/);
  assert.match(template, /<details class="compact-rd-details"/);
  assert.match(template, /collapsibleState "compact-rd-map" collapsedData/);
  assert.match(template, /compactBodyMap\.coreNode\.value/);
  assert.match(styles, /\.compact-active-defenses \{ display: grid; grid-template-columns: repeat\(3/);
  assert.match(styles, /\.compact-rd-details\[open\]/);
});

test("equipment view is unified, searchable and keeps favorites separate from consumption", () => {
  assert.match(compactSheet, /context\.compactEquipment\.all = \[/);
  assert.match(compactSheet, /context\.compactEquipment\.favorites = context\.compactEquipment\.all\.filter/);
  assert.match(compactSheet, /favorite: item\.system\?\.favorite_in_combat === true/);
  assert.match(compactSheet, /canConsume: item\.system\?\.is_consumable === true \|\| usesCharges/);
  assert.match(template, /compactEquipment\.favorites/);
  assert.match(template, /compactEquipment\.all/);
  assert.match(template, /class="compact-equipment-search"/);
  assert.equal((template.match(/<button type="button" class="compact-equipment-filter/g) || []).length, 4);
  assert.match(template, /\{\{#if equipment\.canConsume\}\}<button type="button" class="item-consume-use/);
  assert.match(compactSheet, /applyEquipmentFilter/);
  assert.match(compactSheet, /system\.favorite_in_combat/);
  assert.ok(template.indexOf("compactEquipment.favorites") < template.indexOf('class="tab compact-equipment-tab"'));
});

test("compact items expose subtle switches only for manual state-effect groups", () => {
  assert.match(compactSheet, /getStateEffectGroups, isManualStateEffectMode, isStateEffectGroupDesired/);
  assert.match(compactSheet, /const prepareStateControls = item => getStateEffectGroups\(item\)/);
  assert.match(compactSheet, /\.filter\(group => isManualStateEffectMode\(group\.mode\)\)/);
  assert.match(compactSheet, /stateControls: prepareStateControls\(item\)/);
  assert.ok((template.match(/compact-state-toggle item-toggle-state-effect-group/g) || []).length >= 6);
  assert.match(template, /data-group-id="\{\{state\.id\}\}"/);
  assert.match(template, /role="switch"/);
  assert.match(template, /compact-defense-source-select[\s\S]*?compact-state-controls/);
  assert.match(template, /compact-entry-description compact-rich-text[\s\S]*?trait\.stateControls/);
  assert.match(styles, /\.compact-attack-summary > \.compact-state-controls \{ grid-column: 4; justify-self: end; \}/);
  assert.match(styles, /\.compact-state-controls \{[^}]*margin-left: auto/);
  assert.match(actorSheet, /html\.find\('\.item-toggle-state-effect-group'\)\.click/);
  assert.match(actorSheet, /game\.gum\.setStateEffectGroupActive/);
  assert.match(styles, /\.compact-state-toggle/);
  assert.match(styles, /\.compact-state-toggle\.is-active/);
  assert.doesNotMatch(template, /compact-item-activate/);
  assert.doesNotMatch(compactSheet, /applyUseEventEffects\(item, this\.actor, "activate"/);
});

test("compact item presentations omit item artwork to preserve density", () => {
  for (const binding of ["group.img", "ability.img", "trait.img", "skill.img", "equipment.img"]) {
    assert.ok(!template.includes(`{{${binding}}}`), `unexpected image binding ${binding}`);
  }
  assert.doesNotMatch(template, /compact-item-icon/);
  assert.doesNotMatch(styles, /\.compact-item-icon/);
});

test("info editor and compact temporary/permanent conditions keep their interaction hooks", () => {
  for (const selector of ["toggle-editor", "save-description", "cancel-description", "effect-toggle", "effect-quick-view"]) {
    assert.ok(template.includes(selector), `missing ${selector}`);
  }
  assert.match(template, /target="system\.details\.backstory"/);
  assert.equal((template.match(/data-action="delete-effect"/g) || []).length, 2);
  assert.match(template, /\{\{#if temporaryEffects\.length\}\}/);
  assert.match(template, /\{\{#if permanentEffects\.length\}\}/);
  assert.match(template, /GUM\.Conditions\.NoActiveEffects/);
  assert.equal((template.match(/class="compact-condition-list"/g) || []).length, 2);
  assert.match(styles, /\.compact-condition-list \{ display: flex; flex-wrap: wrap;/);
  assert.match(styles, /\.compact-condition \{ flex: 1 1 220px; max-width: 300px;/);
  assert.doesNotMatch(template, /installedConditions/);
  assert.doesNotMatch(template, /manual-override-toggle/);
  assert.doesNotMatch(template, /compact-condition[^>]*>[\s\S]*?<img/);
  assert.match(compactSheet, /context\.compactConditionCount = \(context\.temporaryEffects\?\.length \|\| 0\)\s*\+ \(context\.permanentEffects\?\.length \|\| 0\);/s);
  assert.match(compactSheet, /\.compact-sheet-body > \.tab\[data-tab=/);
  assert.match(compactSheet, /this\._compactActiveTab = tab/);
});

test("compact sheet visible copy is localized in both supported languages", () => {
  const keys = [...template.matchAll(/localize\s+["']([^"']+)/g)].map(match => match[1]);
  for (const key of new Set(keys)) {
    assert.ok(key in ptBr, `missing pt-BR localization: ${key}`);
    assert.ok(key in en, `missing English localization: ${key}`);
  }
});
