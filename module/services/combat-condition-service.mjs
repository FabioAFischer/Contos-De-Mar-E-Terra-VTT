import { SYSTEM_ID } from "../config/constants.mjs";
import {
  CONDITION_DEFINITION_MAP,
  CONDITION_DEFINITIONS,
  CONDITION_REGION_KEYS,
  CONDITION_STAGE_RANKS,
  CONDITION_STAGES
} from "../config/condition-config.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";

const CONDITION_FLAG = "conditions";
const CONDITION_EFFECTS = CONDITION_DEFINITION_MAP;
const namespace = () => globalThis.game?.system?.id ?? SYSTEM_ID;
const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const pendingConditionRequests = new Map();
const completedConditionRequests = new Map();
let conditionHooksRegistered = false;

export { CONDITION_FLAG };

export function getConditionDefinition(key) {
  return CONDITION_EFFECTS[canonicalConditionKey(key)] ?? null;
}

export function getConditionDefinitions() {
  return CONDITION_DEFINITIONS;
}

function conditionDataKey(key) {
  return canonicalConditionKey(key);
}

function conditionData(actor, key) {
  const flags = actor?.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  const canonical = conditionDataKey(key);
  return flags[canonical] ?? (canonical === "queimado" ? flags.queimadura : null) ?? null;
}

function activeConditionEntries(actor) {
  const flags = actor?.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  return Object.entries(flags)
    .map(([key, value]) => ({ key: conditionDataKey(key), value }))
    .filter(({ key, value }) => value?.active && CONDITION_EFFECTS[key]);
}

function integer(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? Math.trunc(result) : fallback;
}

function normalizeStage(key, value) {
  const stages = CONDITION_STAGES[key];
  if (!stages) return value;
  const normalized = String(value ?? "").trim();
  if (stages.includes(normalized)) return normalized;
  return stages[0];
}

function stageRank(key, value) {
  return CONDITION_STAGE_RANKS[key]?.[value] ?? 0;
}

function maxStage(key, values = []) {
  return values
    .map((value) => normalizeStage(key, value))
    .sort((a, b) => stageRank(key, b) - stageRank(key, a))[0] ?? null;
}

function conditionDuration(data) {
  const direct = integer(data?.durationTurns, 0);
  if (direct > 0) return direct;
  const duration = data?.duration;
  if (duration && typeof duration === "object" && ["turns", "rounds"].includes(duration.unit)) {
    return Math.max(0, integer(duration.value ?? duration.amount, 0));
  }
  return 0;
}

function conditionSourceId(data, key) {
  return data?.source ?? data?.sourceId ?? data?.sourceItem ?? data?.itemUuid ?? `manual:${key}`;
}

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
      automated: definition.automated === true,
      manual: definition.manual === true,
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
  const canonical = canonicalConditionKey(key);
  return conditionData(actor, canonical) ?? null;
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
    flags: {
      ...(existing?.flags ?? {}),
      [namespace()]: {
        ...existingScopeFlags,
        conditionKey: key,
        sourceIds,
        sourceItemUuids,
        durationTurns: condition.durationTurns ?? null,
        duration: condition.duration ?? null,
        appliedTurnKey: condition.appliedTurnKey ?? null,
        manualResolution: condition.manualResolution === true,
        stage: condition.stage ?? null,
        region: condition.region ?? null,
        fearOrigin: condition.fearOrigin ?? null,
        originActorUuid: condition.originActorUuid ?? null,
        grapplerUuid: condition.grapplerUuid ?? null
      }
    },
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
    const parameters = CONDITION_EFFECTS[key]?.parameters?.length ? await manualConditionData(key, actor) : {};
    const defaults = normalizeConditionData(key, { ...parameters, source: `effect:${effect.id}`, origin: effect.origin ?? null });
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

