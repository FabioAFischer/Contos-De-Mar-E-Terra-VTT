import { activateAbilityDaEffect, getAbilityDaEffects } from "./ability-da-service.mjs";
import { resetCustomResources } from "./ability-da-resource-service.mjs";
import { registerMarcoAbilityHooks } from "./ability-da-marco-service.mjs";
import { registerMarcoAuraVisualHooks } from "./ability-da-visual-service.mjs";
import { registerDraummaAbilityHooks } from "./ability-da-draumma-service.mjs";
import { registerNorisAbilityHooks } from "./ability-da-noris-service.mjs";
import { getActorUpdateAuthority } from "./combat-authority-service.mjs";
import { reserveCommonAbilityTriggerEvent } from "./common-ability-resolution-service.mjs";
import { registerAbilityTriggerContextHooks } from "./ability-trigger-context-service.mjs";
import { SYSTEM_ID } from "../config/constants.mjs";

const DA_TRIGGER_SOCKET = `system.${SYSTEM_ID}`;
let daTriggerSocketRegistered = false;
let daTriggerContextHookRegistered = false;
const pendingDaTriggerEvents = new Set();

export async function emitAbilityDaEvent({ event, actor, context = {} } = {}) {
  const eventId = context.eventId;
  if (!event || !actor || !eventId) return [];
  const authority = getActorUpdateAuthority(actor);
  if (!authority) return [];
  if (authority.id !== game.user?.id) {
    if (!context._daTriggerRouted) {
      const targetTokenUuids = (context.targetTokens ?? []).map((token) => token?.document?.uuid ?? token?.uuid).filter(Boolean);
      game.socket.emit(DA_TRIGGER_SOCKET, {
        type: "ability-da-trigger-event",
        targetUserId: authority.id,
        event,
        eventId,
        actorUuid: actor.uuid,
        tokenUuid: context.token?.document?.uuid ?? context.token?.uuid ?? null,
        itemUuid: context.item?.uuid ?? context.attackItem?.uuid ?? null,
        targetTokenUuids,
        phase: context.phase,
        source: context.source,
        result: context.result ?? null,
        details: { attackMode: context.attackMode, reaction: context.reaction, physicalProjectile: context.physicalProjectile }
      });
    }
    return [];
  }
  if (!await reserveCommonAbilityTriggerEvent(actor, `da:${event}`, eventId)) return [];
  const targets = (context.targetTokens ?? []).filter(Boolean);
  const results = [];
  for (const item of actor.items?.contents ?? []) {
    if (item.type !== "habilidadeDa") continue;
    for (const effect of getAbilityDaEffects(item)) {
      if (effect.trigger?.event !== event || effect.activationType === "passiva" && effect.active !== true) continue;
      if (effect.activationType === "passiva" && effect.trigger?.confirmation === true) continue;
      results.push(await activateAbilityDaEffect({ actor, item, effectId: effect.id, context: { ...context, targets, targetTokens: targets }, eventTriggered: true }));
    }
  }
  return results.filter(Boolean);
}

export function registerAbilityDaHooks() {
  registerMarcoAbilityHooks();
  registerMarcoAuraVisualHooks();
  registerDraummaAbilityHooks();
  registerNorisAbilityHooks();
  registerAbilityTriggerContextHooks();
  if (!daTriggerSocketRegistered && globalThis.game?.socket) {
    daTriggerSocketRegistered = true;
    game.socket.on(DA_TRIGGER_SOCKET, async (message) => {
      if (message?.type !== "ability-da-trigger-event" || message.targetUserId !== game.user?.id || !message.actorUuid || !message.eventId) return;
      const key = `${message.actorUuid}:${message.event}:${message.eventId}`;
      if (pendingDaTriggerEvents.has(key)) return;
      pendingDaTriggerEvents.add(key);
      try {
        const [actor, token, item, targetTokens] = await Promise.all([
          fromUuid(message.actorUuid),
          message.tokenUuid ? fromUuid(message.tokenUuid) : null,
          message.itemUuid ? fromUuid(message.itemUuid) : null,
          Promise.all((message.targetTokenUuids ?? []).map((uuid) => fromUuid(uuid)))
        ]);
        if (!actor || getActorUpdateAuthority(actor)?.id !== game.user.id) return;
        await emitAbilityDaEvent({ event: message.event, actor, context: { eventId: message.eventId, token: token?.object ?? token, item, targetTokens, targets: targetTokens.map((entry) => entry?.object ?? entry).filter(Boolean), phase: message.phase, source: message.source, result: message.result, ...(message.details ?? {}), _daTriggerRouted: true } });
      } finally {
        pendingDaTriggerEvents.delete(key);
      }
    });
  }
  if (!daTriggerContextHookRegistered) {
    daTriggerContextHookRegistered = true;
    Hooks.on("cmetAbilityTriggerContext", async (event) => {
      if (!event?.dispatchable || !event.trigger || !event.actor) return;
      if (event.source === "cmetCombatDefenseResolved" && event.rawEvent?.phase !== "afterDamage") return;
      await emitAbilityDaEvent({ event: event.trigger, actor: event.actor, context: { ...event, attackItem: event.item } });
    });
  }
  const reset = async () => {
    for (const actor of game.actors?.contents ?? []) await resetCustomResources(actor, "combatEnd");
  };
  Hooks.on("deleteCombat", reset);
  Hooks.on("updateCombat", (combat, changes) => changes.started === false ? reset() : undefined);
}
