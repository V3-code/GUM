import { INSTANT_EFFECT_ACTION_TYPES, PERSISTENT_EFFECT_ACTION_TYPES } from "../utils/effect-stacking.mjs";
import {
  canProcessRegionEvent, queueRegionOperation, instantWindow, restoringRegion, alreadyApplied, recordApplication
} from "./region-event-policy.mjs";

// System subtypes are registered without a package prefix. Module subtypes use one.
export const GUM_REGION_EFFECT_BEHAVIOR = "applyEffect";
export const GUM_MATT_EFFECT_ACTION = "gum-apply-effect";

const documentName = document => document?.documentName
  ?? document?.constructor?.documentName
  ?? document?.constructor?.metadata?.name
  ?? null;

const localize = (gameRef, key, fallback) => {
  const translated = gameRef?.i18n?.localize?.(key);
  return translated && translated !== key ? translated : fallback;
};

const notifyError = (gameRef, error) => {
  console.error("GUM | Falha na integração de Efeitos com a cena:", error);
  const message = localize(
    gameRef,
    "GUM.SceneEffects.ApplyFailed",
    "Não foi possível aplicar o Item Efeito GUM. Consulte o console para mais detalhes."
  );
  globalThis.ui?.notifications?.error?.(message);
};

/**
 * Convert a Token, TokenDocument, or Actor into the target shape consumed by
 * the GUM effect engine while preserving a concrete Token context when one is
 * available.
 */
export function buildSceneEffectTarget(entity) {
  if (!entity) return null;

  const tokenDocument = documentName(entity) === "Token"
    ? entity
    : documentName(entity?.document) === "Token"
      ? entity.document
      : null;
  const actor = entity.actor ?? tokenDocument?.actor
    ?? (documentName(entity) === "Actor" ? entity : null);
  if (!actor) return null;

  if (tokenDocument) {
    const tokenObject = tokenDocument.object;
    if (tokenObject?.actor) return tokenObject;
    return {
      actor,
      id: tokenDocument.id ?? null,
      name: tokenDocument.name ?? actor.name ?? "Alvo",
      document: tokenDocument
    };
  }

  return {
    actor,
    id: null,
    name: actor.name ?? "Alvo",
    document: {
      uuid: actor.uuid ?? null,
      texture: { src: actor.img ?? "icons/svg/mystery-man.svg" }
    }
  };
}

export function buildSceneEffectTargets(entities = []) {
  const targets = [];
  const seen = new Set();
  for (const entity of entities ?? []) {
    const target = buildSceneEffectTarget(entity);
    if (!target) continue;
    const key = target.document?.uuid ?? target.actor?.uuid ?? target.actor?.id;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    targets.push(target);
  }
  return targets;
}

/** Apply one Item Effect through the public GUM API. */
export async function applySceneEffect({ api, effectReference, entities, context = {} } = {}) {
  if (!api?.items?.resolve || !api?.effects?.apply) {
    throw new Error("A API pública de Efeitos do GUM não está disponível.");
  }

  const effect = await api.items.resolve(effectReference);
  if (effect?.type !== "effect") {
    throw new Error(`O Item selecionado não é um Item Efeito GUM: ${effect?.name ?? effectReference}`);
  }

  const targets = buildSceneEffectTargets(entities);
  if (!targets.length) return { effect, targets, result: null };

  // The effect engine treats `origin` as a mechanical source Item (including
  // level scaling). Scene documents belong in eventData/gumFlags instead.
  const mechanicalOrigin = documentName(context.origin) === "Item" ? context.origin : effect;
  const applicationContext = { ...context, origin: mechanicalOrigin };
  const result = await api.effects.apply(effect, targets, applicationContext);
  return { effect, targets, result };
}

const pointData = point => point && typeof point === "object" ? {
  x: Number.isFinite(Number(point.x)) ? Number(point.x) : null,
  y: Number.isFinite(Number(point.y)) ? Number(point.y) : null,
  elevation: Number.isFinite(Number(point.elevation)) ? Number(point.elevation) : null
} : null;

