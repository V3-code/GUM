import { resolveAttackDamageDisplay } from "../utils/attack-damage-display.mjs";
import { attackDefenseConfiguration } from "../utils/attack-defense.mjs";
import { collectSkillLinkCandidates, normalizeSkillLinkSearch } from "../utils/skill-link.mjs";
import { appendRollReference } from "../utils/roll-reference-resolver.mjs";
import { resolveEquipment } from "../utils/equipment-resolution.mjs";
import { EffectBrowser } from "./effect-browser.js";

const TEMPLATE = "systems/gum/templates/apps/attack-editor.hbs";
const EFFECT_TEMPLATE = "systems/gum/templates/apps/attack-editor-effect.hbs";
const SKILL_TEMPLATE = "systems/gum/templates/apps/attack-skill-picker.hbs";
const t = key => game.i18n.localize(`GUM.AttackEditor.${key}`);

function resizeSkillField(form) {
    const input = form.querySelector("textarea[data-attack-field='skill_name']");
    if (!input || !input.getClientRects().length) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(112, input.scrollHeight + 2)}px`;
}

function updateDamageSummaries(form, attack) {
    for (const group of form.querySelectorAll("[data-damage-prefix]")) {
        const damage = group.dataset.damagePrefix
            ? foundry.utils.getProperty(attack, group.dataset.damagePrefix.slice(0, -1)) || {}
            : { formula: attack.damage_formula, type: attack.damage_type, nature: attack.damage_nature, armor_divisor: attack.armor_divisor };
        const divisor = damage.armor_divisor;
        const parts = [damage.formula, divisor && Number(divisor) !== 1 ? `(${divisor})` : "", damage.type, damage.nature];
        const text = parts.filter(value => String(value ?? "").trim()).join(" ");
        const summary = group.querySelector(".attack-editor-damage-summary");
        summary.textContent = text || t("unconfigured");
        summary.classList.toggle("is-empty", !text);
    }
}

function activateAttackTab(form, tab) {
    for (const button of form.querySelectorAll("[data-attack-tab]")) {
        const selected = button.dataset.attackTab === tab;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
    }
    for (const panel of form.querySelectorAll("[data-attack-panel]")) {
        panel.hidden = panel.dataset.attackPanel !== tab;
    }
    resizeSkillField(form);
}

// Dialog V1 closes immediately after a callback. Keep validation and failed saves editable.
class AttackEditorDialog extends Dialog {
    async submit(button, event) {
        if (this._saving) return;
        this._saving = true;
        try {
            const result = await button.callback?.call(this, this.element, event);
            if (result !== false) await this.close();
        } catch (error) {
            console.error("GUM | Could not save attack mode", error);
            ui.notifications.error(error.message);
        } finally {
            this._saving = false;
        }
    }
}

export async function openAttackEditor(item, { attackType, attackId, attackData, isEdit = false }) {
    const original = foundry.utils.deepClone(attackData);
    const draft = foundry.utils.deepClone(attackData);
    const collection = `${attackType}_attacks`;
    const basePath = `system.${collection}.${attackId}`;
    const effects = Object.fromEntries(Object.entries(foundry.utils.deepClone(draft.onDamageEffects || {})).filter(([, effect]) => effect));
    const defenses = attackType === "melee" ? ["parry", "block"].map(type => {
        const config = attackDefenseConfiguration(draft, type);
        draft[`${type}_mode`] = config.mode;
        draft[type] = config.value;
        return {
            type, label: t(type), value: config.value,
            modes: ["unavailable", "calculated", "fixed", ...(config.imported || config.mode === "imported" ? ["imported"] : [])]
                .map(mode => ({ value: mode, label: t(mode), selected: config.mode === mode })),
            imported: config.imported
        };
    }) : [];
    const field = (path, label, type = "text") => ({ path, label: t(label), type, value: foundry.utils.getProperty(draft, path) ?? "" });
    const statistics = attackType === "melee"
        ? [field("reach", "reach"), field("min_strength", "minStrength")]
        : [field("min_strength", "minStrength")];
    const rangedStatistics = [field("accuracy", "accuracy"), field("range", "range"), field("rof", "rof"), field("shots", "shots"), field("rcl", "rcl"), field("mag", "mag")];
    const groupsValue = Array.isArray(draft.groups) ? draft.groups.join(", ") : String(draft.groups || draft.tags || "");
    const damageGroups = [
        { key: "main", prefix: "", label: t("main"), formula: draft.damage_formula },
        { key: "follow_up", prefix: "follow_up_damage.", label: t("followUp"), formula: draft.follow_up_damage?.formula },
        { key: "fragmentation", prefix: "fragmentation_damage.", label: t("fragmentation"), formula: draft.fragmentation_damage?.formula }
    ].map(group => ({
        ...group, primary: group.key === "main", open: Boolean(group.formula),
        fields: group.key === "main"
            ? [field("damage_formula", "formula"), field("damage_type", "damageType"), field("damage_nature", "nature"), field("armor_divisor", "divisor", "number"), field("damage_scaling", "scaling")]
            : [field(`${group.prefix}formula`, "formula"), field(`${group.prefix}type`, "damageType"), field(`${group.prefix}nature`, "nature"), field(`${group.prefix}armor_divisor`, "divisor", "number"), field(`${group.prefix}scaling`, "scaling")]
    }));
    await loadTemplates([EFFECT_TEMPLATE]);
    const content = await renderTemplate(TEMPLATE, {
        draft, defenses, statistics, rangedStatistics, damageGroups, groupsValue, melee: attackType === "melee", hasActor: Boolean(item.actor),
        skillListId: `attack-skills-${item.id}-${attackId}`, effects: Object.entries(effects).map(([id, effect]) => ({ ...effect, effectUuid: effect.effectUuid || effect.uuid || "", id, minInjury: effect.minInjury ?? 0, activationChance: effect.activationChance ?? 100 })),
    });
    let previewTimer;
    let resizeObserver;
    let dialog;
    let skillPicker;
    let openingSkillPicker = false;
    const collect = form => {
        const result = foundry.utils.deepClone(draft);
        for (const input of form.querySelectorAll("[data-attack-field]")) {
            const value = input.type === "checkbox" ? input.checked
                : input.type === "number" ? (input.value === "" ? null : Number(input.value)) : input.value;
            foundry.utils.setProperty(result, input.dataset.attackField, value);
        }
        if (Array.isArray(draft.groups) && result.groups === groupsValue) result.groups = foundry.utils.deepClone(draft.groups);
        if (draft.tags && typeof result.groups === "string" && result.groups !== groupsValue) result.tags = result.groups;
        result.onDamageEffects = foundry.utils.deepClone(effects);
        for (const { type } of defenses) {
            result[`${type}_default`] = result[`${type}_mode`] === "imported"
                ? original[`${type}_default`] === true : result[`${type}_mode`] === "calculated";
            if (result[`${type}_mode`] === "fixed") result[`${type}_fixed`] = result[type];
            if (result[`${type}_mode`] === "calculated") result[`${type}_adjustment`] = result[type];
        }
        return result;
    };
    const preview = form => {
        const current = collect(form);
        updateDamageSummaries(form, current);
        for (const row of form.querySelectorAll("[data-defense-row]")) {
            const mode = current[`${row.dataset.defenseRow}_mode`];
            row.querySelector("[data-defense-value]").hidden = !["fixed", "calculated"].includes(mode);
            row.querySelector("input").disabled = !["fixed", "calculated"].includes(mode);
            row.querySelector("[data-defense-value-label]").textContent = t(mode === "calculated" ? "adjustmentShort" : "fixedValueShort");
        }
        if (!item.actor) return;
        const output = form.querySelector(".attack-editor-preview");
        try {
            const items = item.actor.toObject().items;
            const sourceItem = items.find(entry => entry._id === item.id);
            sourceItem.system[collection] ||= {};
            sourceItem.system[collection][attackId] = current;
            const actor = item.actor.clone({ items }, { keepId: true, save: false });
            const resolvedItem = actor.items.get(item.id);
            const attack = resolvedItem.system[collection][attackId];
            const damage = attack.effective_damage?.main;
            const parts = [t("nh") + " " + (attack.final_nh ?? "—"), t("main") + " " + (damage?.formula || "—") + " " + (damage?.type || "")];
            for (const [slot, label] of [["follow_up", "followUp"], ["fragmentation", "fragmentation"]]) {
                const secondary = attack.effective_damage?.[slot];
                if (secondary?.formula) parts.push(t(label) + " " + resolveAttackDamageDisplay(secondary.formula, actor.system.attributes) + " " + (secondary.type || ""));
            }
            if (attackType === "melee") parts.push(t("parry") + " " + (attack.final_parry ?? "—"), t("block") + " " + (attack.final_block ?? "—"));
            output.textContent = parts.join(" · ");
            const resolution = resolvedItem.system.equipmentResolution || resolveEquipment(sourceItem.system);
            const sources = [...new Set(resolution.steps.filter(step => step.attackId === attackId).map(step => step.sourceName))];
            form.querySelector(".attack-editor-sources").textContent = sources.length ? t("modifiedBy") + " " + sources.join(", ") : "";
        } catch (error) {
            console.error("GUM | Attack editor preview failed", error);
            output.textContent = t("previewUnavailable");
        }
    };
    dialog = new AttackEditorDialog({
        title: t(isEdit ? "editTitle" : "createTitle"), content,
        buttons: {
            cancel: { label: t("cancel") },
            save: {
                label: t("save"),
                callback: async html => {
                    const form = html.find("form")[0];
                    form.querySelector(".attack-editor-tag-input")?.dispatchEvent(new Event("change", { bubbles: true }));
                    for (const input of form.querySelectorAll("[data-effect-field]")) {
                        const id = input.closest("[data-effect-id]").dataset.effectId;
                        effects[id][input.dataset.effectField] = input.type === "number" ? Number(input.value) : input.value.trim();
                    }
                    for (const input of form.querySelectorAll('[data-effect-field="effectUuid"]')) {
                        const uuid = input.value.trim();
                        const id = input.closest("[data-effect-id]").dataset.effectId;
                        const previous = original.onDamageEffects?.[id];
                        if (uuid === (previous?.effectUuid || previous?.uuid)) continue;
                        let document;
                        try { document = uuid ? await fromUuid(uuid) : null; } catch { document = null; }
                        input.setCustomValidity(document?.type === "effect" ? "" : t("invalidEffectUuid"));
                        if (document?.type === "effect") {
                            if (document.name) effects[id].name = document.name;
                            if (document.img) effects[id].img = document.img;
                        }
                    }
                    const invalid = form.querySelector(":invalid");
                    if (invalid) {
                        activateAttackTab(form, invalid.closest("[data-attack-panel]").dataset.attackPanel);
                        for (const details of form.querySelectorAll("details")) {
                            if (details.contains(invalid)) details.open = true;
                        }
                        invalid.reportValidity();
                        return false;
                    }
                    if (!form.reportValidity()) return false;
                    const current = collect(form);
                    const updates = {};
                    for (const [key, value] of Object.entries(current)) {
                        if (isEdit && key === "onDamageEffects") continue;
                        if (!isEdit || JSON.stringify(value) !== JSON.stringify(original[key])) updates[`${basePath}.${key}`] = value;
                    }
                    if (isEdit) {
                        for (const [id, effect] of Object.entries(effects)) {
                            if (JSON.stringify(effect) !== JSON.stringify(original.onDamageEffects?.[id])) updates[`${basePath}.onDamageEffects.${id}`] = effect;
                        }
                    }
                    for (const id of Object.keys(original.onDamageEffects || {})) {
                        if (!Object.hasOwn(effects, id)) updates[`${basePath}.onDamageEffects.-=${id}`] = null;
                    }
                    if (Object.keys(updates).length) await item.update(updates);
                }
            }
        },
        default: "save",
        close: () => {
            clearTimeout(previewTimer);
            resizeObserver?.disconnect();
            skillPicker?.close();
        },
        render: html => {
            const form = html.find("form")[0];
            const groupsInput = form.querySelector('[data-attack-field="groups"]');
            const tagInput = form.querySelector(".attack-editor-tag-input");
            const tags = form.querySelector(".attack-editor-tags");
            if (groupsInput && tagInput && tags) {
                let groups = groupsValue.split(",").map(value => value.trim()).filter(Boolean);
                const renderTags = () => {
                    tags.replaceChildren();
                    for (const group of groups) {
                        const tag = document.createElement("span");
                        tag.className = "attack-editor-tag";
                        const name = document.createElement("span");
                        name.textContent = group;
                        const remove = document.createElement("button");
                        remove.type = "button";
                        remove.textContent = "×";
                        remove.setAttribute("aria-label", `${t("removeGroup")} ${group}`);
                        remove.addEventListener("click", () => {
                            groups = groups.filter(value => value !== group);
                            groupsInput.value = groups.join(", ");
                            renderTags();
                            preview(form);
                        });
                        tag.append(name, remove);
                        tags.append(tag);
                    }
                };
                const commitTags = () => {
                    const added = tagInput.value.split(",").map(value => value.trim()).filter(Boolean);
                    if (!added.length) return;
                    for (const value of added) {
                        if (!groups.some(group => group.toLocaleLowerCase() === value.toLocaleLowerCase())) groups.push(value);
                    }
                    groupsInput.value = groups.join(", ");
                    tagInput.value = "";
                    renderTags();
                    preview(form);
                };
                tagInput.addEventListener("change", commitTags);
                tagInput.addEventListener("blur", commitTags);
                tagInput.addEventListener("keydown", event => {
                    if ([",", "Enter"].includes(event.key)) {
                        event.preventDefault();
                        event.stopPropagation();
                        commitTags();
                    }
                });
                renderTags();
            }
            html.on("click", "[data-attack-toggle]", event => {
                const button = event.currentTarget;
                const input = form.querySelector(`[data-attack-field="${button.dataset.attackToggle}"]`);
                input.checked = !input.checked;
                button.setAttribute("aria-pressed", String(input.checked));
                preview(form);
            });
            html.on("click", ".attack-editor-search-skill", async () => {
                if (!item.actor || openingSkillPicker) return;
                if (skillPicker?.rendered) return skillPicker.bringToTop();
                openingSkillPicker = true;
                try {
                    const input = form.querySelector('[data-attack-field="skill_name"]');
                    const skills = collectSkillLinkCandidates(item.actor.items, { currentValue: input.value });
                    const content = await renderTemplate(SKILL_TEMPLATE, { skills });
                    if (!dialog.rendered) return;
                    const applySkill = (pickerHtml, append) => {
                        const pickerForm = pickerHtml.find("form")[0];
                        const selected = pickerForm.querySelector('input[name="attack-skill"]:checked');
                        if (!selected) {
                            ui.notifications.warn(game.i18n.localize("GUM.SkillLink.SelectRequired"));
                            return false;
                        }
                        const skill = skills[Number(selected.value)];
                        if (!skill || !dialog.rendered) return;
                        input.value = append ? appendRollReference(input.value, skill.displayName) : skill.displayName;
                        resizeSkillField(form);
                        preview(form);
                    };
                    const hasReference = Boolean(input.value.trim());
                    skillPicker = new AttackEditorDialog({
                        title: t("searchSkill"),
                        content,
                        buttons: {
                            cancel: { label: t("cancel") },
                            ...(hasReference ? {
                                replace: {
                                    label: t("replaceReference"),
                                    callback: pickerHtml => applySkill(pickerHtml, false)
                                }
                            } : {}),
                            select: {
                                label: t(hasReference ? "addReference" : "useReference"),
                                callback: pickerHtml => applySkill(pickerHtml, true)
                            }
                        },
                        default: "select",
                        close: () => {
                            if (dialog.rendered) form.querySelector(".attack-editor-search-skill").focus();
                        },
                        render: pickerHtml => {
                            const pickerForm = pickerHtml.find("form")[0];
                            pickerHtml.on("input", ".attack-editor-skill-query", event => {
                                const query = normalizeSkillLinkSearch(event.currentTarget.value);
                                let visible = 0;
                                for (const option of pickerForm.querySelectorAll("[data-skill-search]")) {
                                    option.hidden = !option.dataset.skillSearch.includes(query);
                                    if (!option.hidden) visible++;
                                }
                                pickerForm.querySelector(".attack-skill-picker-empty").hidden = visible > 0;
                            });
                            pickerHtml.on("keydown", ".attack-editor-skill-query", event => {
                                if (event.key !== "Enter") return;
                                event.preventDefault();
                                event.stopPropagation();
                            });
                            pickerForm.querySelector(".attack-editor-skill-query").focus();
                        }
                    }, { classes: ["dialog", "gum", "gum-attack-editor", "gum-attack-skill-dialog"], width: 510, height: 430, resizable: true });
                    skillPicker.render(true);
                } finally {
                    openingSkillPicker = false;
                }
            });
            html.on("click", "[data-attack-tab]", event => {
                activateAttackTab(form, event.currentTarget.dataset.attackTab);
            });
            html.on("keydown", "[data-attack-tab]", event => {
                if (["Enter", " "].includes(event.key)) {
                    event.stopPropagation();
                    return;
                }
                const buttons = Array.from(form.querySelectorAll("[data-attack-tab]"));
                let index = buttons.indexOf(event.currentTarget);
                switch (event.key) {
                    case "ArrowRight": index = (index + 1) % buttons.length; break;
                    case "ArrowLeft": index = (index + buttons.length - 1) % buttons.length; break;
                    case "Home": index = 0; break;
                    case "End": index = buttons.length - 1; break;
                    default: return;
                }
                event.preventDefault();
                event.stopPropagation();
                activateAttackTab(form, buttons[index].dataset.attackTab);
                buttons[index].focus();
            });
            for (const row of form.querySelectorAll("[data-defense-row]")) {
                const select = row.querySelector("select");
                const input = row.querySelector("input");
                const type = row.dataset.defenseRow;
                let previousMode = select.value;
                const values = {
                    calculated: String(original[`${type}_adjustment`] ?? "0"),
                    fixed: String(original[`${type}_fixed`] ?? original[type] ?? "0"),
                    [previousMode]: input.value
                };
                draft[`${type}_fixed`] = values.fixed;
                draft[`${type}_adjustment`] = values.calculated;
                select.addEventListener("change", () => {
                    values[previousMode] = input.value;
                    draft[`${type}_fixed`] = values.fixed;
                    draft[`${type}_adjustment`] = values.calculated;
                    input.value = values[select.value] ?? "0";
                    previousMode = select.value;
                    preview(form);
                });
            }
            html.on("input change", "[data-attack-field]", () => {
                resizeSkillField(form);
                updateDamageSummaries(form, collect(form));
                clearTimeout(previewTimer);
                previewTimer = setTimeout(() => preview(form), 150);
            });
            html.on("keydown", "textarea", event => {
                if (event.key === "Enter") {
                    event.stopPropagation();
                }
            });
            html.on("change", "[data-effect-field]", event => {
                const input = event.currentTarget;
                const id = input.closest("[data-effect-id]").dataset.effectId;
                effects[id][input.dataset.effectField] = input.type === "number" ? Number(input.value) : input.value;
            });
            html.on("input", '[data-effect-field="effectUuid"]', event => event.currentTarget.setCustomValidity(""));
            html.on("click", ".attack-editor-remove-effect", event => {
                const row = event.currentTarget.closest("[data-effect-id]");
                delete effects[row.dataset.effectId];
                row.remove();
            });
            html.on("click", ".attack-editor-open-effect", async event => {
                const effect = effects[event.currentTarget.closest("[data-effect-id]").dataset.effectId];
                const document = await fromUuid(effect.effectUuid || effect.uuid).catch(() => null);
                document?.sheet?.render(true);
            });
            html.on("click", ".attack-editor-add-effect", async () => {
                const id = foundry.utils.randomID(16);
                const entry = { id, effectUuid: "", name: t("effect"), minInjury: 0, activationChance: 100, requiredDamageType: "" };
                const row = await renderTemplate(EFFECT_TEMPLATE, entry);
                if (!dialog.rendered) return;
                effects[id] = entry;
                html.find(".attack-editor-effects").append(row);
                form.querySelector(`[data-effect-id="${id}"] input`).focus();
            });
            html.on("click", ".attack-editor-browse-effects", () => {
                new EffectBrowser(item, { onSelect: async selected => {
                    for (const effect of selected) {
                        if (!dialog.rendered) return;
                        const id = foundry.utils.randomID(16);
                        const entry = { id, effectUuid: effect.uuid, name: effect.name, img: effect.img, minInjury: 0, activationChance: 100, requiredDamageType: "" };
                        const row = await renderTemplate(EFFECT_TEMPLATE, entry);
                        if (!dialog.rendered) return;
                        effects[id] = entry;
                        html.find(".attack-editor-effects").append(row);
                    }
                } }).render(true);
            });
            if (typeof ResizeObserver !== "undefined") {
                resizeObserver?.disconnect();
                resizeObserver = new ResizeObserver(() => resizeSkillField(form));
                resizeObserver.observe(form);
            }
            resizeSkillField(form);
            preview(form);
        }
    }, { classes: ["dialog", "gum", "gum-attack-editor"], width: 510, height: 620, resizable: true });
    dialog.render(true);
    return dialog;
}
