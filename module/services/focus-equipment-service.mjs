import { ITEM_TYPES } from "../config/constants.mjs";

/** Persist focus equipment state only on an Item embedded in the owning Actor. */
export async function setOwnedFocusEquipped(actor, itemId, equipped) {
  const item = actor?.items?.get?.(itemId);
  if (item?.type !== ITEM_TYPES.FOCO_CONJURACAO) return false;
  await item.update({ "system.equipped": Boolean(equipped) });
  return true;
}
