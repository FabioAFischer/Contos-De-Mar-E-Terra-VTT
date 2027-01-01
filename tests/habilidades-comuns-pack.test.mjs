import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Level } from "level";
import { ABILITY_CATEGORIES, COMMON_ABILITY_MODIFIER_EXPIRIES } from "../module/config/ability-config.mjs";
import { migrateCommonAbilityUpgradeState, migrateLegacyAbilityMetadata } from "../module/data-models/item/habilidade-migration.mjs";
import {
  createCommonAbilityPackItems,
  createCommonAbilityPackFolders,
  generateHabilidadesComunsPack,
  readCommonAbilitySource
} from "../scripts/generate-habilidades-comuns-pack.mjs";

const { items: sourceItems, manifest } = readCommonAbilitySource();
const packItems = createCommonAbilityPackItems(sourceItems, manifest);
const packFolders = createCommonAbilityPackFolders();
const byName = new Map(packItems.map((item) => [item.name, item]));
const folderByName = new Map(packFolders.map((folder) => [folder.name, folder]));

test("fonte e compêndio têm 253 registros de origem e 251 habilidades importáveis com nomes únicos", () => {
  assert.equal(sourceItems.length, 253);
  assert.equal(packItems.length, 251);
  assert.equal(new Set(sourceItems.map(({ name }) => name)).size, 253);
  assert.equal(new Set(packItems.map(({ name }) => name)).size, 251);
  assert.deepEqual(packItems.map(({ name }) => name), manifest.expectedSourceNames.filter((name) => !manifest.excluded.some((entry) => entry.name === name)));
  assert.ok(packItems.every(({ type }) => type === "habilidade"));
});

test("as duas entradas sem Tipo e Efeito ficam documentadas na origem, fora do compêndio", () => {
  assert.deepEqual(manifest.excluded, [
    { name: "Tocado pelo cosmo", missingFields: ["typeText", "effect"], reason: "A fonte não declara Tipo nem Efeito mecânico." },
    { name: "Iniciado dos Dojos", missingFields: ["typeText", "effect"], reason: "A fonte não declara Tipo nem Efeito mecânico." }
  ]);
  for (const name of ["Tocado pelo cosmo", "Iniciado dos Dojos"]) {
    const entry = sourceItems.find((item) => item.name === name);
    assert.ok(entry);
    assert.equal(Object.hasOwn(entry, "typeText"), false);
    assert.equal(Object.hasOwn(entry, "effect"), false);
    assert.equal(byName.has(name), false);
  }
});

test("categorias obedecem aos mapeamentos e às opções do modelo", () => {
  const allowed = new Set(ABILITY_CATEGORIES.map(({ key }) => key));
  const actualCounts = Object.fromEntries([...new Set(packItems.map(({ system }) => system.category))]
    .sort()
    .map((category) => [category, packItems.filter(({ system }) => system.category === category).length]));
  assert.deepEqual(actualCounts, Object.fromEntries(Object.entries(manifest.expectedCategoryCounts).sort(([a], [b]) => a.localeCompare(b))));
  assert.ok(packItems.every(({ system }) => allowed.has(system.category)));
  const astucia = sourceItems.filter(({ categoryLabel }) => categoryLabel === "Astúcia");
  const cosmic = astucia.filter(({ category }) => category === "cosmico");
  const social = astucia.filter(({ category }) => category === "social");
  assert.equal(social.length, 33);
  assert.equal(cosmic.length, 14);
  assert.equal(cosmic[0].name, "Fagulha da Última Estrela");
  assert.equal(cosmic.at(-1).name, "Colapso de Estrelas");
});

test("as sete pastas refletem a árvore-fonte sem substituir a categoria mecânica", () => {
  assert.deepEqual(packFolders.map(({ name }) => name), ["Origem", "Místico", "Armamento", "Corpo", "Tática", "Astúcia", "Religião"]);
  assert.equal(new Set(packFolders.map(({ _id }) => _id)).size, 7);
  assert.ok(packFolders.every(({ type, folder }) => type === "Item" && folder === null));
  assert.deepEqual(Object.fromEntries(packFolders.map(({ name, _id }) => [name, packItems.filter(({ folder }) => folder === _id).length])), manifest.expectedTreeCounts);
  assert.ok(sourceItems.every(({ tree, categoryLabel }) => tree === categoryLabel));
  const cosmic = sourceItems.filter(({ category, tree }) => category === "cosmico" && tree === "Astúcia");
  assert.equal(cosmic.length, 14);
  assert.ok(cosmic.every(({ name }) => byName.get(name)?.folder === folderByName.get("Astúcia")._id));
  assert.ok(cosmic.every(({ name }) => byName.get(name)?.system.category === "cosmico"));
});

