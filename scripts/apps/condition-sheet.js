import { intervalLabel } from "../../module/utils/temporal-indicators.mjs";
// GUM/scripts/apps/condition-sheet.js

import { EffectBuilder } from "./effect-builder.js";
import { TriggerBrowser } from "../../module/apps/trigger-browser.js";
import { WORLD_STATUS_SETTING, normalizeWorldStatusConfiguration } from "../../module/utils/world-status-config.mjs";
import { buildStatusCatalog, resolveStatusCatalogEntry } from "../../module/utils/status-catalog.mjs";
import { normalizeConditionEffectLinks } from "../../module/utils/condition-effect-link.mjs";
import { periodicView, preparePeriodicUpdate } from "../../module/utils/periodic-condition.mjs";

const { ItemSheet } = foundry.appv1.sheets;
const TextEditorImpl = foundry?.applications?.ux?.TextEditor?.implementation ?? foundry?.applications?.ux?.TextEditor ?? TextEditor;

function confirmPeriodReset(item) {
    const period = periodicView(item);
    const t = key => game.i18n.localize("GUM.Period." + key);
    const escape = value => foundry.utils.escapeHTML(String(value));
    const elapsed = intervalLabel(period.remainder) || "0 s";
    const used = period.occurrences.toLocaleString(game.i18n.lang);
    const content = `<section class="period-reset">
        <header><i class="fas fa-hourglass-half"></i>
          <div><small>${t("Trigger")}</small><strong>${escape(item.name)}</strong></div>
        </header>
        <div class="reset-values">
            <div><span>${t("Elapsed")}</span><strong>${elapsed} / ${intervalLabel(period.seconds)}</strong></div>
            ${period.occurrenceLimit ? `<div><span>${t("Count")}</span><strong>${used} / ${period.occurrenceLimit}</strong></div>` : ""}
        </div>
        <p>${t("Reset")}</p>
    </section>`;
    return new Promise(resolve => new Dialog({
        title: t("ResetTitle"), content,
        buttons: {
            cancel: { label:game.i18n.localize("GUM.Common.Cancel"), callback:() => resolve(false) },
            reset: { label:t("ResetAction"), callback:() => resolve(true) }
        },
        default:"cancel", close:() => resolve(false)
    }, { classes:["dialog","gum-period-reset","theme-dark"], width:470, height:"auto" }).render(true));
}

export class ConditionSheet extends ItemSheet {
    static get defaultOptions() {
        return foundry.utils.mergeObject(super.defaultOptions, {
            classes: ["gum", "sheet", "item", "condition-sheet", "theme-dark"],
            width: 720,
            height: 650,
            resizable: true,
            template: "systems/gum/templates/items/condition-sheet.hbs",
            tabs: [{
                navSelector: ".sheet-tabs",
                contentSelector: ".sheet-body-content",
                initial: "description"
            }],
            scrollY: [".sheet-body-content"]
        });
    }