export function buildRegionEffectEventData(event, behavior) {
  const token = event?.data?.token ?? null;
  const region = behavior?.region ?? behavior?.parent?.parent ?? null;
  return {
    type: event?.name ?? null,
    source: "region",
    regionUuid: region?.uuid ?? null,
    sceneUuid: region?.parent?.uuid ?? token?.parent?.uuid ?? null,
    tokenUuid: token?.uuid ?? null,
    actorUuid: token?.actor?.uuid ?? null,
    origin: pointData(event?.data?.origin),
    destination: pointData(event?.data?.destination),
    movementMethod: event?.data?.movement?.method ?? null,
    forced: event?.data?.forced === true,
    teleport: event?.data?.teleport === true
  };
}

export function isDynamicRegionTarget(options = {}) {
  const { token, sourceToken, targetMode = "all" } = options;
  if (!token?.actor) return false;
  const isSelf = Boolean(sourceToken && (token.uuid === sourceToken.uuid || token.actor === sourceToken.actor));
  const excludeSelf = Object.hasOwn(options, "excludeSelf")
    ? options.excludeSelf === true
    : options.includeSelf === false;
  if (isSelf) return !excludeSelf;
  if (targetMode === "all") return true;
  if (!sourceToken) return false;
  const sourceDisposition = Number(sourceToken.disposition ?? sourceToken._source?.disposition ?? 0);
  const targetDisposition = Number(token.disposition ?? token._source?.disposition ?? 0);
  if (targetMode === "allies") return sourceDisposition !== 0 && targetDisposition === sourceDisposition;
  if (targetMode === "enemies") return sourceDisposition * targetDisposition < 0;
  return false;
}

/** Maintain one presentation-only marker per Effect Item on an affected Actor. */
export async function ensureDynamicRegionIndicator(actor, {
  effectItem,
  regionUuid,
  sourceTokenUuid = null,
  controllerActiveEffectUuid = null,
  sourceActorUuid = null,
  sourceItemUuid = null,
  mode = "none",
  customIcon = ""
} = {}) {
  if (!actor || !effectItem || !regionUuid || mode === "none") return null;
  const image = mode === "custom" ? String(customIcon || "").trim() : effectItem.img;
  if (!image) return null;
  const getProperty = globalThis.foundry?.utils?.getProperty;
  const existing = Array.from(actor.effects || []).find(effect =>
    getProperty?.(effect, "flags.gum.dynamicRegionIndicator") === true
    && getProperty?.(effect, "flags.gum.effectUuid") === effectItem.uuid
  );
  const existingSources = existing
    ? [
        ...(getProperty?.(existing, "flags.gum.dynamicRegionGrant.sourceUuids") || []),
        getProperty?.(existing, "flags.gum.dynamicRegionGrant.sourceUuid")
      ]
    : [];
  const sourceUuids = [...new Set([...existingSources, regionUuid].filter(Boolean).map(String))];
  const statusId = `gum-emanation-${String(effectItem.uuid || effectItem.id || "effect").replace(/[^a-z0-9_-]+/gi, "-")}`;
  const grant = {
    sourceUuid: sourceUuids[0],
    sourceUuids,
    controllerActiveEffectUuid,
    sourceTokenUuid,
    effectItemUuid: effectItem.uuid
  };

  if (existing) {
    await existing.update({
      name: effectItem.name,
      img: image,
      showIcon: 2,
      statuses: [statusId],
      disabled: false,
      "flags.core.statusId": statusId,
      "flags.gum.dynamicRegionGrant": grant,
      "flags.gum.sceneTrigger.sourceUuid": sourceUuids[0]
    });
    return existing;
  }
  if (typeof actor.createEmbeddedDocuments !== "function") return null;
  const [created] = await actor.createEmbeddedDocuments("ActiveEffect", [{
    name: effectItem.name,
    img: image,
    showIcon: 2,
    origin: sourceItemUuid || sourceActorUuid || effectItem.uuid,
    changes: [],
    statuses: [statusId],
    duration: {},
    disabled: false,
    flags: {
      core: { statusId },
      gum: {
        effectUuid: effectItem.uuid,
        actionIndex: -2,
        actionId: "dynamic-region-indicator",
        actionType: "dynamic_region_indicator",
        lifecycleCarrier: false,
        dynamicRegionController: false,
        dynamicRegionIndicator: true,
        dynamicRegionGrant: grant,
        sceneTrigger: {
          source: "dynamic-region",
          sourceUuid: regionUuid,
          event: "membership"
        }
      }
    }
  }], { gumSkipConditionProcessing: true, gumDynamicRegionSync: true });
  return created || null;
}

