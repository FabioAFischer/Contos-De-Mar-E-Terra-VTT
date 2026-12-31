import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Level } from "level";
import { SPELL_OPERATION_TYPES, SPELL_TARGET_TYPES, SPELL_TARGET_RELATIONS, SPELL_DAMAGE_TYPES } from "../module/config/spell-config.mjs";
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

function idFor(kind, value) { return createHash("sha256").update(`${kind}:${value}`).digest("hex").slice(0, 16); }
function parseSource() { return JSON.parse(readFileSync(sourcePath, "utf8")); }
function manualReason(record) {
  const effect = record.effect.replace(/\s+/g, " ").trim();
  const first = effect.split(/(?<=[.!?])\s+/)[0].slice(0, 180);
  if (/teste de (esquiva|bloqueio|fortitude|vontade)/i.test(effect)) {
    const skill = effect.match(/teste de (esquiva|bloqueio|fortitude|vontade)/i)?.[1];
    return `A fonte exige teste de ${skill} e define consequências condicionadas ao resultado. O executor não oferece para esta combinação uma resolução estruturada de teste, alvo e todas as consequências descritas; aplicar apenas dano/condição perderia parte da regra. Efeito-fonte: “${first}”`;
  }
  if (/a cada|sempre que|ao entrar|ao sair|iniciar o turno|por turno|tentativa de se mover|quando .* (?:ataca|acerta|falha)/i.test(effect)) {
    return `A fonte depende de evento repetido ou futuro (turno, movimento ou ação de outra criatura). O executor atual não mantém esse gatilho específico com os dados necessários para executar o efeito completo; não há operação de texto de chat sendo tratada como cobertura. Efeito-fonte: “${first}”`;
  }
  if (/raio|linha|cone|área|todas as criaturas|todos os inimigos|criaturas dentro/i.test(effect)) {
    return `A fonte exige selecionar/resolver uma área ou múltiplos alvos e aplicar o efeito integral por alvo. O executor atual não representa com segurança a geometria/seleção e a consequência específica desta resolução; a área literal segue preservada para adjudicação. Efeito-fonte: “${first}”`;
  }
  if (/permite|pode |escolha|à escolha|conforme|narrativa|qualquer/i.test(effect)) {
    return `A fonte deixa uma escolha ou parâmetro contextual que não está persistido/configurado nesta magia; preencher isso exigiria inferir uma decisão do jogador ou do mestre. Efeito-fonte: “${first}”`;
  }
  return `A fonte descreve um efeito que não corresponde integralmente a uma operação executável configurada para esta magia. Uma operação parcial omitiria contexto ou consequência explícita; mantenha a aplicação manual do texto preservado. Efeito-fonte: “${first}”`;
}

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
  const defenseMatch = record.effect.match(/teste(?:m|s)? de (Esquiva|Bloqueio|Fortitude|Vontade)/i);
  let defense = { type: "none", skillKey: "", successOutcome: "avoid", instructions: "" };
  if (defenseMatch) {
    const testName = defenseMatch[1].toLocaleLowerCase("pt-BR");
    const type = ({ esquiva: "esquivar", bloqueio: "bloquear" })[testName] ?? testName;
    const outcome = /reduzir[^.]*metade|à metade/i.test(record.effect) ? "halfDamage"
      : /em sucesso[^.]*não|em sucesso[^.]*evit/i.test(record.effect) ? "avoid" : "manual";
    defense = { type, skillKey: "", successOutcome: outcome, instructions: "" };
  }
  const dur = record.durationText.match(/(\d+)\s*(turnos?|rodadas?|horas?|minutos?)/i);
  const durationMap = dur ? (/hora/i.test(dur[2]) ? ["hours", Number(dur[1])] : /minuto/i.test(dur[2]) ? ["minutes", Number(dur[1])] : [/rodada/i.test(dur[2]) ? "rounds" : "turns", Number(dur[1])]) : ["instant", 0];
  return {
    actionCost: 1, targeting,
    defense,
    concentration: { required: !/instantânea|instantâneo/i.test(record.concentrationText), turns: 0 },
    durationUnit: durationMap[0], durationValue: durationMap[1], durationTurns: ["turns", "rounds"].includes(durationMap[0]) ? durationMap[1] : 0
  };
}

function configuredEffects(record) {
  const manual = (name, text = record.effect) => ({ id: "manual-base", name, type: "manual", description: text });
  const specs = {
    "Escudo arcano": [{ id: "barrier-base", name: "Barreira de 30 PV", type: "barrier", amount: 30, barrierStacking: "preserve", removeOnZero: true }],
    "Globo de energia": [{ id: "barrier-base", name: "Cúpula de 35 PV", type: "barrier", amount: 35, absorption: { channel: "nature", target: "magical", multiplier: 0.5 }, barrierStacking: "preserve", removeOnZero: true }],
    "Manto de dissipação": [{ id: "evasion-base", name: "Desviar o primeiro ataque de cada criatura", type: "evasion", evasion: { maxDistance: 2 } }],
    "Armadura arcana": [{ id: "armor-base", name: "Redução de dano escolhida", type: "armorReduction", armorReduction: { firstProperty: "", firstValue: 6, firstTarget: "" } }],
    "Guardião do entre-mundos": [{ id: "guardian-base", name: "Absorção e ataque do Guardião", type: "guardian", guardian: { absorption: 25, attackFormula: "2d6", attackDamageType: "radiante", attackNature: "magical" } }],
    "Contra-Feitiço": [{ id: "counterspell-base", name: "Cancelar magia em conjuração", type: "counterspell", counterspell: { baseLimit: 8, upgradeCost: 4, limitIncrease: 3, range: 6 } }],
    "Véu da Percepção Silenciosa": [{ id: "silent-veil-base", name: "Anular um efeito mental e conceder vantagem em Vontade", type: "silentVeil", silentVeil: { charges: 1, advantageSkill: "vontade", mentalTypes: ["encantamento", "ilusao"] } }],
    "Descarga de Raios": [{ id: "damage-base", name: "Dano elétrico em raio", type: "damage", formula: "2d6", nature: "magical", damageType: "raio" }]
  };
  return specs[record.name] ?? [manual("Resolução manual da fonte")];
}