function normalizeConditionData(key, data = {}) {
  const definition = CONDITION_EFFECTS[key] ?? {};
  const normalized = { ...(definition.defaultData ?? {}), ...data };
  if (CONDITION_STAGES[key]) normalized.stage = normalizeStage(key, normalized.stage);
  if (key === "sangramento") {
    normalized.periodicDamage = { I: 2, II: 4, III: 6 }[normalized.stage] ?? 2;
  }
  if (key === "congelado" && normalized.stage === "parcial" && !normalized.region) normalized.region = "outro";
  if (key === "inspirado") normalized.remainingUses = Math.max(0, integer(normalized.remainingUses ?? normalized.uses, 3));
  if (normalized.grappler && !normalized.grapplerUuid) normalized.grapplerUuid = normalized.grappler;
  if (key === "assustado" && normalized.origin && !normalized.fearOrigin) normalized.fearOrigin = normalized.origin;
  if (key === "queimado") {
    normalized.periodicDamage = Math.max(0, integer(normalized.periodicDamage, 5));
    normalized.durationTurns = Math.max(0, integer(normalized.durationTurns, 3));
  }
  const duration = conditionDuration(normalized);
  if (duration > 0) normalized.durationTurns = duration;
  if (normalized.manualResolution === undefined) normalized.manualResolution = definition.manual === true;
  return normalized;
}

function mergeConditionSources(existing, data, key) {
  const sourceId = conditionSourceId(data, key);
  const sources = conditionSources(existing);
  const sourceIndex = sources.findIndex((source) => source.id === sourceId);
  const sourceData = { ...normalizeConditionData(key, data), id: sourceId };
  if (sourceIndex >= 0) sources[sourceIndex] = { ...sources[sourceIndex], ...sourceData, nonStacking: sources[sourceIndex].nonStacking };
  else sources.push({ ...sourceData, nonStacking: true });
  return { sourceId, sources };
}

function conditionWithBestSource(existing, sources, key) {
  const next = { ...existing, sources };
  if (CONDITION_STAGE_RANKS[key]) {
    const stage = maxStage(key, [existing.stage, ...sources.map((source) => source.stage)]);
    if (stage) next.stage = stage;
  }
  const stageSource = CONDITION_STAGE_RANKS[key]
    ? sources.find((source) => normalizeStage(key, source.stage) === next.stage)
    : null;
  const primary = stageSource ?? sources.find((source) => !source.nonStacking) ?? sources[0];
  if (primary) {
    if (primary.origin !== undefined) next.origin = primary.origin;
    if (primary.sourceItem !== undefined) next.sourceItem = primary.sourceItem;
    if (primary.itemUuid !== undefined) next.itemUuid = primary.itemUuid;
    if (primary.originActorUuid !== undefined) next.originActorUuid = primary.originActorUuid;
    if (primary.grapplerUuid !== undefined) next.grapplerUuid = primary.grapplerUuid;
    if (primary.fearOrigin !== undefined) next.fearOrigin = primary.fearOrigin;
  }
  if (key === "sangramento") next.periodicDamage = { I: 2, II: 4, III: 6 }[next.stage] ?? 2;
  return next;
}

async function manualConditionData(key, actor) {
  if (!globalThis.foundry?.applications?.api?.DialogV2?.wait) return { manualResolution: true };
  const localize = (suffix, fallback) => {
    const key = `CMET.ConditionParameters.${suffix}`;
    const value = globalThis.game?.i18n?.localize?.(key);
    return value && value !== key ? value : fallback;
  };
  const escape = globalThis.foundry?.utils?.escapeHTML ?? ((value) => String(value ?? ""));
  const stageOptions = (CONDITION_STAGES[key] ?? []).map((stage) => `<option value="${escape(stage)}">${escape(localize(`${key}.${stage}`, stage))}</option>`).join("");
  const regionOptions = CONDITION_REGION_KEYS.map((region) => `<option value="${escape(region)}">${escape(localize(`region.${region}`, region))}</option>`).join("");
  const tokenOptions = [...(globalThis.canvas?.tokens?.placeables ?? [])]
    .filter((token) => token.actor && token.actor !== actor)
    .map((token) => `<option value="${escape(token.actor.uuid ?? token.actor.id)}">${escape(token.name ?? token.actor.name ?? token.id)}</option>`)
    .join("");
  let content = `<form><p>${escape(localize(`${key}.hint`, "Informe o contexto da condição."))}</p>`;
  if (CONDITION_STAGES[key]) content += `<label>${escape(localize("stage", "Estágio"))}<select name="stage">${stageOptions}</select></label>`;
  if (["congelado", "mutilado"].includes(key)) content += `<label>${escape(localize("region", "Região"))}<select name="region">${regionOptions}</select></label>`;
  if (key === "assustado") content += `<label>${escape(localize("origin", "Origem do medo"))}<input name="origin" type="text" /></label>`;
  if (key === "agarrado") content += tokenOptions
    ? `<label>${escape(localize("grappler", "Quem agarra"))}<select name="grappler"><option value="">—</option>${tokenOptions}</select></label>`
    : `<label>${escape(localize("grappler", "Quem agarra"))}<input name="grappler" type="text" /></label>`;
  if (key === "inspirado") content += `<label>${escape(localize("uses", "Usos"))}<input name="uses" type="number" min="1" step="1" value="3" /></label>`;
  content += "</form>";
  const result = await globalThis.foundry.applications.api.DialogV2.wait({
    window: { title: globalThis.game?.i18n?.localize?.(CONDITION_EFFECTS[key]?.label) ?? key },
    content,
    buttons: [
      { action: "confirm", label: localize("confirm", "Aplicar"), type: "submit", default: true, callback: (_event, button) => Object.fromEntries(new FormData(button.form).entries()) },
      { action: "cancel", label: localize("cancel", "Cancelar"), type: "button", callback: () => null }
    ]
  });
  if (!result) return { manualResolution: true, parameterSelectionCancelled: true };
  return { ...result, manualResolution: CONDITION_EFFECTS[key]?.manual === true };
}

