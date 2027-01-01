import { arePotentialAdversaries, measureTokenDistance } from "./weapon-combat-state-service.mjs";
import { isTokenWithinDistance } from "./spell-region-service.mjs";

function list(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (Array.isArray(value.contents)) return value.contents;
  if (typeof value.values === "function") return [...value.values()];
  try { return [...value]; } catch { return []; }
}

function tokenActor(token) {
  return token?.actor ?? token?.document?.actor ?? null;
}

function tokenUuid(token) {
  return token?.document?.uuid ?? token?.uuid ?? null;
}

function tokenId(token) {
  return token?.document?.id ?? token?.id ?? null;
}

function actorUuid(actor) {
  return actor?.uuid ?? (actor?.id ? `Actor.${actor.id}` : null);
}

function actorToken(actor) {
  return list(globalThis.canvas?.tokens?.placeables).find((token) => tokenActor(token) === actor
    || (actorUuid(tokenActor(token)) && actorUuid(tokenActor(token)) === actorUuid(actor))) ?? null;
}

function uniqueTargets(entries) {
  const seen = new Set();
  const invalid = [];
  const targets = [];
  for (const token of entries) {
    const actor = tokenActor(token);
    const key = actorUuid(actor) ?? tokenUuid(token) ?? tokenId(token);
    if (!actor || !key) {
      invalid.push(token);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ actor, token, actorId: actor.id ?? null, actorUuid: actorUuid(actor), tokenId: tokenId(token), tokenUuid: tokenUuid(token) });
  }
  return { targets, invalid };
}

function targetActorTypes(config) {
  const value = config?.targetActorTypes ?? config?.actorTypes ?? [];
  const types = Array.isArray(value) ? value : String(value).split(/[\s,;]+/);
  return new Set(types.map((entry) => String(entry ?? "").trim()).filter(Boolean));
}

function relationMatches(sourceActor, sourceToken, candidate, relation) {
  if (relation === "any" || !relation) return true;
  const sameActor = actorUuid(candidate.actor) === actorUuid(sourceActor);
  if (relation === "self") return sameActor;
  if (sameActor) return relation === "ally";
  const sourceDisposition = Number(sourceToken?.document?.disposition ?? sourceToken?.disposition);
  const targetDisposition = Number(candidate.token?.document?.disposition ?? candidate.token?.disposition);
  if (Number.isFinite(sourceDisposition) && Number.isFinite(targetDisposition) && sourceDisposition !== 0 && targetDisposition !== 0) {
    return relation === "ally" ? Math.sign(sourceDisposition) === Math.sign(targetDisposition) : Math.sign(sourceDisposition) !== Math.sign(targetDisposition);
  }
  return relation === "enemy" && arePotentialAdversaries(sourceToken, candidate.token);
}

function normalizeMode(config, context) {
  if (context?.eventTriggered === true) return "eventTargets";
  return config?.targetMode ?? config?.mode ?? (config?.requiresSelection ? "selected" : "self");
}

function getTargetTokens(actor, config, context, mode) {
  const selected = list(context?.selectedTokens ?? context?.targets ?? globalThis.game?.user?.targets);
  if (mode === "self") return { entries: [actorToken(actor)].filter(Boolean), targetMode: mode };
  if (mode === "selected") {
    const userTargets = list(context?.selectedTokens ?? context?.targetTokens ?? globalThis.game?.user?.targets);
    return { entries: userTargets.length ? userTargets : list(globalThis.canvas?.tokens?.controlled), targetMode: mode };
  }
  if (mode === "multiple") return { entries: selected, targetMode: mode };
  if (mode === "manual") {
    const manualTokens = list(config?.manualTokens ?? context?.manualTokens ?? (config?.manualToken ? [config.manualToken] : []));
    return { entries: manualTokens, targetMode: mode, reason: manualTokens.length ? null : "manualChoice" };
  }
  if (mode === "eventTargets") {
    const entries = list(context?.targetTokens ?? context?.effectiveHitTargets);
    if (config?.trigger && context?.trigger && config.trigger !== context.trigger) return { entries: [], targetMode: mode, reason: "eventMismatch" };
    return { entries, targetMode: mode, reason: entries.length ? null : "missingEventTargets" };
  }
  if (mode === "area") {
    const originMode = config?.areaOrigin ?? "user";
    const originToken = originMode === "selected"
      ? (list(context?.selectedTokens ?? globalThis.game?.user?.targets).length === 1 ? list(context?.selectedTokens ?? globalThis.game?.user?.targets)[0] : null)
      : originMode === "eventTarget"
        ? list(context?.targetTokens)[0] ?? null
        : context?.originToken ?? actorToken(actor);
    const radius = Number(config?.areaRadius ?? config?.radius);
    if (!originToken) return { entries: [], targetMode: mode, reason: "missingAreaOrigin" };
    if (!Number.isFinite(radius) || radius <= 0) return { entries: [], targetMode: mode, reason: "invalidArea" };
    return {
      entries: list(context?.sceneTokens ?? globalThis.canvas?.tokens?.placeables)
        .filter((token) => tokenActor(token) && isTokenWithinDistance(originToken, token, radius)),
      targetMode: mode,
      originToken
    };
  }
  return { entries: [], targetMode: mode, reason: "unsupportedMode" };
}

