/**
 * Canonical catalog for the conditions described in Regras Universais.
 *
 * The catalog contains presentation metadata and the small amount of data
 * needed by the condition service to decide which effects can be automated.
 * It deliberately does not contain translated text or actor state.
 */
const CONDITION_DEFINITION_LIST = [
  {
    key: "queimado",
    label: "CMET.Conditions.Burning",
    icon: "icons/svg/fire.svg",
    aliases: ["queimadura"],
    defaultData: { periodicDamage: 5, durationTurns: 3 },
    automated: true
  },
  { key: "eletrocutado", label: "CMET.Conditions.Electrocuted", icon: "icons/svg/lightning.svg", defaultData: { durationTurns: 3 }, automated: true },
  { key: "congelado", label: "CMET.Conditions.Frozen", icon: "icons/svg/frozen.svg", parameters: ["stage", "region"], manual: true },
  { key: "envenenado", label: "CMET.Conditions.Poisoned", icon: "icons/svg/poison.svg", automated: true, manual: true },
  { key: "sangramento", label: "CMET.Conditions.Bleeding", icon: "icons/svg/blood.svg", parameters: ["stage"], automated: true, manual: true },
  { key: "assustado", label: "CMET.Conditions.Frightened", icon: "icons/svg/terror.svg", parameters: ["origin"], manual: true },
  { key: "agarrado", label: "CMET.Conditions.Grappled", icon: "icons/svg/net.svg", parameters: ["grappler"], manual: true },
  { key: "adormecido", label: "CMET.Conditions.Asleep", icon: "icons/svg/sleep.svg", automated: true },
  { key: "confuso", label: "CMET.Conditions.Confused", icon: "icons/svg/daze.svg", defaultData: { durationTurns: 3 }, automated: true, manual: true },
  { key: "atordoado", label: "CMET.Conditions.Stunned", icon: "icons/svg/daze.svg", manual: true },
  { key: "desnorteado", label: "CMET.Conditions.Dazed", icon: "icons/svg/daze.svg", automated: true },
  { key: "cego", label: "CMET.Conditions.Blinded", icon: "icons/svg/blind.svg", manual: true },
  { key: "surdo", label: "CMET.Conditions.Deafened", icon: "icons/svg/deaf.svg", manual: true },
  { key: "mutilado", label: "CMET.Conditions.Mutilated", icon: "icons/svg/leg.svg", parameters: ["region"], manual: true },
  { key: "preso", label: "CMET.Conditions.Restrained", icon: "icons/svg/padlock.svg", manual: true },
  { key: "nauseado", label: "CMET.Conditions.Nauseated", icon: "icons/svg/poison.svg", automated: true, manual: true },
  { key: "sufocado", label: "CMET.Conditions.Suffocating", icon: "icons/svg/sound-off.svg", manual: true },
  { key: "pesado", label: "CMET.Conditions.Heavy", icon: "icons/svg/anchor.svg", automated: true, manual: true },
  { key: "silenciado", label: "CMET.Conditions.Silenced", icon: "icons/svg/silenced.svg", automated: true },
  { key: "inconsciente", label: "CMET.Conditions.Unconscious", icon: "icons/svg/unconscious.svg", automated: true, manual: true },
  { key: "caido", label: "CMET.Conditions.Prone", icon: "icons/svg/falling.svg", automated: true, manual: true },
  { key: "necrosado", label: "CMET.Conditions.Necrotic", icon: "icons/svg/skull.svg", manual: true },
  { key: "zumbificado", label: "CMET.Conditions.Zombified", icon: "icons/svg/skull.svg", manual: true },
  { key: "inspirado", label: "CMET.Conditions.Inspired", icon: "icons/svg/angel.svg", parameters: ["uses"], automated: true },
  { key: "voando", label: "CMET.Conditions.Flying", icon: "icons/svg/wing.svg", manual: true },
  { key: "cansaco", label: "CMET.Conditions.Fatigue", icon: "icons/svg/down.svg", parameters: ["stage"], automated: true, manual: true },
  { key: "terrenoAlto", label: "CMET.Conditions.HighGround", icon: "icons/svg/up.svg", manual: true },
  { key: "terrenoDificil", label: "CMET.Conditions.DifficultTerrain", icon: "icons/svg/trap.svg", automated: true },
  { key: "coberturaParcial", label: "CMET.Conditions.PartialCover", icon: "icons/svg/shield.svg", manual: true },
  { key: "meiaCobertura", label: "CMET.Conditions.HalfCover", icon: "icons/svg/shield.svg", manual: true },
  { key: "coberturaTotal", label: "CMET.Conditions.FullCover", icon: "icons/svg/shield.svg", manual: true }
];

export const CONDITION_DEFINITIONS = Object.freeze(CONDITION_DEFINITION_LIST.map((definition) => Object.freeze({
  ...definition,
  aliases: Object.freeze([...(definition.aliases ?? [])]),
  parameters: Object.freeze([...(definition.parameters ?? [])]),
  defaultData: Object.freeze({ ...(definition.defaultData ?? {}) })
})));

export const CONDITION_DEFINITION_MAP = Object.freeze(Object.fromEntries(
  CONDITION_DEFINITIONS.map((definition) => [definition.key, definition])
));

export const CONDITION_STAGES = Object.freeze({
  congelado: Object.freeze(["parcial", "total"]),
  sangramento: Object.freeze(["I", "II", "III"]),
  cansaco: Object.freeze(["leve", "moderado", "elevado", "extremo", "exaustaoTotal", "mortal"])
});

export const CONDITION_STAGE_RANKS = Object.freeze({
  congelado: Object.freeze({ parcial: 1, total: 2 }),
  sangramento: Object.freeze({ I: 1, II: 2, III: 3 }),
  cansaco: Object.freeze({ leve: 1, moderado: 2, elevado: 3, extremo: 4, exaustaoTotal: 5, mortal: 6 })
});

export const CONDITION_REGION_KEYS = Object.freeze([
  "maosBracos",
  "pes",
  "pernas",
  "olhos",
  "orelhas",
  "outro"
]);
