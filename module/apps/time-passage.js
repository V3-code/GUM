import { DURATION_UNITS as units, calendarDay } from "../utils/temporal-clock.mjs";
import { intervalLabel as duration } from "../utils/temporal-indicators.mjs";
import { timeLandscape } from "../utils/time-review.mjs";
import { passageSeconds, clockParts, targetDelta } from "../utils/time-passage.mjs";
import { ACTIVITIES, narrativeContext, tags } from "../utils/narrative-time.mjs";

const t = (key, data = {}) => game.i18n.format("GUM.Passage." + key, data);
const number = n => n.toLocaleString(game.i18n.lang, {maximumFractionDigits:6});

let panel;

function add(parent, tag, text, cls = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  parent.append(el);
  return el;
}

function describe(line) {
  if (line.expires) return t("Expires");
  if (line.paused) return t("Paused");
  if (line.covered) return t("Covered");
  if (!line.count && line.remaining === 0) return t("Exhausted");
  if (line.unmet) return t("Mismatch." + line.unmet);
  if (!line.count) return t("Partial");
  if (line.before) return t("Waiting", { count: number(line.count) });
  if (!line.recovery) return t("Linked", { count: number(line.count) });
  const unit = t(line.recovery === "hp" ? "HP" : "FP");
  return "+" + number(line.gain) + " " + unit + "   ·   " + number(line.from) + " → " + number(line.to);
}

function drawClock(get, delta, local) {
  const now = game.time.worldTime;
  const {hoursPerDay, minutesPerHour, secondsPerMinute} = calendarDay(game.time.calendar?.days);
  const hour = minutesPerHour * secondsPerMinute, day = hoursPerDay * hour;
  const end = local ? now : now + delta;
  const days = Math.floor(end / day) - Math.floor(now / day);
  const withinDay = time => ((time % day) + day) % day;
  const format = time => {
    const {hours, minutes, seconds} = clockParts(time, {hoursPerDay,minutesPerHour,secondsPerMinute});
    const parts = [hours, minutes].map(n => String(n).padStart(2, "0"));
    if (seconds) parts.push(seconds.toLocaleString(game.i18n.lang, {
      minimumIntegerDigits:2, maximumFractionDigits:6
    }));
    return parts.join(":");
  };
  const digits = get(".digits");
  digits.textContent = format(now);
  if (!local && delta) {
    add(digits, "span", delta < 0 ? "↶" : "→");
    add(digits, "b", format(end));
  }
  get(".moment").textContent = local ? t("Fixed") : days === 1 ? t("NextDay")
    : days < 0 ? "−" + number(-days) + " d" : days ? t("DaysLater", {days:number(days)}) : t("Clock");
  const h = 24 * withinDay(end) / day;
  const night = h < 6 || h >= 19;
  get("#ghhigh").setAttribute("stop-color", night ? "#151e3b" : h < 16 ? "#4b738c" : "#42415b");
  get("#ghlow").setAttribute("stop-color", night ? "#63749e" : h < 16 ? "#c5bc99" : "#eda369");
  get("#ghorb").setAttribute("transform", "translate(0 " + (night ? -14 : Math.round((h-16)*4)) + ")");
  get("#ghorb").lastElementChild.setAttribute("fill", night ? "#e6eaff" : "#ffe3a8");
}

