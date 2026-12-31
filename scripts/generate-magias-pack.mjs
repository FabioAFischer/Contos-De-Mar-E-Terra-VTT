import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import { SPELL_OPERATION_TYPES, SPELL_TARGET_TYPES, SPELL_TARGET_RELATIONS, SPELL_DAMAGE_TYPES, SPELL_TEST_TIMINGS, SPELL_TEST_ROLLERS, SPELL_TEST_KINDS, SPELL_ROLL_KINDS } from "../module/config/spell-config.mjs";
import { ATTRIBUTE_DEFINITIONS, SYSTEM_ID } from "../module/config/constants.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "packs/magias-source.json");
const manifestPath = resolve(root, "packs/magias-manifest.json");
const outputPath = resolve(root, "packs/magias");
const SCHOOL_MAP = Object.freeze({
  "Abjuração": "abjuracao", "Adivinhação": "adivinhacao", "Encantamento": "encantamento",
  "Evocação": "evocacao", "Ilusão": "ilusao", "Invocação": "invocacao",
  Necromancia: "necromancia", Restauração: "restauracao", Ritual: "rituais", Transmutação: "transmutacao"
});
const validSchools = new Set(ATTRIBUTE_DEFINITIONS.find(({ key }) => key === "magia").skills);
const validOperations = new Set(SPELL_OPERATION_TYPES.map(({ key }) => key));
const validTargetTypes = new Set(SPELL_TARGET_TYPES.map(({ key }) => key));
const validRelations = new Set(SPELL_TARGET_RELATIONS.map(({ key }) => key));
const validDamageTypes = new Set(SPELL_DAMAGE_TYPES.map(({ key }) => key));
const validTestTimings = new Set(SPELL_TEST_TIMINGS.map(({ key }) => key));
const validTestRollers = new Set(SPELL_TEST_ROLLERS.map(({ key }) => key));
const validTestKinds = new Set(SPELL_TEST_KINDS.map(({ key }) => key));
const validRollKinds = new Set(SPELL_ROLL_KINDS.map(({ key }) => key));

function idFor(kind, value) { return createHash("sha256").update(`${kind}:${value}`).digest("hex").slice(0, 16); }
function countBy(values) {
  const counts = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}
function parseSource() { return JSON.parse(readFileSync(sourcePath, "utf8")); }
function spellMechanics(record) {
  const targeting = { type: "single", relation: "any", count: 1, rangeMode: "distance", range: 0, areaShape: "radius", areaSize: 0, areaOrigin: "caster", areaAttachment: "fixed" };
  const targetText = record.targetText || "";
  const rangeText = record.rangeText || "";
  const combined = `${targetText} ${rangeText}`;
  const distance = combined.match(/(\d+)\s+espaços?/i);
  if (/raio/i.test(combined)) { targeting.type = "area"; targeting.areaShape = "radius"; targeting.areaSize = Number(distance?.[1] ?? 0); }
  else if (/linha/i.test(combined)) { targeting.type = "area"; targeting.areaShape = "line"; targeting.areaSize = Number(distance?.[1] ?? 0); }
  else if (/cone/i.test(combined)) { targeting.type = "area"; targeting.areaShape = "cone"; targeting.areaSize = Number(distance?.[1] ?? 0); }
  else if (/pessoal|usuário/i.test(combined)) { targeting.type = "self"; targeting.rangeMode = "self"; }
  else if (/toque/i.test(combined)) targeting.rangeMode = "touch";
  else if (distance) targeting.range = Number(distance[1]);
  const targetCount = `${targetText} ${record.effect}`.match(/até\s+(\d+)\s+(?:criaturas?|inimigos?|alvos?)/i);
  if (targetCount) { targeting.type = "multiple"; targeting.count = Number(targetCount[1]); }
  if (/inimig/i.test(`${targetText} ${record.effect}`) && !/aliad/i.test(`${targetText} ${record.effect}`)) targeting.relation = "enemy";
  else if (/aliad/i.test(targetText)) targeting.relation = "ally";
  const dur = record.durationText.match(/(\d+)\s*(turnos?|rodadas?|horas?|minutos?)/i);
  const durationMap = dur ? (/hora/i.test(dur[2]) ? ["hours", Number(dur[1])] : /minuto/i.test(dur[2]) ? ["minutes", Number(dur[1])] : [/rodada/i.test(dur[2]) ? "rounds" : "turns", Number(dur[1])]) : ["instant", 0];
  return {
    actionCost: 1, targeting,
    defense: { type: "none", skillKey: "", successOutcome: "avoid", instructions: "" },
    concentration: { required: !/instantânea|instantâneo/i.test(record.concentrationText), turns: 0 },
    durationUnit: durationMap[0], durationValue: durationMap[1], durationTurns: ["turns", "rounds"].includes(durationMap[0]) ? durationMap[1] : 0
  };
}