function upgradeMechanics(record) {
  if (/não possui aprimoramento/i.test(record.upgrade)) return [];
  if (record.name === "Contra-Feitiço") return [{ id: "contra-feitico-potencia", name: "Aumentar limite de cancelamento", description: record.upgrade, manaCost: 4, applications: 1, maxApplications: 1, effects: [{ id: "counterspell-upgrade", name: "Limite +3", type: "counterspell", counterspell: { baseLimit: 8, upgradeCost: 4, limitIncrease: 3, range: 6 } }] }];
  if (record.name === "Descarga de Raios") return [{ id: "descarga-dano", name: "Aumentar dano em 1d6", description: record.upgrade, manaCost: 4, applications: 1, maxApplications: 1, effects: [{ id: "damage-upgrade", name: "+1d6 de dano elétrico", type: "damage", formula: "1d6", nature: "magical", damageType: "raio" }] }];
  return [];
}

function reviewFor(record, effects, upgrades) {
  const baseManual = effects.some((effect) => effect.type === "manual");
  const baseStructured = effects.some((effect) => effect.type !== "manual");
  const hasUnmappedUpgrade = !/não possui aprimoramento/i.test(record.upgrade) && !["Contra-Feitiço", "Descarga de Raios"].includes(record.name);
  const reasons = [];
  if (baseManual) reasons.push(manualReason(record));
  if (hasUnmappedUpgrade) reasons.push(`O aprimoramento não possui mapeamento seguro para o executor atual, que não consegue alterar de forma vinculada ao efeito-base os parâmetros descritos sem duplicar a magia/efeito: “${record.upgrade.replace(/\s+/g, " ").slice(0, 180)}”`);
  const hasManual = baseManual || hasUnmappedUpgrade;
  return { status: hasManual ? baseStructured ? "mixed" : "manual" : "structured", reasons, baseStatus: baseManual ? "manual" : "structured", upgradeStatus: hasUnmappedUpgrade ? "manual" : /não possui aprimoramento/i.test(record.upgrade) ? "none" : "structured" };
}

export function readSpellSource() {
  const source = parseSource();
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(source) || source.length !== manifest.uniqueImportCount) throw new Error(`Esperadas ${manifest.uniqueImportCount} magias únicas; encontradas ${source.length}.`);
  if (new Set(source.map(({ name }) => name)).size !== source.length) throw new Error("Há nomes duplicados no banco-fonte deduplicado.");
  for (const record of source) {
    if (!record.name || !validSchools.has(record.school) || record.school !== SCHOOL_MAP[record.schoolText]) throw new Error(`Escola ou título inválido: ${record.name || "(vazio)"}`);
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
    const mechanics = { ...spellMechanics(record), effects, upgrades };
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
    `- Mistas (base estruturada, aprimoramento manual): ${totals.mixed}.`,
    `- Totalmente manuais: ${totals.manual}.`, "",
    "Resoluções cadastradas por operação (inclui efeito de aprimoramento separado quando estruturado):", "",
    ...Object.entries(operationCounts).sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => `- \`${type}\`: ${count}`), "",
    "### Totalmente estruturadas", "",
    ...review.filter(({ review: entry }) => entry.status === "structured").map(({ item }) => `- **${item.name}** — efeito base e aprimoramento aplicados pelo executor atual.`), "",
    "### Mistas", "",
    ...review.filter(({ review: entry }) => entry.status === "mixed").map(({ item, review: entry }) => `- **${item.name}** — base estruturada; aprimoramento manual. ${entry.reasons.find((reason) => reason.includes("aprimoramento"))}`), "",
    "### Totalmente manuais", "",
    ...review.filter(({ review: entry }) => entry.status === "manual").map(({ item, review: entry }) => `- **${item.name}** — efeito não automatizado: “${item.system.effect.replace(/\s+/g, " ").trim()}” Motivo: ${entry.reasons.join(" ")}`), "",
    "## Serviços e limites", "",
    "As operações existentes reutilizadas são `barrier`/SpellBarrierService, `evasion`/SpellEvasionService, `armorReduction`/SpellModifierService, `guardian`/SpellAbjurationService e `counterspell`/SpellReactionService. O gerador não declara como automação operações que apenas exibem texto.",
    "Os oito efeitos base estruturados foram escolhidos porque seus parâmetros explícitos correspondem às operações atuais. Os aprimoramentos de Escudo arcano, Globo de energia, Armadura arcana, Guardião do entre-mundos e Véu da Percepção Silenciosa continuam manuais: o executor não vincula com segurança esses parâmetros opcionais ao efeito ativo (incluindo aplicações repetíveis sem teto explícito). Contra-Feitiço usa o fluxo de amplificação já existente.",
    "Os demais efeitos permanecem manuais porque exigem um evento/resultado futuro, teste com consequência combinada, escolha contextual ou resolução de área/alvos que o serviço atual não consegue executar integralmente com a configuração importada. Cada magia manual tem um motivo específico acima e instruções baseadas no texto literal preservado.",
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
  return { count: items.length, folders: folders.length };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) generateSpellPack({ replaceExisting: process.argv.includes("--replace") }).then(({ count, folders }) => console.log(`Compêndio de magias gerado: ${count} Items e ${folders} escolas.`)).catch((error) => { console.error(error.message); process.exitCode = 1; });