function draw(parent, plan, expanded) {
  const scroll = parent.scrollTop;
  parent.replaceChildren();
  if (!plan.groups.length) add(parent, "p", t("Empty"));
  for (const group of plan.groups) {
    const card = add(parent, "article", "", "person");
    const toggle = add(card, "button", "");
    toggle.type = "button";
    const crest = add(toggle, "span", "", "crest");
    if (group.img) crest.style.backgroundImage = "url(" + JSON.stringify(group.img) + ")";
    else add(crest, "i", "", "fa-solid fa-user");
    const title = add(toggle, "span", "");
    add(title, "strong", group.name);
    const lines = group.lines;
    add(title, "small", lines.length === 1 ? lines[0].name : t("Effects", { count:lines.length }));
    const amount = add(toggle, "span", "", "amount");
    for (const [key, pool] of Object.entries(group.pools)) {
      const from = lines.find(line => line.recovery === key && line.from != null).from;
      if (Object.keys(group.pools).length === 1) add(amount,"span",number(from) + " → " + number(pool.value));
      add(amount,"b","+" + number(pool.value - from) + " " + t(key === "hp" ? "HP" : "FP"),pool.value > from ? "change" : "");
    }
    const other = lines.filter(line => line.gain == null);
    if (other.length) {
      const attention = other.find(line => line.before || line.count) ?? other.find(line => line.expires);
      const status = add(amount,"small",describe(attention ?? other[0]));
      if (attention) status.className = "warn";
      if (other.length > 1) status.append(" (+" + (other.length-1) + ")");
    }
    add(toggle,"i","","arrow fa-solid fa-chevron-down");
    const details = add(card,"div","","reason");
    const update = () => {
      details.hidden = !expanded.has(group.uuid);
      toggle.setAttribute("aria-expanded", String(!details.hidden));
    };
    toggle.onclick = () => {
      if (details.hidden) expanded.add(group.uuid);
      else expanded.delete(group.uuid);
      update();
    };
    update();
    for (const line of group.lines) {
      const row = add(details, "div", "");
      add(row, "b", line.name);
      add(row, "span", " · " + describe(line), line.gain ? "change" : "");
      const notes = [];
      if (line.activities?.length) notes.push(line.activities.map(k=>game.i18n.localize("GUM.Narrative."+k)).join(" / "));
      if (line.missing?.length) notes.push(t("Missing",{tags:line.missing.join(", ")}));
      if (line.blocked?.length) notes.push(t("Blocked",{tags:line.blocked.join(", ")}));
      if (line.remaining != null) notes.push(t("Left",{count:line.remaining}));
      if (line.before) notes.push(t("Backlog", {count:number(line.before)}));
      if (line.count && line.recovery) notes.push("× " + number(line.count));
      if (line.remainder) notes.push(number(line.remainder) + " / " + number(line.seconds) + " s");
      if (notes.length) add(row, "small", notes.join(" · "));
    }
  }
  parent.scrollTop = scroll;
}

