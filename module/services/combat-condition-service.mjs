import { SYSTEM_ID } from "../config/constants.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";

const CONDITION_FLAG = "conditions";
const CONDITION_EFFECTS = Object.freeze({
  queimado: { label: "CMET.Conditions.Burning", icon: "icons/svg/fire.svg", aliases: ["queimadura"] },
  desnorteado: { label: "CMET.Conditions.Dazed", icon: "icons/svg/daze.svg" },
  silenciado: { label: "CMET.Conditions.Silenced", icon: "icons/svg/silenced.svg" }
});
const namespace = () => globalThis.game?.system?.id ?? SYSTEM_ID;
const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const pendingConditionRequests = new Map();
const completedConditionRequests = new Map();
let conditionHooksRegistered = false;

function normalizeConditionText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLocaleLowerCase();
}

function effectCollection(document) {
  const collection = document?.effects;
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (Array.isArray(collection.contents)) return collection.contents;
  if (typeof collection.values === "function") return [...collection.values()];
  try { return [...collection]; } catch { return Object.values(collection); }
}

function statusCollection(catalog) {
  if (!catalog) return [];
  if (Array.isArray(catalog)) return catalog.filter((entry) => entry?.id);
  return Object.values(catalog).filter((entry) => entry?.id);
}

function configuredStatus(key) {
  const catalog = globalThis.CONFIG?.statusEffects;
  if (!catalog) return null;
  return catalog[key] ?? statusCollection(catalog).find((entry) => entry.id === key) ?? null;
}

function localizedConditionLabel(definition) {
  return globalThis.game?.i18n?.localize?.(definition.label) ?? definition.label;
}

export function getConditionStatusOptions() {
  registerConditionStatusEffects();
  return Object.entries(CONDITION_EFFECTS)
    .map(([key, definition]) => ({
      key,
      label: definition.label,
      localizedLabel: localizedConditionLabel(definition),
      icon: configuredStatus(key)?.img ?? definition.icon,
      aliases: [...(definition.aliases ?? [])],
      registered: Boolean(configuredStatus(key))
    }))
    .filter((entry) => !globalThis.CONFIG?.statusEffects || entry.registered);
}

export function resolveConditionKey(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { input: raw, key: null, reason: "empty", candidates: [] };

  const options = getConditionStatusOptions();
  const exact = options.find((option) => option.key === raw);
  if (exact) return { input: raw, key: exact.key, matchedBy: "id", option: exact, candidates: [exact.key] };

  const folded = normalizeConditionText(raw);
  const aliasMatches = options.filter((option) => option.aliases.some((alias) => normalizeConditionText(alias) === folded));
  if (aliasMatches.length === 1) {
    const [option] = aliasMatches;
    return { input: raw, key: option.key, matchedBy: "alias", option, candidates: [option.key] };
  }

  const labelMatches = options.filter((option) => [option.key, option.localizedLabel, option.label]
    .some((candidate) => normalizeConditionText(candidate) === folded));
  if (labelMatches.length === 1) {
    const [option] = labelMatches;
    return { input: raw, key: option.key, matchedBy: "label", option, candidates: [option.key] };
  }

  return {
    input: raw,
    key: null,
    reason: aliasMatches.length > 1 || labelMatches.length > 1 ? "ambiguous" : "unknown",
    candidates: [...new Set([...aliasMatches, ...labelMatches].map((option) => option.key))]
  };
}

function canonicalConditionKey(key) {
  return resolveConditionKey(key).key ?? key;
}

function actorHasStatus(actor, key) {
  if (actor?.hasStatusEffect?.(key)) return true;
  if (actor?.statuses?.has?.(key)) return true;
  return effectCollection(actor).some((effect) => effectMatchesCondition(effect, key));
}

function valuesFromCollection(collection) {
  if (!collection) return [];
  if (collection instanceof Set) return [...collection];
  if (Array.isArray(collection)) return collection;
  if (Array.isArray(collection.contents)) return collection.contents;
  if (typeof collection.values === "function") return [...collection.values()];
  try { return [...collection]; } catch { return Object.values(collection); }
}