/** Resolve and validate a configured ability target selection. Returned records retain stable actor and token IDs. */
export function resolveAbilityTargets({ actor, config = {}, context = {} } = {}) {
  if (!actor) return { targets: [], targetMode: normalizeMode(config, context), reason: "missingSourceActor" };
  const mode = normalizeMode(config, context);
  if (mode === "self") {
    const token = context?.originToken ?? actorToken(actor);
    return { targets: [{ actor, token, actorId: actor.id ?? null, actorUuid: actorUuid(actor), tokenId: tokenId(token), tokenUuid: tokenUuid(token) }], targetMode: mode, originToken: token };
  }
  const resolved = getTargetTokens(actor, config, context, mode);
  const { targets: candidates, invalid } = uniqueTargets(resolved.entries);
  const sourceToken = context?.originToken ?? actorToken(actor);
  const allowedTypes = targetActorTypes(config);
  const relation = config?.targetRelation ?? config?.relation ?? "any";
  const excludeSelf = config?.targetExcludeSelf === true || config?.excludeSelf === true;
  const eligible = candidates.filter((target) => {
    const sameActor = actorUuid(target.actor) === actorUuid(actor);
    if (excludeSelf && sameActor) return false;
    if (allowedTypes.size && !allowedTypes.has(target.actor.type ?? "")) return false;
    return relationMatches(actor, sourceToken, target, relation);
  });
  const strictSelection = ["selected", "multiple", "manual", "eventTargets"].includes(mode);
  if (invalid.length && strictSelection && config?.targetFilterCandidates !== true) {
    return { targets: [], targetMode: mode, reason: "invalidTarget", invalidCount: invalid.length };
  }
  if (eligible.length !== candidates.length && strictSelection && config?.targetFilterCandidates !== true) {
    return { targets: [], targetMode: mode, reason: "ineligibleTarget", invalidCount: invalid.length };
  }
  const maximumRange = Number(config?.targetRange ?? config?.range ?? 0);
  const inRange = maximumRange > 0 && sourceToken
    ? eligible.filter(({ token }) => Number.isFinite(measureTokenDistance(sourceToken, token)) && measureTokenDistance(sourceToken, token) <= maximumRange)
    : eligible;
  const hasOutOfRange = inRange.length !== eligible.length;
  if (config?.targetFilterCandidates === true) eligible.splice(0, eligible.length, ...inRange);
  if (maximumRange > 0 && mode !== "self") {
    if (!sourceToken) return { targets: [], targetMode: mode, reason: "missingRangeOrigin", invalidCount: invalid.length };
    if (config?.targetFilterCandidates !== true && hasOutOfRange) {
      return { targets: [], targetMode: mode, reason: "outOfRange", invalidCount: invalid.length };
    }
  }
  const maximumCount = Number(config?.targetCount ?? config?.count ?? 0);
  if (Number.isInteger(maximumCount) && maximumCount > 0 && eligible.length > maximumCount) {
    return { targets: [], targetMode: mode, reason: "tooManyTargets", invalidCount: invalid.length, maximumCount };
  }
  if (resolved.reason) return { targets: [], targetMode: mode, reason: resolved.reason, invalidCount: invalid.length };
  if (mode === "selected" || mode === "manual" || mode === "eventTargets") {
    if (mode === "manual" && !eligible.length && resolved.reason === "manualChoice") return { targets: [], targetMode: mode, reason: "manualChoice" };
    if (!eligible.length) return { targets: [], targetMode: mode, reason: "missingTarget", invalidCount: invalid.length };
    if (mode !== "eventTargets" && mode !== "multiple" && mode !== "area" && config?.allowMultipleSelected !== true && eligible.length !== 1) {
      return { targets: [], targetMode: mode, reason: "multipleTargets", invalidCount: invalid.length };
    }
  }
  if (!eligible.length) return { targets: [], targetMode: mode, reason: "missingTarget", invalidCount: invalid.length };
  return { targets: eligible, targetMode: mode, invalidCount: invalid.length, originToken: resolved.originToken ?? sourceToken };
}

