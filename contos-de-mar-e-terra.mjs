import { registerDataModels } from "./module/data-models/register.mjs";
import { registerSheets } from "./module/sheets/register.mjs";
import { migrateWeaponRanges } from "./module/hooks/migrate-weapon-range.mjs";
import { migrateSpellFields } from "./module/hooks/migrate-spell-fields.mjs";
import { migrateSpellConditionKeys } from "./module/hooks/migrate-spell-conditions.mjs";
import { registerCombatInitiative } from "./module/combat-initiative.mjs";
import { registerCombatHooks } from "./module/cmet-combat-tracker.mjs";
import { registerCombatAttackHooks, registerCombatAttackSocket } from "./module/services/combat-attack-service.mjs";
import { registerDamageApplicationSocket } from "./module/services/damage-application-service.mjs";
import { registerItemHotbarApi, registerItemHotbarHook } from "./module/services/item-hotbar-service.mjs";
import { registerAbilityDaHooks } from "./module/services/ability-da-trigger-service.mjs";
import { migrateAbilityDaCopies, registerAbilityDaSocket } from "./module/services/ability-da-service.mjs";
import { ensureNorisFrenzyResource } from "./module/services/ability-da-noris-service.mjs";
import { registerSpellCastingHooks } from "./module/services/spell-casting-service.mjs";
import { registerConditionHooks, registerConditionSocket, registerConditionStatusEffects, syncExistingConditionEffects } from "./module/services/combat-condition-service.mjs";
import { isAuthoritativeGM } from "./module/services/combat-authority-service.mjs";
import { registerSpellBarrierSocket } from "./module/services/spell-barrier-service.mjs";
import { registerSpellModifierSocket } from "./module/services/spell-modifier-service.mjs";
import { reconcileCommonAbilityPassiveEffects, registerCommonAbilityHooks } from "./module/services/common-ability-service.mjs";
import { SpellEvasionService } from "./module/services/spell-evasion-service.mjs";
import { registerSpellRegionHooks } from "./module/services/spell-region-service.mjs";
import { reconcileActiveSummons, registerSpellSummonHooks } from "./module/services/spell-summon-service.mjs";

Hooks.once("init", () => {
  registerDataModels();
  registerConditionStatusEffects();
  registerConditionHooks();
  registerConditionSocket();
  registerSheets();
  registerCombatInitiative();
  registerCombatHooks();
  registerCombatAttackSocket();
  registerDamageApplicationSocket();
  registerCombatAttackHooks();
  registerItemHotbarApi();
  registerItemHotbarHook();
  registerAbilityDaHooks();
  registerAbilityDaSocket();
  registerSpellCastingHooks();
  registerSpellRegionHooks();
  registerSpellSummonHooks();
  registerSpellBarrierSocket();
  registerSpellModifierSocket();
  registerCommonAbilityHooks();
  SpellEvasionService.registerSpellEvasionHooks();
  CONFIG.contosDeMarETerra = {
    systemId: "contos-de-mar-e-terra"
  };
  console.log("CMET | Contos de Mar e Terra inicializado");
});

Hooks.once("ready", async () => {
  await reconcileCommonAbilityPassiveEffects();
  if (isAuthoritativeGM()) await syncExistingConditionEffects([
    ...(game.actors?.contents ?? []),
    ...(globalThis.canvas?.tokens?.placeables ?? []).map((token) => token.actor).filter(Boolean)
  ]);
  await migrateWeaponRanges();
  await migrateSpellFields();
  await migrateSpellConditionKeys();
  await migrateAbilityDaCopies();
  await reconcileActiveSummons();
  for (const actor of game.actors?.contents ?? []) {
    if ([...(actor.items?.contents ?? [])].some((item) => item.type === "habilidadeDa" && item.system?.associatedCharacter === "Noris")) await ensureNorisFrenzyResource(actor);
  }
});
