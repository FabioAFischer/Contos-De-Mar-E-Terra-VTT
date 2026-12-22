import { SYSTEM_ID } from "../config/constants.mjs";
import { SPELL_DEFAULT_EFFECT } from "../config/spell-config.mjs";
import { findSkillDefinition, resolveActorSkillValue } from "./skill-roll-service.mjs";
import { openSkillRollDialog } from "../dialogs/skill-roll-dialog.mjs";
import { measureTokenDistance } from "./weapon-combat-state-service.mjs";

const SOCKET_CHANNEL = `system.${SYSTEM_ID}`;
const REACTION_FLAG = "spellReactions";
const pendingWindows = new Map();

function scope() { return globalThis.game?.system?.id ?? SYSTEM_ID; }
function number(value, fallback = 0) { const result = Number(value); return Number.isFinite(result) ? result : fallback; }
function randomId() { return globalThis.foundry?.utils?.randomID?.() ?? `spell-cast-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function actorToken(actor) { return actor?.token?.object ?? actor?.token ?? [...(globalThis.canvas?.tokens?.placeables ?? [])].find((token) => token.actor === actor) ?? null; }
function actorUuid(actor) { return actor?.uuid ?? actor?.id ?? null; }
function currentTurnKey() {
  const combat = globalThis.game?.combat;
  return combat?.id && Number.isInteger(combat.round) && Number.isInteger(combat.turn)
    ? `${combat.id}:${combat.round}:${combat.turn}`
    : `world:${Math.floor(number(globalThis.game?.time?.worldTime, Date.now() / 1000))}`;
}
function storedReactions(actor) {
  const value = actor?.getFlag?.(scope(), REACTION_FLAG);
  return Array.isArray(value) ? value : [];
}
function reactionAvailable(actor, turnKey) {
  return !storedReactions(actor).some((entry) => entry.type === "counterspell" && entry.turnKey === turnKey && entry.used);
}
function canUseActor(actor) {
  return actor?.isOwner !== false && (!actor?.testUserPermission || actor.testUserPermission(game.user, "OWNER"));
}
function counterspellItems(actor) {
  return [...(actor?.items?.contents ?? actor?.items ?? [])].filter((item) => item.type === "magia"
    && ((item.system?.mechanics?.effects ?? []).some((effect) => effect.type === "counterspell")
      || item.name?.trim().toLocaleLowerCase() === "contra-feitiço"));
}
function counterspellEffect(item) {
  return (item?.system?.mechanics?.effects ?? []).find((effect) => effect.type === "counterspell") ?? SPELL_DEFAULT_EFFECT.counterspell;
}
function counterspellConfig(item) {
  const configured = counterspellEffect(item).counterspell ?? counterspellEffect(item) ?? {};
  return {
    baseLimit: Math.max(0, Math.trunc(number(configured.baseLimit, 8))),
    upgradeCost: Math.max(0, Math.trunc(number(configured.upgradeCost, 4))),
    limitIncrease: Math.max(0, Math.trunc(number(configured.limitIncrease, 3))),
    range: Math.max(0, number(configured.range, 6))
  };
}
function counterspellUpgrade(item, config) {
  return (item?.system?.mechanics?.upgrades ?? []).find((upgrade) => Math.trunc(number(upgrade.manaCost)) === config.upgradeCost)
    ?? (item?.system?.mechanics?.upgrades ?? []).find((upgrade) => (upgrade.effects ?? []).some((effect) => effect.type === "counterspell"));
}
export function calculateCounterspellLimit({ baseLimit = 8, limitIncrease = 3, amplified = false } = {}) {
  return Math.max(0, Math.trunc(number(baseLimit, 8))) + (amplified ? Math.max(0, Math.trunc(number(limitIncrease, 3))) : 0);
}
export function canCounterspellCost(cost, config = {}, amplified = false) {
  return number(cost, Infinity) <= calculateCounterspellLimit({ ...config, amplified });
}
function casterName(caster) { return caster?.name ?? caster?.actor?.name ?? "—"; }
function localize(key, fallback) { const value = globalThis.game?.i18n?.localize?.(key); return value && value !== key ? value : fallback; }

function eligibleReaction(actor, offer) {
  if (!canUseActor(actor) || actorUuid(actor) === offer.casterUuid) return null;
  const item = counterspellItems(actor)[0];
  if (!item) return null;
  const reactorToken = actorToken(actor);
  const casterToken = offer.casterToken ?? (typeof globalThis.fromUuid === "function" && offer.casterTokenUuid ? null : null);
  if (!reactorToken || !casterToken) return null;
  const config = counterspellConfig(item);
  const distance = measureTokenDistance(reactorToken, casterToken);
  if (!Number.isFinite(distance) || distance > config.range) return null;
  const turnKey = offer.turnKey ?? currentTurnKey();
  if (!reactionAvailable(actor, turnKey)) return null;
  const baseCost = Math.max(0, Math.trunc(number(item.system?.manaCost, 8)));
  const canBase = offer.cost <= config.baseLimit && number(actor.system?.resources?.mana?.value) >= baseCost;
  const upgrade = counterspellUpgrade(item, config);
  const canAmplified = Boolean(upgrade) && canCounterspellCost(offer.cost, config, true)
    && number(actor.system?.resources?.mana?.value) >= baseCost + config.upgradeCost;
  if (!canBase && !canAmplified) return null;
  return { actor, item, config, upgrade, reactorToken, distance, canBase, canAmplified, turnKey };
}

async function consumeReaction(actor, turnKey) {
  const current = storedReactions(actor);
  if (current.some((entry) => entry.type === "counterspell" && entry.turnKey === turnKey && entry.used)) return false;
  await actor.setFlag(scope(), REACTION_FLAG, [...current.filter((entry) => !(entry.type === "counterspell" && entry.turnKey !== turnKey)), { id: randomId(), type: "counterspell", turnKey, used: true, actorUuid: actorUuid(actor) }]);
  return true;
}

async function sendReactionChat({ reactor, caster, spell, cost, limit, result, mode, status } = {}) {
  if (!globalThis.ChatMessage) return;
  const reactorName = reactor?.name ?? "—";
  const spellName = spell?.name ?? "—";
  const casterLabel = casterName(caster);
  const content = `<article class="cmet-roll-card cmet-spell-effect-card cmet-roll-card--${status === "success" ? "success" : "failure"}"><h3 class="cmet-roll-context">${foundry.utils.escapeHTML(localize("CMET.Spell.Chat.Counterspell", "Contra-Feitiço"))}</h3><p>${foundry.utils.escapeHTML(reactorName)} ${status === "success" ? "cancelou" : "falhou ao cancelar"} <strong>${foundry.utils.escapeHTML(spellName)}</strong>, conjurada por ${foundry.utils.escapeHTML(casterLabel)}.</p><p>Custo: ${cost} Mana · Limite: ${limit} · ${mode === "amplified" ? "aprimorado" : "base"} · ${result?.selectedRoll ?? "—"}</p></article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: reactor }), content });
}

