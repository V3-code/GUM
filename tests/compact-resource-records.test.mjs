import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const compactSheet = read("module/actor/gurps-compact-actor-sheet.js");
const actorSheet = read("module/actor/gurps-actor-sheet.js");
const template = read("templates/actors/compact-character.hbs");
const styles = read("styles/compact-actor-sheet.css");

test("compact context reuses every prepared combat record and energy reserve", () => {
  assert.match(compactSheet, /context\.compactCombatMeters = context\.preparedCombatMeters \|\| \[\]/);
  assert.match(compactSheet, /Object\.entries\(context\.spellReserves \|\| \{\}\)/);
  assert.match(compactSheet, /Object\.entries\(context\.powerReserves \|\| \{\}\)/);
  assert.match(compactSheet, /context\.hasCompactResources = context\.compactCombatMeters\.length > 0/);
});

test("compact resources render only when present and retain inherited adjustment hooks", () => {
  const resourcesSection = template.slice(
    template.indexOf('<section class="compact-resource-strip"'),
    template.indexOf("{{#if (or compactAttackGroups.length compactAbilities.length)}}")
  );

  assert.match(template, /\{\{#if hasCompactResources\}\}/);
  assert.ok(template.indexOf('class="compact-resource-strip"') < template.indexOf("GUM.CompactSheet.Actions"));
  assert.doesNotMatch(resourcesSection, /<h2|compact-action-subheading/);
  assert.match(template, /class="compact-resource-card compact-combat-meter meter-card"/);
  assert.match(template, /data-meter-id="\{\{entry\.id\}\}"/);
  assert.match(template, /class="adjust-combat-meter" data-adjustment="-1"/);
  assert.match(template, /class="adjust-combat-meter" data-adjustment="1"/);
  assert.match(template, /data-reserve-id="\{\{reserve\.id\}\}" data-reserve-type="\{\{reserve\.reserveType\}\}"/);
  assert.match(template, /class="adjust-energy-reserve" data-adjustment="-1"/);
  assert.match(template, /class="adjust-energy-reserve" data-adjustment="1"/);
  assert.match(actorSheet, /html\.on\("click", "\.adjust-combat-meter"/);
  assert.match(actorSheet, /html\.on\("click", "\.adjust-energy-reserve"/);
  assert.doesNotMatch(resourcesSection, /add-combat-meter|edit-combat-meter|delete-combat-meter/);
  assert.doesNotMatch(resourcesSection, /add-energy-reserve|edit-energy-reserve|delete-energy-reserve/);
});

test("resource cards stay dense and responsive", () => {
  assert.match(styles, /\.compact-resource-grid \{ display: flex; flex-wrap: wrap;/);
  assert.match(styles, /\.compact-resource-card \{[^}]*flex: 0 1 230px;[^}]*width: min\(230px, 100%\);[^}]*min-height: 32px;/);
  assert.match(styles, /\.compact-resource-controls \{ display: grid; grid-template-columns: 18px auto 18px;[^}]*gap: 4px;/);
  assert.match(template, /class="compact-resource-value"><strong>\{\{entry\.meter\.current\}\}<\/strong><small>\/\{\{entry\.meter\.max\}\}<\/small><\/span>/);
  assert.match(styles, /\.compact-resource-controls button \{[^}]*border: 0;[^}]*background: transparent;/);
});