export function getConditionStatusSnapshot(actor, key) {
  const resolution = resolveConditionKey(key);
  const canonical = resolution.key;
  const effects = canonical ? effectCollection(actor).filter((effect) => effectMatchesCondition(effect, canonical)) : [];
  return {
    input: resolution.input,
    conditionKey: canonical,
    resolution: resolution.matchedBy ?? resolution.reason ?? null,
    registered: Boolean(canonical && configuredStatus(canonical)),
    actorUuid: actor?.uuid ?? actor?.id ?? null,
    active: Boolean(canonical && actorHasStatus(actor, canonical)),
    statuses: valuesFromCollection(actor?.statuses),
    effects: effects.map((effect) => ({
      id: effect?.id ?? null,
      statuses: valuesFromCollection(effect?.statuses),
      origin: effect?.origin ?? null,
      conditionKey: effect?.getFlag?.(namespace(), "conditionKey") ?? effect?.flags?.[namespace()]?.conditionKey ?? null,
      sourceIds: effect?.getFlag?.(namespace(), "sourceIds") ?? effect?.flags?.[namespace()]?.sourceIds ?? [],
      sourceItemUuids: effect?.getFlag?.(namespace(), "sourceItemUuids") ?? effect?.flags?.[namespace()]?.sourceItemUuids ?? [],
      durationTurns: effect?.getFlag?.(namespace(), "durationTurns") ?? effect?.flags?.[namespace()]?.durationTurns ?? null,
      conditionDuration: effect?.getFlag?.(namespace(), "duration") ?? effect?.flags?.[namespace()]?.duration ?? null,
      duration: effect?.duration ?? null
    }))
  };
}

function conditionError(code, key, actor, cause) {
  const error = new Error(`CMET | Falha ao sincronizar a condição "${key}" (${code}).`);
  error.name = "ConditionSyncError";
  error.code = code;
  error.conditionKey = key;
  error.actorUuid = actor?.uuid ?? actor?.id ?? null;
  if (cause) error.cause = cause;
  return error;
}

function isUnmanagedCondition(result) {
  return result?.ok === true && result.status === "unmanaged";
}

async function requireConditionEffectSync(actor, key, condition) {
  const result = await syncConditionEffect(actor, key, condition);
  if (!result.ok && !isUnmanagedCondition(result)) throw conditionError(result.code, key, actor, result.cause);
  return result;
}