async function sendCastingStartedChat({ caster, spell, cost } = {}) {
  if (!globalThis.ChatMessage) return;
  const content = `<article class="cmet-roll-card cmet-spell-effect-card"><h3 class="cmet-roll-context">${foundry.utils.escapeHTML(localize("CMET.Spell.Chat.CastingStarted", "Magia em conjuração"))}</h3><p>${foundry.utils.escapeHTML(casterName(caster))} está conjurando <strong>${foundry.utils.escapeHTML(spell?.name ?? "—")}</strong> (${cost} Mana).</p></article>`;
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: caster }), content });
}

function resolveCounterspellWindow(message) {
  const pending = pendingWindows.get(message?.requestId);
  if (!pending || pending.resolved) return false;
  pending.resolved = true;
  clearTimeout(pending.timeout);
  pendingWindows.delete(message.requestId);
  pending.resolve({ cancelled: Boolean(message.result?.success), requestId: message.requestId, result: message.result });
  return true;
}

async function rollCounterspell(candidate, offer, mode) {
  const { actor, item, config, turnKey } = candidate;
  const baseCost = Math.max(0, Math.trunc(number(item.system?.manaCost, 8)));
  const upgradeCost = mode === "amplified" ? config.upgradeCost : 0;
  const limit = calculateCounterspellLimit({ ...config, amplified: mode === "amplified" });
  const cost = baseCost + upgradeCost;
  const mana = number(actor.system?.resources?.mana?.value, NaN);
  if (offer.cost > limit || !Number.isFinite(mana) || mana < cost) return { accepted: false, invalid: true };
  if (!await consumeReaction(actor, turnKey)) return { accepted: false, alreadyUsed: true };
  const school = item.system?.school;
  const definition = findSkillDefinition(school);
  const baseValue = definition
    ? resolveActorSkillValue(actor, school)
    : number(actor.system?.ataqueMagico ?? actor.system?.attributes?.ataqueMagico?.value ?? actor.system?.attributes?.ataqueMagico, NaN);
  if (!Number.isFinite(baseValue)) return { accepted: true, success: false, invalid: true, limit, cost, mode };
  await actor.update({ "system.resources.mana.value": mana - cost });
  const result = await new Promise((resolve) => openSkillRollDialog({
    actor,
    skillKey: school || "ataqueMagico",
    skillLabel: game.i18n.localize(school ? `CMET.Spell.Schools.${school}` : "CMET.Spell.SimplifiedMagicAttack"),
    baseValue,
    titleKey: "SpellCasting",
    context: { type: "spell", itemName: item.name, schoolLabel: game.i18n.localize(`CMET.Spell.Schools.${school}`) },
    onResult: (roll) => resolve(roll),
    onCancel: () => resolve(null)
  }));
  const success = Boolean(result?.success) && offer.cost <= limit;
  await sendReactionChat({ reactor: actor, caster: offer.caster, spell: offer.spell, cost: offer.cost, limit, result, mode, status: success ? "success" : "failure" });
  return { accepted: true, success, limit, cost, mode, reactorUuid: actorUuid(actor), reactorName: actor.name, roll: result?.selectedRoll ?? null };
}