function configuredEffects(record) {
  const manual = (name, text = record.effect) => ({ id: "manual-base", name, type: "manual", description: text });
  return record.mechanicalMapping?.baseEffects ?? [manual("Resolução manual da fonte")];
}

function upgradeMechanics(record) {
  if (/não possui aprimoramento/i.test(record.upgrade)) return [];
  return record.mechanicalMapping?.upgrades ?? [];
}

function reviewFor(record, effects, upgrades) {
  const baseManual = effects.some((effect) => effect.type === "manual");
  const baseStructured = effects.some((effect) => effect.type !== "manual");
  const hasManualUpgrade = record.mechanicalMapping?.upgradeManual;
  const hasUnmappedUpgrade = !/não possui aprimoramento/i.test(record.upgrade) && (!upgrades.length || Boolean(hasManualUpgrade));
  const reasons = [];
  if (baseManual) reasons.push(record.mechanicalReview?.baseReason ?? "A resolução manual não possui uma avaliação mecânica registrada na fonte.");
  if (hasUnmappedUpgrade) reasons.push(record.mechanicalReview?.upgradeReason ?? hasManualUpgrade ?? "O aprimoramento não possui uma avaliação mecânica registrada na fonte.");
  const hasManual = baseManual || hasUnmappedUpgrade;
  return {
    status: hasManual ? baseStructured ? "mixed" : "manual" : "structured",
    reasons,
    baseStatus: baseManual ? (baseStructured ? "mixed" : "manual") : "structured",
    baseOperations: effects.filter(({ type }) => type !== "manual").map(({ type }) => type),
    baseManual: effects.filter(({ type }) => type === "manual").map(({ description }) => description),
    baseReasonClass: record.mechanicalReview?.baseCategory ?? (baseManual ? "unreviewed" : "structured"),
    upgradeStatus: hasUnmappedUpgrade ? (upgrades.length ? "mixed" : "manual") : /não possui aprimoramento/i.test(record.upgrade) ? "none" : "structured",
    upgradeOperations: upgrades.flatMap((upgrade) => [
      ...(upgrade.effects ?? []).map(({ type }) => type),
      ...(Number(upgrade.durationTurnsIncrease) > 0 ? [`durationTurnsIncrease:+${upgrade.durationTurnsIncrease}`] : [])
    ]),
    upgradeManual: hasManualUpgrade ? [hasManualUpgrade] : [],
    upgradeReasonClass: record.mechanicalReview?.upgradeCategory ?? (hasUnmappedUpgrade ? "unreviewed" : "structured")
  };
}