    /**
     * ✅ [VERSÃO 2.0] Prepara os dados para a ficha.
     * Agora carrega os dados completos dos efeitos linkados por UUID.
     */
   async getData(options) {
        const context = await super.getData(options);
        context.system = this.item.system;
        context.period = periodicView(this.item);
        if (context.period.remainder) {
            context.period.elapsedLabel = intervalLabel(context.period.remainder);
        }
        context.period.rulesOpen = this._periodRulesOpen ?? false;
        context.period.intervalLabel = intervalLabel(context.period.seconds);
        if (context.period.recovery) {
            const resource = game.i18n.localize(context.period.recovery === "hp" ? "GUM.Passage.HP" : "GUM.Passage.FP");
            context.period.actionLabel = "+" + context.period.amount + " " + resource;
        }
        context.showReview = context.period.pending && game.gum?.temporal?.isAuthority();
        context.showExpression = !context.period.recovery && context.system.bindingMode !== "status-link";
        context.system.bindingMode = context.system.bindingMode || "conditional";
        if (context.system.triggerOnTurnStartWhileActive === undefined) {
            context.system.triggerOnTurnStartWhileActive = false;
        }
        context.system.statusBinding = context.system.statusBinding || {};
        context.system.statusBinding.statusId = context.system.statusBinding.statusId || "";
        context.system.statusBinding.stackMode = context.system.statusBinding.stackMode || "refresh";
        if (context.system.statusBinding.stackLimit === undefined || context.system.statusBinding.stackLimit === null) {
            context.system.statusBinding.stackLimit = 1;
        }
        if (context.system.statusBinding.removeOnStatusOff === undefined) {
            context.system.statusBinding.removeOnStatusOff = true;
        }
        if (context.system.statusBinding.enabled === undefined) {
            context.system.statusBinding.enabled = true;
        }
        context.statusEffects = buildStatusCatalog(CONFIG.statusEffects);
        const selectedStatus = context.statusEffects.find(status => status.id === context.system.statusBinding.statusId);
        context.statusBindingSearchValue = selectedStatus?.label || context.system.statusBinding.statusId || "";
        context.statusBindingReferenceInvalid = Boolean(context.system.statusBinding.statusId && !selectedStatus);
        const worldStatusConfiguration = normalizeWorldStatusConfiguration(game.settings.get("gum", WORLD_STATUS_SETTING));
        context.showLegacyStatusBindingMode = !worldStatusConfiguration.bindingsMigrated || context.system.bindingMode === "status-link";
        context.enrichedDescription = await TextEditorImpl.enrichHTML(this.item.system.description, { async: true });
        context.enrichedChatDescription = await TextEditorImpl.enrichHTML(this.item.system.chat_description || "", { async: true });
        context.owner = this.item.isOwner;
        context.editable = this.options.editable;
        context.canUseItemAttachmentDrops = this._canUseItemAttachmentDrops();
        
        const effectLinks = normalizeConditionEffectLinks(this.item.system.effects);
        const preparedEffects = [];

        // Para cada link na lista de efeitos, carregamos o item completo.
        for (const [index, link] of effectLinks.entries()) {
            if (link.uuid) {
                const effectItem = await fromUuid(link.uuid);
                if (effectItem) {
                    const actions = Array.isArray(effectItem.system?.actions) ? effectItem.system.actions : [];
                    const effectType = actions.length > 1 ? "múltiplas ações" : (actions[0]?.type || effectItem.system.type || "indefinido");
                    preparedEffects.push({
                        name: effectItem.name,
                        img: effectItem.img,
                        type: effectType,
                        chat_description: effectItem.system.chat_description,
                        summary: this._getEffectSummary(effectItem), // Gera o resumo␊
                        index: index, // O índice original para a função de deletar␊
                        uuid: link.uuid, // O UUID para a função de visualizar␊
                        phase: link.phase,
                        removeOnConditionEnd: link.removeOnConditionEnd !== false
                    });
                } else {
                    // Adiciona um placeholder se o link estiver quebrado␊
                    preparedEffects.push({ name: "Link Quebrado", img: "icons/svg/hazard.svg", summary: "UUID não encontrado", index: index, uuid: link.uuid, type: "desconhecido" });
                }
            }
        }
        
        context.preparedEffects = preparedEffects;
        return context;
    }

    /**
     * ✅ [NOVO] Gera um resumo textual para um Item Efeito.
     */
    _getEffectSummary(effectItem) {
        const sys = effectItem.system;
        switch (sys.type) {
            case 'attribute': return `Modificador: ${sys.path || ''} ${sys.operation || ''} ${sys.value || ''}`;
            case 'resource_change': return `Recurso: ${sys.category} (${sys.value || '0'})`;
            case 'status':
                const status = CONFIG.statusEffects.find(s => s.id === sys.statusId);
                return `Status: ${status ? status.name : sys.statusId}`;
            case 'chat': return `Mensagem no Chat`;
            case 'macro': return `Executa Macro: ${sys.value}`;
            case 'flag': return `Define Flag: ${sys.key}`;
            default: return "Efeito desconhecido";
        }
    }