test("campos literais são preservados, custos numéricos continuam compatíveis e resoluções acompanham a fonte", () => {
  for (const source of sourceItems.filter(({ importable }) => importable)) {
    const item = byName.get(source.name);
    assert.equal(Object.hasOwn(item.system, "costText"), false);
    assert.equal(Object.hasOwn(item.system, "typeText"), false);
    assert.equal(item.system.requirements, source.requirements);
    assert.equal(item.system.description, source.description);
    assert.equal(item.system.effect, source.effect);
    assert.equal(item.system.upgrade, source.upgrade ?? "");
    assert.equal(item.system.path, source.path);
    assert.equal(item.system.cost, Number(source.costText.match(/^\s*(\d+)\b/)[1]));
    assert.deepEqual(item.system.manualResolutions, source.manualResolutions);
    assert.equal(item.system.testType, source.testConfig?.testType ?? "manual");
    assert.equal(item.system.rollSkill, source.testConfig?.rollSkill ?? "");
    assert.equal(item.system.testSuccessGroup, source.testConfig?.testSuccessGroup ?? "");
    assert.equal(item.system.testActionCost, source.testConfig?.testActionCost ?? source.testActionCost ?? 0);
    assert.equal(item.system.testActionCostMode, source.testConfig?.testActionCostMode ?? source.testActionCostMode ?? "current");
    assert.deepEqual(item.system.testSteps ?? [], source.testSteps ?? []);
    assert.ok(item.system.manualResolutions.length > 0);
    assert.ok(item.flags["contos-de-mar-e-terra"]?.commonAbilityResolutionReview);
  }
});

test("limites por cena mapeados para combate são transferidos da fonte ao Item", () => {
  for (const name of ["Rei dos Ladrões", "Tomar Fôlego"]) {
    const source = sourceItems.find((item) => item.name === name);
    const item = byName.get(name);
    assert.ok(source);
    assert.ok(item);
    assert.match(source.effect, /uma vez por cena/i);
    assert.equal(source.manualResolutions.filter(({ maxUses, usesReset }) => maxUses === 1 && usesReset === "combatStart").length, 1);
    assert.deepEqual(item.system.manualResolutions, source.manualResolutions);
    assert.equal(item.system.manualResolutions.find(({ maxUses }) => maxUses === 1)?.usesReset, "combatStart");
  }
});

test("Sifão e Última Centelha transferem etapas explícitas de atributo e condicionamento", () => {
  const sifao = byName.get("Sifão de Mana").system.testSteps;
  assert.equal(byName.get("Sifão de Mana").system.testActionCost, 1);
  assert.deepEqual(sifao.map(({ type, actorMode, attributeKey, skillKey, sequence, conditionStepId, resultMode, successGroup }) => ({ type, actorMode, attributeKey: attributeKey ?? "", skillKey: skillKey ?? "", sequence, conditionStepId: conditionStepId ?? "", resultMode, successGroup: successGroup ?? "" })), [
    { type: "attribute", actorMode: "user", attributeKey: "magia", skillKey: "", sequence: 1, conditionStepId: "", resultMode: "success", successGroup: "" },
    { type: "resistance", actorMode: "target", attributeKey: "", skillKey: "fortitude", sequence: 2, conditionStepId: "sifao-magia", resultMode: "failure", successGroup: "Efeito" }
  ]);
  const centelha = byName.get("Última Centelha").system.testSteps;
  assert.equal(byName.get("Última Centelha").system.testActionCost, 1);
  assert.deepEqual(centelha.map(({ type, actorMode, attributeKey, sequence, successGroup }) => ({ type, actorMode, attributeKey, sequence, successGroup })), [
    { type: "attribute", actorMode: "user", attributeKey: "magia", sequence: 1, successGroup: "Dano após sucesso — base" }
  ]);
});

test("testes comuns explicitamente configurados chegam ao Item sem duplicar custo de aquisição", () => {
  const configured = packItems.filter(({ system }) => system.testType !== "manual");
  assert.equal(configured.length, 14);
  for (const item of configured) {
    const source = sourceItems.find(({ name }) => name === item.name);
    assert.deepEqual({
      testType: item.system.testType,
      rollSkill: item.system.rollSkill,
      testActorMode: item.system.testActorMode,
      testResolutionMode: item.system.testResolutionMode,
      testOpposedSkill: item.system.testOpposedSkill,
      testSuccessGroup: item.system.testSuccessGroup,
      testActionCost: item.system.testActionCost,
      testActionCostMode: item.system.testActionCostMode
    }, {
      testType: source.testConfig.testType,
      rollSkill: source.testConfig.rollSkill,
      testActorMode: source.testConfig.testActorMode ?? "user",
      testResolutionMode: source.testConfig.testResolutionMode ?? "fixed",
      testOpposedSkill: source.testConfig.testOpposedSkill ?? "",
      testSuccessGroup: source.testConfig.testSuccessGroup ?? "",
      testActionCost: source.testConfig.testActionCost ?? 0,
      testActionCostMode: source.testConfig.testActionCostMode ?? "current"
    }, item.name);
  }
  assert.equal(byName.get("Usurpação de Vínculo").system.testOpposedSkill, "encantamento");
  assert.equal(byName.get("Silêncio de Contenção").system.testOpposedSkill, "corpoACorpo");
  assert.equal(byName.get("Compressão de Emergência").system.rollSkill, "medicina");
});

