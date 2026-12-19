import { GUM_REGION_EFFECT_BEHAVIOR } from "../integrations/scene-effect-integration.mjs";

const key = name => "GUM.SceneEffects.Region." + name;
const isManaged = doc => Boolean(doc.system.sourceTokenUuid || doc.parent?.flags?.gum?.dynamicEffectRegion);

const t = name => game.i18n.localize(key(name));
async function resolveEffect(uuid) {
  if (!uuid) return null;
  try {
    const effect = await fromUuid(uuid);
    return effect?.type === "effect" && effect.documentName === "Item" ? effect : null;
  } catch { return null; }
}

// Keep Foundry in charge of event sets, validation and document updates.
// Only this behavior gets the custom form. No internal fields are round-tripped.
export function registerRegionEffectConfig({ foundryRef = globalThis.foundry, config = globalThis.CONFIG, EffectBrowser }) {
  const Base = foundryRef?.applications?.sheets?.RegionBehaviorConfig;
  const registry = foundryRef?.applications?.apps?.DocumentSheetConfig;
  if (!Base || !registry?.registerSheet || !config?.RegionBehavior?.documentClass) return false;

  class GumRegionEffectConfig extends Base {
    static DEFAULT_OPTIONS = {
      classes: ["gum-region-effect-config"],
      position: {width: 570, height:"auto"},
      actions: { browseEffect: GumRegionEffectConfig.#browseEffect }
    };

    static PARTS = {
      form: {template:"systems/gum/templates/apps/region-effect-config.hbs", scrollable:[""]},
      footer: Base.PARTS.footer
    };

    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const doc = this.document;
      const source = doc._source;
      const fields = config.RegionBehavior.dataModels[doc.type].schema.fields;

      const events = Object.keys(fields.events.element.choices).map(value => ({
        value, label:t("Events." + value)
      }));
      const managed = isManaged(doc);
      const data = {
        managed, identity:doc.schema.fields, behaviorFields:fields, source,
        eventChoices:events, eventNames:events.filter(e => source.system.events?.includes(e.value)).map(e => e.label).join(", "),
        filtered:Boolean(source.system.actionIds?.length)
      };
      if (!managed) {
        const effect = await resolveEffect(source.system.effectUuid);
        data.effectName = effect?.name || t("Unavailable");
        data.effectImage = effect?.img || "icons/svg/aura.svg";
        data.policies = ["source","event","turn"].map(value => ({
          value, label:t("instantPolicyChoices." + value),
          selected:value === (source.system.instantPolicy || "source")
        }));
      }
      if (managed) {
        const system = doc.system;
        data.effectName = t("Unavailable");
        if (system.effectUuid) {
          try {
            const effect = await fromUuid(system.effectUuid);
            if (effect?.name) data.effectName = effect.name;
          } catch { /* A removed source must not prevent disabling the behavior. */ }
        }
        data.settings = ["targetMode","instantTrigger","recipientIconMode"].map(field => ({
          label:t(field), value:t(field + "Choices." + system[field])
        }));
      }
      return Object.assign(context, data);
    }

    _processFormData(event, form, formData) {
      const changes = super._processFormData(event, form, formData);
      if (isManaged(this.document)) delete changes.system;
      else if (changes.system) {
        for (const field of Object.keys(changes.system)) {
          if (!["effectUuid","events","instantPolicy","removeOnExit"].includes(field)) delete changes.system[field];
        }
      }
      return changes;
    }

    #revision = 0;

    async #selectEffect(uuid) {
      const input = this.element?.querySelector('[name="system.effectUuid"]');
      if (!input || !this.isEditable || isManaged(this.document)) return;
      const revision = ++this.#revision;
      const effect = uuid ? await resolveEffect(uuid) : null;
      if (revision !== this.#revision || input !== this.element?.querySelector('[name="system.effectUuid"]')) return;
      if (uuid && !effect) return ui.notifications.warn(t("InvalidEffect"));
      input.value = effect?.uuid ?? "";
      const panel = input.closest(".gr-binding");
      panel.dataset.bound = String(!!effect);
      panel.querySelector(".gr-image").src = effect?.img || "icons/svg/aura.svg";
      panel.querySelector(".gr-title").textContent = effect?.name || "";
      panel.querySelector(".gr-browse-label").textContent = t(effect ? "Replace" : "Find");
      panel.querySelector(".gr-uuid").value = input.value;
      panel.querySelector("details").open = false;
      input.dispatchEvent(new Event("change", {bubbles:true}));
    }

    _onRender(context, options) {
      super._onRender(context, options);
      const panel = this.element.querySelector(".gr-binding");
      if (!panel) return;
      const preview = async event => {
        event.preventDefault();
        const open = event.currentTarget.matches(".gr-open");
        const effect = await resolveEffect(panel.querySelector('[name="system.effectUuid"]').value);
        if (!effect) return ui.notifications.warn(t("Unavailable"));
        if (open) return effect.sheet.render(true);
        return EffectBrowser.showQuickView(effect);
      };
      panel.querySelector(".gr-preview").addEventListener("click", preview);
      panel.querySelector(".gr-preview").addEventListener("contextmenu", preview);
      panel.querySelector(".gr-open").addEventListener("click", preview);
      if (!this.isEditable) return;
      panel.querySelector(".gr-clear").addEventListener("click", () => this.#selectEffect(null));
      const uuid = panel.querySelector(".gr-uuid");
      const accept = () => {
        if (uuid.value.trim()) return this.#selectEffect(uuid.value.trim());
      };
      panel.querySelector(".gr-accept").addEventListener("click", accept);
      uuid.addEventListener("keydown", event => {
        if (event.key === "Enter") { event.preventDefault(); accept(); }
      });
      panel.addEventListener("dragover", event => {
        event.preventDefault();
        panel.classList.add("gr-drag");
      });
      panel.addEventListener("dragleave", event => {
        if (!panel.contains(event.relatedTarget)) panel.classList.remove("gr-drag");
      });
      panel.addEventListener("drop", event => {
        event.preventDefault();
        event.stopPropagation();
        panel.classList.remove("gr-drag");
        const raw = event.dataTransfer.getData("text/plain").trim();
        let id;
        try { id = JSON.parse(raw)?.uuid; } catch { id = raw; }
        if (typeof id !== "string" || !id) return ui.notifications.warn(t("InvalidEffect"));
        return this.#selectEffect(id);
      });
    }

    static #browseEffect() {
      if (!this.isEditable || isManaged(this.document)) return;
      new EffectBrowser(null, {
        singleSelection:true,
        onSelect: ([effect]) => effect?.uuid && this.#selectEffect(effect.uuid)
      }).render(true);
    }
  }

  registry.registerSheet(config.RegionBehavior.documentClass, "gum", GumRegionEffectConfig, {
    types:[GUM_REGION_EFFECT_BEHAVIOR], makeDefault:true, label:"TYPES.RegionBehavior.applyEffect"
  });
  return true;
}
