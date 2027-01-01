export const FOCUS_CORES = Object.freeze([
  { key: "imaculado", label: "CMET.Focus.Cores.Immaculate", description: "CMET.Focus.CoreDescriptions.Immaculate", hasAffinity: false },
  { key: "gematico", label: "CMET.Focus.Cores.Gemstone", description: "CMET.Focus.CoreDescriptions.Gemstone", hasAffinity: true }
]);

export const FOCUS_CHARACTERISTICS = Object.freeze([
  { key: "eficiencia", label: "CMET.Focus.Characteristics.Efficiency", parameters: [
    { key: "manaReduction", field: "number", label: "CMET.Focus.Fields.ManaReduction", initial: 0 }
  ] },
  { key: "ancora", label: "CMET.Focus.Characteristics.Anchor", parameters: [] },
  { key: "projecao", label: "CMET.Focus.Characteristics.Projection", parameters: [
    { key: "spaces", field: "number", label: "CMET.Focus.Fields.ProjectionSpaces", suffix: "CMET.Weapon.Fields.Spaces", initial: 0 }
  ] },
  { key: "deflexao", label: "CMET.Focus.Characteristics.Deflection", parameters: [] },
  { key: "maosLivres", label: "CMET.Focus.Characteristics.FreeHands", parameters: [] },
  { key: "truque", label: "CMET.Focus.Characteristics.Trick", parameters: [
    { key: "spellId", field: "select", label: "CMET.Focus.Fields.TrickSpell", initial: "" }
  ] },
  { key: "trajetoria", label: "CMET.Focus.Characteristics.Trajectory", parameters: [
    { key: "damageFormula", field: "text", label: "CMET.Focus.Fields.DamagePerSpace", initial: "" }
  ] },
  { key: "persistencia", label: "CMET.Focus.Characteristics.Persistence", parameters: [
    { key: "durationTurns", field: "number", label: "CMET.Focus.Fields.DurationIncrease", suffix: "CMET.Focus.Fields.Turns", initial: 0 }
  ] }
]);

export const FOCUS_MODELS = Object.freeze([
  {
    key: "cajado", name: "Cajado", core: "imaculado",
    characteristics: { eficiencia: { enabled: true, manaReduction: 2 }, trajetoria: { enabled: true, damageFormula: "+1" } }
  },
  {
    key: "orbe", name: "Orbe", core: "imaculado",
    characteristics: { projecao: { enabled: true, spaces: 3 }, ancora: { enabled: true } }
  },
  {
    key: "varinha", name: "Varinha", core: "imaculado",
    characteristics: { deflexao: { enabled: true }, trajetoria: { enabled: true, damageFormula: "+1" } }
  },
  {
    key: "aneis", name: "Anéis", core: "imaculado",
    characteristics: { maosLivres: { enabled: true }, persistencia: { enabled: true, durationTurns: 1 } }
  },
  {
    key: "amuletos", name: "Amuletos", core: "imaculado",
    characteristics: { eficiencia: { enabled: true, manaReduction: 2 }, deflexao: { enabled: true } }
  },
  {
    key: "grimorio", name: "Grimório", core: "imaculado",
    characteristics: { truque: { enabled: true, spellId: "" }, persistencia: { enabled: true, durationTurns: 1 } }
  }
]);

export function createFocusCharacteristics(overrides = {}) {
  return Object.fromEntries(FOCUS_CHARACTERISTICS.map(({ key, parameters = [] }) => [
    key,
    {
      enabled: overrides[key]?.enabled === true,
      ...Object.fromEntries(parameters.map(({ key: parameterKey, initial = "" }) => [
        parameterKey,
        Object.hasOwn(overrides[key] ?? {}, parameterKey) ? overrides[key][parameterKey] : initial
      ]))
    }
  ]));
}