test("251 habilidades têm operações válidas, motivos manuais por resolução e nenhuma operação duplicada", () => {
  for (const source of sourceItems.filter(({ importable }) => importable)) {
    const item = byName.get(source.name);
    const ids = item.system.manualResolutions.map(({ id }) => id);
    const names = item.system.manualResolutions.map(({ name }) => name);
    assert.equal(new Set(ids).size, ids.length, `${item.name}: IDs repetidos`);
    assert.equal(new Set(names).size, names.length, `${item.name}: nomes repetidos`);
    assert.ok(item.system.manualResolutions.every(({ executionGroup, trigger }) => executionGroup && ["activation", "reaction", "combatStart", "turnStart", "roundStart", "turnEnd", "attackHit", "attackMiss", "defenseBlockWon", "defenseBlockLost", "defenseDodgeWon", "defenseDodgeLost", "tokenMoved", "targetSelected"].includes(trigger)));
    assert.ok(item.system.manualResolutions.every(({ type, description }) => type !== "manual" || description.trim()), `${item.name}: resolução manual vazia`);
    assert.ok(item.system.manualResolutions.every(({ confirmBeforeExecution }) => confirmBeforeExecution === undefined || typeof confirmBeforeExecution === "boolean"), item.name);
    const structured = item.system.manualResolutions.filter(({ type }) => type !== "manual");
    const signatures = structured.map(({ id, name, executionGroup, description, maxUses, usesReset, ...operation }) => JSON.stringify(operation));
    assert.equal(new Set(signatures).size, signatures.length, `${item.name}: efeito estruturado duplicado`);
    assert.equal(item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.status, source.resolutionReview.status);
    const manual = item.system.manualResolutions.filter(({ type }) => type === "manual");
    const reasons = item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.manualOperations;
    assert.equal(reasons.length, manual.length, `${item.name}: quantidade de motivos manuais`);
    assert.deepEqual(new Set(reasons.map(({ id }) => id)), new Set(manual.map(({ id }) => id)), `${item.name}: IDs dos motivos manuais`);
    assert.ok(reasons.every(({ reason }) => reason.length >= 50 && !/efeito complexo|precisa ser resolvido manualmente/i.test(reason)), `${item.name}: motivo genérico`);
  }
});

test("Kawadash separa Yokei estruturada por Bloqueio vencido e mantém Aikuei manual", () => {
  const kawadash = byName.get("Kawadash");
  const retreat = kawadash.system.manualResolutions.find(({ id }) => id === "kawadash-yokei-block-retreat");
  assert.deepEqual({ type: retreat.type, trigger: retreat.trigger, targetMode: retreat.targetMode, movementDirection: retreat.movementDirection, movementSpaces: retreat.movementSpaces }, {
    type: "movement", trigger: "defenseBlockWon", targetMode: "self", movementDirection: "away", movementSpaces: 2
  });
  assert.equal(kawadash.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.status, "mixed");
  assert.deepEqual(kawadash.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.manualOperations.map(({ id }) => id), ["34fe51b5a02877b9", "8367da0df2de9f12"]);
  assert.match(kawadash.system.effect, /Aikuei: quando se deslocar em direção ao alvo imediatamente antes de atacá-lo/);
});

test("resoluções identificadas como aprimoramentos exigem vínculo e aquisição explícitos", () => {
  const gated = packItems.flatMap((item) => item.system.manualResolutions.filter(({ requiresAcquiredUpgrade }) => requiresAcquiredUpgrade === true));
  assert.equal(gated.length, 224);
  assert.ok(gated.every(({ name }) => name === "Aprimoramento (se adquirido)"
    || name === "Aplicar Inspirado a até dois aliados"
    || name === "Amplitude Sagrada — Convocação"
    || name === "Amplitude Sagrada — Repulsão"));
  assert.ok(packItems.every((item) => !Object.hasOwn(item.system, "acquiredUpgradeIds")));
});

test("Inspiração Compartilhada substitui o alvo de condição só quando a opção está adquirida", () => {
  const source = sourceItems.find(({ name }) => name === "Discurso Inspirador");
  const item = byName.get("Discurso Inspirador");
  const definition = item.system.upgradeDefinitions.find(({ id }) => id === "discurso-inspirador-inspiracao-compartilhada");
  const variant = item.system.manualResolutions.find(({ replacesOperationId }) => replacesOperationId === "281d78f5da4f462b");
  assert.deepEqual(item.system.upgradeDefinitions, source.upgradeDefinitions);
  assert.equal(definition.name, "Inspiração Compartilhada");
  assert.equal(definition.costText, "5 pontos");
  assert.equal(variant.requiresAcquiredUpgrade, true);
  assert.equal(variant.upgradeId, definition.id);
  assert.equal(variant.type, "conditionAdd");
  assert.equal(variant.targetMode, "multiple");
  assert.equal(variant.targetRelation, "ally");
  assert.equal(variant.targetCount, 2);
  assert.equal(variant.executionGroup, item.system.testSuccessGroup);
  assert.equal(item.system.effect, source.effect);
  assert.equal(item.system.upgrade, source.upgrade);
  assert.equal(item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.manualOperations.length, 1);
});