class TimePassage extends Application {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id:"gum-time-passage", classes:["gum","gum-time-passage","theme-dark"],
      template:"systems/gum/templates/apps/time-passage.hbs", width:690, height:Math.min(800, window.innerHeight - 36), minWidth:360, resizable:true
    });
  }

  get title() { return t("Title"); }

  getData() {
    const { groups, circumstances } = game.gum.temporal.preview({ delta:1 });
    this.eligible = groups.filter(group => group.lines.some(line => !line.expires));
    return {
      ...timeLandscape(), circumstances,
      activities: ACTIVITIES.map(key=>({key,label:game.i18n.localize("GUM.Narrative."+key)})),
      fields: Object.keys(units).map(key => ({ key, value:key === "hours" ? 1 : 0,
        label:game.i18n.localize("GUM.Period." + key[0].toUpperCase() + key.slice(1)) }))
    };
  }

  activateListeners(html) {
    super.activateListeners(html);
    const api = game.gum.temporal;
    // ApplicationV1 passes the rendered template itself, not the window wrapper.
    const root = html[0].matches(".tempo") ? html[0] : html[0].querySelector(".tempo");
    const get = selector => root.querySelector(selector);
    const field = name => get('[name="' + name + '"]');
    const scope = field("scope");
    const search = field("searchActor");
    const roster = get("[data-roster]");
    const more = get("[data-more]");
    const all = get("[data-all]");
    const selected = new Set();
    const world = new Map(Array.from(game.actors, actor => [actor.uuid, actor]));
    const eligible = this.eligible;
    const normalize = value => value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
    let candidates = [], matches = [], limit = 10;
    const renderRoster = () => {
      const query = normalize(search.value);
      matches = candidates.filter(actor => !query || normalize(actor.label).includes(query));
      const visible = scope.value === "local" && !query ? matches.filter(a => selected.has(a.uuid)) : matches;
      roster.replaceChildren();
      for (const actor of visible.slice(0, limit)) {
        const label = add(roster, "label", "", "chip");
        const input = add(label, "input", "");
        input.type = "checkbox";
        input.value = actor.uuid;
        input.checked = selected.has(actor.uuid);
        input.dataset.actor = "";
        label.append(actor.label);
      }
      if (!visible.length) add(roster,"span",t(!candidates.length ? "NoEligible" :
        query ? "NoMatch" : "SearchActor"),"sub");
      more.hidden = visible.length <= limit;
      all.hidden = !matches.length || (scope.value === "local" && !query);
      all.textContent = t("MarkGroup",{count:matches.length});
      get("[data-selection-count]").textContent = t("Marked",{count:selected.size,total:candidates.length});
      get("[data-none]").disabled = !selected.size;
      search.hidden = !candidates.length || (scope.value !== "local" && candidates.length <= 10);
    };
    const selectGroup = () => {
      selected.clear();
      search.value = "";
      limit = 10;
      const mode = scope.value;
      const tokens = globalThis.canvas?.tokens;
      const scene = new Map((mode === "controlled" ? tokens?.controlled : tokens?.placeables ?? [])
        ?.filter(token => token.actor).map(token => [token.actor.uuid, token]));
      candidates = eligible.filter(({uuid}) => {
        if (mode === "players") {
          const actor = world.get(uuid);
          return actor?.type === "character" && actor.hasPlayerOwner;
        }
        return mode === "local" || scene.has(uuid);
      }).map(({uuid,name}) => {
        const token = scene.get(uuid);
        const source = !world.has(uuid) && mode === "local" ? game.scenes?.get(uuid.split(".")[1])?.name : "";
        return {uuid,label:[token?.name || name,source].filter(Boolean).join(" · ")};
      }).sort((a,b) => a.label.localeCompare(b.label, game.i18n.lang));
      if (mode !== "local") for (const actor of candidates) selected.add(actor.uuid);
      renderRoster();
    };
    const submit = get("[data-apply]");
    const confirm = field("confirm");
    const result = get(".people");
    const expanded = new Set(), chosen = new Set();
    const custom = get(".custom"), other = get("[data-other]");
    const suggestions = [...root.querySelectorAll("[data-tag]")];
    let request, plan, busy = false, reviewing = false;
    const enable = () => {
      submit.disabled = busy || !plan || (reviewing && !confirm.checked)
        || (request.selected !== null && !plan.groups.length);
    };
    const operation = field("operation");
    const dayField = field("targetDay");
    const targetFields = [field("targetHour"), field("targetMinute"), field("targetSecond")];
    const calendar = calendarDay(game.time.calendar?.days);
    let byTime = false, initialized = false, customDuration = false;
    function initTarget() {
      const now = game.time.worldTime;
      const { day, within } = clockParts(now, calendar);
      const { hours, minutes, seconds } = clockParts(now + units.hours, calendar);
      const offset = Math.floor((within + units.hours) / day);
      dayField.value = offset > 1 ? "offset" : String(offset);
      field("offset").value = Math.max(2, offset);
      targetFields.forEach((input, i) => {
        input.value = String([hours,minutes,Math.floor(seconds)][i]).padStart(2,"0");
        input.max = [calendar.hoursPerDay,calendar.minutesPerHour,calendar.secondsPerMinute][i]-1;
      });
      initialized = true;
    }
    const showReview = active => {
      reviewing = active;
      confirm.checked = false;
      get(".config").hidden = active;
      get(".review").hidden = get(".check").hidden = get("[data-back]").hidden = !active;
      get("[data-review]").hidden = active || !get("[data-review]").textContent;
      const time = duration(Math.abs(request.delta));
      const correction = request.clockOnly;
      const reverse = request.delta < 0;
      const title = t(correction ? (reverse ? "ReviewRewind" : "ReviewAdjust") : "Review");
      get(".review .cap").textContent = title;
      submit.textContent = !active && (plan?.large || correction) ? title
        : t(active ? (correction ? (reverse ? "RewindTime" : "AdjustTime") : "ConfirmTime")
          : request.selected ? "ApplyTime" : "Advance", {time});
      if (active) {
        root.scrollTop = 0;
        get("[data-recap]").textContent = correction
          ? [t("Clock"), (reverse ? "−" : "+") + time].join(" · ")
          : [time, scope.selectedOptions[0].textContent,
            field("activity").selectedOptions[0].textContent, ...request.context.tags].join(" · ");
        get(".check span").textContent = correction ? t("ConfirmAdjust")
          : t(plan.review ? "GuardReview" : "Guard", {count:number(plan.total)});
        confirm.focus();
      }
      enable();
    };
    let pending = 0;
    const refresh = () => {
      plan = null;
      const local = scope.value !== "world";
      const offset = dayField.value === "offset" ? field("offset").valueAsNumber : Number(dayField.value);
      const [hours,minutes,seconds] = targetFields.map(input => input.valueAsNumber);
      const span = passageSeconds(Object.fromEntries(Object.keys(units).map(k => [k,field(k).value])));
      const delta = byTime ? targetDelta(game.time.worldTime, {offset,hours,minutes,seconds}, calendar)
        : operation.value === "rewind" ? -span : span;
      const valid = delta && (byTime || Object.keys(units).every(k => field(k).validity.valid));
      const reverse = delta < 0;
      const correction = !local && (reverse || operation.value !== "normal");
      operation.disabled = local;
      operation.hidden = byTime && reverse && !local;
      get("[data-reverse]").hidden = !operation.hidden;
      operation.querySelector('[value="rewind"]').hidden = byTime;
      root.classList.toggle("is-adjusting",correction);
      get(".destination").hidden = !byTime;
      get("[data-offset]").hidden = dayField.value !== "offset";
      get(".times").hidden = byTime;
      custom.hidden = byTime || !customDuration;
      get("[data-time-title]").textContent = t(byTime ? "Destination" : "Duration");
      get(".pair").hidden = get("[data-narrative]").hidden = correction;
      get(".passage-selection").hidden = !local;
      get(".summary b").textContent = t(local ? "Individual" : "Clock");
      get(".summary .sub").textContent = t(correction ? "CorrectionHint" : local ? "LocalHint" : "WorldHint");
      get(".info .cap").textContent = t(correction ? "Adjust" : "ByActor");
      get("[data-summary]").textContent = "";
      drawClock(get, valid ? delta : 0, local);
      get("[data-duration-label]").textContent = valid ? (reverse ? "−" : "+") + duration(Math.abs(delta)) : "";
      root.querySelectorAll("[data-mode]").forEach(btn =>
        btn.setAttribute("aria-pressed",String((btn.dataset.mode === "target") === byTime)));
      root.querySelectorAll("[data-duration]").forEach(btn =>
        btn.setAttribute("aria-pressed", String(custom.hidden && +btn.dataset.duration === span)));
      get("[data-custom]").setAttribute("aria-pressed", String(!custom.hidden));
      request = { delta, clockOnly:correction, selected:local ? [...selected] : null,
        context:narrativeContext({activity:field("activity").value,tags:[...chosen,...tags(field("tags").value)]}) };
      suggestions.forEach(btn => btn.setAttribute("aria-pressed", String(request.context.tags.includes(btn.dataset.tag))));
      get("[data-clear]").hidden = !request.context.tags.length;
      if (!valid) result.textContent = t(byTime ? (delta === 0 ? "SameTime" : "InvalidTarget") : "Invalid");
      else if (local && reverse) result.textContent = t("WorldOnly");
      else if (local && !request.selected.length) result.textContent = t("Select");
      else {
        try {
          plan = api.preview(request);
          pending = plan.pendingConditions;
          if (correction) {
            result.replaceChildren();
            const note = add(result,"div","","correction");
            add(note,"strong",t(reverse ? "KeepEffects" : "SkipEffects"));
            add(note,"p",t(reverse ? "KeepIntervals" : "SkipIntervals"));
            add(note,"p",t("External"));
          } else {
            draw(result, plan, expanded);
            get("[data-summary]").textContent = t("Summary", {actors:plan.groups.length, count:number(plan.total)});
            add(result,"p",t(local ? "LocalCaveat" : "Caveat"),"sub");
          }
        } catch (error) {
          plan = null;
          console.error("GUM | Time preview", error);
          result.textContent = t("Error");
        }
      }
      get("[data-review]").textContent = pending ? t("Pending") + " (" + pending + ")" : "";
      showReview(false);
    };
    root.querySelectorAll("[data-mode]").forEach(btn => btn.onclick = () => {
      byTime = btn.dataset.mode === "target";
      if (byTime && !initialized) initTarget();
      if (operation.value === "rewind") operation.value = "normal";
      refresh();
    });
    root.addEventListener("input", event => {
      const input = event.target;
      if (input === confirm) return enable();
      if (input === search) {
        limit = 10;
        return renderRoster();
      }
      if (input === scope && scope.value !== "world") selectGroup();
      if (input.hasAttribute("data-actor")) {
        if (input.checked) selected.add(input.value);
        else selected.delete(input.value);
        get("[data-selection-count]").textContent = t("Marked",{count:selected.size,total:candidates.length});
        get("[data-none]").disabled = !selected.size;
      }
      refresh();
    });
    search.onkeydown = event => {
      if (event.key === "Enter") event.preventDefault();
    };
    more.onclick = () => {
      limit += 10;
      renderRoster();
    };
    const bindTag = btn => btn.onclick = () => {
      const key = btn.dataset.tag;
      const draft = tags(field("tags").value);
      if (chosen.has(key) || draft.includes(key)) {
        chosen.delete(key);
        field("tags").value = draft.filter(tag => tag !== key).join(", ");
      } else chosen.add(key);
      refresh();
    };
    suggestions.forEach(bindTag);
    const toggleOther = open => {
      get(".expanded").hidden = !open;
      other.setAttribute("aria-expanded", String(open));
      if (open) field("tags").focus();
    };
    const addTags = () => {
      for (const key of tags(field("tags").value)) {
        chosen.add(key);
        if (suggestions.some(btn => btn.dataset.tag === key)) continue;
        const btn = add(get("[data-tags]"),"button",key,"chip");
        btn.type = "button";
        btn.dataset.tag = key;
        other.before(btn);
        suggestions.push(btn);
        bindTag(btn);
      }
      field("tags").value = "";
      toggleOther(false);
      refresh();
    };
    other.onclick = () => get(".expanded").hidden ? toggleOther(true) : addTags();
    get("[data-add]").onclick = addTags;
    field("tags").onkeydown = e => {
      if (e.key === "Enter") { e.preventDefault(); addTags(); }
    };
    get("[data-clear]").onclick = () => {
      chosen.clear();
      field("tags").value = "";
      refresh();
    };
    get("[data-custom]").onclick = () => {
      customDuration = true;
      refresh();
      field("hours").select();
    };
    get("[data-back]").onclick = refresh;
    root.querySelectorAll("[data-duration]").forEach(button => button.onclick = () => {
      customDuration = false;
      let value = Number(button.dataset.duration);
      for (const [key, unit] of Object.entries(units)) {
        field(key).value = Math.floor(value / unit);
        value %= unit;
      }
      refresh();
    });
    all.onclick = () => {
      for (const actor of matches) selected.add(actor.uuid);
      renderRoster();
      refresh();
    };
    get("[data-none]").onclick = () => {
      selected.clear();
      renderRoster();
      refresh();
    };
    get("[data-review]").onclick = async () => {
      if (api.recovery()) await recoverPassage();
      else await api.review();
      pending = api.pending().length;
      refresh();
    };
    submit.onclick = async () => {
      if (busy || submit.disabled) return;
      if (plan.large && !reviewing) return showReview(true);
      busy = true;
      enable();
      try {
        const status = await api.apply(request, plan.signature, confirm.checked);
        if (status === "Applied") {
          ui.notifications.info(t(request.clockOnly ? "ClockUpdated" : "Applied"));
          await this.close();
        } else if (status === "Incomplete" || status === "Conflict") {
          await recoverPassage();
        } else ui.notifications.warn(t(status));
      } catch (error) {
        console.error("GUM | Time passage", error);
        ui.notifications.error(t("Error"));
      } finally {
        busy = false;
        if (root.isConnected) refresh();
      }
    };
    refresh();
  }
}

