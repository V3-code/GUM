// The arbiter grants a short exclusive turn. It never runs document operations
// for another user. The requesting client still needs its own Foundry permissions.
const CHANNEL = "system.gum";
const TYPE = "talent:turn";
const LEASE = 30000;
const WAIT = 6000;
const RECENT = 120000;

export function talentRevision(subject) {
  if (subject.type === "talent_tree") return JSON.stringify(subject.getFlag("gum", "talentDefinitionRevision") ?? null);
  return JSON.stringify((subject.getFlag("gum", "talentTrees") ?? []).map(r => r.revision ?? null));
}

function authority(users) {
  const active = Array.from(users).filter(u => u.active).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return users.activeGM?.id ?? active.find(u => u.isGM)?.id ?? active[0]?.id;
}

export function createTalentCoordinator({ socket, users, userId, randomID, now = Date.now, lookup }) {
  const turns = new Map(), waiting = new Map(), finished = new Map(), fences = new Map();
  const leader = () => authority(users);
  const connected = () => socket.connected !== false;
  function expire() {
    for (const map of [turns, finished, fences]) {
      for (const [key, value] of map) if (value.until <= now()) {
        if (map === turns) finished.set(value.id, { until: now() + RECENT });
        map.delete(key);
      }
    }
  }

  function send(message) {
    // Foundry forwards system messages to the other clients only.
    receive(message);
    if (connected()) socket.emit(CHANNEL, message);
  }

  function receive(msg) {
    if (msg?.type !== TYPE || typeof msg.id !== "string" || typeof msg.key !== "string"
      || typeof msg.subject !== "string" || typeof msg.revision !== "string") return;
    expire();
    const { id, key, phase } = msg;
    if (phase === "request") {
      if (msg.leader !== userId || leader() !== userId || finished.has(id)) return;
      const current = turns.get(key);
      if (current?.id === id) return;
      const known = fences.get(msg.subject);
      let local;
      try { local = lookup?.(msg.subject); } catch { /* Unloaded compendium or token. */ }
      const stale = known ? known.revision !== msg.revision :
        typeof local?.getFlag === "function" && talentRevision(local) !== msg.revision;
      const error = current ? "TalentBusy" : stale ? "DraftChanged" : null;
      if (error) finished.set(id, { until: now() + RECENT });
      send({ ...msg, phase: "answer", error });
    } else if (phase === "answer" && msg.leader === leader()) {
      if (!msg.error && !finished.has(id) && !turns.has(key)) {
        // Mirror grants so that a newly elected leader also sees active turns.
        turns.set(key, { id, until: now() + LEASE });
      }
      const request = waiting.get(id);
      if (request && request.key === key && request.leader === msg.leader) {
        request.finish(msg.error || (turns.get(key)?.id === id ? null : "TalentBusy"));
      }
    } else if (phase === "release" && turns.get(key)?.id === id) {
      turns.delete(key);
      finished.set(id, { until: now() + RECENT });
      if (msg.committed) fences.set(msg.subject, { revision: msg.revision, until: now() + LEASE });
    }
  }
  socket.on(CHANNEL, receive);

  return async function run(subject, operation) {
    expire();
    const leaderId = leader();
    if (!connected() || !leaderId) return "TalentOffline";
    const key = subject.parent?.documentName === "Actor" ? subject.parent.uuid : subject.uuid;
    const id = randomID();
    const revision = talentRevision(subject);
    const request = { type: TYPE, phase: "request", key, subject: subject.uuid, leader: leaderId, id, revision };
    const started = now();
    const error = await new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(result);
      };
      const timer = setTimeout(() => finish("TalentOffline"), WAIT);
      waiting.set(id, { finish, key, leader: leaderId });
      if (leaderId === userId) receive(request);
      else socket.emit(CHANNEL, request);
    });
    if (error) return error;
    function check() {
      if (!connected() || leader() !== leaderId || turns.get(key)?.id !== id || now() - started >= LEASE) return "TalentOffline";
      if (talentRevision(subject) !== revision) return "DraftChanged";
      return null;
    }
    try {
      return check() || await operation(check, id);
    } finally {
      const after = talentRevision(subject);
      send({ ...request, phase: "release", revision: after, committed: after !== revision });
    }
  };
}

let coordinator;

export function registerTalentSocket() {
  coordinator ??= createTalentCoordinator({
    socket: game.socket, users: game.users, userId: game.user.id,
    randomID: () => foundry.utils.randomID(),
    lookup: uuid => globalThis.fromUuidSync?.(uuid, { strict: false })
  });
}

export function coordinateTalents(subject, operation) {
  if (coordinator) return coordinator(subject, operation);
  if (globalThis.game?.socket) return Promise.resolve("TalentOffline");
  return operation(() => null, undefined);
}