    /**
     * ✅ [VERSÃO 2.0] Listeners limpos e aprimorados.
     */
    activateListeners(html) {
        super.activateListeners(html);
        html.on('click', '.open-reference-link', this._onOpenReferenceLink.bind(this));
        if (!this.isEditable) return;

        html.on("input change", ".condition-status-search", event => {
            const searchInput = event.currentTarget;
            const hiddenInput = this.form?.querySelector('[name="system.statusBinding.statusId"]');
            if (!hiddenInput) return;
            const match = resolveStatusCatalogEntry(searchInput.value, CONFIG.statusEffects);
            const initialValue = searchInput.dataset.initialValue || "";
            const initialStatusId = searchInput.dataset.initialStatusId || "";
            hiddenInput.value = match?.id || (searchInput.value === initialValue ? initialStatusId : "");
            searchInput.setCustomValidity(searchInput.value && !hiddenInput.value
                ? game.i18n.localize("GUM.StatusAutomations.SearchInvalid")
                : "");
        });

        html.find(".gum-narrative-rules").on("toggle", event => {
            this._periodRulesOpen = event.currentTarget.open;
        });
        html.find(".period-review").on("click", () => game.gum.temporal.review());

        // --- ABA DE EFEITOS ---

        // Adicionar um novo efeito (linkado)
         html.find('.add-effect').on('click', (ev) => {
            ev.preventDefault();
            new EffectBuilder(this.item).render();
        });

        // Deletar um link de efeito
        html.find('.delete-effect').on('click', (ev) => {
            ev.preventDefault();
            const effectIndex = $(ev.currentTarget).closest('.effect-entry').data('effectIndex');
            const effects = foundry.utils.deepClone(normalizeConditionEffectLinks(this.item.system.effects));
            if (Number.isInteger(effectIndex)) {
                effects.splice(effectIndex, 1);
            }
            this.item.update({ "system.effects": effects });
        });

        html.on("dragenter dragover", ".condition-effect-dropzone", event => {
            if (!this._canUseItemAttachmentDrops()) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.classList.add("is-dragover");
        });
        html.on("dragleave dragend", ".condition-effect-dropzone", event => {
            event.currentTarget.classList.remove("is-dragover");
        });
        html.on("drop", ".condition-effect-dropzone", this._onEffectDrop.bind(this));
        
        // Visualizar a ficha do Item Efeito original
        html.find('.view-effect').on('click', async (ev) => {
            ev.preventDefault();
            const effectUuid = $(ev.currentTarget).closest('.effect-entry').data('effectUuid');
            const effectItem = await fromUuid(effectUuid);
            if (effectItem) {
                effectItem.sheet.render(true);
            }
        });

        // --- ABA DE ATIVAÇÃO ---

        // Assistente de Gatilho 'when'
        html.find('.saved-triggers-btn').on('click', (ev) => {
            const textarea = this.element.find('textarea[name="system.when"]')[0];
            new TriggerBrowser(textarea).render(true);
        });

               // --- ABA DE DETALHES ---
        
        html.find('.toggle-editor').on('click', this._toggleEditor.bind(this));
        html.find('.save-description').on('click', this._saveDescription.bind(this));
        html.find('.cancel-description').on('click', this._cancelDescription.bind(this));
    }

    _canUseItemAttachmentDrops() {
        if (!this.isEditable || !this.item?.isOwner) return false;
        if (game.user?.isGM) return true;
        if (!game.settings.get("gum", "allowPlayerItemAttachmentDrops")) return false;
        const minimumRole = Number(game.settings.get("gum", "itemAttachmentDropMinimumRole"));
        return Number(game.user?.role) >= minimumRole;
    }