export function readSpellSource() {
  const source = parseSource();
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(source) || source.length !== manifest.uniqueImportCount) throw new Error(`Esperadas ${manifest.uniqueImportCount} magias únicas; encontradas ${source.length}.`);
  if (new Set(source.map(({ name }) => name)).size !== source.length) throw new Error("Há nomes duplicados no banco-fonte deduplicado.");
  for (const record of source) {
    if (!record.name || !validSchools.has(record.school) || record.school !== SCHOOL_MAP[record.schoolText]) throw new Error(`Escola ou título inválido: ${record.name || "(vazio)"}`);
    if (!record.mechanicalReview?.baseCategory || (record.mechanicalReview.baseReason != null && typeof record.mechanicalReview.baseReason !== "string")) throw new Error(`${record.name}: revisão mecânica da base ausente no banco-fonte.`);
    if (!record.mechanicalReview?.upgradeCategory || (record.mechanicalReview.upgradeReason != null && typeof record.mechanicalReview.upgradeReason !== "string")) throw new Error(`${record.name}: revisão mecânica do aprimoramento ausente no banco-fonte.`);
    if (!Array.isArray(record.mechanicalMapping?.rollTests) || !Array.isArray(record.mechanicalMapping?.rolls) || !record.mechanicalReview?.rollsReviewed) throw new Error(`${record.name}: auditoria explícita de testes e rolagens ausente no banco-fonte.`);
    for (const entry of record.mechanicalMapping.rollTests) {
      if (!entry.id || !validTestKinds.has(entry.kind) || !validTestTimings.has(entry.timing) || !validTestRollers.has(entry.roller)) throw new Error(`${record.name}: teste configurado com tipo/momento/responsável inválido.`);
      if (entry.kind === "skill" && !entry.skillKey) throw new Error(`${record.name}: teste de perícia sem chave explícita.`);
      if (["unmapped", "attribute", "fixedThreshold"].includes(entry.kind) && !entry.manualReason) throw new Error(`${record.name}: teste sem fluxo correspondente deve informar a lacuna.`);
    }
    for (const roll of record.mechanicalMapping.rolls) {
      if (!roll.id || !/^\d+d\d+(?:\s*[+-]\s*\d+)?$/i.test(roll.formula) || !validTestTimings.has(roll.timing) || !validTestRollers.has(roll.roller) || !validRollKinds.has(roll.kind) || !["automatic", "manual", "effect"].includes(roll.execution)) throw new Error(`${record.name}: rolagem configurada com fórmula/momento/responsável inválido.`);
      if (roll.execution === "manual" && !roll.manualReason) throw new Error(`${record.name}: rolagem manual sem motivo específico.`);
      if (roll.sourcePart === "upgrade" && roll.execution === "automatic" && !roll.upgradeId) throw new Error(`${record.name}: rolagem de aprimoramento automática sem vínculo à seleção do aprimoramento.`);
    }
    for (const field of ["costText", "castingText", "concentrationText", "durationText", "description", "effect", "upgrade"]) if (typeof record[field] !== "string" || !record[field].trim()) throw new Error(`${record.name}: campo-fonte ausente: ${field}`);
    if (!Number.isInteger(record.manaCost) || record.manaCost < 0) throw new Error(`${record.name}: custo de mana inválido.`);
    if (record.targetText && typeof record.targetText !== "string") throw new Error(`${record.name}: Alvo inválido.`);
    if (record.rangeText && typeof record.rangeText !== "string") throw new Error(`${record.name}: Alcance inválido.`);
  }
  return { source, manifest };
}

export function createSpellPackItems(source) {
  return source.map((record, index) => {
    const effects = configuredEffects(record);
    const upgrades = upgradeMechanics(record);
    const review = reviewFor(record, effects, upgrades);
    const mapping = record.mechanicalMapping ?? {};
    const rollTests = mapping.rollTests.map((entry) => ({ ...entry }));
    const defenseTest = rollTests.find(({ handledByDefense }) => handledByDefense);
    const configuredDefense = defenseTest ? {
      ...(mapping.mechanics?.defense ?? {}),
      type: mapping.mechanics?.defense?.type ?? (defenseTest.kind === "skill" ? defenseTest.skillKey : "manual"),
      skillKey: mapping.mechanics?.defense?.skillKey ?? (defenseTest.kind === "skill" ? defenseTest.skillKey : ""),
      testId: defenseTest.id,
      successOutcome: mapping.mechanics?.defense?.successOutcome ?? defenseTest.successOutcome ?? "manual",
      instructions: mapping.mechanics?.defense?.instructions ?? defenseTest.manualReason ?? ""
    } : mapping.mechanics?.defense ?? null;
    const mechanics = {
      ...spellMechanics(record), ...mapping.mechanics,
      ...(configuredDefense ? { defense: configuredDefense } : {}),
      effects, upgrades, rollTests, rolls: mapping.rolls.map((entry) => ({ ...entry })),
      ...(mapping.mechanics?.targeting ? { targeting: { ...spellMechanics(record).targeting, ...mapping.mechanics.targeting } } : {}),
      ...(mapping.mechanics?.concentration ? { concentration: { ...spellMechanics(record).concentration, ...mapping.mechanics.concentration } } : {})
    };
    return {
      _id: idFor("spell", record.name), name: record.name, type: "magia", img: "icons/svg/book.svg",
      folder: idFor("spell-school", record.school), sort: index,
      system: {
        school: record.school, manaCost: record.manaCost,
        casting: { verbal: /verbal/i.test(record.castingText), somatic: /somática/i.test(record.castingText), material: Boolean(record.materialText) || /material/i.test(record.castingText), details: record.castingText, materialDescription: record.materialText || "" },
        target: record.targetText || "", range: record.rangeText || "", concentration: record.concentrationText, duration: record.durationText,
        mechanics, description: record.description, effect: record.effect, upgrade: record.upgrade
      }, ownership: { default: 0 }, flags: { [SYSTEM_ID]: { spellAutomationReview: review } }
    };
  });
}