export function getDazed(actor) { return actor?.getFlag?.(namespace(), CONDITION_FLAG)?.desnorteado ?? null; }
export function getNamedCondition(actor, key) {
  const flags = actor?.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  const canonical = canonicalConditionKey(key);
  return flags[canonical] ?? flags[key] ?? (canonical === "queimado" ? flags.queimadura : null) ?? null;
}
function conditionSources(condition) {
  if (!condition) return [];
  if (Array.isArray(condition.sources)) return condition.sources.map((source) => ({ ...source }));
  return condition.source ? [{ id: condition.source, ...condition }] : [{ id: "legacy", ...condition }];
}
function effectMatchesCondition(effect, key) {
  return effect.statuses?.has?.(key) || effect.statuses?.includes?.(key)
    || effect.getFlag?.(namespace(), "conditionKey") === key;
}
async function syncConditionEffect(actor, key, condition) {
  key = canonicalConditionKey(key);
  const definition = CONDITION_EFFECTS[key];
  if (!definition) return { ok: true, status: "unmanaged", conditionKey: key };
  const catalog = registerConditionStatusEffects();
  if (catalog && !configuredStatus(key)) return { ok: false, code: "status-not-registered", conditionKey: key };
  if (!actor) return { ok: false, code: "actor-not-found", conditionKey: key };
  if (condition?.active && !actor.toggleStatusEffect && !actor.createEmbeddedDocuments) {
    return { ok: false, code: "actor-missing-active-effect-api", conditionKey: key };
  }
  const existingEffects = effectCollection(actor).filter((effect) => effectMatchesCondition(effect, key));
  if (!condition?.active) {
    if (!existingEffects.length) return { ok: true, status: "already-removed", conditionKey: key };
    if (!actor.deleteEmbeddedDocuments) return { ok: false, code: "actor-missing-delete-api", conditionKey: key };
    try {
      await actor.deleteEmbeddedDocuments("ActiveEffect", existingEffects.map((effect) => effect.id).filter(Boolean));
      return { ok: true, status: "removed", conditionKey: key };
    } catch (cause) {
      return { ok: false, code: "effect-delete-failed", conditionKey: key, cause };
    }
  }
  let existing = existingEffects[0];
  if (existingEffects.length > 1) {
    if (!actor.deleteEmbeddedDocuments) return { ok: false, code: "duplicate-effect-cleanup-unavailable", conditionKey: key };
    try {
      await actor.deleteEmbeddedDocuments("ActiveEffect", existingEffects.slice(1).map((effect) => effect.id).filter(Boolean));
    } catch (cause) {
      return { ok: false, code: "duplicate-effect-cleanup-failed", conditionKey: key, cause };
    }
  }
  if (!existing && actor.toggleStatusEffect) {
    let toggled;
    try {
      toggled = await actor.toggleStatusEffect(key, { active: true });
    } catch (cause) {
      return { ok: false, code: "status-toggle-failed", conditionKey: key, cause };
    }
    existing = toggled && typeof toggled === "object" ? toggled : effectCollection(actor).find((effect) => effectMatchesCondition(effect, key));
    if (toggled === false) return { ok: false, code: "status-removed-unexpectedly", conditionKey: key };
    if (!existing && (toggled === true || actorHasStatus(actor, key))) {
      return { ok: true, status: toggled === true ? "already-active" : "active", conditionKey: key };
    }
    if (!existing && toggled === undefined) return { ok: false, code: "status-not-active", conditionKey: key };
  }
  const sourceIds = conditionSources(condition).map(({ id }) => id).filter(Boolean);
  const sourceItemUuids = conditionSources(condition).map((source) => source.sourceItem ?? source.itemUuid).filter(Boolean);
  const existingStatuses = existing?.statuses instanceof Set ? [...existing.statuses] : [...(existing?.statuses ?? [])];
  const existingScopeFlags = existing?.flags?.[namespace()] ?? {};
  const data = {
    name: globalThis.game?.i18n?.localize?.(definition.label) ?? key,
    img: definition.icon,
    origin: condition.origin ?? condition.itemUuid ?? null,
    statuses: [...new Set([...existingStatuses, key])],
    flags: { ...(existing?.flags ?? {}), [namespace()]: { ...existingScopeFlags, conditionKey: key, sourceIds, sourceItemUuids, durationTurns: condition.durationTurns ?? null, duration: condition.duration ?? null, appliedTurnKey: condition.appliedTurnKey ?? null } },
    duration: {}
  };
  try {
    if (existing?.update) await existing.update(data);
    else {
      if (existing) return { ok: false, code: "effect-update-api-missing", conditionKey: key };
      const created = await actor.createEmbeddedDocuments("ActiveEffect", [data]);
      existing = created?.[0] ?? effectCollection(actor).find((effect) => effectMatchesCondition(effect, key));
      if (!existing && !actorHasStatus(actor, key)) return { ok: false, code: "effect-not-persisted", conditionKey: key };
    }
  } catch (cause) {
    return { ok: false, code: "effect-persist-failed", conditionKey: key, cause };
  }
  return { ok: true, status: existingEffects.length ? "updated" : "created", conditionKey: key, effect: existing ?? null };
}
export async function syncNamedConditionEffect(actor, key) {
  const canonical = canonicalConditionKey(key);
  return syncConditionEffect(actor, canonical, getNamedCondition(actor, canonical));
}
export async function syncExistingConditionEffects(actors = []) {
  for (const actor of new Set(actors)) {
    const flags = actor?.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
    for (const [key, condition] of Object.entries(flags)) {
      if (!condition?.active || !CONDITION_EFFECTS[canonicalConditionKey(key)]) continue;
      const result = await syncConditionEffect(actor, canonicalConditionKey(key), condition);
      if (!result.ok) console.error("CMET | Falha ao restaurar o Active Effect da condição.", { actor: actor?.uuid ?? actor?.id ?? null, conditionKey: key, result });
    }
  }
}

function conditionKeyFromEffect(effect) {
  const flaggedKey = effect?.getFlag?.(namespace(), "conditionKey");
  if (CONDITION_EFFECTS[flaggedKey]) return flaggedKey;
  const statuses = effect?.statuses instanceof Set ? effect.statuses : new Set(effect?.statuses ?? []);
  return Object.keys(CONDITION_EFFECTS).find((key) => statuses.has(key)) ?? null;
}

