import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = readFileSync(new URL("../templates/apps/attack-editor.hbs", import.meta.url), "utf8");
const editor = readFileSync(new URL("../module/apps/attack-editor.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/attack-editor.css", import.meta.url), "utf8");

test("damage groups open the primary damage initially and retain configured summaries", () => {
  assert.ok(template.includes('details class="attack-editor-damage"'));
  assert.ok(template.includes('or primary open'));
  assert.ok(editor.indexOf('field("armor_divisor"') < editor.indexOf('field("damage_scaling"'));
  assert.ok(editor.includes('prefix: "follow_up_damage."'));
  assert.ok(editor.includes('prefix: "fragmentation_damage."'));
  assert.ok(template.includes('class="attack-editor-damage-summary"'));
});

test("attack editor keeps actions outside its scroll area and adapts field widths", () => {
  assert.ok(styles.includes('grid-template-rows: minmax(0, 1fr) auto;'));
  assert.match(styles, /\.attack-editor-tab-panel\s*\{[^}]*height: 100%;[^}]*overflow-y: auto;/);
  assert.ok(styles.includes('overflow-y: auto;'));
  assert.ok(styles.includes('@container (max-width: 370px)'));
  assert.ok(template.includes('role="tablist"'));
  assert.ok(template.includes('data-attack-panel="damage" hidden'));
  assert.ok(template.includes('aria-live="polite"'));
});