export function removeRegionAppliedEffects(actor, options = {}) {
  if (!actor) return Promise.resolve([]);
  return queueRegionOperation(actor, () => removeGrants(actor, options));
}

async function removeGrants(actor, { regionUuid, effectUuid } = {}) {
  if (!actor || !regionUuid) return [];
  const getProperty = globalThis.foundry?.utils?.getProperty;
  const ids = [];
  for (const effect of Array.from(actor.effects || [])) {
    if (effectUuid && getProperty?.(effect, "flags.gum.effectUuid") !== effectUuid) continue;
    const grant = getProperty?.(effect, "flags.gum.dynamicRegionGrant") || {};
    const sources = [...new Set([
      ...(Array.isArray(grant.sourceUuids) ? grant.sourceUuids : []),
      grant.sourceUuid,
      getProperty?.(effect, "flags.gum.sceneTrigger.sourceUuid")
    ].filter(Boolean).map(String))];
    if (!sources.includes(regionUuid)) continue;
    const remaining = sources.filter(sourceUuid => sourceUuid !== regionUuid);
    if (remaining.length) {
      await effect.update({
        "flags.gum.dynamicRegionGrant.sourceUuid": remaining[0],
        "flags.gum.dynamicRegionGrant.sourceUuids": remaining,
        "flags.gum.sceneTrigger.sourceUuid": remaining[0]
      });
    } else if (effect.id) ids.push(effect.id);
  }
  if (ids.length) {
    await actor.deleteEmbeddedDocuments("ActiveEffect", ids, { gumExpirationReason: "region-exit" });
  }
  return ids;
}

const supportedRegionEffectEvents = constRef => {
  const events = constRef?.REGION_EVENTS ?? {};
  return [
    events.TOKEN_ENTER,
    events.TOKEN_EXIT,
    events.TOKEN_MOVE_IN,
    events.TOKEN_MOVE_OUT,
    events.TOKEN_TURN_START,
    events.TOKEN_TURN_END,
    events.TOKEN_ROUND_START,
    events.TOKEN_ROUND_END
  ].filter(Boolean);
};

