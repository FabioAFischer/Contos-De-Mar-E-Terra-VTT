const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;

function finite(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

export function currentWorldTime() {
  const worldTime = globalThis.game?.time?.worldTime;
  return Number.isFinite(Number(worldTime)) ? Number(worldTime) : Date.now() / 1000;
}

/**
 * Converts the spell's existing duration configuration into one persisted
 * record. Turn/round durations remain combat based; minutes and hours use the
 * Foundry world clock and therefore also work outside combat.
 */
export function createSpellDuration(mechanics = {}, { turnKey = null, now = currentWorldTime() } = {}) {
  const unit = mechanics.durationUnit ?? "instant";
  const configuredValue = unit === "turns" ? mechanics.durationTurns : mechanics.durationValue;
  const value = Math.max(0, Math.trunc(finite(configuredValue)));
  const expiresAt = unit === "minutes"
    ? now + value * MINUTE_SECONDS
    : unit === "hours"
      ? now + value * HOUR_SECONDS
      : null;
  return {
    unit,
    value,
    createdAt: now,
    expiresAt,
    remainingTurns: ["turns", "rounds"].includes(unit) ? value : null,
    lastTurnKey: turnKey
  };
}

export function isSpellDurationExpired(duration, { now = currentWorldTime() } = {}) {
  if (!duration || duration.unit === "instant" || duration.unit === "special") return false;
  if (["turns", "rounds"].includes(duration.unit)) return Number(duration.remainingTurns) <= 0;
  return Number.isFinite(Number(duration.expiresAt)) && now >= Number(duration.expiresAt);
}

export function advanceSpellDuration(duration, turnKey) {
  if (!duration || !["turns", "rounds"].includes(duration.unit) || duration.lastTurnKey === turnKey) return duration;
  return {
    ...duration,
    remainingTurns: Math.max(0, Math.trunc(finite(duration.remainingTurns)) - 1),
    lastTurnKey: turnKey
  };
}

export function durationRemaining(duration, { now = currentWorldTime() } = {}) {
  if (!duration) return null;
  if (["turns", "rounds"].includes(duration.unit)) return Math.max(0, Math.trunc(finite(duration.remainingTurns)));
  if (duration.unit === "minutes" || duration.unit === "hours") return Math.max(0, Math.ceil((Number(duration.expiresAt) - now) / 60));
  return null;
}