    async _onEffectDrop(event) {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.classList.remove("is-dragover");
        if (!this._canUseItemAttachmentDrops()) {
            return ui.notifications.warn(game.i18n.localize("GUM.ItemAttachments.NotAllowed"));
        }
        const nativeEvent = event.originalEvent ?? event;
        const data = TextEditorImpl.getDragEventData(nativeEvent);
        if (data?.type !== "Item") return;
        const effect = await Item.fromDropData(data).catch(() => null);
        if (!effect?.uuid || effect.parent?.documentName === "Actor") {
            return ui.notifications.warn(game.i18n.localize("GUM.ItemAttachments.InvalidSource"));
        }
        if (effect.type !== "effect") {
            return ui.notifications.warn(game.i18n.localize("GUM.ItemAttachments.Incompatible"));
        }
        const effects = foundry.utils.deepClone(normalizeConditionEffectLinks(this.item.system.effects));
        if (effects.some(link => link?.uuid === effect.uuid)) {
            return ui.notifications.warn(game.i18n.format("GUM.ItemAttachments.AlreadyAttached", { name: effect.name }));
        }
        effects.push({ uuid: effect.uuid, phase: "always", removeOnConditionEnd: true });
        await this.item.update({ "system.effects": effects });
        ui.notifications.info(game.i18n.format("GUM.ItemAttachments.Added", { name: effect.name }));
    }

    async _updateObject(event, formData) {
        const effects = foundry.utils.deepClone(normalizeConditionEffectLinks(this.item.system.effects));
        const nestedEffects = formData["system.effects"];
        if (nestedEffects && typeof nestedEffects === "object") {
            for (const [index, values] of Object.entries(nestedEffects)) {
                if (!effects[index] || !values || typeof values !== "object") continue;
                Object.assign(effects[index], values);
            }
            delete formData["system.effects"];
        }
        for (const [key, value] of Object.entries(formData)) {
            const match = key.match(/^system\.effects\.(\d+)\.(uuid|phase|removeOnConditionEnd)$/);
            if (!match) continue;
            const index = Number(match[1]);
            if (effects[index]) effects[index][match[2]] = value;
            delete formData[key];
        }
        for (const effect of effects) {
            effect.removeOnConditionEnd = ![false, "false", 0, "0", null, undefined].includes(effect.removeOnConditionEnd);
        }
        const result = preparePeriodicUpdate(this.item, formData, effects, () => foundry.utils.randomID());
        if (result.error) {
            ui.notifications.warn(game.i18n.localize("GUM.Period." + result.error));
            return this.render(false);
        }
        if (result.reset && !await confirmPeriodReset(this.item)) return this.render(false);
        const mode = formData["system.bindingMode"];
        if (mode && mode !== this.item.system.bindingMode) {
            formData["system.statusBinding.enabled"] = mode === "status-link";
            if (mode !== "status-link") formData["system.statusBinding.statusId"] = "";
        }
        formData["system.effects"] = effects;
        return super._updateObject(event, formData);
    }

    _toggleEditor(event) {
        event.preventDefault();
        const field = event.currentTarget.dataset.field;
        const container = $(event.currentTarget).closest('.description-section');
        container.find('.description-view').toggle();
        container.find('.description-editor').toggle();
        if (field) {
            const editor = container.find(`.editor[data-edit="${field}"]`);
            if (editor.length) editor.trigger('focus');
        }
    }

  async _saveDescription(event) {
        event.preventDefault();
        const field = event.currentTarget.dataset.field;
        const container = $(event.currentTarget).closest('.description-section');
        const content = await this._getEditorContent(field, container);
        if (!field || content === null || content === undefined) return;
        await this.item.update({ [field]: content });
        const enriched = await TextEditorImpl.enrichHTML(content, { async: true });
        container.find('.description-view').html(enriched);
        container.find('.description-view').show();
        container.find('.description-editor').hide();
    }

    _cancelDescription(event) {
        event.preventDefault();
        const container = $(event.currentTarget).closest('.description-section');
        container.find('.description-view').show();
        container.find('.description-editor').hide();
    }

    _getEditorInstance(field) {
        const editor = this.editors?.[field];
        if (!editor) return null;
        return editor.editor ?? editor.instance ?? editor;
    }

