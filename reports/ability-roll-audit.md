# Auditoria de testes e rolagens das habilidades

## Cobertura atual

| Conjunto | Fonte | Pack | Habilidades com testes | Definições de teste |
|---|---:|---:|---:|---:|
| Habilidades comuns | 253 registros / 251 importáveis | 251 | 16 | 17 etapas: 14 configurações anteriores e 3 etapas em sequência |
| Habilidades DA | 20 | 20 | 5 | 8 definições, incluindo uma sequência de 2 etapas em Sifão de Mana |

Os 14 testes comuns anteriores continuam intactos. **Sifão de Mana** agora executa Magia (atributo) e, somente após sucesso, a resistência de Fortitude do alvo; a transferência ainda exige validar conjuração na rodada, toque e os limites atuais de Mana. **Última Centelha** executa Magia (atributo) e cobra uma ação uma vez antes de liberar seu grupo de dano. A etapa de aprimoramento de Potência continua manual porque depende do acerto e do evento de ataque.

No comum, as 17 definições são 6 testes de perícia, 8 oposições, 2 testes de atributo e 1 resistência. Duas habilidades têm etapas realmente encadeadas (Sifão comum e DA); Última Centelha comum usa uma etapa de atributo como gate do grupo de dano.

Na DA, **Sifão de Mana** executa Magia (atributo) antes da resistência de Fortitude. Se Magia falhar, a resistência não é rolada; se Fortitude for bem-sucedida, não há transferência. A falha de resistência permite a transferência e Silenciado. A ação é consumida uma vez na ativação. Os demais testes DA mantêm as configurações e os ramos já existentes.

As 8 definições DA abrangem 3 testes de perícia, 4 resistências e 1 teste de atributo, distribuídos por 5 habilidades, com resistências condicionais por alvo ou ramo quando declaradas na fonte.

## Forma da sequência

Cada etapa persistida informa ID, ordem, tipo (perícia, resistência, oposição ou atributo), ator que rola, modificador, condição vinculada ao resultado anterior, modo de resultado e grupos de consequência. `eachTarget` mantém o resultado separado por criatura. A sequência não executa etapas condicionais quando o requisito anterior falha. Grupos de consequência só começam após as etapas obrigatórias e opções de aprimoramento continuam filtradas pela aquisição na cópia do Actor.

Testes de atributo usam o valor persistido do atributo como alvo do mesmo d100 do serviço de rolagem. Esse caminho só é usado quando a fonte pede explicitamente um atributo; não converte atributo em perícia.

## Casos que continuam manuais

| Habilidade | Parte manual | Motivo específico |
|---|---|---|
| Sifão de Mana comum | Transferência de Mana | O sistema não valida se o alvo conjurou na rodada atual nem contato de toque; o grupo manual permanece depois dos dois testes. O cálculo depende também da Mana atual do alvo e da reserva máxima do usuário. |
| Interposição de Vontade e aprimoramento | Reação e substituição de alvo | A resolução precisa ocorrer depois da seleção de alvo de uma magia e antes da resistência original. Não há evento de alvo de magia com atores, escola, alcance e janela pré-resistência disponível ao executor comum. |
| Última Centelha — aprimoramento | Resistência de Potência e empurrão | A parte depende do acerto, de abrir mão do dano, da aquisição do aprimoramento e de uma resistência posterior do alvo. A ativação comum não recebe o resultado do ataque nem o atributo do alvo nessa janela. |
| Última Centelha — trajetória | Elegibilidade e alcance geométrico | Mana 0, linha reta e trajetória de até 5 espaços precisam ser conferidas no tabuleiro. O teste de Magia já está separado e automatizado. |
| Julgamento Distante e aprimoramento | Resistência por criatura e deslocamento | A regra exige ataque de arremesso acertado, escolha das criaturas adjacentes, resistência de Potência individual e validação de espaço/rota para cada deslocamento. O executor não recebe esse contexto completo no evento de ataque. |

Interposição de Vontade e Julgamento Distante continuam totalmente manuais. Sifão comum permanece misto entre testes automáticos e transferência manual. Última Centelha base tem teste de atributo automático e dano estruturado condicionado ao sucesso, com validação manual de trajetória; seu aprimoramento permanece manual.

## Verificações

Os testes verificam a ordem Magia → Fortitude no Sifão DA, interrupção da sequência após falha em Magia, rolagem de atributo em Última Centelha/Sifão comum, cobrança única de ação, resultado por alvo, gates condicionais, dados do gerador e preservação dos 251 itens comuns e 20 DA. A revisão não altera o compêndio de magias. A validação é automatizada; não foi feita inspeção visual no Foundry nesta etapa.

Resultado desta execução: **118 testes focados passaram**. A suíte completa executou 388 testes: **382 passaram e 6 falharam** nos mesmos contratos preexistentes de hotbar, resolução de testes NPC e armas (`weapon-characteristics`, `weapon-combat-state` e `weapon-reach`). Nenhuma falha nova apareceu nos arquivos alterados nesta tarefa.