export function createGumEffectRegionBehaviorType({
  foundryRef = globalThis.foundry,
  constRef = globalThis.CONST
} = {}) {
  const Base = foundryRef?.data?.regionBehaviors?.RegionBehaviorType;
  if (!Base) return null;

  const label = name => "GUM.SceneEffects.Region." + name;
  const choices = (field, values) => Object.fromEntries(values.map(value => [value, label(field + "Choices." + value)]));

  return class GumEffectRegionBehaviorType extends Base {
    static defineSchema() {
      return {
        events: this._createEventsField({ events: supportedRegionEffectEvents(constRef) }),
        effectUuid: new foundryRef.data.fields.DocumentUUIDField({
          type: "Item",
          label: "GUM.SceneEffects.Region.EffectLabel",
          hint: "GUM.SceneEffects.Region.EffectHint"
        }),
        actionIds: new foundryRef.data.fields.SetField(new foundryRef.data.fields.StringField({
          required: true,
          nullable: false,
          blank: false
        }), { label: label("actionIds") }),
        sourceTokenUuid: new foundryRef.data.fields.StringField({ label: label("sourceTokenUuid"), nullable: true, initial: null }),
        sourceActorUuid: new foundryRef.data.fields.StringField({ label: label("sourceActorUuid"), nullable: true, initial: null }),
        sourceItemUuid: new foundryRef.data.fields.StringField({ label: label("sourceItemUuid"), nullable: true, initial: null }),
        // Foundry 14 builds <option value> from the keys of choices. Arrays
        // would submit numeric indexes instead of the stored string values.
        targetMode: new foundryRef.data.fields.StringField({
          required: true,
          initial: "all",
          label: label("targetMode"),
          choices: choices("targetMode", ["all", "allies", "enemies"])
        }),
        excludeSelf: new foundryRef.data.fields.BooleanField({ label: label("excludeSelf"), initial: false }),
        // Kept in the schema so pre-v2 ephemeral Regions can still be loaded
        // and reconciled without failing DataModel validation.
        includeSelf: new foundryRef.data.fields.BooleanField({ label: label("includeSelf"), initial: true }),
        instantTrigger: new foundryRef.data.fields.StringField({
          required: true,
          initial: "on_enter",
          label: label("instantTrigger"),
          choices: choices("instantTrigger", ["on_enter", "turn_start", "turn_end"])
        }),
        recipientIconMode: new foundryRef.data.fields.StringField({
          required: true,
          initial: "none",
          label: label("recipientIconMode"),
          choices: choices("recipientIconMode", ["none", "effect", "custom"])
        }),
        recipientIcon: new foundryRef.data.fields.StringField({ label: label("recipientIcon"), initial: "" }),
        instantPolicy: new foundryRef.data.fields.StringField({
          required:true, initial:"source", label:label("instantPolicy"),
          choices:choices("instantPolicy", ["source", "event", "turn"])
        }),
        removeOnExit: new foundryRef.data.fields.BooleanField({ label: label("removeOnExit"), initial: false })
      };
    }

    prepareDerivedData() {
      super.prepareDerivedData();
      // Subscribe without changing the GM's saved choices. Turning the option
      // off must never leave an accidental damage trigger on exit.
      if (this.removeOnExit) this.events.add(constRef.REGION_EVENTS.TOKEN_EXIT);
    }

    async _handleRegionEvent(event) {
      const token = event?.data?.token;
      const actor = token?.actor;
      if (!actor || !this.effectUuid || !canProcessRegionEvent(globalThis.game, event.user, actor)) return;
      const events = constRef.REGION_EVENTS;
      // Foundry emits both names for the same boundary crossing.
      if (event.data.movement && (
        (event.name === events.TOKEN_MOVE_IN && this.events?.has(events.TOKEN_ENTER))
        || (event.name === events.TOKEN_MOVE_OUT && this.events?.has(events.TOKEN_EXIT))
      )) return;

      const restoring = restoringRegion(this.region);
      const window = instantWindow(this, event, token, globalThis.game);
      const otherTokens = Array.from(this.region?.tokens ?? []).filter(other =>
        other.uuid !== token.uuid && other.actor === actor);
      return queueRegionOperation(actor, async () => {
        if (!canProcessRegionEvent(globalThis.game, event.user, actor)) return;
        return this._applyGumRegionEvent(event, token, actor, window, otherTokens, restoring);
      });
    }

    async _applyGumRegionEvent(event, token, actor, window, otherTokens, restoring) {
      const events = constRef.REGION_EVENTS;
      const managed = Boolean(this.sourceTokenUuid || this.removeOnExit);
      const grantUuid = this.sourceTokenUuid ? this.region?.uuid : this.parent?.uuid ?? this.region?.uuid;
      const leaving = event.name === events.TOKEN_EXIT || event.name === events.TOKEN_MOVE_OUT;
      let sourceToken = null;
      if (this.sourceTokenUuid) {
        sourceToken = await globalThis.fromUuid?.(this.sourceTokenUuid).catch(() => null);
      }
      const eligible = token => isDynamicRegionTarget({
          token,
          sourceToken,
          targetMode: this.targetMode,
          excludeSelf: this.excludeSelf
        });
      if (managed && leaving) {
        const region = this.region;
        const inactive = region?.hidden || this.parent?.disabled
          || region?.parent?.regions?.has?.(region.id) === false
          || region?.behaviors?.has?.(this.parent?.id) === false;
        if (!inactive && otherTokens.some(eligible)) return;
        return removeGrants(actor, { regionUuid:grantUuid, effectUuid:this.effectUuid });
      }
      if (this.sourceTokenUuid && (!sourceToken || !eligible(token))) return;

      const gameRef = globalThis.game;
      const isDynamicRegion = Boolean(this.sourceTokenUuid);
      const dynamicRegionFlag = globalThis.foundry?.utils?.getProperty?.(this.region, "flags.gum.dynamicEffectRegion") || {};
      const enterEvent = constRef?.REGION_EVENTS?.TOKEN_ENTER;
      const turnStartEvent = constRef?.REGION_EVENTS?.TOKEN_TURN_START;
      const turnEndEvent = constRef?.REGION_EVENTS?.TOKEN_TURN_END;
      const hasGrant = managed && Array.from(actor.effects ?? []).some(effect => {
        const flags = effect.flags?.gum;
        const grant = flags?.dynamicRegionGrant;
        return flags?.effectUuid === this.effectUuid && !flags.dynamicRegionIndicator
          && (grant?.sourceUuid === grantUuid || grant?.sourceUuids?.includes(grantUuid));
      });
      const appliesPersistent = !hasGrant && (!isDynamicRegion || event?.name === enterEvent);
      const appliesInstant = !restoring && !alreadyApplied(actor, window) && (!isDynamicRegion
        || (this.instantTrigger === "on_enter" && event?.name === enterEvent)
        || (this.instantTrigger === "turn_start" && event?.name === turnStartEvent)
        || (this.instantTrigger === "turn_end" && event?.name === turnEndEvent));
      if (!appliesPersistent && !appliesInstant) return;

      const sourceActor = this.sourceActorUuid
        ? await globalThis.fromUuid?.(this.sourceActorUuid).catch(() => null)
        : null;
      const sourceItem = this.sourceItemUuid
        ? await globalThis.fromUuid?.(this.sourceItemUuid).catch(() => null)
        : null;
      try {
        const effectItem = await gameRef?.gum?.api?.items?.resolve?.(this.effectUuid);
        const isEmitter = Boolean(sourceToken
          && (token.uuid === sourceToken.uuid || token.actor === sourceToken.actor));
        if (isDynamicRegion && appliesPersistent && !isEmitter) {
          await ensureDynamicRegionIndicator(token.actor, {
            effectItem,
            regionUuid: this.region?.uuid,
            sourceTokenUuid: this.sourceTokenUuid,
            controllerActiveEffectUuid: dynamicRegionFlag.controllerActiveEffectUuid ?? null,
            sourceActorUuid: this.sourceActorUuid,
            sourceItemUuid: this.sourceItemUuid,
            mode: this.recipientIconMode,
            customIcon: this.recipientIcon
          });
        }
        // Avoid creating a resistance prompt when policy suppressed all actions.
        const actions = effectItem?.system?.actions;
        if (Array.isArray(actions) && actions.length && actions.every(action =>
          (!appliesInstant && INSTANT_EFFECT_ACTION_TYPES.has(action.type))
          || (!appliesPersistent && PERSISTENT_EFFECT_ACTION_TYPES.has(action.type)))) return;
        const application = await applySceneEffect({
          api: gameRef?.gum?.api,
          effectReference: effectItem || this.effectUuid,
          entities: [token],
          context: {
            mode: isDynamicRegion ? "dynamic-region" : "region",
            source: isDynamicRegion ? "dynamic-region" : "region",
            actionIds: this.actionIds?.size ? [...this.actionIds] : null,
            actor: sourceActor,
            origin: documentName(sourceItem) === "Item" ? sourceItem : null,
            skipDynamicRegionController: managed,
            skipPersistentEffects: !appliesPersistent,
            skipInstantEffects: !appliesInstant,
            durationOverride: managed ? { isPermanent: true, inCombat: false } : null,
            eventData: buildRegionEffectEventData(event, this),
            gumFlags: {
              dynamicRegionController: false,
              ...(managed ? {
                dynamicRegionGrant: {
                  behaviorUuid: this.parent?.uuid ?? null,
                  sourceUuid: grantUuid ?? null,
                  sourceUuids: [grantUuid].filter(Boolean),
                  controllerActiveEffectUuid: dynamicRegionFlag.controllerActiveEffectUuid ?? null,
                  sourceTokenUuid: this.sourceTokenUuid,
                  effectItemUuid: this.effectUuid
                }
              } : {}),
              sceneTrigger: {
                source: isDynamicRegion ? "dynamic-region" : "region",
                sourceUuid: (managed ? grantUuid : this.region?.uuid) ?? null,
                event: event?.name ?? null
              }
            }
          }
        });
        if (appliesInstant && application.targets.length) recordApplication(actor, window);
        return application;
      } catch (error) {
        notifyError(gameRef, error);
      }
    }
  };
}