    async _getEditorContent(field, container) {
        if (!field) return null;
        const instance = this._getEditorInstance(field);
        if (instance?.getHTML) {
            const html = instance.getHTML();
            return html?.then ? await html : html;
        }
        if (instance?.getContent) {
            const content = instance.getContent();
            return content?.then ? await content : content;
        }
        if (instance?.view?.dom?.innerHTML) return instance.view.dom.innerHTML;
        if (TextEditorImpl?.getContent) {
            const element = container.find(`[name="${field}"]`).get(0)
                ?? container.find(`.editor[data-edit="${field}"]`).get(0);
            if (element) return TextEditorImpl.getContent(element);
        }
        const namedInput = container.find(`[name="${field}"]`);
        if (namedInput.length) return namedInput.val();
        const editorElement = container.find(`.editor[data-edit="${field}"]`);
        if (editorElement.length) return editorElement.val() ?? editorElement.html();
        return "";
     }

    async _onOpenReferenceLink(event) {
        event.preventDefault();
        event.stopPropagation();

        const trigger = event.currentTarget;
        const container = trigger.closest('.form-group') ?? this.form;
        const refInput =
            container?.querySelector('input[name="system.ref"]') ??
            this.form?.querySelector('input[name="system.ref"]');

        const rawRef = (refInput?.value ?? this.item.system?.ref ?? '').toString().trim();

        if (!rawRef) {
            return ui.notifications.warn("Preencha o campo REF antes de abrir a referência.");
        }

        const parsedList = this._parseReferenceCodes(rawRef);

        if (!parsedList.length) {
            return ui.notifications.warn("Formato de REF inválido. Use ex.: BA23 ou BA23, MA45.");
        }

        if (parsedList.length === 1) {
            return this._openSingleReference(parsedList[0]);
        }

        return this._promptMultipleReferences(parsedList);
    }

    _parseReferenceCodes(rawRef) {
        const text = (rawRef ?? "").toString().trim().toUpperCase();
        if (!text) return [];

        const parts = text.split(/[,;]+|\s+/).map(s => s.trim()).filter(Boolean);

        const out = [];
        for (const part of parts) {
            const match = part.replace(/\s+/g, "").match(/^([A-Z]+)(\d+)$/);
            if (!match) continue;
            out.push({ code: match[1], page: Number(match[2]) });
        }
        return out;
    }

    _findPdfPageByCode(code) {
        const journals = game.journal ? Array.from(game.journal) : [];

        for (const journal of journals) {
            const pages = journal?.pages ? Array.from(journal.pages) : [];
            for (const page of pages) {
                if (page?.type !== 'pdf') continue;

                const pageCode = (page.getFlag('gum', 'pdfCode') ?? '').toString().trim().toUpperCase();
                if (!pageCode || pageCode !== code) continue;

                return {
                    journal,
                    page,
                    pageOffset: Number(page.getFlag('gum', 'pageOffset') ?? 0)
                };
            }
        }

        return null;
    }

    _findPdfViewerIframesBySource(sourcePath) {
        const iframes = Array.from(document.querySelectorAll("iframe"));
        if (!iframes.length) return [];

        const want = (sourcePath || "").toString();
        const wantName = want.split("/").pop();

        const matches = (candidate) => {
            if (!candidate) return false;
            if (!want) return true;
            if (candidate.includes(want)) return true;
            if (wantName && (candidate.includes(wantName) || candidate.includes(encodeURIComponent(wantName)))) return true;

            try {
                const u = new URL(candidate, window.location.origin);
                const file = u.searchParams.get("file");
                if (!file) return false;
                const decoded = decodeURIComponent(file);
                return decoded.includes(want) || (wantName && decoded.includes(wantName));
            } catch (_e) {
                return false;
            }
        };

        return iframes.filter((f) => {
            const src = f.getAttribute("src") || "";
            const dataSrc = f.getAttribute("data-src") || f.getAttribute("data-url") || f.dataset?.src || f.dataset?.url || "";
            const cand = src || dataSrc;
            if (!cand) return false;

            const looksLikePdfViewer = /pdfjs|viewer\.html/i.test(cand);
            if (!looksLikePdfViewer) return false;

            return matches(cand);
        });
    }