export function createSpellPackFolders(source) {
  const schools = [...new Set(source.map(({ school }) => school))];
  return schools.map((school, index) => ({
    _id: idFor("spell-school", school), name: Object.keys(SCHOOL_MAP).find((label) => SCHOOL_MAP[label] === school), sorting: "a", folder: null, type: "Item", sort: index,
    color: null, flags: {}, _stats: { systemId: null, systemVersion: null, coreVersion: null, createdTime: null, modifiedTime: null, lastModifiedBy: null }
  }));
}

export function renderSpellAudit(source, items) {
  const review = items.map((item) => ({ item, review: item.flags[SYSTEM_ID].spellAutomationReview }));
  const totals = Object.fromEntries(["structured", "mixed", "manual"].map((status) => [status, review.filter(({ review: entry }) => entry.status === status).length]));
  const operationCounts = {};
  const testEntries = items.flatMap((item) => item.system.mechanics.rollTests.map((test) => ({ item, test })));
  const rollEntries = items.flatMap((item) => item.system.mechanics.rolls.map((roll) => ({ item, roll })));
  const testTimingCounts = countBy(testEntries.map(({ test }) => test.timing));
  const testKindCounts = countBy(testEntries.map(({ test }) => test.kind));
  const rollExecutionCounts = countBy(rollEntries.map(({ roll }) => roll.execution));
  const rollTimingCounts = countBy(rollEntries.map(({ roll }) => roll.timing));
  const manualTests = testEntries.filter(({ item, test }) => {
    if (test.handledByDefense || test.handledByPeriodicEffect) return false;
    if (["attribute", "fixedThreshold", "unmapped"].includes(test.kind)) return true;
    return !["onCast", "turnStart"].includes(test.timing) || (test.timing === "turnStart" && !item.system.mechanics.durationTurns);
  });
  for (const { item } of review) for (const effect of [...item.system.mechanics.effects, ...item.system.mechanics.upgrades.flatMap(({ effects: entries }) => entries)]) operationCounts[effect.type] = (operationCounts[effect.type] ?? 0) + 1;
  const sourceFields = Object.fromEntries(["targetText", "rangeText", "materialText"].map((field) => [field, source.filter((record) => Boolean(record[field])).length]));
  const lines = [
    "# Auditoria de cobertura do compêndio de magias", "",
    "Fonte canônica: DOCX anexado. A conferência foi feita contra o Google Doc atual, sem editar o Drive.", "",
    "## Quantidade e divergências", "",
    "- 160 blocos com marcador `Custo:` no DOCX: 159 preenchidos e um modelo vazio (`Nome`).",
    "- Quatro blocos preenchidos repetem exatamente registros anteriores: Poça corrosiva, Jorro de tártaro, Fleuma envenenada e Veneno alado. Eles também aparecem duplicados no Google Doc atual.",
    `- ${source.length} títulos completos únicos importados; o modelo vazio e os quatro blocos repetidos foram excluídos para não duplicar Items.`,
    "- Não foi encontrada divergência textual adicional nos registros completos comparados; em divergência futura, o anexo permanece como fonte de verdade.",
    `- Mapeamento: Alvo presente em ${sourceFields.targetText} registros; Alcance em ${sourceFields.rangeText}; Material em ${sourceFields.materialText}. Alvo e Alcance permanecem campos de texto separados e não são inferidos um do outro.`, "",
    "## Cobertura", "",
    `- Total importado: ${items.length}.`,
    `- Totalmente estruturadas: ${totals.structured}.`,
    `- Mistas (parte estruturada com subefeito ou aprimoramento manual): ${totals.mixed}.`,
    `- Totalmente manuais: ${totals.manual}.`, "",
    "## Testes e rolagens da fonte", "",
    "- Testes de conjuração: " + items.length + "; o fluxo existente usa a perícia da escola em personagens e Ataque Mágico simplificado em NPCs, sem repetir a rolagem.",
    "- Testes de efeito configurados: " + testEntries.length + " em " + new Set(testEntries.map(({ item }) => item.name)).size + " magias.",
    "- Defesa/resistência imediata integrada: " + testEntries.filter(({ test }) => test.handledByDefense).length + "; cada alvo rola separadamente no fluxo de defesa da conjuração.",
    "- Testes por tipo: perícia " + (testKindCounts.skill ?? 0) + " (" + ((testKindCounts.skill ?? 0) - testEntries.filter(({ test }) => test.handledByDefense).length) + " independentes da defesa); defesa/resistência " + testEntries.filter(({ test }) => test.handledByDefense).length + "; atributo " + (testKindCounts.attribute ?? 0) + "; limiar fixo " + (testKindCounts.fixedThreshold ?? 0) + "; sem chave suportada " + (testKindCounts.unmapped ?? 0) + ".",
    "- Momentos dos testes: " + Object.entries(testTimingCounts).map(([key, count]) => key + " " + count).join("; ") + ".",
    "- Testes de turno agendados: " + testEntries.filter(({ item, test }) => test.timing === "turnStart" && !test.handledByPeriodicEffect && item.system.mechanics.durationTurns > 0 && test.kind === "skill").length + "; testes que continuam manuais: " + manualTests.length + ".",
    "- Rolagens configuradas: " + rollEntries.length + "; executadas pela operação estruturada " + (rollExecutionCounts.effect ?? 0) + "; roll-only automática " + (rollExecutionCounts.automatic ?? 0) + "; manual " + (rollExecutionCounts.manual ?? 0) + ".",
    "- Momentos das rolagens: " + Object.entries(rollTimingCounts).map(([key, count]) => key + " " + count).join("; ") + ".", "",
    "### Testes que continuam manuais", "",
    ...manualTests.map(({ item, test }) => "- **" + item.name + "** — " + (test.skillLabel || test.skillKey || test.name) + ": " + (test.trigger || test.timing) + ". " + (test.manualReason || "O serviço não recebe o evento indicado nem os dados para determinar quem rola; a fonte não define alternativa configurável.")), "",
    "### Rolagens que continuam manuais", "",
    ...rollEntries.filter(({ roll }) => roll.execution === "manual").map(({ item, roll }) => "- **" + item.name + "** — " + roll.formula + " (" + (roll.trigger || roll.timing) + "). " + roll.manualReason), "",
    "As rolagens manuais mantêm fórmula, momento e motivo no Item e no chat. O teste de conjuração e os testes do efeito usam etapas distintas; um teste de defesa configurado não repete o teste da escola.", "",
    "Classificação: `generator-operation-unconfigured` = 0 após revisar as magias manuais; não restou efeito explicitamente especificado e integralmente coberto por serviço que esteja manual apenas por falta de mapeamento. `service-gap-*` identifica limites concretos do executor; `source-ambiguous` identifica parâmetro ausente/indeterminado; `partially-structured-with-manual-remainder` indica que a operação aplicada convive com uma consequência manual.", "",
    "Classes do motivo da parte-base manual ou parcial:", "",
    ...Object.entries(review.reduce((counts, { review: entry }) => { if (entry.baseReasonClass && entry.baseReasonClass !== "structured") counts[entry.baseReasonClass] = (counts[entry.baseReasonClass] ?? 0) + 1; return counts; }, {})).sort(([a], [b]) => a.localeCompare(b)).map(([category, count]) => `- \`${category}\`: ${count}`), "",
    "Resoluções cadastradas por operação (inclui efeito de aprimoramento separado quando estruturado):", "",
    ...Object.entries(operationCounts).sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => `- \`${type}\`: ${count}`), "",
    "### Totalmente estruturadas", "",
    ...review.filter(({ review: entry }) => entry.status === "structured").map(({ item, review: entry }) => `- **${item.name}** — base: ${entry.baseOperations.join(", ") || "sem operação"}; aprimoramento: ${entry.upgradeOperations.join(", ") || "sem operação"}.`), "",
    "### Mistas", "",
    ...review.filter(({ review: entry }) => entry.status === "mixed").map(({ item, review: entry }) => `- **${item.name}** — base: ${entry.baseStatus} (${entry.baseOperations.join(", ") || "nenhuma operação"}); aprimoramento: ${entry.upgradeStatus} (${entry.upgradeOperations.join(", ") || "nenhuma operação"}); classes: base ${entry.baseReasonClass}, aprimoramento ${entry.upgradeReasonClass}. ${entry.reasons.join(" ")}`), "",
    "### Totalmente manuais", "",
    ...review.filter(({ review: entry }) => entry.status === "manual").map(({ item, review: entry }) => `- **${item.name}** — base: ${entry.baseStatus} (${entry.baseOperations.join(", ") || "nenhuma operação"}); aprimoramento: ${entry.upgradeStatus} (${entry.upgradeOperations.join(", ") || "nenhuma operação"}); classes: base ${entry.baseReasonClass}, aprimoramento ${entry.upgradeReasonClass}. Efeito-base: “${item.system.effect.replace(/\s+/g, " ").trim()}” Motivo: ${entry.reasons.join(" ")}`), "",
    "## Serviços e limites", "",
    "Operações e serviços reais reutilizados: `damage` e `heal` por SpellCastingService/DamageRollService e applyHeal; cura periódica de área por handleSpellTurnStart; `barrier`/SpellBarrierService; `evasion`/SpellEvasionService; `armorReduction` e `modifier`/SpellModifierService; `guardian`, `threshold`, `redirectRift`, `inertiaSphere` e `silentVeil`/SpellAbjurationService; `counterspell`/SpellReactionService. `durationTurnsIncrease` é um campo de aprimoramento consumido por SpellCastingService, não uma resolução separada.",
    "As contagens distinguem operação ausente no gerador, limitação do serviço e fonte incompleta. Veja, por magia, estado de base e aprimoramento na lista. Um componente estruturado só conta quando o fluxo aplica dano/cura, cria a condição/efeito persistente ou registra o efeito no serviço indicado; texto de chat sozinho não conta.",
    "Bola de fogo permanece manual: embora dano, raio e defesa de Esquiva com metade sejam suportados, o serviço atual posiciona a área separadamente e não executa a esfera em linha reta por 6 espaços antes da explosão. Configurar apenas raio/dano mudaria o centro e perderia o percurso.",
    "Eletrocutar, Estilhaçamento Terrestre, Toque restaurador, Onda de cura e Incendiar foram revisadas parte a parte e vinculadas aos executores existentes. Fogo indomável executa o dano do primeiro alvo e mantém a continuação pós-abate manual. Bolha ácida permanece integralmente manual porque o catálogo não possui o tipo de dano ácido; não foi convertido para veneno ou outro tipo.",
    "Concentração e duração são preservadas no texto canônico. Valores numéricos de turno/rodada/minuto/hora só são projetados em campos mecânicos quando a unidade aparece explicitamente. A descrição, o efeito e o aprimoramento literais permanecem intactos no Item.",
    ""
  ];
  return lines.join("\n");
}