// A resistance card can be answered after the token has left. Keep instant
// consequences, but never recreate a grant that no longer has a live source.
export async function applyResolvedRegionResistance(apply, item, targets, context) {
  const grant = context.gumFlags?.dynamicRegionGrant;
  const actor = targets[0]?.actor ?? targets[0]?.document?.actor;
  if (!grant?.behaviorUuid || !actor) return apply(item, targets, context);
  return queueRegionOperation(actor, async () => {
    const behavior = await globalThis.fromUuid(grant.behaviorUuid).catch(() => null);
    const region = behavior?.parent;
    const sourceToken = grant.sourceTokenUuid
      ? await globalThis.fromUuid(grant.sourceTokenUuid).catch(() => null) : null;
    const inside = region && !region.hidden && !behavior.disabled && behavior.system.removeOnExit
      && behavior.system.effectUuid === item.uuid
      && (!grant.sourceTokenUuid || sourceToken)
      && Array.from(region.tokens).some(token => token.actor === actor && isDynamicRegionTarget({
        token, sourceToken, targetMode:behavior.system.targetMode, excludeSelf:behavior.system.excludeSelf
      }));
    if (!inside && context.skipInstantEffects) return;
    return apply(item, targets, { ...context, skipDynamicRegionController:true,
      skipPersistentEffects: !inside || context.skipPersistentEffects });
  });
}