/** Ask for a token choice only after applying the same relation, range, and eligibility checks used at execution. */
export async function selectAbilityTargets({ actor, config = {}, context = {}, title = "", allowMultiple = false } = {}) {
  const sceneTokens = list(context?.sceneTokens ?? globalThis.canvas?.tokens?.placeables);
  const candidateConfig = { ...config, targetMode: "selected", targetCount: 0, allowMultipleSelected: true, targetFilterCandidates: true };
  const candidates = resolveAbilityTargets({ actor, config: candidateConfig, context: { ...context, selectedTokens: sceneTokens } });
  if (!candidates.targets.length) return candidates;
  const { DialogV2 } = globalThis.foundry?.applications?.api ?? {};
  if (typeof DialogV2?.wait !== "function") return { targets: [], targetMode: config.targetMode ?? "manual", reason: "selectionUnavailable" };
  const escape = (value) => globalThis.foundry?.utils?.escapeHTML?.(String(value ?? "")) ?? String(value ?? "");
  const max = Number(config.targetCount ?? config.count ?? 1);
  const multiple = allowMultiple || max > 1;
  const field = candidates.targets.map((target, index) => {
    const id = escape(target.tokenUuid ?? target.tokenId ?? target.actorUuid);
    const checked = candidates.targets.length === 1 ? "checked" : "";
    return `<label><input type="${multiple ? "checkbox" : "radio"}" name="cmetAbilityTarget" value="${id}" ${checked}> ${escape(target.token.name ?? target.actor.name)}</label>`;
  }).join("");
  const selectedIds = await DialogV2.wait({
    window: { title: title || game.i18n?.localize?.("CMET.Ability.Resolutions.ChooseTarget") || "Choose target" },
    content: `<fieldset class="cmet-ability-target-selection"><legend>${escape(game.i18n?.localize?.("CMET.Ability.Resolutions.ChooseTarget") || "Choose target")}</legend>${field}</fieldset>`,
    buttons: [
      { action: "cancel", label: game.i18n?.localize?.("CMET.Ability.Actions.Cancel") ?? "Cancel", type: "button", callback: () => null },
      { action: "confirm", label: game.i18n?.localize?.("CMET.Ability.Actions.Confirm") ?? "Confirm", type: "button", default: true, callback: (_event, button) => [...button.form.querySelectorAll('[name="cmetAbilityTarget"]:checked')].map((input) => input.value) }
    ]
  });
  if (!selectedIds?.length) return { targets: [], targetMode: config.targetMode ?? "manual", cancelled: selectedIds === null, reason: selectedIds === null ? "cancelled" : "missingTarget" };
  const selected = candidates.targets.filter((target) => selectedIds.includes(target.tokenUuid ?? target.tokenId ?? target.actorUuid)).map(({ token }) => token);
  return resolveAbilityTargets({ actor, config: { ...config, targetMode: "selected", allowMultipleSelected: true }, context: { ...context, selectedTokens: selected } });
}

export const AbilityTargetService = Object.freeze({ resolveAbilityTargets, selectAbilityTargets });