export function validatePack(source, items, folders) {
  if (items.length !== source.length || new Set(items.map(({ name }) => name)).size !== items.length) throw new Error("Contagem ou nomes de magia inválidos no compêndio.");
  if (folders.length !== 10 || new Set(folders.map(({ name }) => name)).size !== 10) throw new Error("O compêndio deve possuir exatamente as dez escolas encontradas na fonte.");
  const folderIds = new Set(folders.map(({ _id }) => _id));
  const allowed = new Set(SPELL_OPERATION_TYPES.map(({ key }) => key));
  for (const item of items) {
    if (item.type !== "magia" || !folderIds.has(item.folder) || !validSchools.has(item.system.school)) throw new Error(`${item.name}: tipo, pasta ou escola inválida.`);
    if (item.system.manaCost < 0 || !item.system.casting.details || !item.system.concentration || !item.system.duration) throw new Error(`${item.name}: campos obrigatórios inválidos.`);
    if (typeof item.system.target !== "string" || typeof item.system.range !== "string") throw new Error(`${item.name}: Alvo/Alcance precisam permanecer strings independentes.`);
    if (!validTargetTypes.has(item.system.mechanics.targeting.type) || !validRelations.has(item.system.mechanics.targeting.relation)) throw new Error(`${item.name}: alvo ou relação mecânica inválida.`);
    if (item.system.mechanics.effects.length < 1) throw new Error(`${item.name}: resolução ausente.`);
    for (const effect of [...item.system.mechanics.effects, ...item.system.mechanics.upgrades.flatMap(({ effects: entries }) => entries)]) {
      if (!allowed.has(effect.type)) throw new Error(`${item.name}: operação desconhecida ${effect.type}.`);
      if (effect.type === "damage" && effect.damageType && !validDamageTypes.has(effect.damageType)) throw new Error(`${item.name}: tipo de dano inválido.`);
    }
    for (const upgrade of item.system.mechanics.upgrades) {
      if (!Number.isInteger(upgrade.maxApplications) || upgrade.maxApplications < 0 || !Number.isInteger(upgrade.durationTurnsIncrease ?? 0) || Number(upgrade.durationTurnsIncrease ?? 0) < 0) throw new Error(`${item.name}: configuração de aprimoramento inválida.`);
    }
    const testIds = item.system.mechanics.rollTests.map(({ id }) => id);
    if (new Set(testIds).size !== testIds.length) throw new Error(`${item.name}: IDs de teste duplicados.`);
    const rollIds = item.system.mechanics.rolls.map(({ id }) => id);
    if (new Set(rollIds).size !== rollIds.length) throw new Error(`${item.name}: IDs de rolagem duplicados.`);
    const review = item.flags[SYSTEM_ID].spellAutomationReview;
    if (review.reasons.some((reason) => reason.length < 50)) throw new Error(`${item.name}: motivo manual ausente/inútil.`);
    const baseManual = item.system.mechanics.effects.some(({ type }) => type === "manual");
    const baseStructured = item.system.mechanics.effects.some(({ type }) => type !== "manual");
    const manualUpgrade = review.upgradeStatus === "manual";
    const expected = (baseManual || manualUpgrade) ? baseStructured ? "mixed" : "manual" : "structured";
    if (review.status !== expected) throw new Error(`${item.name}: status de cobertura incoerente.`);
  }
  return true;
}