async function applyNamedConditionDirect(actor, key, data = {}) {
  if (!actor?.setFlag || !key) return false;
  key = canonicalConditionKey(key);
  data = normalizeConditionData(key, data);
  const current = actor.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  const legacyKey = key === "queimado" && !current[key] && current.queimadura ? "queimadura" : null;
  const existing = current[key] ?? current[legacyKey];
  const sourceId = conditionSourceId(data, key);
  if (existing?.active) {
    const merged = mergeConditionSources(existing, data, key);
    const sources = merged.sources;
    const nextDuration = Math.max(conditionDuration(existing), conditionDuration(data));
    const next = conditionWithBestSource({
      ...existing,
      ...data,
      active: true,
      durationTurns: nextDuration || existing.durationTurns || data.durationTurns || null,
      appliedTurnKey: data.appliedTurnKey ?? existing.appliedTurnKey ?? null
    }, sources, key);
    if (key === "inspirado" && data.addUses !== true) next.remainingUses = existing.remainingUses ?? next.remainingUses;
    // Reapplication never adds another tick, but it does renew the longer
    // remaining duration and replaces the current stage only when stronger.
    if (CONDITION_STAGE_RANKS[key] && stageRank(key, existing.stage) > stageRank(key, next.stage)) next.stage = existing.stage;
    if (key === "sangramento") next.periodicDamage = { I: 2, II: 4, III: 6 }[next.stage] ?? existing.periodicDamage ?? 2;
    await actor.setFlag(namespace(), CONDITION_FLAG, { ...current, [key]: next });
    if (legacyKey) await actor.unsetFlag(namespace(), `${CONDITION_FLAG}.${legacyKey}`);
    try {
      await requireConditionEffectSync(actor, key, next);
    } catch (cause) {
      await actor.setFlag(namespace(), CONDITION_FLAG, current);
      throw cause;
    }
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
      const updated = conditionWithBestSource({
        ...condition,
        sources,
        stage: null,
        targetCombatantId: nextTickSource.targetCombatantId ?? condition.targetCombatantId
      }, sources, key);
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
  data = normalizeConditionData(key, data);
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

export function getAvailableActionPenalty(actor) {
  const max = Math.max(0, integer(actor?.system?.actions?.max, 0));
  const entries = activeConditionEntries(actor);
  if (entries.some(({ key, value }) => key === "inconsciente" || key === "adormecido" || key === "atordoado" || (key === "congelado" && value.stage === "total"))) return max;
  const penalties = entries.map(({ key }) => {
    if (key === "desnorteado") return 2; // Preserve the existing CMET behavior.
    if (key === "eletrocutado") return Math.floor(max / 2);
    return 0;
  });
  return Math.min(max, Math.max(0, ...penalties));
}

export function calculateConditionMovement(movement, actor) {
  const value = Number(movement);
  if (!Number.isFinite(value)) return 0;
  const halfMovement = activeConditionEntries(actor).some(({ key, value: condition }) => (
    ["desnorteado", "eletrocutado", "nauseado", "pesado", "terrenoDificil"].includes(key)
    || (key === "cansaco" && ["moderado", "elevado", "extremo", "exaustaoTotal", "mortal"].includes(condition.stage))
    || (key === "mutilado" && ["pes", "pernas"].includes(condition.region))
  ));
  return halfMovement ? Math.floor(value / 2) : value;
}

function addRollModeSource(mode, source, advantages, disadvantages) {
  if (mode === "advantage") advantages.push(source);
  if (mode === "disadvantage") disadvantages.push(source);
}

export function getConditionRollMode(actor, context = {}) {
  const advantages = [];
  const disadvantages = [];
  let modifier = 0;
  let blocked = false;
  if (conditionData(actor, "envenenado")?.active) disadvantages.push("envenenado");
  const inspired = conditionData(actor, "inspirado");
  if (inspired?.active && integer(inspired.remainingUses, 0) > 0) advantages.push("inspirado");
  if (context?.movementTest && conditionData(actor, "terrenoDificil")?.active) disadvantages.push("terrenoDificil");
  if (context?.requiresConcentration || context?.requiresReasoning || context?.requiresPrecision) {
    if (conditionData(actor, "confuso")?.active) disadvantages.push("confuso");
  }

  const targetActor = context?.targetActor ?? context?.defenderActor ?? context?.defender;
  if (context?.type === "attack" && (conditionData(targetActor, "adormecido")?.active || conditionData(targetActor, "caido")?.active)) {
    if (conditionData(targetActor, "adormecido")?.active) advantages.push("adormecido");
    if (conditionData(targetActor, "caido")?.active) advantages.push("caido");
  }
  if (context?.type === "attack") {
    if (conditionData(actor, "terrenoAlto")?.active) modifier += 10;
    if (conditionData(targetActor, "coberturaParcial")?.active) modifier -= 5;
    if (conditionData(targetActor, "meiaCobertura")?.active) modifier -= 10;
    if (conditionData(targetActor, "coberturaTotal")?.active) blocked = true;
  }
  const frightened = conditionData(actor, "assustado");
  const fearOrigin = context?.fearOrigin ?? context?.attackerActor?.uuid ?? context?.attackerActor?.id;
  const storedFearOrigin = frightened?.fearOrigin ?? frightened?.origin;
  if (frightened?.active && storedFearOrigin && fearOrigin && String(storedFearOrigin) === String(fearOrigin)) disadvantages.push("assustado");

  const requested = context?.requestedRollMode ?? "normal";
  addRollModeSource(requested, "manual", advantages, disadvantages);
  const rollMode = advantages.length && disadvantages.length
    ? "normal"
    : advantages.length ? "advantage" : disadvantages.length ? "disadvantage" : "normal";
  return {
    rollMode,
    modifier,
    blocked,
    advantages: [...new Set(advantages)],
    disadvantages: [...new Set(disadvantages)],
    consumesInspired: inspired?.active && integer(inspired.remainingUses, 0) > 0 && rollMode === "advantage"
  };
}

export async function consumeConditionUse(actor, key = "inspirado") {
  const current = getNamedCondition(actor, key);
  if (!current?.active || integer(current.remainingUses, 0) <= 0) return false;
  const remainingUses = integer(current.remainingUses, 0) - 1;
  if (remainingUses <= 0) return clearNamedCondition(actor, key);
  return setNamedConditionData(actor, key, { ...current, remainingUses });
}

export function getConditionPeriodicSpec(key, condition = {}) {
  const canonical = canonicalConditionKey(key);
  if (canonical === "queimado") return { formula: String(Math.max(0, integer(condition.periodicDamage, 5))), nature: "physical", type: "fogo" };
  if (canonical === "sangramento") return { formula: String({ I: 2, II: 4, III: 6 }[condition.stage] ?? integer(condition.periodicDamage, 2)), nature: "physical", type: "cortante" };
  if (canonical === "congelado" && condition.stage === "total") return { formula: "15", nature: "physical", type: "frio" };
  return null;
}

export async function processConditionTurnStart(actor, combatant, turnKey, { applyPeriodicDamage } = {}) {
  if (!actor || !combatant || !turnKey) return false;
  const applyDamage = typeof applyPeriodicDamage === "function" ? applyPeriodicDamage : async () => {};
  let changed = false;
  let flags = actor.getFlag?.(namespace(), CONDITION_FLAG) ?? {};
  for (const { key, value: condition } of activeConditionEntries(actor)) {
    const targetCombatantId = condition.targetCombatantId;
    if (targetCombatantId && targetCombatantId !== combatant.id) continue;
    if (condition.appliedTurnKey === turnKey || condition.lastProcessedTurnKey === turnKey) continue;
    const duration = Math.max(0, integer(condition.durationTurns, 0));
    const periodic = getConditionPeriodicSpec(key, condition);
    if (!periodic && duration <= 0) continue;

    const marked = { ...condition, active: true, targetCombatantId: targetCombatantId ?? combatant.id, lastProcessedTurnKey: turnKey };
    flags = { ...flags, [key]: marked };
    await actor.setFlag(namespace(), CONDITION_FLAG, flags);
    if (periodic) {
      await applyDamage({ key, condition: marked, combatant, ...periodic });
      changed = true;
    }
    const sources = conditionSources(condition);
    const sourceDurations = sources.some((source) => conditionDuration(source) > 0);
    if (sourceDurations) {
      const remainingSources = sources.flatMap((source) => {
        if (source.appliedTurnKey === turnKey) return [source];
        const sourceDuration = conditionDuration(source);
        if (sourceDuration <= 0) return [source];
        const remaining = sourceDuration - 1;
        return remaining > 0 ? [{ ...source, durationTurns: remaining, lastProcessedTurnKey: turnKey }] : [];
      });
      if (!remainingSources.length) {
        await clearNamedCondition(actor, key);
        flags = { ...flags };
        delete flags[key];
        changed = true;
      } else {
        const next = conditionWithBestSource({
          ...marked,
          stage: null,
          sources: remainingSources,
          durationTurns: Math.max(...remainingSources.map(conditionDuration), 0)
        }, remainingSources, key);
        flags = { ...flags, [key]: next };
        await actor.setFlag(namespace(), CONDITION_FLAG, flags);
        await syncNamedConditionEffect(actor, key);
        changed = true;
      }
    } else if (duration > 0) {
      const remaining = duration - 1;
      if (remaining <= 0) {
        await clearNamedCondition(actor, key);
        flags = { ...flags };
        delete flags[key];
        changed = true;
      } else {
        const updated = { ...marked, durationTurns: remaining };
        flags = { ...flags, [key]: updated };
        await actor.setFlag(namespace(), CONDITION_FLAG, flags);
        await syncNamedConditionEffect(actor, key);
        changed = true;
      }
    } else if (periodic) {
      await syncNamedConditionEffect(actor, key);
    }
  }
  return changed;
}

export async function applySilencedCondition(actor, actions = 2, source = "") {
  if (!actor?.setFlag) return false;
  const current = getNamedCondition(actor, "silenciado");
  return applyNamedCondition(actor, "silenciado", {
    remainingActions: Math.max(Number(current?.remainingActions ?? 0), Number(actions) || 0),
    source: source || "manual:silenciado"
  });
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
    const entry = { id, name: definition.label, img: definition.icon, hud: true };
    if (Array.isArray(catalog)) {
      catalog.push(entry);
      // Foundry v14 exposes the status list as an indexed collection in some
      // builds and as an ID-indexed registry in others. Keep both lookups.
      try { catalog[id] = entry; } catch { /* catálogo somente leitura: o índice continua utilizável */ }
    } else catalog[id] = entry;
  }
  return catalog;
}

export const CombatConditionService = Object.freeze({ getDazed, getNamedCondition, getConditionDefinition, getConditionDefinitions, getConditionStatusOptions, resolveConditionKey, getConditionStatusSnapshot, applyNamedCondition, clearNamedCondition, syncNamedConditionEffect, syncExistingConditionEffects, setActorConditionFlag, registerConditionSocket, registerConditionHooks, applySilencedCondition, consumeSilencedAction, consumeConditionUse, getConditionRollMode, getConditionPeriodicSpec, processConditionTurnStart, isDazed, getAvailableActionPenalty, calculateConditionMovement, applyDazedCondition, clearDazedCondition, expireDazedConditions, registerConditionStatusEffects });