    _setPageOnPdfViewerIframe(iframe, page) {
        if (!(iframe instanceof HTMLIFrameElement)) return false;
        const target = Math.max(1, Number(page) || 1);

        try {
            const app = iframe.contentWindow?.PDFViewerApplication;
            if (app?.pdfViewer) {
                app.pdfViewer.currentPageNumber = target;
                app.page = target;
                return true;
            }
        } catch (_e) {
            // sandbox/cross-origin ou viewer ainda não carregado.
        }

        const attr = "src";
        const current = iframe.getAttribute(attr) || "";
        const dataSrc = iframe.getAttribute("data-src") || iframe.getAttribute("data-url") || iframe.dataset?.src || iframe.dataset?.url || "";
        const candidate = current || dataSrc;
        if (!candidate) return false;

        const updated = (() => {
            const [base, rawHash = ""] = candidate.split("#");
            const params = new URLSearchParams(rawHash);
            params.set("page", String(target));
            return `${base}#${params.toString()}`;
        })();

        if (dataSrc) {
            iframe.setAttribute("data-src", updated);
            iframe.setAttribute("data-url", updated);
            iframe.dataset.src = updated;
            iframe.dataset.url = updated;
        }
        iframe.setAttribute("src", updated);

        return true;
    }

    async _openSingleReference(parsed) {
        const match = this._findPdfPageByCode(parsed.code);
        if (!match) {
            return ui.notifications.warn(`Nenhum PDF com código "${parsed.code}" foi encontrado nos periódicos.`);
        }

        const pageNumber = Math.max(1, parsed.page + (Number(match.pageOffset) || 0));
        await this._openPdfReferencePage(match.page, pageNumber);
    }

    _promptMultipleReferences(parsedList) {
        const buttons = {};
        const missing = [];

        for (const parsed of parsedList) {
            const match = this._findPdfPageByCode(parsed.code);
            if (!match) {
                missing.push(`${parsed.code}${parsed.page}`);
                continue;
            }

            const pageNumber = Math.max(1, parsed.page + (Number(match.pageOffset) || 0));
            const key = `${parsed.code}${parsed.page}`;

            buttons[key] = {
                label: `${parsed.code}${parsed.page}`,
                callback: () => this._openPdfReferencePage(match.page, pageNumber)
            };
        }

        if (!Object.keys(buttons).length) {
            return ui.notifications.warn("Nenhuma das referências informadas foi encontrada nos periódicos.");
        }

        const missingHtml = missing.length
            ? `<p style="opacity:.8;margin-top:.5rem"><b>Não encontradas:</b> ${missing.join(", ")}</p>`
            : "";

        new Dialog({
            title: "Múltiplas Referências",
            content: `<p>Escolha qual referência deseja abrir:</p>${missingHtml}`,
            buttons,
            default: Object.keys(buttons)[0]
        }).render(true);
    }

    async _openPdfReferencePage(pdfPage, targetPage) {
        const journal = pdfPage?.parent;
        if (!journal) return;

        const page = Math.max(1, Number(targetPage) || 1);
        const sourcePath = (pdfPage.src ?? pdfPage.system?.src ?? "").toString();

        await journal.sheet.render(true, { pageId: pdfPage.id, mode: "view" });

        const tryPosition = () => {
            const frames = this._findPdfViewerIframesBySource(sourcePath);
            const fallback = frames.length ? frames : Array.from(document.querySelectorAll('iframe[src*="pdfjs" i], iframe[src*="viewer.html" i]'));
            if (!fallback.length) return false;

            let ok = false;
            for (const f of fallback) ok = this._setPageOnPdfViewerIframe(f, page) || ok;
            return ok;
        };

        const delays = [0, 80, 180, 350, 600, 900, 1300, 1800, 2500];
        for (const d of delays) {
            await new Promise(r => setTimeout(r, d));
            if (tryPosition()) return;
        }

        const frames = this._findPdfViewerIframesBySource(sourcePath);
        for (const f of frames) {
            f.addEventListener("load", () => {
                try { this._setPageOnPdfViewerIframe(f, page); } catch (_e) {}
            }, { once: true });
        }

        ui.notifications.warn("Não foi possível posicionar o PDF na página solicitada automaticamente.");
    }
}