export function summarizeSpellCoverage(items) {
  const status = Object.fromEntries(["structured", "mixed", "manual"].map((key) => [key, 0]));
  const operations = {};
  for (const item of items) {
    const review = item.flags[SYSTEM_ID].spellAutomationReview;
    status[review.status] += 1;
    for (const effect of [...item.system.mechanics.effects, ...item.system.mechanics.upgrades.flatMap(({ effects: entries }) => entries)]) {
      operations[effect.type] = (operations[effect.type] ?? 0) + 1;
    }
  }
  const tests = items.flatMap((item) => item.system.mechanics.rollTests);
  const rolls = items.flatMap((item) => item.system.mechanics.rolls);
  return {
    ...status,
    operations,
    tests: {
      spells: items.filter((item) => item.system.mechanics.rollTests.length).length,
      effectTests: tests.length,
      timing: countBy(tests.map(({ timing }) => timing)),
      kinds: countBy(tests.map(({ kind }) => kind)),
      immediateDefense: tests.filter(({ handledByDefense }) => handledByDefense).length,
      scheduledTurnStart: tests.filter(({ timing, handledByPeriodicEffect }) => timing === "turnStart" && !handledByPeriodicEffect).length
    },
    rolls: {
      configured: rolls.length,
      execution: countBy(rolls.map(({ execution }) => execution)),
      timing: countBy(rolls.map(({ timing }) => timing))
    }
  };
}