let recoveryDialog;
async function recoverPassage() {
  const api = game.gum.temporal;
  const info = api.recovery();
  if (!info || recoveryDialog) return;
  const action = info.uncertain ? "cancelClock" : info.conflicts ? "skipMissing" : "resume";
  const title = t("Recovery");
  const hint = t(info.uncertain ? "ClockUncertain" : info.conflicts ? "Conflict" : "ResumeHint",info);
  const body = document.createElement("section");
  body.className = "tempo pending-notice";
  add(body,"strong",t("RecoveryProgress",info));
  if (info.queued) add(body,"p",t("RecoveryQueue",info));
  add(body,"p",hint);
  for (const conflict of info.details) add(body,"p",conflict);
  add(body,"p",t("RecoverySafety"));
  recoveryDialog = true;
  try {
    const confirmed = await new Promise(resolve=>new Dialog({
      title,content:body.outerHTML,
      buttons:{
        later:{label:game.i18n.localize("GUM.Time.Later"),callback:()=>resolve(false)},
        apply:{label:t(info.uncertain ? "CancelClock" : info.conflicts ? "SkipMissing" : "Resume"),
          callback:()=>resolve(true)}
      },
      default:"later",close:()=>resolve(false)
    },{id:"gum-time-recovery",classes:["dialog","gum-time-review","theme-dark"],width:530,height:"auto"}).render(true));
    if (!confirmed) return;
    const result = await api.recover(info.id,action,info.check);
    if (result === "Recovered") {
      ui.notifications.info(t(result));
      if (api.pending().length) await api.review();
    } else if (result === "Incomplete" && api.recovery()?.id !== info.id) {
      recoveryDialog = false;
      return await recoverPassage();
    } else ui.notifications.warn(t(result));
  } catch (error) {
    console.error("GUM | Temporal recovery",error);
    ui.notifications.error(t("Incomplete"));
  } finally { recoveryDialog = false; }
}

export function openTimePassage() {
  if (!game.gum.temporal.isAuthority()) return ui.notifications.warn(t("Busy"));
  if (game.gum.temporal.recovery()) return recoverPassage();
  if (panel?.rendered) return panel.bringToTop();
  panel = new TimePassage();
  panel.render(true);
}