test("Amplitude Sagrada amplia o alcance validado dos dois deslocamentos de Clamor Divino", () => {
  const source = sourceItems.find(({ name }) => name === "Clamor Divino");
  const item = byName.get("Clamor Divino");
  const definition = item.system.upgradeDefinitions.find(({ id }) => id === "clamor-divino-amplitude-sagrada");
  const operations = item.system.manualResolutions.filter(({ upgradeId }) => upgradeId === definition.id);
  assert.deepEqual(item.system.upgradeDefinitions, source.upgradeDefinitions);
  assert.equal(definition.name, "Amplitude Sagrada");
  assert.equal(definition.costText, "5 pontos");
  assert.deepEqual(operations.map(({ type, targetRange, executionGroup, replacesOperationId, requiresAcquiredUpgrade }) => ({ type, targetRange, executionGroup, replacesOperationId, requiresAcquiredUpgrade })), [
    { type: "movement", targetRange: 3, executionGroup: "Convocação — após falha em Potência", replacesOperationId: "1b296dab6d1c07f5", requiresAcquiredUpgrade: true },
    { type: "movement", targetRange: 3, executionGroup: "Repulsão — após falha em Potência", replacesOperationId: "b299abbc76746cc7", requiresAcquiredUpgrade: true }
  ]);
  assert.equal(item.system.manualResolutions.find(({ id }) => id === "1b296dab6d1c07f5").targetRange, 2);
  assert.equal(item.system.manualResolutions.find(({ id }) => id === "b299abbc76746cc7").targetRange, 2);
  assert.equal(item.system.effect, source.effect);
  assert.equal(item.system.upgrade, source.upgrade);
  assert.equal(item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.manualOperations.length, 3);
});

test("Dakyukato estrutura só a recuperação explícita após Bloqueio vencido e vincula o +1 ao aprimoramento adquirido", () => {
  const source = sourceItems.find(({ name }) => name === "Dakyukato");
  const item = byName.get("Dakyukato");
  assert.equal(item.system.effect, source.effect);
  assert.equal(item.system.upgrade, source.upgrade);
  assert.deepEqual(item.system.upgradeDefinitions, source.upgradeDefinitions);
  const recovery = item.system.manualResolutions.filter(({ type }) => type === "resource");
  assert.equal(recovery.length, 2);
  assert.ok(recovery.every(({ trigger, resourceKey, direction, targetMode, maxUses, usesReset }) =>
    trigger === "defenseBlockWon" && resourceKey === "vida" && direction === "recover" && targetMode === "self" && maxUses === 1 && usesReset === "roundStart"));
  const base = recovery.find(({ requiresAcquiredUpgrade }) => !requiresAcquiredUpgrade);
  const upgrade = recovery.find(({ requiresAcquiredUpgrade }) => requiresAcquiredUpgrade);
  assert.equal(base.amount, 2);
  assert.equal(upgrade.amount, 1);
  assert.equal(upgrade.upgradeId, source.upgradeDefinitions[0].id);
  assert.equal(item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.status, "mixed");
});

test("Shiseikan estrutura o bônus de Yokei por evento, origem, teto e início de turno do dono", () => {
  const source = sourceItems.find(({ name }) => name === "Shiseikan");
  const item = byName.get("Shiseikan");
  const modifier = item.system.manualResolutions.find(({ modifierSourceId }) => modifierSourceId === "common-ability:shiseikan:yokei-esquivar");
  assert.equal(item.system.effect, source.effect);
  assert.equal(item.system.upgrade, source.upgrade);
  assert.ok(COMMON_ABILITY_MODIFIER_EXPIRIES.some(({ key }) => key === modifier.modifierExpiry));
  assert.deepEqual({ type: modifier.type, trigger: modifier.trigger, skill: modifier.modifierSkill, mode: modifier.modifierMode, increment: modifier.modifierIncrement, cap: modifier.modifierCap, expiry: modifier.modifierExpiry, target: modifier.targetMode }, {
    type: "modifier", trigger: "defenseBlockWon", skill: "esquivar", mode: "add", increment: 3, cap: 9, expiry: "ownerTurnStart", target: "self"
  });
  assert.equal(item.system.manualResolutions.filter(({ type }) => type === "manual").length, 2);
  assert.equal(item.flags["contos-de-mar-e-terra"].commonAbilityResolutionReview.status, "mixed");
});

test("as operações persistentes de passivas usam apenas o checkmark compatível", () => {
  const body = byName.get("Corpo Condicionado");
  assert.equal(body.system.manualResolutions[0].type, "damageReduction");
  assert.equal(body.system.manualResolutions[0].reductionCharacteristic, "absorcao");
  assert.equal(body.system.manualResolutions[0].reductionValue, 3);
  assert.equal(body.system.manualResolutions[0].targetMode, "self");
  assert.ok(body.system.manualResolutions.some(({ type }) => type === "manual"));
  for (const item of packItems.filter(({ system }) => system.activationType === "passiva")) {
    assert.ok(item.system.manualResolutions.filter(({ type }) => type !== "manual").every(({ type, trigger, targetMode, maxUses, movementDirection }) =>
      (["modifier", "damageReduction"].includes(type) && trigger === "activation" && [undefined, "", "self"].includes(targetMode) && !(Number(maxUses) > 0))
      || (["defenseBlockWon", "defenseDodgeWon"].includes(trigger) && type === "resource" && targetMode === "self" && Number(maxUses) > 0)
      || (trigger === "defenseBlockWon" && type === "modifier" && targetMode === "self" && item.system.manualResolutions.some(({ modifierExpiry }) => modifierExpiry === "ownerTurnStart"))
      || (trigger === "defenseBlockWon" && type === "movement" && targetMode === "self" && movementDirection === "away")), item.name);
  }
});

