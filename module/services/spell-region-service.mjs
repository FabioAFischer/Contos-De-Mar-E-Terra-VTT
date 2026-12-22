import { SYSTEM_ID } from "../config/constants.mjs";
import { SPELL_AREA_ATTACHMENTS, SPELL_AREA_ORIGINS } from "../config/spell-config.mjs";

const REGION_FLAG = "spellRegion";
const REGION_DELETE_HOOK = "cmetSpellRegionDeleted";

function scope() {
  return globalThis.game?.system?.id ?? SYSTEM_ID;
}

function value(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function randomId() {
  return globalThis.foundry?.utils?.randomID?.() ?? `region-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function tokenDocument(token) {
  return token?.document ?? token ?? null;
}

export function tokenCenter(token) {
  if (token?.center && Number.isFinite(Number(token.center.x)) && Number.isFinite(Number(token.center.y))) return { x: Number(token.center.x), y: Number(token.center.y) };
  const document = tokenDocument(token);
  const gridSize = value(globalThis.canvas?.grid?.size, 1) || 1;
  return {
    x: value(document?.x) + value(document?.width, 1) * gridSize / 2,
    y: value(document?.y) + value(document?.height, 1) * gridSize / 2
  };
}

export function areaRadiusPixels(areaSize, canvasObject = globalThis.canvas) {
  const distancePixels = value(canvasObject?.dimensions?.distancePixels, value(canvasObject?.grid?.size, 1) || 1);
  return Math.max(0, value(areaSize)) * distancePixels;
}

export function measurePointDistance(source, point, canvasObject = globalThis.canvas) {
  if (!source || !point) return null;
  const sourcePoint = tokenCenter(source);
  const grid = canvasObject?.grid;
  if (typeof grid?.measurePath === "function") {
    const result = grid.measurePath([sourcePoint, point]);
    const measured = Number(result?.spaces ?? result?.distance);
    if (Number.isFinite(measured)) return measured;
  }
  const distancePixels = value(canvasObject?.dimensions?.distancePixels, value(grid?.size, 1) || 1);
  return Math.hypot(point.x - sourcePoint.x, point.y - sourcePoint.y) / distancePixels;
}

export function getActorToken(actor, canvasObject = globalThis.canvas) {
  const direct = actor?.token?.object ?? actor?.token;
  if (direct) return direct;
  return [...(canvasObject?.tokens?.placeables ?? [])].find((token) => token.actor === actor || token.document?.actor === actor) ?? null;
}

export function validateAreaConfiguration({ actor, mechanics, center = null } = {}) {
  const targeting = mechanics?.targeting ?? {};
  if (targeting.type !== "area") return { valid: true };
  if (!SPELL_AREA_ORIGINS.some(({ key }) => key === targeting.areaOrigin)) return { valid: false, code: "invalidAreaOrigin" };
  if (!SPELL_AREA_ATTACHMENTS.some(({ key }) => key === targeting.areaAttachment)) return { valid: false, code: "invalidAreaAttachment" };
  if (targeting.areaShape !== "radius") return { valid: false, code: "unsupportedAreaShape" };
  if (value(targeting.areaSize) <= 0) return { valid: false, code: "invalidAreaSize" };
  if (targeting.areaOrigin === "caster" && !getActorToken(actor)) return { valid: false, code: "areaCasterTokenRequired" };
  if (targeting.areaOrigin === "point" && !center) return { valid: false, code: "areaPositionRequired" };
  if (targeting.areaOrigin !== "caster" && targeting.areaAttachment === "caster") return { valid: false, code: "invalidAreaAttachment" };
  if (center && targeting.areaOrigin === "point") {
    const source = getActorToken(actor);
    const maximum = value(targeting.range);
    if (maximum > 0 && source && measurePointDistance(source, center) > maximum) return { valid: false, code: "rangeExceeded" };
  }
  return { valid: true };
}

function currentScene(actor = null) {
  return globalThis.canvas?.scene ?? getActorToken(actor)?.document?.parent ?? null;
}

function currentLevelIds(canvasObject = globalThis.canvas) {
  return canvasObject?.level?.id ? [canvasObject.level.id] : [];
}

function regionVisibility() {
  return globalThis.CONST?.REGION_VISIBILITY?.ALWAYS ?? 0;
}

function tokenShape(document) {
  return globalThis.CONST?.TOKEN_SHAPES?.RECTANGLE_1 ?? 0;
}

export function buildAreaRegionData({ actor, item, mechanics, center, instanceId, barrier = null, canvasObject = globalThis.canvas } = {}) {
  const targeting = mechanics?.targeting ?? {};
  const casterToken = getActorToken(actor, canvasObject);
  const radius = areaRadiusPixels(targeting.areaSize, canvasObject);
  const attachment = targeting.areaAttachment === "caster" && casterToken;
  const casterDocument = tokenDocument(casterToken);
  const shape = attachment
    ? {
      type: "emanation",
      base: {
        type: "token",
        x: 0,
        y: 0,
        width: value(casterDocument?.width, 1),
        height: value(casterDocument?.height, 1),
        shape: tokenShape(casterDocument)
      },
      radius,
      gridBased: true
    }
    : { type: "circle", x: value(center?.x), y: value(center?.y), radius, gridBased: true };
  return {
    name: item?.name ?? "CMET Spell Area",
    shapes: [shape],
    color: globalThis.game?.user?.color ?? "#4f8f92",
    restriction: { enabled: true },
    levels: currentLevelIds(canvasObject),
    highlightMode: "coverage",
    displayMeasurements: true,
    visibility: regionVisibility(),
    ownership: globalThis.game?.user?.id ? { [game.user.id]: globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3 } : undefined,
    flags: {
      [scope()]: {
        cmetType: REGION_FLAG,
        spellInstanceId: instanceId,
        sourceItemId: item?.id ?? null,
        sourceItemUuid: item?.uuid ?? null,
        sourceItemName: item?.name ?? "",
        casterUuid: actor?.uuid ?? actor?.id ?? null,
        sceneUuid: currentScene(actor)?.uuid ?? null,
        area: {
          shape: targeting.areaShape,
          size: targeting.areaSize,
          origin: targeting.areaOrigin,
          attachment: targeting.areaAttachment,
          center: attachment ? null : { x: value(center?.x), y: value(center?.y) }
        },
        barrier
      }
    }
  };
}

function regionFlag(region) {
  return region?.getFlag?.(scope(), REGION_FLAG) ?? region?.flags?.[scope()] ?? null;
}

export function getSpellRegionFlag(region) {
  return regionFlag(region);
}

export function getSceneRegions(scene = globalThis.canvas?.scene) {
  return [...(scene?.regions?.contents ?? scene?.regions ?? globalThis.canvas?.regions?.placeables ?? [])];
}

export function getActiveSpellRegions({ scene = globalThis.canvas?.scene, instanceId = null } = {}) {
  return getSceneRegions(scene).filter((region) => {
    const flag = regionFlag(region);
    return flag?.cmetType === REGION_FLAG
      && (!instanceId || flag.spellInstanceId === instanceId)
      && region.active !== false;
  });
}

export function isTokenInRegion(region, token) {
  const document = tokenDocument(token);
  const nativeTokens = region?.tokens;
  if (nativeTokens && typeof nativeTokens.has === "function") {
    if (nativeTokens.has(document) || nativeTokens.has(token)) return true;
    const id = document?.id;
    if (id && [...nativeTokens].some((entry) => entry?.id === id)) return true;
  }
  const center = tokenCenter(token);
  const gridSize = value(globalThis.canvas?.grid?.size, 1) || 1;
  const width = value(document?.width, 1) * gridSize;
  const height = value(document?.height, 1) * gridSize;
  const x = value(document?.x, center.x - width / 2);
  const y = value(document?.y, center.y - height / 2);
  const samples = [
    center,
    { x, y },
    { x: x + width, y },
    { x, y: y + height },
    { x: x + width, y: y + height }
  ];
  const elevation = value(document?.elevation, 0);
  if (typeof region?.testPoint === "function" && samples.some(({ x: sampleX, y: sampleY }) => region.testPoint({ x: sampleX, y: sampleY, elevation }))) return true;

  // RegionDocument implementations can expose the visual Region without a
  // testPoint method on the document itself. Fixed circular spell areas also
  // persist their center and size, so use that authoritative data as a
  // fallback instead of silently disabling the barrier in the damage flow.
  const area = regionFlag(region)?.area;
  if (area?.shape === "radius" && area?.center) {
    const radius = areaRadiusPixels(area.size);
    return samples.some((point) => Math.hypot(point.x - value(area.center.x), point.y - value(area.center.y)) <= radius);
  }
  return false;
}

/**
 * Applies the same sampled-token geometry used by spell Regions to a summon
 * aura which is represented by the summon token itself rather than a Region.
 */
export function isTokenWithinDistance(sourceToken, targetToken, distance, canvasObject = globalThis.canvas) {
  const maximum = Number(distance);
  if (!sourceToken || !targetToken || !Number.isFinite(maximum) || maximum < 0) return false;
  const source = tokenCenter(sourceToken);
  const targetCenter = tokenCenter(targetToken);
  const document = tokenDocument(targetToken);
  const gridSize = value(canvasObject?.grid?.size, 1) || 1;
  const width = value(document?.width, 1) * gridSize;
  const height = value(document?.height, 1) * gridSize;
  const x = value(document?.x, source.x - width / 2);
  const y = value(document?.y, source.y - height / 2);
  const samples = [
    targetCenter,
    { x, y },
    { x: x + width, y },
    { x, y: y + height },
    { x: x + width, y: y + height }
  ];
  return samples.some((point) => measurePointDistance(sourceToken, point, canvasObject) <= maximum);
}

export function getTokensInRegion(region, { tokens = globalThis.canvas?.tokens?.placeables ?? [] } = {}) {
  return [...tokens].filter((token) => token?.actor && isTokenInRegion(region, token));
}

function regionShapeCenter(region) {
  const shape = region?.shapes?.[0] ?? region?._source?.shapes?.[0];
  if (shape?.type === "circle") return { x: value(shape.x), y: value(shape.y) };
  const token = [...(globalThis.canvas?.tokens?.placeables ?? [])].find((candidate) => tokenDocument(candidate)?.id === shape?.base?.id);
  return token ? tokenCenter(token) : null;
}

export function getRegionCenter(region) {
  return regionShapeCenter(region);
}

export async function previewAreaPlacement({ actor, item, mechanics } = {}) {
  const configuration = validateAreaConfiguration({ actor, mechanics, center: mechanics?.targeting?.areaOrigin === "caster" ? tokenCenter(getActorToken(actor)) : null });
  if (!configuration.valid && configuration.code !== "areaPositionRequired") throw new Error(configuration.code);
  if (mechanics?.targeting?.areaOrigin === "caster") return { center: tokenCenter(getActorToken(actor)), preview: null };
  const layer = globalThis.canvas?.regions;
  if (!layer?.placeRegion) throw new Error("CMET | A camada de regiões não está disponível para posicionar a área.");
  const preview = await layer.placeRegion(buildAreaRegionData({ actor, item, mechanics, center: { x: 0, y: 0 }, instanceId: `preview-${randomId()}` }), {
    create: false,
    allowRotation: false,
    allowEmpty: true
  });
  if (!preview) return null;
  const center = getRegionCenter(preview);
  if (!center) return null;
  const placementValidation = validateAreaConfiguration({ actor, mechanics, center });
  if (!placementValidation.valid) throw new Error(placementValidation.code);
  return { center, preview };
}

export async function createSpellRegion({ actor, item, mechanics, instanceId, center, barrier = null } = {}) {
  const scene = currentScene(actor);
  if (!scene?.createEmbeddedDocuments) throw new Error("CMET | Não foi possível encontrar a Scene para criar a região.");
  const existing = getActiveSpellRegions({ scene, instanceId })[0];
  if (existing) return { region: existing, created: false };
  const data = buildAreaRegionData({ actor, item, mechanics, center, instanceId, barrier });
  const created = await scene.createEmbeddedDocuments("Region", [data]);
  const region = created?.[0] ?? null;
  if (!region) throw new Error("CMET | A região da magia não foi criada.");
  return { region, created: true };
}

export async function updateSpellRegionFlag(region, flag) {
  if (!region) return null;
  if (region.setFlag) return region.setFlag(scope(), REGION_FLAG, flag);
  if (region.update) return region.update({ [`flags.${scope()}.${REGION_FLAG}`]: flag });
  return null;
}

export async function deleteSpellRegion(region, { reason = "removed" } = {}) {
  if (!region) return false;
  const flag = regionFlag(region);
  if (region.delete) await region.delete();
  else if (region.parent?.deleteEmbeddedDocuments && region.id) await region.parent.deleteEmbeddedDocuments("Region", [region.id]);
  if (!region.delete && !region.parent?.deleteEmbeddedDocuments) globalThis.Hooks?.callAll?.(REGION_DELETE_HOOK, { region, flag, reason });
  return true;
}

export function registerSpellRegionHooks() {
  if (!globalThis.Hooks || registerSpellRegionHooks.registered) return;
  registerSpellRegionHooks.registered = true;
  Hooks.on("deleteRegion", (region) => {
    const flag = regionFlag(region);
    if (flag?.cmetType === REGION_FLAG) Hooks.callAll(REGION_DELETE_HOOK, { region, flag, reason: "manual" });
  });
}

export function getRegionFlagKey() { return REGION_FLAG; }
export function getRegionDeleteHook() { return REGION_DELETE_HOOK; }

export const SpellRegionService = Object.freeze({
  areaRadiusPixels,
  buildAreaRegionData,
  createSpellRegion,
  deleteSpellRegion,
  getActiveSpellRegions,
  getActorToken,
  getRegionCenter,
  getRegionDeleteHook,
  getRegionFlagKey,
  getSceneRegions,
  getSpellRegionFlag,
  getTokensInRegion,
  isTokenWithinDistance,
  isTokenInRegion,
  measurePointDistance,
  previewAreaPlacement,
  registerSpellRegionHooks,
  tokenCenter,
  updateSpellRegionFlag,
  validateAreaConfiguration
});
