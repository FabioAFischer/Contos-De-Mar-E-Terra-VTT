import { SYSTEM_ID } from "../config/constants.mjs";
import { SPELL_SUMMON_MOBILITIES, SPELL_SUMMON_PLACEMENTS, SPELL_SUMMON_TRIGGERS } from "../config/spell-config.mjs";
import { deleteSpellRegion, getActiveSpellRegions, isTokenWithinDistance, measurePointDistance, tokenCenter } from "./spell-region-service.mjs";

const SUMMONS_FLAG = "spellSummons";
const TOKEN_FLAG = "spellSummon";
const activeOperations = new Set();
const combatOperations = new Map();
const auraMutationQueues = new Map();

function scope() {
  return globalThis.game?.system?.id ?? SYSTEM_ID;
}

function value(input, fallback = 0) {
  const result = Number(input);
  return Number.isFinite(result) ? result : fallback;
}

function normalizedSummonName(input) {
  return String(input ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function defaultSummonDurationTurns(names) {
  if (names.some((entry) => entry.includes("orbevital") || entry.includes("vitalorb"))) return 6;
  if (names.some((entry) => entry.includes("espiritodefogo") || entry.includes("firespirit"))) return 10;
  if (names.some((entry) => entry.includes("invocarpesadelo") || entry.includes("pesadelo") || entry.includes("nightmare"))) return 10;
  return 0;
}

function id() {
  return globalThis.foundry?.utils?.randomID?.() ?? `summon-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function clone(valueToClone) {
  return globalThis.foundry?.utils?.deepClone?.(valueToClone) ?? structuredClone(valueToClone);
}

function actorToken(actor) {
  return actor?.token?.object ?? actor?.token
    ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((token) => token.actor === actor || token.document?.actor === actor)
    ?? null;
}

function documentOf(token) {
  return token?.document ?? token ?? null;
}

function sceneFor(actor, scene = globalThis.canvas?.scene) {
  return scene ?? actorToken(actor)?.document?.parent ?? null;
}

function flagValue(actor) {
  const valueFromFlag = actor?.getFlag?.(scope(), SUMMONS_FLAG);
  return Array.isArray(valueFromFlag) ? valueFromFlag : [];
}

async function setRecords(actor, records) {
  if (!actor?.setFlag) return records;
  await actor.setFlag(scope(), SUMMONS_FLAG, records);
  return records;
}

export function normalizeSummonConfig(effect = {}) {
  const summon = effect.summon ?? effect;
  const aura = summon.aura ?? {};
  const auraFormula = String(aura.formula ?? "").trim();
  const normalizedNames = [effect.name, summon.key, summon.modelName].map(normalizedSummonName);
  const isVitalOrb = normalizedNames.some((entry) => entry.includes("orbevital"));
  const hasHealingAura = aura.effectType === "heal" || (!aura.effectType && (auraFormula || isVitalOrb));
  const configuredDuration = Number(summon.summonDurationTurns ?? summon.durationTurns ?? 0);
  const summonDurationTurns = Number.isInteger(configuredDuration) && configuredDuration > 0
    ? configuredDuration
    : defaultSummonDurationTurns(normalizedNames);
  return {
    key: String(summon.key ?? effect.id ?? "summon"),
    modelUuid: String(summon.modelUuid ?? "").trim(),
    modelName: String(summon.modelName ?? "").trim(),
    replaceModel: summon.replaceModel === true,
    quantity: Math.max(1, Math.trunc(value(summon.quantity, 1))),
    quantityIncrease: Math.max(0, Math.trunc(value(summon.quantityIncrease, 0))),
    summonDurationTurns,
    placement: SPELL_SUMMON_PLACEMENTS.some(({ key }) => key === summon.placement) ? summon.placement : "casterAdjacent",
    mobility: SPELL_SUMMON_MOBILITIES.some(({ key }) => key === summon.mobility) ? summon.mobility : "mobile",
    participateInCombat: summon.participateInCombat === true,
    endOnCombat: summon.endOnCombat === true,
    endOnDestroyed: summon.endOnDestroyed !== false,
    dismissible: summon.dismissible !== false,
    requireLineOfSight: summon.requireLineOfSight === true,
    aura: {
      trigger: SPELL_SUMMON_TRIGGERS.some(({ key }) => key === aura.trigger) ? aura.trigger : hasHealingAura ? "turnStart" : "",
      effectType: hasHealingAura ? "heal" : "",
      formula: auraFormula || (isVitalOrb ? "1d4" : ""),
      relation: aura.relation === "ally" ? "ally" : "ally",
      distance: Math.max(0, value(aura.distance, 1)),
      oncePerTurn: isVitalOrb || aura.oncePerTurn !== false
    }
  };
}

export function resolveSummonEffects(effects = []) {
  const byKey = new Map();
  for (const effect of effects.filter((entry) => entry?.type === "summon")) {
    const config = normalizeSummonConfig(effect);
    const current = byKey.get(config.key);
    if (!current) {
      byKey.set(config.key, { ...config, sourceEffectId: effect.id ?? null });
      continue;
    }
    const modelUuid = config.replaceModel ? config.modelUuid : (config.modelUuid || current.modelUuid);
    const modelName = config.replaceModel ? config.modelName : (config.modelName || current.modelName);
    byKey.set(config.key, {
      ...current,
      ...config,
      modelUuid,
      modelName,
      quantity: config.quantityIncrease > 0 ? current.quantity : config.quantity,
      quantityIncrease: current.quantityIncrease + config.quantityIncrease,
      summonDurationTurns: config.summonDurationTurns > 0 ? config.summonDurationTurns : current.summonDurationTurns,
      aura: { ...current.aura, ...config.aura, formula: config.aura.formula || current.aura.formula },
      sourceEffectId: effect.id ?? current.sourceEffectId
    });
  }
  return [...byKey.values()].map((config) => ({ ...config, quantity: config.quantity + config.quantityIncrease }));
}

export async function validateSummonEffects(effects = []) {
  for (const config of resolveSummonEffects(effects)) {
    const model = await resolveSummonModel(config.modelUuid);
    const validation = validateSummonModel(model);
    if (!validation.valid) return { ...validation, config };
  }
  return { valid: true };
}

export async function resolveSummonModel(modelUuid) {
  if (!modelUuid || typeof globalThis.fromUuid !== "function") return null;
  try {
    const actor = await fromUuid(modelUuid);
    return actor?.documentName === "Actor" || actor?.type ? actor : null;
  } catch {
    return null;
  }
}

export function validateSummonModel(model) {
  if (!model) return { valid: false, code: "summonModelRequired" };
  if (model.documentName && model.documentName !== "Actor") return { valid: false, code: "summonModelInvalid" };
  if (!model.type) return { valid: false, code: "summonModelInvalid" };
  return { valid: true, model };
}

function sceneBounds(scene) {
  const rect = scene?.dimensions?.rect ?? scene?.dimensions?.sceneRect;
  if (rect && [rect.x, rect.y, rect.width, rect.height].every((entry) => Number.isFinite(Number(entry)))) return rect;
  const width = value(scene?.width ?? scene?.dimensions?.width, NaN);
  const height = value(scene?.height ?? scene?.dimensions?.height, NaN);
  return Number.isFinite(width) && Number.isFinite(height) ? { x: 0, y: 0, width, height } : null;
}

function snap(point, canvasObject = globalThis.canvas) {
  if (!point) return null;
  const grid = canvasObject?.grid;
  if (typeof grid?.getSnappedPosition === "function") return grid.getSnappedPosition(value(point.x), value(point.y), 1);
  return { x: value(point.x), y: value(point.y) };
}

function tokenSize(tokenData, canvasObject = globalThis.canvas) {
  const gridSize = value(canvasObject?.grid?.size, 1) || 1;
  return { width: Math.max(1, value(tokenData?.width, 1)) * gridSize, height: Math.max(1, value(tokenData?.height, 1)) * gridSize };
}

function rectanglesOverlap(first, second) {
  return first.x < second.x + second.width && first.x + first.width > second.x
    && first.y < second.y + second.height && first.y + first.height > second.y;
}

export function validateSummonPosition({ actor, mechanics, config, point, tokenData = {}, scene = sceneFor(actor), canvasObject = globalThis.canvas, occupiedTokens = [] } = {}) {
  if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return { valid: false, code: "summonPositionRequired" };
  const source = actorToken(actor);
  if (!source) return { valid: false, code: "summonCasterTokenRequired" };
  const snapped = snap(point, canvasObject);
  const sourceDocument = documentOf(source);
  const size = tokenSize(tokenData, canvasObject);
  const bounds = sceneBounds(scene);
  if (bounds && (snapped.x < bounds.x || snapped.y < bounds.y || snapped.x + size.width > bounds.x + bounds.width || snapped.y + size.height > bounds.y + bounds.height)) return { valid: false, code: "summonPositionInvalid" };
  const sourceCenter = tokenCenter(source);
  const sourceWidth = Math.max(1, value(sourceDocument?.width, 1)) * value(canvasObject?.grid?.size, 1);
  const sourceHeight = Math.max(1, value(sourceDocument?.height, 1)) * value(canvasObject?.grid?.size, 1);
  const center = { x: snapped.x + size.width / 2, y: snapped.y + size.height / 2 };
  const candidateRect = { x: snapped.x, y: snapped.y, ...size };
  const occupied = [...(canvasObject?.tokens?.placeables ?? []), ...(scene?.tokens?.contents ?? scene?.tokens ?? []), ...occupiedTokens]
    .map((token) => documentOf(token))
    .filter((document) => document && document !== sourceDocument && documentOf(source)?.id !== document.id)
    .some((document) => rectanglesOverlap(candidateRect, { x: value(document.x), y: value(document.y), ...tokenSize(document, canvasObject) }));
  if (occupied) return { valid: false, code: "summonPositionOccupied" };
  const distance = measurePointDistance(source, center, canvasObject);
  if (!Number.isFinite(Number(distance))) return { valid: false, code: "summonPositionInvalid" };
  const sameSpace = Math.abs(center.x - sourceCenter.x) < Math.max(sourceWidth, size.width) / 2
    && Math.abs(center.y - sourceCenter.y) < Math.max(sourceHeight, size.height) / 2;
  if (sameSpace) return { valid: false, code: "summonPositionOccupied" };
  const maximum = mechanics?.targeting?.rangeMode === "touch" ? 1 : value(mechanics?.targeting?.range, 0);
  if (maximum > 0 && distance > maximum) return { valid: false, code: "summonRangeExceeded" };
  if (config?.requireLineOfSight && typeof canvasObject?.effects?.visibility?.testVisibility === "function" && !canvasObject.effects.visibility.testVisibility(center)) return { valid: false, code: "summonLineOfSightRequired" };
  try {
    if (typeof source?.checkCollision === "function" && source.checkCollision(center, { origin: sourceCenter, mode: "any" })) return { valid: false, code: "summonPositionBlocked" };
    if (typeof canvasObject?.walls?.checkCollision === "function" && canvasObject.walls.checkCollision(sourceCenter, center)) return { valid: false, code: "summonPositionBlocked" };
  } catch {
    // A canvas implementation without the v14 collision signature does not veto placement.
  }
  return { valid: true, point: snapped, center, distance };
}

function adjacentPoints(point, quantity, tokenData, canvasObject = globalThis.canvas) {
  const gridSize = value(canvasObject?.grid?.size, 1) || 1;
  const width = Math.max(1, value(tokenData?.width, 1)) * gridSize;
  const height = Math.max(1, value(tokenData?.height, 1)) * gridSize;
  return Array.from({ length: quantity }, (_, index) => snap({
    x: value(point.x) + (index % 3) * width,
    y: value(point.y) + Math.floor(index / 3) * height
  }, canvasObject));
}

async function buildTokenData(model, { actor, item, instanceId, invocationId, scene, point, config, index, canvasObject }) {
  if (typeof model.getTokenDocument !== "function") throw new Error("summonModelInvalid");
  const token = await model.getTokenDocument({
    x: point.x,
    y: point.y,
    actorLink: false,
    name: config.quantity > 1 ? `${model.name} ${index + 1}` : model.name,
    flags: {
      [scope()]: {
        [TOKEN_FLAG]: {
          invocationId,
          spellInstanceId: instanceId,
          casterUuid: actor?.uuid ?? actor?.id ?? null,
          casterId: actor?.id ?? null,
          spellUuid: item?.uuid ?? item?.id ?? null,
          modelUuid: model.uuid ?? config.modelUuid,
          mobility: config.mobility,
          endOnDestroyed: config.endOnDestroyed
        }
      }
    }
  }, { parent: scene });
  const data = token.toObject ? token.toObject() : clone(token._source ?? token);
  data.actorLink = false;
  data.x = point.x;
  data.y = point.y;
  data.flags = clone(data.flags ?? {});
  data.flags[scope()] ??= {};
  data.flags[scope()][TOKEN_FLAG] = {
    invocationId,
    spellInstanceId: instanceId,
    casterUuid: actor?.uuid ?? actor?.id ?? null,
    casterId: actor?.id ?? null,
    spellUuid: item?.uuid ?? item?.id ?? null,
    modelUuid: model.uuid ?? config.modelUuid,
    mobility: config.mobility,
    endOnDestroyed: config.endOnDestroyed
  };
  return data;
}

export async function previewSummonPlacement({ actor, item, mechanics, config, quantity = config?.quantity ?? 1, model = null } = {}) {
  const source = actorToken(actor);
  if (!source) throw new Error("summonCasterTokenRequired");
  const scene = sceneFor(actor);
  const resolvedModel = model ?? await resolveSummonModel(config?.modelUuid);
  const modelValidation = validateSummonModel(resolvedModel);
  if (!modelValidation.valid) throw new Error(modelValidation.code);
  const initialPoint = config.placement === "casterAdjacent"
    ? { x: value(documentOf(source).x) + value(documentOf(source).width, 1) * value(globalThis.canvas?.grid?.size, 1), y: value(documentOf(source).y) }
    : null;
  if (!initialPoint) throw new Error("summonPositionRequired");
  const token = await resolvedModel.getTokenDocument({ actorLink: false }, { parent: scene });
  const validation = validateSummonPosition({ actor, mechanics, config, point: initialPoint, tokenData: token, scene });
  if (!validation.valid) throw new Error(validation.code);
  const tokenData = await buildTokenData(resolvedModel, { actor, item, instanceId: `preview-${id()}`, invocationId: `preview-${id()}`, scene, point: validation.point, config: { ...config, quantity }, index: 0, canvasObject: globalThis.canvas });
  const layer = globalThis.canvas?.tokens;
  if (typeof layer?.placeTokens === "function") {
    const previews = await layer.placeTokens([tokenData], { create: false, allowRotation: false, onMove: ({ position }) => {
      const result = validateSummonPosition({ actor, mechanics, config, point: position, tokenData, scene });
      return result.valid;
    } });
    return { point: previews?.[0] ? { x: previews[0].x, y: previews[0].y } : validation.point, preview: previews?.[0] ?? null, tokenData };
  }
  return { point: validation.point, preview: null, tokenData };
}

function collectionContents(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (Array.isArray(collection.contents)) return collection.contents;
  if (typeof collection.values === "function") return [...collection.values()];
  return [];
}

function combatSceneId(combat) {
  return combat?.scene?.id ?? combat?.sceneId ?? combat?.parent?.id ?? null;
}

function combatantsOf(combat) {
  return collectionContents(combat?.combatants);
}

function combatantTokenId(combatant) {
  return combatant?.tokenId ?? combatant?.token?.document?.id ?? combatant?.token?.id ?? null;
}

function combatKey(combat) {
  return combat?.uuid ?? combat?.id ?? combat;
}

function combatsForScene(scene, explicitCombat = undefined) {
  const candidates = [];
  if (explicitCombat) candidates.push(explicitCombat);
  if (globalThis.game?.combat) candidates.push(globalThis.game.combat);
  candidates.push(...collectionContents(globalThis.game?.combats));
  const sceneId = scene?.id ?? null;
  return [...new Set(candidates)].filter((combat) => {
    if (!combat?.createEmbeddedDocuments && !combat?.deleteEmbeddedDocuments) return false;
    const combatId = combatSceneId(combat);
    return !sceneId || !combatId || combatId === sceneId;
  });
}

function combatForScene(scene, explicitCombat = undefined) {
  if (explicitCombat === null) return null;
  return combatsForScene(scene, explicitCombat).find((combat) => typeof combat?.createEmbeddedDocuments === "function") ?? null;
}

function combatTurnPositionKey(combat, turnKey = null) {
  if (turnKey) {
    const segments = String(turnKey).split(":");
    if (segments.length >= 3) return segments.slice(0, 3).join(":");
  }
  if (!combat?.id || !Number.isInteger(combat.round) || !Number.isInteger(combat.turn)) return null;
  return `${combat.id}:${combat.round}:${combat.turn}`;
}

function summonDurationState(config, combat = null, turnKey = null) {
  const turns = Number.isInteger(config?.summonDurationTurns) && config.summonDurationTurns > 0
    ? config.summonDurationTurns
    : null;
  if (!turns || combat?.started !== true) {
    return {
      summonDurationTurns: turns,
      summonDurationRemaining: turns,
      summonDurationCombatId: null,
      summonDurationRound: null,
      summonDurationTurn: null,
      summonDurationLastTurnKey: null
    };
  }
  return {
    summonDurationTurns: turns,
    summonDurationRemaining: turns,
    summonDurationCombatId: combat.id ?? null,
    summonDurationRound: combat.round ?? null,
    summonDurationTurn: combat.turn ?? null,
    summonDurationLastTurnKey: combatTurnPositionKey(combat, turnKey)
  };
}

async function withCombatOperation(combat, operation) {
  const key = combatKey(combat);
  const previous = combatOperations.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const queued = previous.then(() => current);
  combatOperations.set(key, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (combatOperations.get(key) === queued) combatOperations.delete(key);
  }
}

async function createCombatants(tokens, config, combat = undefined) {
  if (!config.participateInCombat || combat?.started !== true || !combat?.createEmbeddedDocuments || !tokens.length) return [];
  return withCombatOperation(combat, async () => {
    const combatants = combatantsOf(combat);
    const result = [];
    const pending = [];
    for (const token of tokens) {
      const tokenId = token?.id;
      if (!tokenId) continue;
      const existing = combatants.find((combatant) => combatantTokenId(combatant) === tokenId);
      if (existing) result.push(existing);
      else pending.push({ tokenId });
    }
    if (!pending.length) return result;
    try {
      const created = await combat.createEmbeddedDocuments("Combatant", pending);
      if (Array.isArray(created)) result.push(...created);
    } catch (error) {
      console.error("CMET | Não foi possível adicionar o token invocado ao combate; o token foi preservado.", error);
    }
    return result;
  });
}

export async function validateSummon({ actor, item, mechanics, config, model = null, point, scene = sceneFor(actor) } = {}) {
  const normalized = normalizeSummonConfig(config ?? {});
  const resolvedModel = model ?? await resolveSummonModel(normalized.modelUuid);
  const modelValidation = validateSummonModel(resolvedModel);
  if (!modelValidation.valid) return modelValidation;
  if (!scene?.createEmbeddedDocuments) return { valid: false, code: "summonSceneRequired" };
  if (!point) return { valid: false, code: "summonPositionRequired", model: resolvedModel, config: normalized };
  const token = typeof resolvedModel.getTokenDocument === "function" ? await resolvedModel.getTokenDocument({ actorLink: false }, { parent: scene }) : null;
  const position = validateSummonPosition({ actor, mechanics, config: normalized, point, tokenData: token, scene });
  return position.valid ? { valid: true, model: resolvedModel, config: normalized, position } : position;
}

export async function createSummons({ actor, item, mechanics, effects = [], instanceId, duration = null, concentration = null, placement = null, selectedUpgrades = [], upgradeInfo = selectedUpgrades, scene = sceneFor(actor), combat = globalThis.game?.combat } = {}) {
  const configs = resolveSummonEffects(effects);
  if (!configs.length) return { summons: [], tokens: [], combatants: [] };
  const createdSummons = [];
  const allTokens = [];
  const allCombatants = [];
  for (const config of configs) {
    const model = await resolveSummonModel(config.modelUuid);
    const modelValidation = validateSummonModel(model);
    if (!modelValidation.valid) throw new Error(modelValidation.code);
    const chosenPoint = placement?.point ?? placement?.center ?? null;
    const initialPoint = chosenPoint ?? (config.placement === "casterAdjacent" ? (() => {
      const source = actorToken(actor);
      const sourceDocument = documentOf(source);
      const gridSize = value(globalThis.canvas?.grid?.size, 1) || 1;
      return { x: value(sourceDocument?.x) + value(sourceDocument?.width, 1) * gridSize, y: value(sourceDocument?.y) };
    })() : null);
    if (!initialPoint) throw new Error("summonPositionRequired");
    const tokenPrototype = typeof model.getTokenDocument === "function" ? await model.getTokenDocument({ actorLink: false }, { parent: scene }) : null;
    const positions = adjacentPoints(initialPoint, config.quantity, tokenPrototype, globalThis.canvas);
    const invocationId = id();
    const tokenData = [];
    for (let index = 0; index < positions.length; index += 1) {
      const validation = await validateSummon({ actor, item, mechanics, config, model, point: positions[index], scene });
      if (!validation.valid) throw new Error(validation.code);
      tokenData.push(await buildTokenData(model, { actor, item, instanceId, invocationId, scene, point: validation.position.point, config, index, canvasObject: globalThis.canvas }));
    }
    const tokens = await scene.createEmbeddedDocuments("Token", tokenData);
    if (!Array.isArray(tokens) || tokens.length !== tokenData.length) throw new Error("summonTokenCreationFailed");
    // O token já existe na cena neste ponto. Somente agora tentamos criar o
    // Combatant, usando exatamente os TokenDocuments recém-criados.
    const summonCombat = combatForScene(scene, combat);
    const combatants = await createCombatants(tokens, config, summonCombat);
    const durationState = summonDurationState(config, summonCombat);
    const record = {
      id: invocationId,
      instanceId,
      casterUuid: actor?.uuid ?? actor?.id ?? null,
      casterId: actor?.id ?? null,
      spellUuid: item?.uuid ?? item?.id ?? null,
      spellId: item?.id ?? null,
      spellName: String(item?.name ?? "").trim() || config.key || "Orbe Vital",
      modelActorUuid: model.uuid ?? config.modelUuid,
      modelName: model.name ?? config.modelName,
      tokenIds: tokens.map((token) => token.id).filter(Boolean),
      tokenUuids: tokens.map((token) => token.uuid).filter(Boolean),
      sceneId: scene.id ?? null,
      sceneUuid: scene.uuid ?? null,
      combatantIds: combatants.map((combatant) => combatant.id).filter(Boolean),
      createdAt: Date.now(),
      durationInitial: duration?.value ?? null,
      durationRemaining: duration?.remainingTurns ?? duration?.value ?? null,
      durationUnit: duration?.unit ?? "instant",
      durationExpiresAt: duration?.expiresAt ?? null,
      ...durationState,
      concentration: concentration ? { required: true, turnsTotal: concentration.turnsTotal, turnsRemaining: concentration.turnsRemaining, completed: false } : { required: false, completed: false },
      state: "active",
      upgradeInfo: clone(upgradeInfo ?? []),
      configuration: config,
      auraLastTurnKeys: {}
    };
    const records = flagValue(actor);
    await setRecords(actor, [...records, record]);
    createdSummons.push(record);
    allTokens.push(...tokens);
    allCombatants.push(...combatants);
  }
  return { summons: createdSummons, tokens: allTokens, combatants: allCombatants };
}

export function getActiveSummons({ actor, scene = null, instanceId = null } = {}) {
  return flagValue(actor).filter((record) => record.state === "active"
    && (!instanceId || record.instanceId === instanceId)
    && (!scene || !record.sceneId || record.sceneId === scene.id));
}

async function findActor(uuid, idValue) {
  if (uuid && typeof globalThis.fromUuid === "function") {
    try {
      const actor = await fromUuid(uuid);
      if (actor?.documentName === "Actor" || actor?.type) return actor;
    } catch { /* Documento pode ter sido removido. */ }
  }
  return globalThis.game?.actors?.get?.(idValue) ?? null;
}

function getScene(record) {
  return globalThis.game?.scenes?.get?.(record.sceneId)
    ?? (globalThis.canvas?.scene?.id === record.sceneId ? globalThis.canvas.scene : null);
}

async function deleteCombatants(record, combat = undefined, scene = getScene(record), tokenIds = record.tokenIds ?? []) {
  const targetTokenIds = new Set(tokenIds.filter(Boolean));
  const recordTokenIds = new Set((record.tokenIds ?? []).filter(Boolean));
  const deletingWholeRecord = targetTokenIds.size === 0
    || (targetTokenIds.size === recordTokenIds.size && [...recordTokenIds].every((tokenId) => targetTokenIds.has(tokenId)));
  const removedIds = new Set();
  for (const currentCombat of combatsForScene(scene, combat)) {
    if (typeof currentCombat.deleteEmbeddedDocuments !== "function") continue;
    const ids = new Set();
    for (const combatant of combatantsOf(currentCombat)) {
      if (targetTokenIds.has(combatantTokenId(combatant)) || (targetTokenIds.size === 0 && (record.combatantIds ?? []).includes(combatant.id))) ids.add(combatant.id);
    }
    if (deletingWholeRecord) {
      for (const combatantId of record.combatantIds ?? []) {
        if (combatantsOf(currentCombat).some((combatant) => combatant.id === combatantId)) ids.add(combatantId);
      }
    }
    if (!ids.size) continue;
    try {
      await currentCombat.deleteEmbeddedDocuments("Combatant", [...ids]);
      for (const combatantId of ids) removedIds.add(combatantId);
    } catch (error) {
      console.error("CMET | Não foi possível remover o Combatant da invocação.", error);
    }
  }
  return removedIds;
}

async function deleteCombatantsForToken(tokenId, scene) {
  if (!tokenId) return new Set();
  return deleteCombatants({ tokenIds: [tokenId], combatantIds: [] }, undefined, scene, [tokenId]);
}

function tokensForRecord(scene, record) {
  const tokens = collectionContents(scene?.tokens);
  return (record.tokenIds ?? [])
    .map((tokenId) => scene?.tokens?.get?.(tokenId) ?? tokens.find((token) => (token?.id ?? token?.document?.id) === tokenId))
    .filter(Boolean);
}

function actorsWithSummons(scene) {
  return [...new Set([
    ...(globalThis.game?.actors?.contents ?? []),
    ...collectionContents(scene?.tokens).map((token) => token?.actor).filter(Boolean),
    ...(globalThis.canvas?.tokens?.placeables ?? []).map((token) => token?.actor).filter(Boolean)
  ])];
}

export async function reconcileSummonsForCombat(combat, { actors = globalThis.game?.actors?.contents ?? [] } = {}) {
  if (!combat?.createEmbeddedDocuments) return false;
  let changed = false;
  const sceneId = combatSceneId(combat);
  for (const actor of actors) {
    const records = flagValue(actor);
    let updatedRecords = records;
    for (const record of records) {
      if (record.state !== "active") continue;
      if (sceneId && record.sceneId && record.sceneId !== sceneId) continue;
      const scene = getScene(record) ?? combat.scene;
      if (sceneId && scene?.id && scene.id !== sceneId) continue;
      let updated = record;
      const configuredDuration = Number(record.summonDurationTurns ?? record.configuration?.summonDurationTurns ?? 0);
      if (combat.started === true && Number.isInteger(configuredDuration) && configuredDuration > 0
        && (record.summonDurationCombatId !== combat.id || !record.summonDurationLastTurnKey)) {
        const state = summonDurationState({ summonDurationTurns: configuredDuration }, combat);
        const previousRemaining = Number(record.summonDurationRemaining);
        updated = {
          ...updated,
          ...state,
          summonDurationRemaining: record.summonDurationCombatId && Number.isFinite(previousRemaining)
            ? Math.max(0, Math.trunc(previousRemaining))
            : state.summonDurationRemaining
        };
      }
      if (record.configuration?.participateInCombat === true) {
        const tokens = tokensForRecord(scene, record);
        const combatants = await createCombatants(tokens, record.configuration, combat);
        const combatantIds = [...new Set([...(updated.combatantIds ?? []), ...combatants.map((combatant) => combatant?.id).filter(Boolean)])];
        updated = { ...updated, combatantIds };
      }
      if (updated === record) continue;
      updatedRecords = updatedRecords.map((entry) => entry.id === record.id ? updated : entry);
      changed = true;
    }
    if (updatedRecords !== records) await setRecords(actor, updatedRecords);
  }
  return changed;
}

export async function endSummonInvocation({ actor, invocationId, reason = "ended", combat = globalThis.game?.combat } = {}) {
  if (!actor || !invocationId || activeOperations.has(invocationId)) return false;
  const record = flagValue(actor).find((entry) => entry.id === invocationId);
  if (!record) return false;
  activeOperations.add(invocationId);
  try {
    const scene = getScene(record);
    await deleteCombatants(record, combat, scene);
    const tokenIds = (record.tokenIds ?? []).filter(Boolean);
    if (scene?.deleteEmbeddedDocuments && tokenIds.length) await scene.deleteEmbeddedDocuments("Token", tokenIds);
    const hasAnotherInvocationForInstance = getActiveSummons({ actor, instanceId: record.instanceId })
      .some((entry) => entry.id !== invocationId);
    if (!hasAnotherInvocationForInstance && record.instanceId) {
      for (const region of getActiveSpellRegions({ scene, instanceId: record.instanceId })) {
        try {
          await deleteSpellRegion(region, { reason });
        } catch (error) {
          console.error("CMET | Não foi possível remover a região visual da invocação; o Token foi removido.", {
            invocationId,
            instanceId: record.instanceId,
            reason,
            error
          });
        }
      }
    }
    const remaining = flagValue(actor).filter((entry) => entry.id !== invocationId);
    await setRecords(actor, remaining);
    return { ...record, state: "ended", endedAt: Date.now(), endReason: reason };
  } finally {
    activeOperations.delete(invocationId);
  }
}

export async function endSummonsBySpellInstance({ actor, instanceId, reason = "spell-ended" } = {}) {
  const records = getActiveSummons({ actor, instanceId });
  const ended = [];
  for (const record of records) {
    const result = await endSummonInvocation({ actor, invocationId: record.id, reason });
    if (result) ended.push(result);
  }
  return ended;
}

export async function markSummonsConcentrationCompleted({ actor, instanceId } = {}) {
  const records = flagValue(actor);
  const updated = records.map((record) => record.instanceId === instanceId
    ? { ...record, concentration: { ...(record.concentration ?? {}), completed: true, turnsRemaining: 0 } }
    : record);
  if (updated.some((record, index) => record !== records[index])) await setRecords(actor, updated);
  return updated.filter((record) => record.instanceId === instanceId);
}

export async function reconcileDeletedToken(token) {
  const flag = token?.getFlag?.(scope(), TOKEN_FLAG) ?? token?.flags?.[scope()]?.[TOKEN_FLAG];
  if (!flag?.invocationId) return false;
  const caster = await findActor(flag.casterUuid, flag.casterId);
  if (!caster) return false;
  const records = flagValue(caster);
  const record = records.find((entry) => entry.id === flag.invocationId);
  if (!record) return false;
  const tokenId = token?.id ?? token?.document?.id;
  const scene = getScene(record) ?? token?.parent ?? token?.document?.parent;
  const removedCombatantIds = await deleteCombatantsForToken(tokenId, scene);
  const remainingTokenIds = (record.tokenIds ?? []).filter((idValue) => idValue !== tokenId);
  const remainingTokenUuids = (record.tokenUuids ?? []).filter((uuid) => uuid !== token?.uuid && !uuid?.endsWith?.(`.${tokenId}`));
  const updated = {
    ...record,
    tokenIds: remainingTokenIds,
    tokenUuids: remainingTokenUuids,
    combatantIds: (record.combatantIds ?? []).filter((combatantId) => !removedCombatantIds.has(combatantId)),
    state: remainingTokenIds.length ? "active" : "ended",
    endReason: remainingTokenIds.length ? undefined : "destroyed"
  };
  await setRecords(caster, remainingTokenIds.length ? records.map((entry) => entry.id === record.id ? updated : entry) : records.filter((entry) => entry.id !== record.id));
  return updated;
}

export async function reconcileActiveSummons({ actors = globalThis.game?.actors?.contents ?? [] } = {}) {
  let changed = false;
  for (const actor of actors) {
    const records = flagValue(actor);
    let actorChanged = false;
    const kept = [];
    for (const record of records) {
      const scene = getScene(record);
      const existingTokenIds = new Set(collectionContents(scene?.tokens).map((token) => token.id ?? token.document?.id));
      const tokenIds = (record.tokenIds ?? []).filter((tokenId) => existingTokenIds.has(tokenId));
      const missingTokenIds = (record.tokenIds ?? []).filter((tokenId) => !existingTokenIds.has(tokenId));
      const removedCombatantIds = missingTokenIds.length ? await deleteCombatants(record, undefined, scene, missingTokenIds) : new Set();
      if (!tokenIds.length) {
        changed = true;
        actorChanged = true;
        continue;
      }
      if (tokenIds.length !== (record.tokenIds ?? []).length) {
        changed = true;
        actorChanged = true;
      }
      kept.push({
        ...record,
        tokenIds,
        tokenUuids: (record.tokenUuids ?? []).filter((uuid) => tokenIds.some((tokenId) => uuid?.endsWith?.(`.${tokenId}`))),
        combatantIds: (record.combatantIds ?? []).filter((combatantId) => !removedCombatantIds.has(combatantId))
      });
    }
    if (actorChanged) await setRecords(actor, kept);
  }
  return changed;
}

function tokenIsAlly(casterToken, targetToken) {
  if (!casterToken || !targetToken) return false;
  if (casterToken === targetToken || documentOf(casterToken)?.id === documentOf(targetToken)?.id) return true;
  const casterDisposition = documentOf(casterToken)?.disposition;
  const targetDisposition = documentOf(targetToken)?.disposition;
  return Number.isFinite(Number(casterDisposition))
    && Number.isFinite(Number(targetDisposition))
    && Number(casterDisposition) === Number(targetDisposition);
}

function adjacent(summonToken, targetToken, distance, canvasObject = globalThis.canvas) {
  return isTokenWithinDistance(summonToken, targetToken, distance, canvasObject);
}

async function enqueueAuraMutation(recordId, operation) {
  const previous = auraMutationQueues.get(recordId) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const queued = previous.then(() => current);
  auraMutationQueues.set(recordId, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (auraMutationQueues.get(recordId) === queued) auraMutationQueues.delete(recordId);
  }
}

function pruneAuraTurnKeys(keys, combatId, turnKey) {
  const prefix = combatId ? `${combatId}:` : null;
  const currentTurnPrefix = turnKey
    ? `${String(turnKey).split(":").slice(0, 3).join(":")}:`
    : null;
  return Object.fromEntries(Object.entries(keys ?? {}).filter(([, value]) => !prefix
    || !String(value).startsWith(prefix)
    || String(value).startsWith(currentTurnPrefix)));
}

export async function processSummonTurnEnd({ combatant, turnKey } = {}) {
  const combat = combatant?.combat;
  if (!combat?.id || combat.started !== true) return false;
  const scene = combat.scene ?? globalThis.canvas?.scene;
  const currentPositionKey = combatTurnPositionKey(combat, turnKey);
  if (!currentPositionKey) return false;
  let changed = false;
  for (const caster of actorsWithSummons(scene)) {
    for (const record of getActiveSummons({ actor: caster, scene })) {
      const configuredTurns = Number(record.summonDurationTurns ?? record.configuration?.summonDurationTurns ?? 0);
      if (!Number.isInteger(configuredTurns) || configuredTurns <= 0) continue;

      if (record.summonDurationCombatId !== combat.id) {
        const state = summonDurationState({ summonDurationTurns: configuredTurns }, combat, turnKey);
        const previousRemaining = Number(record.summonDurationRemaining);
        const updated = {
          ...record,
          ...state,
          summonDurationTurns: configuredTurns,
          summonDurationRemaining: record.summonDurationCombatId && Number.isFinite(previousRemaining)
            ? Math.max(0, Math.trunc(previousRemaining))
            : state.summonDurationRemaining
        };
        await setRecords(caster, flagValue(caster).map((entry) => entry.id === record.id ? updated : entry));
        changed = true;
        continue;
      }
      if (!record.summonDurationLastTurnKey) {
        const updated = { ...record, summonDurationLastTurnKey: currentPositionKey };
        await setRecords(caster, flagValue(caster).map((entry) => entry.id === record.id ? updated : entry));
        changed = true;
        continue;
      }
      if (record.summonDurationLastTurnKey === currentPositionKey) continue;

      const remaining = Math.max(0, Math.trunc(Number(record.summonDurationRemaining ?? configuredTurns)) - 1);
      if (remaining <= 0) {
        const ended = await endSummonInvocation({ actor: caster, invocationId: record.id, reason: "duration-expired", combat });
        if (ended) changed = true;
        continue;
      }
      const updated = { ...record, summonDurationRemaining: remaining, summonDurationLastTurnKey: currentPositionKey };
      await setRecords(caster, flagValue(caster).map((entry) => entry.id === record.id ? updated : entry));
      changed = true;
    }
  }
  return changed;
}

export async function processSummonTurnStart({ combatant, applyHeal, sendHeal } = {}) {
  if (!combatant?.actor || typeof applyHeal !== "function") return false;
  const targetToken = combatant.token?.object ?? combatant.token;
  if (!targetToken) return false;
  const scene = combatant.combat?.scene ?? globalThis.canvas?.scene;
  const combatId = combatant.combat?.id ?? null;
  const turnKey = combatant.combat?.id && Number.isInteger(combatant.combat.round) && Number.isInteger(combatant.combat.turn)
    ? `${combatant.combat.id}:${combatant.combat.round}:${combatant.combat.turn}:${combatant.id}` : null;
  if (!turnKey) return false;
  const targetTokenId = documentOf(targetToken)?.id ?? combatant.id ?? combatant.actor.id ?? "target";
  let changed = false;
  for (const caster of actorsWithSummons(scene)) {
    for (const record of getActiveSummons({ actor: caster, scene })) {
      const aura = record.configuration?.aura;
      if (!aura?.effectType || aura.trigger !== "turnStart" || !aura.formula) continue;
      if (!tokenIsAlly(actorToken(caster), targetToken)) continue;
      for (const tokenId of record.tokenIds ?? []) {
        const summonToken = scene?.tokens?.get?.(tokenId) ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((entry) => entry.document?.id === tokenId || entry.id === tokenId);
        if (!summonToken || !adjacent(summonToken, targetToken, aura.distance)) continue;
        const processed = await enqueueAuraMutation(record.id, async () => {
          const currentRecord = flagValue(caster).find((entry) => entry.id === record.id);
          if (!currentRecord || currentRecord.state !== "active") return false;
          const auraKeys = currentRecord.auraLastTurnKeys ?? {};
          const key = `${tokenId}:${targetTokenId}`;
          if (aura.oncePerTurn && auraKeys[key] === turnKey) return false;
          const nextAuraKeys = pruneAuraTurnKeys(auraKeys, combatId, turnKey);
          nextAuraKeys[key] = turnKey;
          const markedRecord = { ...currentRecord, auraLastTurnKeys: nextAuraKeys };
          await setRecords(caster, flagValue(caster).map((entry) => entry.id === currentRecord.id ? markedRecord : entry));
          try {
            const roll = new Roll(aura.formula);
            await roll.evaluate();
            const rolled = Number(roll.total) || 0;
            const healing = aura.effectType === "heal" ? await applyHeal(combatant.actor, rolled) : null;
            await sendHeal?.({ caster, record: markedRecord, target: combatant.actor, formula: aura.formula, rolled, healing });
          } catch (error) {
            console.error("CMET | Falha ao processar a cura do Orbe Vital no início do turno.", {
              invocationId: currentRecord.id,
              tokenId,
              targetTokenId,
              turnKey,
              formula: aura.formula,
              error
            });
          }
          return true;
        });
        if (processed) changed = true;
      }
    }
  }
  return changed;
}

export function registerSpellSummonHooks() {
  if (!globalThis.Hooks || registerSpellSummonHooks.registered) return;
  registerSpellSummonHooks.registered = true;
  Hooks.on("deleteToken", (token) => reconcileDeletedToken(token));
  Hooks.on("createCombat", (combat) => reconcileSummonsForCombat(combat).catch((error) => {
    console.error("CMET | Não foi possível sincronizar invocações pendentes com o combate.", error);
  }));
  Hooks.on("updateCombat", async (combat, changes) => {
    if (changes.started === true) {
      try {
        await reconcileSummonsForCombat(combat);
      } catch (error) {
        console.error("CMET | Não foi possível sincronizar invocações pendentes ao iniciar o combate.", error);
      }
    }
    if (changes.started !== false) return;
    for (const actor of globalThis.game?.actors?.contents ?? []) {
      for (const record of getActiveSummons({ actor })) {
        if (record.configuration?.endOnCombat && (!record.sceneId || record.sceneId === combat.scene?.id)) await endSummonInvocation({ actor, invocationId: record.id, reason: "combat-ended", combat });
      }
    }
  });
  Hooks.on("deleteCombat", async (combat) => {
    for (const actor of globalThis.game?.actors?.contents ?? []) {
      for (const record of getActiveSummons({ actor })) {
        if (record.configuration?.endOnCombat && (!record.sceneId || record.sceneId === combat.scene?.id)) await endSummonInvocation({ actor, invocationId: record.id, reason: "combat-deleted", combat });
      }
    }
  });
}

export const SpellSummonService = Object.freeze({
  normalizeSummonConfig,
  resolveSummonEffects,
  validateSummonEffects,
  resolveSummonModel,
  validateSummonModel,
  validateSummonPosition,
  previewSummonPlacement,
  validateSummon,
  createSummons,
  getActiveSummons,
  endSummonInvocation,
  endSummonsBySpellInstance,
  markSummonsConcentrationCompleted,
  reconcileDeletedToken,
  reconcileActiveSummons,
  reconcileSummonsForCombat,
  processSummonTurnEnd,
  processSummonTurnStart,
  registerSpellSummonHooks
});
