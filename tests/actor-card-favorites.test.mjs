import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const actorSheet = read("module/actor/gurps-actor-sheet.js");
const styles = read("styles/styles.css");
const ptBr = JSON.parse(read("lang/pt-BR.json"));
const en = JSON.parse(read("lang/en.json"));

test("standard actor cards expose one shared favorite control for actionable item types", () => {
  assert.match(actorSheet, /const favoriteItemTypes = new Set\(\['advantage', 'disadvantage', 'skill', 'spell', 'power', 'equipment'\]\)/);
  assert.match(actorSheet, /html\.find\('\.item\[data-item-id\]'\)\.each/);
  assert.match(actorSheet, /controls\.find\('\.item-toggle-favorite'\)\.length/);
  assert.match(actorSheet, /const actionMenu = controls\.children\('\.gum-action-menu'\)\.first\(\)/);
  assert.match(actorSheet, /if \(actionMenu\.length\) actionMenu\.before\(button\)/);
  assert.match(actorSheet, /else controls\.append\(button\)/);
  assert.match(actorSheet, /favorite \? 'fas' : 'far'/);
  assert.doesNotMatch(actorSheet, /favoriteItemTypes = new Set\([^\n]*(?:'effect'|'condition'|'modifier'|'money_source')/);
});

test("favorite controls update the canonical item field and remain accessible", () => {
  assert.match(actorSheet, /html\.on\('click', '\.item-toggle-favorite'/);
  assert.match(actorSheet, /'system\.favorite_in_combat': item\.system\?\.favorite_in_combat !== true/);
  assert.match(actorSheet, /\.attr\('aria-pressed', String\(favorite\)\)/);
  assert.match(actorSheet, /GUM\.Favorites\.Remove/);
  assert.match(actorSheet, /GUM\.Favorites\.Add/);
  assert.equal(ptBr["GUM.Favorites.Add"], "Adicionar aos favoritos");
  assert.equal(ptBr["GUM.Favorites.Remove"], "Remover dos favoritos");
  assert.equal(en["GUM.Favorites.Add"], "Add to favorites");
  assert.equal(en["GUM.Favorites.Remove"], "Remove from favorites");
});

test("favorite stars fit card footers including spell and power cards", () => {
  assert.match(styles, /magic-card__main \{[\s\S]*grid-template-columns:28px minmax\(120px,1fr\) 34px minmax\(58px,78px\) 18px auto;/);
  assert.match(styles, /magic-card__controls \{ width:auto; min-width:18px; margin:0; gap:3px; \}/);
  assert.match(styles, /\.item-controls \.item-toggle-favorite \{[\s\S]*border-radius: 50%;/);
  assert.match(styles, /\.item-toggle-favorite \+ \.gum-action-menu \{ margin-left: 0 !important; \}/);
  assert.match(styles, /\.item-toggle-favorite\.is-active \{ color: #e1b875; \}/);
});