async function pathExists(path) { try { await stat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } }
export async function generateSpellPack({ output = outputPath, replaceExisting = false } = {}) {
  const { source } = readSpellSource(); const items = createSpellPackItems(source); const folders = createSpellPackFolders(source); validatePack(source, items, folders);
  if (await pathExists(output) && !replaceExisting) throw new Error(`O diretório ${output} já existe; use --replace após backup.`);
  const staging = resolve(dirname(output), `.${basename(output)}.generated`); await rm(staging, { recursive: true, force: true }); await mkdir(dirname(staging), { recursive: true });
  const db = new Level(staging, { keyEncoding: "utf8", valueEncoding: "utf8" });
  try { for (const folder of folders) await db.put(`!folders!${folder._id}`, JSON.stringify(folder)); for (const item of items) await db.put(`!items!${item._id}`, JSON.stringify(item)); await db.compactRange("", "\uffff"); }
  catch (error) { await db.close(); await rm(staging, { recursive: true, force: true }); throw error; }
  await db.close(); if (replaceExisting) await rm(output, { recursive: true, force: true }); await rename(staging, output);
  await writeFile(resolve(root, "reports/spell-automation-audit.md"), renderSpellAudit(source, items), "utf8");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.mechanicalCoverage = summarizeSpellCoverage(items);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { count: items.length, folders: folders.length };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) generateSpellPack({ replaceExisting: process.argv.includes("--replace") }).then(({ count, folders }) => console.log(`Compêndio de magias gerado: ${count} Items e ${folders} escolas.`)).catch((error) => { console.error(error.message); process.exitCode = 1; });