function actorHasConditionEffect(actor, key) {
  return actorHasStatus(actor, canonicalConditionKey(key));
}

async function synchronizeConditionFlagFromEffect(effect, active) {
  const actor = effect?.parent;
  const key = conditionKeyFromEffect(effect);
  if (!actor || !key || getActorUpdateAuthority(actor)?.id !== game.user?.id) return;
  if (active) {
    if (getNamedCondition(actor, key)?.active) return;
    const defaults = key === "queimado" ? { periodicDamage: 5, durationTurns: 3 } : {};
    await setConditionDirect(actor, key, {
      ...defaults,
      active: true,
      source: `effect:${effect.id}`,
      sources: [{ ...defaults, id: `effect:${effect.id}`, manual: true }]
    });
    return;
  }
  if (!actorHasConditionEffect(actor, key)) await actor.unsetFlag(namespace(), `${CONDITION_FLAG}.${key}`);
}

export function registerConditionHooks() {
  if (conditionHooksRegistered || !globalThis.Hooks) return;
  conditionHooksRegistered = true;
  Hooks.on("createActiveEffect", (effect) => synchronizeConditionFlagFromEffect(effect, true));
  Hooks.on("deleteActiveEffect", (effect) => synchronizeConditionFlagFromEffect(effect, false));
}
async function applyNamedConditionDirect(actor, key, data = {}) {
  if (!actor?.setFlag || !key) return false;
  key = canonicalConditionKey(key);
  if (key === "queimado") data = { periodicDamage: 5, durationTurns: 3, ...data };
  const current = actor.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  const legacyKey = key === "queimado" && !current[key] && current.queimadura ? "queimadura" : null;
  const existing = current[key] ?? current[legacyKey];
  const sourceId = data.source ?? data.sourceItem ?? `manual:${key}`;
  const sources = conditionSources(existing);
  if (existing?.active) {
    if (!sources.some((source) => source.id === sourceId)) {
      // Stacking behavior is undefined: retain provenance, but do not add another periodic tick.
      sources.push({ ...data, id: sourceId, nonStacking: true });
      const next = { ...current, [key]: { ...existing, sources } };
      if (legacyKey) delete next[legacyKey];
      await actor.setFlag(namespace(), CONDITION_FLAG, next);
      try {
        await requireConditionEffectSync(actor, key, { ...existing, active: true, sources });
      } catch (cause) {
        await actor.setFlag(namespace(), CONDITION_FLAG, current);
        throw cause;
      }
      return false;
    }
    await requireConditionEffectSync(actor, key, { ...existing, active: true, sources });
    return false;
  }
  const condition = { ...data, active: true, sources: [{ ...data, id: sourceId }] };
  const next = { ...current, [key]: condition };
  if (legacyKey) delete next[legacyKey];
  await actor.setFlag(namespace(), CONDITION_FLAG, next);
  try {
    await requireConditionEffectSync(actor, key, condition);
  } catch (cause) {
    await actor.setFlag(namespace(), CONDITION_FLAG, current);
    throw cause;
  }
  return true;
}
async function clearNamedConditionDirect(actor, key, { source } = {}) {
  if (!actor?.unsetFlag || !key) return false;
  key = canonicalConditionKey(key);
  const current = actor.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  const storedKey = current[key] ? key : (key === "queimado" && current.queimadura ? "queimadura" : key);
  const condition = current[storedKey];
  if (source && condition?.active) {
    if (!conditionSources(condition).some((entry) => entry.id === source)) return false;
    const sources = conditionSources(condition).filter((entry) => entry.id !== source);
    if (sources.length) {
      const nextTickSource = sources.find((entry) => !entry.nonStacking) ?? sources[0];
      const updated = { ...condition, sources, targetCombatantId: nextTickSource.targetCombatantId ?? condition.targetCombatantId };
      const next = { ...current, [key]: updated };
      if (storedKey !== key) delete next[storedKey];
      await actor.setFlag(namespace(), CONDITION_FLAG, next);
      try {
        await requireConditionEffectSync(actor, key, updated);
      } catch (cause) {
        await actor.setFlag(namespace(), CONDITION_FLAG, current);
        throw cause;
      }
      return true;
    }
  }
  await requireConditionEffectSync(actor, key, null);
  try {
    await actor.unsetFlag(namespace(), `${CONDITION_FLAG}.${storedKey}`);
    if (storedKey !== key && current[key]) await actor.unsetFlag(namespace(), `${CONDITION_FLAG}.${key}`);
  } catch (cause) {
    throw conditionError("condition-flag-clear-failed", key, actor, cause);
  }
  return true;
}
async function resolveConditionActor(uuid, actorId) {
  const resolved = uuid && globalThis.fromUuid ? await globalThis.fromUuid(uuid) : null;
  return resolved ?? game.actors?.get?.(actorId) ?? null;
}
async function setConditionDirect(actor, key, value) {
  const canonical = canonicalConditionKey(key);
  const current = actor.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  await actor.setFlag(namespace(), CONDITION_FLAG, {
    ...current,
    [canonical]: value
  });
  try {
    await requireConditionEffectSync(actor, canonical, value);
  } catch (cause) {
    await actor.setFlag(namespace(), CONDITION_FLAG, current);
    throw cause;
  }
  return true;
}
async function runConditionOperation(actor, operation, request) {
  const authority = getActorUpdateAuthority(actor);
  if (!authority) throw new Error("CMET | Não foi encontrada autoridade para atualizar a condição.");
  if (authority.id === game.user.id) return operation();
  const requestId = foundry.utils.randomID();
  return new Promise((resolve, reject) => {
    const handler = (message) => {
      if (message?.requestId !== requestId || message.requesterId !== game.user.id) return;
      Hooks.off("cmetConditionResponse", handler);
      pendingConditionRequests.delete(requestId);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    };
    pendingConditionRequests.set(requestId, handler);
    Hooks.on("cmetConditionResponse", handler);
    game.socket.emit(SOCKET_CHANNEL, {
      type: "condition-operation", requestId, requesterId: game.user.id,
      authorityId: authority.id, actorUuid: actor.uuid, actorId: actor.id,
      operation: request
    });
    setTimeout(() => {
      if (!pendingConditionRequests.has(requestId)) return;
      pendingConditionRequests.delete(requestId);
      Hooks.off("cmetConditionResponse", handler);
      reject(new Error("CMET | A autoridade do alvo não respondeu à condição."));
    }, 30000);
  });
}
export async function setActorConditionFlag(actor, key, value) {
  if (!actor?.setFlag) return false;
  const operation = { action: "setFlag", key, value };
  return runConditionOperation(actor, () => actor.setFlag(namespace(), key, value), operation);
}
async function setNamedConditionData(actor, key, value) {
  if (!actor?.setFlag || !key) return false;
  return runConditionOperation(actor, () => setConditionDirect(actor, key, value), { action: "setCondition", key, value });
}
export async function applyNamedCondition(actor, key, data = {}) {
  if (!actor?.setFlag || !key) return false;
  key = canonicalConditionKey(key);
  if (key === "queimado") data = { periodicDamage: 5, durationTurns: 3, ...data };
  return runConditionOperation(actor, () => applyNamedConditionDirect(actor, key, data), { action: "apply", key, data });
}
export async function clearNamedCondition(actor, key, options = {}) {
  if (!actor?.unsetFlag || !key) return false;
  key = canonicalConditionKey(key);
  return runConditionOperation(actor, () => clearNamedConditionDirect(actor, key, options), { action: "clear", key, options });
}