async function offerLocalReaction(offer) {
  const candidates = [...(game.actors?.contents ?? [])].map((actor) => eligibleReaction(actor, offer)).filter(Boolean);
  if (!candidates.length) return;
  const candidate = candidates[0];
  const buttons = [
    ...(candidate.canBase ? [{ action: "base", label: localize("CMET.Spell.Reactions.Base", "Contra-Feitiço base"), type: "button", callback: () => "base" }] : []),
    ...(candidate.canAmplified ? [{ action: "amplified", label: localize("CMET.Spell.Reactions.Amplified", "Contra-Feitiço aprimorado"), type: "button", callback: () => "amplified" }] : []),
    { action: "none", label: localize("CMET.Spell.Reactions.Decline", "Recusar"), type: "button", callback: () => "none" }
  ];
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: localize("CMET.Spell.Reactions.Title", "Contra-Feitiço") },
    content: `<p>${foundry.utils.escapeHTML(casterName(offer.caster))} está conjurando <strong>${foundry.utils.escapeHTML(offer.spell.name)}</strong>.</p><p>Custo: ${offer.cost} Mana · ${localize("CMET.Spell.Fields.RangeSpaces", "Alcance")}: ${candidate.config.range}</p>`,
    buttons
  });
  if (choice === "base" || choice === "amplified") {
    const result = await rollCounterspell(candidate, offer, choice);
    game.socket?.emit(SOCKET_CHANNEL, { type: "spell-counterspell-response", requestId: offer.requestId, requesterId: offer.requesterId, result });
    if (result?.success) resolveCounterspellWindow({ requestId: offer.requestId, result });
  } else {
    await sendReactionChat({ reactor: candidate.actor, caster: offer.caster, spell: offer.spell, cost: offer.cost, limit: candidate.canAmplified ? calculateCounterspellLimit({ ...candidate.config, amplified: true }) : candidate.config.baseLimit, mode: "base", status: "declined" });
  }
}

export async function openCounterspellWindow({ caster, item, cost, casterToken, spellInstanceId } = {}) {
  const requestId = spellInstanceId ?? randomId();
  const offer = { requestId, requesterId: game.user?.id, casterUuid: actorUuid(caster), casterName: casterName(caster), caster, casterToken, casterTokenUuid: casterToken?.document?.uuid ?? casterToken?.uuid ?? null, spell: item, spellName: item?.name ?? "—", spellUuid: item?.uuid ?? item?.id ?? null, cost, turnKey: currentTurnKey() };
  const pending = new Promise((resolve) => {
    const timeout = setTimeout(() => { pendingWindows.delete(requestId); resolve({ cancelled: false, requestId }); }, 15000);
    pendingWindows.set(requestId, { resolve, timeout });
  });
  await sendCastingStartedChat({ caster, spell: item, cost });
  game.socket?.emit(SOCKET_CHANNEL, { type: "spell-counterspell-offer", ...offer, caster: undefined, spell: undefined });
  await offerLocalReaction(offer);
  return pending;
}

export function registerSpellReactionHooks() {
  if (registerSpellReactionHooks.registered || !globalThis.Hooks) return;
  registerSpellReactionHooks.registered = true;
  game.socket?.on(SOCKET_CHANNEL, async (message) => {
    if (message?.type === "spell-counterspell-offer" && message.requesterId !== game.user?.id) {
      const caster = typeof globalThis.fromUuid === "function" && message.casterUuid ? await fromUuid(message.casterUuid) : game.actors?.get?.(message.casterUuid);
      const spell = typeof globalThis.fromUuid === "function" && message.spellUuid ? await fromUuid(message.spellUuid) : null;
      const casterTokenDocument = typeof globalThis.fromUuid === "function" && message.casterTokenUuid ? await fromUuid(message.casterTokenUuid) : null;
      try {
        await offerLocalReaction({ ...message, caster, spell: spell ?? { name: message.spellName }, casterToken: casterTokenDocument?.object ?? casterTokenDocument });
      } catch (error) {
        console.error("CMET | Falha ao abrir a reação de Contra-Feitiço.", error);
      }
    }
    if (message?.type === "spell-counterspell-response") {
      resolveCounterspellWindow(message);
    }
  });
}

export function getSpellReactionFlagKey() { return REACTION_FLAG; }

export const SpellReactionService = Object.freeze({ openCounterspellWindow, registerSpellReactionHooks, getSpellReactionFlagKey, calculateCounterspellLimit, canCounterspellCost });