test("testes explícitos usam perícias e grupos do executor; habilidades reativas ficam no gatilho manual de reação", async () => {
  const opposed = byName.get("Interferência de Comando");
  assert.equal(opposed.system.testType, "opposed");
  assert.equal(opposed.system.rollSkill, "distrair");
  assert.equal(opposed.system.testOpposedSkill, "intuir");
  assert.ok(opposed.system.manualResolutions.some(({ executionGroup }) => executionGroup === opposed.system.testSuccessGroup));
  const reaction = byName.get("Alerta de Perigo");
  assert.equal(reaction.system.activationType, "reativa");
  assert.equal(reaction.system.testActionCost, 1);
  assert.equal(reaction.system.testActionCostMode, "reserved");
  assert.ok(reaction.system.manualResolutions.every(({ trigger }) => trigger === "reaction"));
  for (const name of ["Ultimato Condicional", "Isca de Intenção", "Provocação Direcionada", "Discurso Inspirador", "Atendimento de Combate", "Manifestar Vácuo", "Janela de Atenção"]) {
    assert.equal(byName.get(name).system.testActionCost, 1, name);
    assert.equal(byName.get(name).system.testActionCostMode, "current", name);
  }
  assert.equal(byName.get("Interferência de Comando").system.testActionCostMode, "reserved");
  const mixed = byName.get("Liturgia Compartilhada");
  assert.equal(mixed.system.activationType, "");
  assert.ok(mixed.system.manualResolutions.every(({ type }) => type === "manual"));
  const actorSheet = await readFile(new URL("../module/sheets/actor/personagem-sheet.mjs", import.meta.url), "utf8");
  const actorTemplate = await readFile(new URL("../templates/actor/personagem-sheet.hbs", import.meta.url), "utf8");
  assert.match(actorSheet, /showManualResolutionGroups/);
  assert.match(actorTemplate, /data-action="execute-common-ability-group" data-group-name="\{\{name\}\}" data-item-id="\{\{\.\.\/id\}\}"/);
  assert.match(actorTemplate, /CMET\.Ability\.Actions\.ResolveManually/);
});

test("manuais restantes não repetem os testes ou custos já configurados", () => {
  for (const [itemName, operationName] of [
    ["Ultimato Condicional", "Resultado do teste — sucesso"],
    ["Isca de Intenção", "Resultado do teste — sucesso"],
    ["Provocação Direcionada", "Resultado do teste — sucesso"],
    ["Alerta de Perigo", "Resultado do teste — sucesso"],
    ["Interferência de Comando", "Resultado do teste — sucesso"],
    ["Manifestar Vácuo", "Resultado do teste — sucesso"],
    ["Janela de Atenção", "Resultado do teste — sucesso"],
    ["Discurso Inspirador", "Verificar custo e duração da Inspiração"],
    ["Atendimento de Combate", "Confirmar elegibilidade, ação e material"]
  ]) {
    const operation = byName.get(itemName).system.manualResolutions.find(({ name }) => name === operationName);
    assert.ok(operation, `${itemName}/${operationName}`);
    assert.doesNotMatch(operation.description, /gaste? 1 ponto de ação|consuma?r 1 ponto de ação|realize um teste de/i, `${itemName}: repetiu teste/custo`);
  }
});