export function registerConditionSocket() {
  game.socket.on(SOCKET_CHANNEL, async (message) => {
    if (message?.type !== "condition-operation" || message.requesterId === game.user.id || message.authorityId !== game.user.id) return;
    let result;
    let error;
    try {
      let operation = completedConditionRequests.get(message.requestId);
      if (!operation) {
        operation = (async () => {
          const actor = await resolveConditionActor(message.actorUuid, message.actorId);
          if (!actor || getActorUpdateAuthority(actor)?.id !== game.user.id) throw new Error("CMET | Autoridade inválida para atualizar a condição.");
          const request = message.operation;
          if (request.action === "apply") return applyNamedConditionDirect(actor, request.key, request.data);
          if (request.action === "clear") return clearNamedConditionDirect(actor, request.key, request.options);
          if (request.action === "setCondition") return setConditionDirect(actor, request.key, request.value);
          if (request.action === "setFlag") return actor.setFlag(namespace(), request.key, request.value);
          throw new Error("CMET | Operação de condição inválida.");
        })();
        completedConditionRequests.set(message.requestId, operation);
        if (completedConditionRequests.size > 100) completedConditionRequests.delete(completedConditionRequests.keys().next().value);
      }
      result = await operation;
    } catch (cause) { error = { message: cause.message }; }
    game.socket.emit(SOCKET_CHANNEL, { type: "condition-operation-response", requestId: message.requestId, requesterId: message.requesterId, result, error });
  });
  Hooks.on("cmetConditionResponse", (message) => {
    const handler = pendingConditionRequests.get(message?.requestId);
    handler?.(message);
  });
  game.socket.on(SOCKET_CHANNEL, (message) => {
    if (message?.type === "condition-operation-response" && message.requesterId === game.user.id) Hooks.callAll("cmetConditionResponse", message);
  });
}
export function isDazed(actor) { return Boolean(getDazed(actor)?.active); }
export function getAvailableActionPenalty(actor) { return isDazed(actor) ? 2 : 0; }
export function calculateConditionMovement(movement, actor) { return isDazed(actor) ? Math.floor(Number(movement) / 2) : Number(movement); }

