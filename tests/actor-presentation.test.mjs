import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTOR_PRESENTATIONS,
  ACTOR_SHEET_CLASSES,
  actorPresentationForSheetClass,
  applyActorPresentationData,
  resolveActorPresentation
} from "../module/utils/actor-presentation.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const main = read("scripts/main.js");
const importer = read("module/apps/importers.js");
const ptBr = JSON.parse(read("lang/pt-BR.json"));
const en = JSON.parse(read("lang/en.json"));

test("actor presentation maps semantic modes to stable Foundry sheet identifiers", () => {
  assert.equal(ACTOR_SHEET_CLASSES.standard, "gum.GurpsActorSheet");
  assert.equal(ACTOR_SHEET_CLASSES.compact, "gum.GurpsCompactActorSheet");
  assert.equal(actorPresentationForSheetClass(ACTOR_SHEET_CLASSES.compact), ACTOR_PRESENTATIONS.COMPACT);
  assert.equal(actorPresentationForSheetClass(ACTOR_SHEET_CLASSES.standard), ACTOR_PRESENTATIONS.STANDARD);
  assert.equal(actorPresentationForSheetClass("module.UnknownSheet"), null);
});

test("semantic presentation is written alongside the native persistent sheet choice", () => {
  const data = applyActorPresentationData({ name: "Ogro" }, "compact");
  assert.equal(data.flags.gum.actorPresentation, "compact");
  assert.equal(data.flags.core.sheetClass, "gum.GurpsCompactActorSheet");
  assert.equal(resolveActorPresentation(data), "compact");
  assert.equal(resolveActorPresentation({ flags: { core: { sheetClass: "gum.GurpsCompactActorSheet" } } }), "compact");
  assert.equal(resolveActorPresentation({}), "standard");
});

test("actor lifecycle synchronizes manual sheet choices and restores compendium presentation", () => {
  assert.match(main, /Hooks\.on\("preCreateActor"[\s\S]*actorPresentationForSheetClass\(requestedSheetClass\)[\s\S]*applyActorPresentationData\(\{\}, presentation\)/);
  assert.match(main, /Hooks\.on\("preUpdateActor"[\s\S]*flags\.core\.sheetClass[\s\S]*flags\.gum\.actorPresentation/);
  assert.match(main, /actorPresentationForSheetClass\(changedValue\("flags\.core\.sheetClass"\)\)/);
});

test("new GCS actors can choose compact presentation while existing actors retain theirs", () => {
  assert.match(importer, /async function chooseGCSActorPresentation\(\)/);
  assert.match(importer, /export async function importFromGCS\(\{ actor = null, presentation = null \} = \{\}\)/);
  assert.match(importer, /const selectedPresentation = actor\s*\? null\s*:\s*normalizeActorPresentation\(presentation\) \?\? await chooseGCSActorPresentation\(\)/);
  assert.match(importer, /applyActorPresentationData\(actorData, selectedPresentation\);\s*const created = await Actor\.create\(actorData\)/);
  assert.match(importer, /applyActorPresentationData\(actorData, resolveActorPresentation\(actorData\)\)/);
});

test("actor presentation import copy is localized", () => {
  for (const key of ["Standard", "Compact", "ImportTitle", "ImportHint", "StandardHint", "CompactHint", "Continue"]) {
    assert.equal(typeof ptBr[`GUM.ActorPresentation.${key}`], "string");
    assert.equal(typeof en[`GUM.ActorPresentation.${key}`], "string");
  }
});