test("efeitos com parâmetros suportados usam operações estruturadas sem repetir o efeito em instruções manuais", () => {
  const discourse = byName.get("Discurso Inspirador");
  const discourseCondition = discourse.system.manualResolutions.find(({ type }) => type === "conditionAdd");
  assert.equal(discourseCondition.conditionKey, "inspirado");
  assert.equal(discourseCondition.uses, 3);
  assert.equal(discourseCondition.executionGroup, discourse.system.testSuccessGroup);
  assert.ok(discourse.system.manualResolutions.some(({ type, confirmBeforeExecution }) => type === "manual" && confirmBeforeExecution === true));

  const treatment = byName.get("Atendimento de Combate");
  const healing = treatment.system.manualResolutions.find(({ type }) => type === "resource");
  assert.equal(healing.formula, "1d6");
  assert.equal(healing.resourceKey, "vida");
  assert.equal(healing.direction, "recover");
  assert.equal(healing.targetRange, 1);
  assert.equal(healing.executionGroup, treatment.system.testSuccessGroup);
  assert.ok(treatment.system.manualResolutions.some(({ type, confirmBeforeExecution }) => type === "manual" && confirmBeforeExecution === true));

  const spark = byName.get("Última Centelha");
  const sparkDamage = spark.system.manualResolutions.find(({ type }) => type === "damage");
  assert.equal(sparkDamage.formula, "1d6");
  assert.equal(sparkDamage.nature, "magical");
  assert.equal(sparkDamage.damageType, "impactoMagico");
  assert.equal(sparkDamage.targetRange, 5);
  assert.notEqual(sparkDamage.executionGroup, spark.system.manualResolutions.find(({ name }) => name === "Teste de Magia e requisitos").executionGroup);

  const blessing = byName.get("Bênção Divina");
  const renewal = blessing.system.manualResolutions.find(({ name }) => name === "Vida — Renovação: recuperar 1d6");
  assert.equal(renewal?.type, "resource");
  assert.equal(renewal?.targetRange, 5);
  assert.notEqual(renewal?.executionGroup, blessing.system.manualResolutions.find(({ name }) => name === "Outras manifestações — resolução manual").executionGroup);

  const breathing = byName.get("Respiração de Aço — aprimoramento de Ímpeto Sangrento");
  const breathingHeal = breathing.system.manualResolutions.find(({ type }) => type === "resource");
  assert.equal(breathingHeal?.formula, "2d6");
  assert.equal(breathingHeal?.targetMode, "self");

  const tricks = byName.get("Bolso de Truques");
  const silence = tricks.system.manualResolutions.find(({ name }) => name === "Aplicar Silenciado");
  assert.equal(silence?.type, "conditionAdd");
  assert.equal(silence?.conditionKey, "silenciado");
  assert.equal(silence?.durationTurns, 0);
  assert.ok(tricks.system.manualResolutions.some(({ name }) => name === "Encerrar Silenciado no fim do próximo turno"));

  const pantheon = byName.get("Intervenção do Panteão");
  const stormDamage = pantheon.system.manualResolutions.find(({ name }) => name === "Descarga elétrica — 1d6");
  assert.equal(stormDamage?.type, "damage");
  assert.equal(stormDamage?.formula, "1d6");
  assert.equal(stormDamage?.damageType, "raio");
  assert.equal(stormDamage?.targetRange, 5);

  const clamor = byName.get("Clamor Divino");
  const convocacao = clamor.system.manualResolutions.find(({ name }) => name === "Convocação: deslocar 1 espaço");
  const repulsao = clamor.system.manualResolutions.find(({ name }) => name === "Repulsão: deslocar 1 espaço");
  assert.equal(convocacao?.type, "movement");
  assert.equal(convocacao?.movementDirection, "toward");
  assert.equal(convocacao?.movementKind, "forced");
  assert.equal(repulsao?.movementDirection, "away");
  assert.equal(repulsao?.movementSpaces, 1);

  const waterFlow = blessing.system.manualResolutions.find(({ name }) => name === "Reposicionar 1 espaço");
  assert.equal(waterFlow?.type, "movement");
  assert.equal(waterFlow?.targetMode, "self");
  assert.equal(waterFlow?.movementDirection, "manual");
  assert.equal(waterFlow?.movementSpaces, 1);

  for (const item of [discourse, treatment, spark, blessing, breathing, tricks, pantheon, clamor]) {
    const structuredGroups = new Set(item.system.manualResolutions.filter(({ type }) => type !== "manual").map(({ executionGroup }) => executionGroup));
    for (const operation of item.system.manualResolutions.filter(({ type }) => type === "manual")) {
      if (!structuredGroups.has(operation.executionGroup)) continue;
      assert.ok(operation.description.trim(), `${item.name}/${operation.name}: instrução manual vazia`);
      assert.ok(operation.confirmBeforeExecution || /aprimoramento|teste|fora de combate|outras manifesta|encerrar|turno|duração/i.test(operation.name + operation.description), `${item.name}/${operation.name}: instrução não contextualizada`);
    }
  }
});

test("gatilhos reativos, limites suportados e aprimoramentos em momentos distintos ficam explícitos", () => {
  for (const [itemName, operationName] of [
    ["Leitura Arcana", "Aprimoramento — Leitura da Conjuração"],
    ["Remanejamento de Integridade", "Aprimoramento (se adquirido)"],
    ["Dissipação Tardia", "Aprimoramento (se adquirido)"],
    ["Reconfiguração Defensiva", "Aprimoramento (se adquirido)"],
    ["Colapso Evocativo", "Aprimoramento (se adquirido)"],
    ["Rematerialização Dirigida", "Aprimoramento — Retirada Instintiva"],
    ["Fingir de Morto", "Aprimoramento (se adquirido)"],
    ["Adrenalina", "Aprimoramento (se adquirido)"],
    ["Saque Fluido", "Aprimoramento (se adquirido)"]
  ]) {
    const operation = byName.get(itemName).system.manualResolutions.find(({ name }) => name === operationName);
    assert.equal(operation?.trigger, "reaction", `${itemName}/${operationName}`);
    assert.equal(operation?.type, "manual", `${itemName}/${operationName}`);
  }

  const manifestation = byName.get("Manifestação Devocional").system.manualResolutions.find(({ name }) => name === "Efeito — resolução manual");
  assert.equal(manifestation.maxUses, 1);
  assert.equal(manifestation.usesReset, "turnStart");
  const collapse = byName.get("Colapso de Estrelas").system.manualResolutions.find(({ name }) => name === "Efeito — resolução manual");
  assert.equal(collapse.maxUses, 1);
  assert.equal(collapse.usesReset, "combatStart");

  const rematerialization = byName.get("Rematerialização Dirigida").system.manualResolutions;
  assert.equal(rematerialization.filter(({ name }) => name.startsWith("Aprimoramento —")).length, 3);
  assert.equal(new Set(rematerialization.map(({ executionGroup }) => executionGroup)).size, rematerialization.length);

  for (const name of ["Concentração Arcana", "Conjuração Paralela", "Fingir de Morto", "Rei dos Ladrões", "Jogo de Cintura", "Tomar Fôlego", "Aceleração de Espaço-Tempo", "Chuva de Meteoros"]) {
    const review = byName.get(name).flags["contos-de-mar-e-terra"].commonAbilityResolutionReview;
    assert.equal(review.status, "manual", name);
    assert.ok(review.manualOperations.length > 0, name);
    assert.ok(review.manualOperations.every(({ reason }) => reason.length >= 50 && !/efeito complexo|precisa ser resolvido manualmente/i.test(reason)), name);
  }
});