export async function applySilencedCondition(actor, actions = 2, source = "") {
  if (!actor?.setFlag) return false;
  const current = getNamedCondition(actor, "silenciado");
  return setNamedConditionData(actor, "silenciado", { active: true, remainingActions: Math.max(Number(current?.remainingActions ?? 0), Number(actions) || 0), source });
}

export async function consumeSilencedAction(actor, amount = 1) {
  const current = getNamedCondition(actor, "silenciado");
  if (!current?.active) return false;
  const remaining = Number(current.remainingActions ?? 0) - Math.max(0, Number(amount) || 0);
  if (remaining <= 0) return clearNamedCondition(actor, "silenciado");
  return setNamedConditionData(actor, "silenciado", { ...current, remainingActions: remaining });
}

export async function applyDazedCondition(actor, combat) {
  if (!actor?.setFlag || isDazed(actor)) return false;
  const combatant = combat?.combatants?.find((entry) => entry.actor?.id === actor.id);
  const index = combatant ? combat.turns.findIndex((entry) => entry.id === combatant.id) : -1;
  const activeIndex = combat?.turns?.findIndex((entry) => entry.id === combat.combatant?.id) ?? -1;
  const nextRound = index >= 0 && activeIndex >= 0 && index <= activeIndex ? Number(combat.round) + 1 : Number(combat.round);
  const expires = combatant ? { round: nextRound, combatantId: combatant.id } : null;
  return applyNamedCondition(actor, "desnorteado", { expires });
}

export async function clearDazedCondition(actor) {
  return clearNamedCondition(actor, "desnorteado");
}

export async function expireDazedConditions(combat, prior) {
  const previous = prior?.combatantId ? combat.combatants.get(prior.combatantId) : null;
  const condition = getDazed(previous?.actor);
  if (!condition?.active || condition.expires?.combatantId !== previous.id) return;
  if (Number(prior.round) === Number(condition.expires.round)) await clearDazedCondition(previous.actor);
}

export function registerConditionStatusEffects() {
  const catalog = globalThis.CONFIG?.statusEffects;
  if (!catalog) return null;
  for (const [id, definition] of Object.entries(CONDITION_EFFECTS)) {
    if (configuredStatus(id)) continue;
    catalog[id] = { id, name: definition.label, img: definition.icon, hud: true };
  }
  return catalog;
}

export const CombatConditionService = Object.freeze({ getDazed, getNamedCondition, getConditionStatusOptions, resolveConditionKey, getConditionStatusSnapshot, applyNamedCondition, clearNamedCondition, syncNamedConditionEffect, syncExistingConditionEffects, setActorConditionFlag, registerConditionSocket, registerConditionHooks, applySilencedCondition, consumeSilencedAction, isDazed, getAvailableActionPenalty, calculateConditionMovement, applyDazedCondition, clearDazedCondition, expireDazedConditions, registerConditionStatusEffects });