export async function cleanupEditedRegionBehavior(behavior, changes) {
  if (behavior.type !== GUM_REGION_EFFECT_BEHAVIOR || behavior.system.sourceTokenUuid) return;
  if (!Object.hasOwn(changes.system ?? {}, "effectUuid")
    && changes.system?.removeOnExit !== false) return;
  const actors = new Set(Array.from(behavior.parent?.tokens ?? [], token => token.actor));
  for (const actor of actors) {
    if (!actor || !canProcessRegionEvent(globalThis.game, null, actor)) continue;
    await removeRegionAppliedEffects(actor, { regionUuid:behavior.uuid });
  }
}

export function registerGumRegionEffectBehavior({
  config = globalThis.CONFIG,
  foundryRef = globalThis.foundry
} = {}) {
  const dataModels = config?.RegionBehavior?.dataModels;
  if (!dataModels || dataModels[GUM_REGION_EFFECT_BEHAVIOR]) return false;

  const BehaviorType = createGumEffectRegionBehaviorType({ foundryRef });
  if (!BehaviorType) return false;
  dataModels[GUM_REGION_EFFECT_BEHAVIOR] = BehaviorType;
  globalThis.Hooks?.on?.("updateRegionBehavior", cleanupEditedRegionBehavior);
  if (config.RegionBehavior.typeIcons) {
    config.RegionBehavior.typeIcons[GUM_REGION_EFFECT_BEHAVIOR] = "fa-solid fa-wand-magic-sparkles";
  }
  return true;
}