test("árvore dos aprimoramentos e tipo misto permanecem explícitos sem classificação inventada", () => {
  assert.deepEqual([
    ["Arrasto Brutal — aprimoramento de Investida de Contenção", "Investida de Contenção"],
    ["Respiração de Aço — aprimoramento de Ímpeto Sangrento", "Ímpeto Sangrento"],
    ["Disciplina em Fúria — aprimoramento de Fúria", "Fúria"],
    ["Guarda Alimentada — aprimoramento de Fúria", "Fúria"]
  ].map(([name]) => [name, byName.get(name)?.system.path]), [
    ["Arrasto Brutal — aprimoramento de Investida de Contenção", "Investida de Contenção"],
    ["Respiração de Aço — aprimoramento de Ímpeto Sangrento", "Ímpeto Sangrento"],
    ["Disciplina em Fúria — aprimoramento de Fúria", "Fúria"],
    ["Guarda Alimentada — aprimoramento de Fúria", "Fúria"]
  ]);
  assert.deepEqual(manifest.activationTypeReview, [{
    name: "Liturgia Compartilhada",
    typeText: "Passiva e Ativa.",
    reason: "O campo canônico aceita uma ativação única; o texto original declara ambos os tipos. activationType fica sem definição para não inventar uma escolha; o literal permanece somente na fonte de importação."
  }]);
  assert.equal(byName.get("Liturgia Compartilhada").system.activationType, "");
  assert.equal(Object.hasOwn(byName.get("Liturgia Compartilhada").system, "typeText"), false);
});

test("migração consolida metadados antigos nos campos canônicos sem substituir valores existentes", () => {
  assert.deepEqual(migrateLegacyAbilityMetadata({ costText: "15 pontos", typeText: "Reativa" }, { cost: 0, activationType: "ativa", requirements: "Bloqueio 30." }), {
    cost: 15,
    activationType: "reativa",
    requirements: "Bloqueio 30."
  });
  assert.deepEqual(migrateLegacyAbilityMetadata({ costText: "15 pontos", typeText: "Passiva e Ativa." }, { cost: 8, activationType: "", effect: "Texto do efeito." }), {
    cost: 15,
    activationType: "",
    effect: "Texto do efeito."
  });
  assert.deepEqual(migrateLegacyAbilityMetadata({ cost: 20, activationType: "passiva", costText: "15 pontos", typeText: "Reativa" }, { cost: 20, activationType: "passiva" }), {
    cost: 20,
    activationType: "passiva"
  });
});

test("migração de aprimoramentos preserva dados e inicia itens antigos sem compras", () => {
  const old = migrateCommonAbilityUpgradeState({ manualResolutions: [{ id: "legacy", name: "Base", type: "manual", description: "Preservar" }] }, {});
  assert.deepEqual(old.upgradeDefinitions, []);
  assert.deepEqual(old.acquiredUpgradeIds, []);
  assert.deepEqual(old.upgradeChoices, []);
  assert.equal(old.manualResolutions[0].requiresAcquiredUpgrade, false);
  assert.equal(old.manualResolutions[0].description, "Preservar");

  const acquired = migrateCommonAbilityUpgradeState({
    upgradeDefinitions: [{ id: "u1", name: "Aprimoramento" }],
    acquiredUpgradeIds: ["u1"],
    upgradeChoices: [{ id: "c1", upgradeId: "u1", key: "modo", label: "Modo", value: "fogo" }],
    manualResolutions: [{ id: "r1", requiresAcquiredUpgrade: true, upgradeId: "u1", description: "Texto" }]
  }, {});
  assert.deepEqual(acquired.acquiredUpgradeIds, ["u1"]);
  assert.equal(acquired.upgradeChoices[0].value, "fogo");
  assert.equal(acquired.manualResolutions[0].requiresAcquiredUpgrade, true);
});