const isTokenPlaceable = (entity, foundryRef) => {
  const TokenClass = foundryRef?.canvas?.placeables?.Token;
  return TokenClass ? entity instanceof TokenClass : documentName(entity?.document) === "Token";
};

const isEffectItem = entity => documentName(entity) === "Item" && entity?.type === "effect";

/** Register an optional native action in Monk's Active Tile Triggers. */
export function registerMonksActiveTilesEffectAction({
  hooks = globalThis.Hooks,
  getGame = () => globalThis.game,
  foundryRef = globalThis.foundry
} = {}) {
  if (!hooks?.on) return false;

  hooks.on("setupTileActions", app => {
    const gameRef = getGame();
    if (!app?.registerTileGroup || !app?.registerTileAction) return;

    if (!app.triggerGroups?.gum) app.registerTileGroup("gum", "GUM");
    app.registerTileAction("monks-active-tiles", GUM_MATT_EFFECT_ACTION, {
      name: "GUM.SceneEffects.MATT.ActionName",
      group: "gum",
      ctrls: [
        {
          id: "entity",
          name: "GUM.SceneEffects.MATT.TargetLabel",
          type: "select",
          subtype: "entity",
          options: { show: ["token", "within", "players", "previous", "tagger"] },
          restrict: entity => isTokenPlaceable(entity, foundryRef),
          required: true
        },
        {
          id: "effect",
          name: "GUM.SceneEffects.MATT.EffectLabel",
          type: "select",
          subtype: "entity",
          options: { show: ["previous"] },
          restrict: isEffectItem,
          required: true,
          placeholder: localize(gameRef, "GUM.SceneEffects.MATT.EffectPlaceholder", "Selecione um Item Efeito"),
          defaultType: "items"
        }
      ],
      fn: async (args = {}) => {
        const matt = getGame()?.MonksActiveTiles;
        try {
          const entities = await matt?.getEntities?.(args) ?? [];
          const effects = await matt?.getEntities?.(args, "items", args.action?.data?.effect) ?? [];
          const effect = effects.find(isEffectItem);
          if (!effect || !entities.length) return { tokens: entities, entities, items: effects };

          await applySceneEffect({
            api: getGame()?.gum?.api,
            effectReference: effect,
            entities,
            context: {
              mode: "monks-active-tiles",
              source: "monks-active-tiles",
              eventData: {
                type: args.method ?? "tileTrigger",
                source: "monks-active-tiles",
                tileUuid: args.tile?.uuid ?? null,
                userId: args.userId ?? null
              },
              gumFlags: {
                sceneTrigger: {
                  source: "monks-active-tiles",
                  sourceUuid: args.tile?.uuid ?? null,
                  event: args.method ?? "tileTrigger"
                }
              }
            }
          });
          return { tokens: entities, entities, items: effects };
        } catch (error) {
          notifyError(getGame(), error);
          return { tokens: [], entities: [], items: [] };
        }
      },
      content: async (trigger, action) => {
        const matt = getGame()?.MonksActiveTiles;
        const targetName = await matt?.entityName?.(action.data?.entity ?? "previous");
        const effectName = await matt?.entityName?.(action.data?.effect ?? "previous", "items");
        return `<span class="action-style">${localize(gameRef, "GUM.SceneEffects.MATT.ActionName", "Aplicar Item Efeito GUM")}</span> <span class="details-style">${effectName?.name ?? effectName ?? "—"}</span> → <span class="entity-style">${targetName ?? "—"}</span>`;
      }
    });
  });
  return true;
}