test("o manifesto registra apenas o novo compêndio e mantém o registro DA", async () => {
  const system = JSON.parse(await readFile(new URL("../system.json", import.meta.url), "utf8"));
  assert.deepEqual(system.packs.find(({ name }) => name === "habilidades-comuns"), {
    name: "habilidades-comuns",
    label: "Habilidades Comuns",
    system: "contos-de-mar-e-terra",
    path: "packs/habilidades-comuns",
    type: "Item",
    private: false
  });
  assert.equal(system.packs.find(({ name }) => name === "habilidades-da")?.path, "packs/habilidades-da");
  const model = await readFile(new URL("../module/data-models/item/habilidade-data.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(model, /costText:\s*new StringField/);
  assert.doesNotMatch(model, /typeText:\s*new StringField/);
  assert.match(model, /migrateLegacyAbilityMetadata/);
  const sheet = await readFile(new URL("../templates/item/habilidade-sheet.hbs", import.meta.url), "utf8");
  assert.doesNotMatch(sheet, /CMET\.Ability\.Fields\.SourceType|CMET\.Ability\.Fields\.SourceCost/);
});

test("ficha mantém navegação e campos de configuração e descrição ligados uma única vez", async () => {
  const template = await readFile(new URL("../templates/item/habilidade-sheet.hbs", import.meta.url), "utf8");
  const sheet = await readFile(new URL("../module/sheets/item/tabbed-item-sheet.mjs", import.meta.url), "utf8");
  for (const file of ["arma", "armadura", "habilidade", "habilidade-da", "magia"]) {
    const markup = await readFile(new URL(`../templates/item/${file}-sheet.hbs`, import.meta.url), "utf8");
    const tabButtons = [...markup.matchAll(/<button\b[^>]*data-group="primary"[^>]*data-tab="[^"]+"[^>]*>/g)];
    assert.ok(tabButtons.length > 0, `${file} deve ter abas primárias`);
    assert.ok(tabButtons.every(([button]) => button.includes('data-action="tab"')), `${file} deve usar despacho de abas ApplicationV2`);
  }
  const tabIds = ["configuracao", "descricao"];
  for (const tabId of tabIds) {
    assert.match(template, new RegExp(`<button type="button"[^>]*data-group="primary" data-tab="${tabId}"`));
    assert.match(template, new RegExp(`<section class="tab [^"]*"[^>]*data-group="primary" data-tab="${tabId}"`));
  }
  assert.match(template, /button[^>]+data-action="tab"/);
  assert.match(template, /role="tablist"/);
  assert.match(template, /role="tabpanel"/);
  assert.equal((template.match(/name="system\.requirements"/g) ?? []).length, 1);
  assert.match(template, /name="system\.requirements" type="text" value="\{\{system\.requirements\}\}"/);
  assert.ok(template.indexOf('name="system.requirements"') < template.indexOf('<nav class="cmet-config-tabs'));
  assert.doesNotMatch(template, /SourceType|SourceCost/);
  const description = template.split('data-tab="descricao"').at(-1);
  for (const field of ["description", "effect", "upgrade"]) assert.match(description, new RegExp(`name="system\\.${field}"`));
  assert.match(sheet, /_onClickTab\(event\)/);
  assert.match(sheet, /event\.target\?\.closest\?\.\('button\[data-action="tab"\]/);
  assert.match(sheet, /Promise\.resolve\(this\._fieldEditQueue\)[\s\S]*this\.changeTab\(tab, "primary"/);
  assert.match(sheet, /#synchronizeTabAria\(activeTab\)/);
  assert.match(sheet, /this\.item\.update\(update, \{ render: false \}\)/);
});

test("gerador grava um LevelDB independente legível com 251 Items e resoluções", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmet-habilidades-comuns-"));
  const output = join(directory, "pack");
  try {
    assert.equal(await generateHabilidadesComunsPack({ output }), 251);
    assert.ok((await readdir(output)).some((file) => /^\d+\.ldb$/.test(file)), "o pack deve conter um SST compatível com o formato existente");
    const generated = new Level(output, { keyEncoding: "utf8", valueEncoding: "utf8" });
    try {
      const records = [];
      const folders = [];
      for await (const [key, value] of generated.iterator()) {
        if (key.startsWith("!items!")) records.push(JSON.parse(value));
        else if (key.startsWith("!folders!")) folders.push(JSON.parse(value));
        else assert.fail(`Chave inesperada no compêndio: ${key}`);
      }
      assert.equal(records.length, 251);
      assert.equal(folders.length, 7);
      assert.deepEqual(folders.sort((a, b) => a.sort - b.sort).map(({ name }) => name), ["Origem", "Místico", "Armamento", "Corpo", "Tática", "Astúcia", "Religião"]);
      const folderIds = new Set(folders.map(({ _id }) => _id));
      assert.ok(records.every(({ folder }) => folderIds.has(folder)));
      assert.ok(records.every(({ type, system }) => type === "habilidade" && Array.isArray(system.manualResolutions) && system.manualResolutions.length > 0));
    } finally {
      await generated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("fonte alterada ou renomeada é rejeitada pelo gerador", () => {
  const renamed = sourceItems.map((item) => ({ ...item }));
  renamed[3].name = `${renamed[3].name} (renomeada)`;
  assert.throws(() => createCommonAbilityPackItems(renamed, manifest), /nomes da fonte não correspondem ao manifesto/);
  const duplicate = sourceItems.map((item) => ({ ...item }));
  duplicate[3].name = duplicate[2].name;
  assert.throws(() => createCommonAbilityPackItems(duplicate, manifest), /nomes duplicados/);
});

test("gerador rejeita substituição de aprimoramento sem operação base válida", () => {
  const invalid = structuredClone(sourceItems);
  const discourse = invalid.find(({ name }) => name === "Discurso Inspirador");
  discourse.manualResolutions.find(({ replacesOperationId }) => Boolean(replacesOperationId)).replacesOperationId = "missing-base";
  assert.throws(() => createCommonAbilityPackItems(invalid, manifest), /Substituição de operação de aprimoramento inválida/);
});
