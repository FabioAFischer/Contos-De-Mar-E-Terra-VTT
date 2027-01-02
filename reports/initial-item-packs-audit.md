# Auditoria dos compêndios de itens iniciais

Fonte: [Contos de Mar e Terra — Livro V2 — Regras Universais](https://docs.google.com/document/d/1eG58mo1uIkdnOZI5vvQUbDCyfccbO4tU2W1pljWuF54/edit), tabelas “Tabela de Dano das armas iniciais”, “Armaduras e Trajes” e “Qualidade dos itens”.

## Compêndios

| Compêndio | Itens | Estado |
| --- | ---: | --- |
| Armas Iniciais | 27 armas | Pack novo; qualidade `inicial`; todos desequipados |
| Armaduras Iniciais | 7 armaduras | Pack novo; qualidade `inicial`; todas desequipadas |
| Focos de Conjuração (`focos`) | 6 modelos | Pack, manifesto, nomes e IDs preservados; nenhum foco foi copiado |

O pedido afirma que há seis armaduras, mas a tabela-fonte apresenta sete linhas: Túnica, Jaqueta de Couro, Hobbie arcano, Gibão, Cota acolchoada, Placas e Lorinca de guerra. As sete linhas foram importadas para não omitir dado da fonte.

## Revisões de fonte e mapeamento

- A categoria `A distancia` não possui correspondência direta nas perícias de arma do sistema. Arco curto, Arco longo, Besta de mão e Besta pesada mantêm `combatSkill` vazio. Não foi criada perícia nem associação automática.
- Os nomes `Hobbie arcano` e `Lorinca de guerra` foram preservados literalmente.
- A tabela lista Cortante e Impacto para Arco longo sem marcar Versátil. Os tipos foram preservados em `availableTypes`, sem criar componentes de dano acumulativos; a escolha mecânica requer revisão.
- Arma de Haste aparece em Lança, Alabarda, Naginata, Tridente e Bastão com fórmula adicional, mas sem distância em espaços. O campo estruturado `spaces` permanece em 0 até existir valor na fonte.
- Puxar aparece em Açoite e Kusarifundo sem quantidade de espaços. O parâmetro estruturado permanece em 0; o efeito continua sujeito à regra existente, não sendo inferida uma distância.
- Prender (Açoite e Kusarifundo) e Pancada (Arco longo) não têm suporte estrutural. Foram mantidas como notas manuais na descrição e nas flags de origem dos Items.
- A tabela de armaduras não informa uma categoria individual por linha. Os sete Items usam `armadura`, conforme o cabeçalho da tabela e a opção existente no sistema.

## Geração e preservação

`scripts/generate-initial-item-packs.mjs` lê os arquivos `*-source.json`, deriva IDs estáveis por nome, gera pastas por categoria de arma e cria manifestos com fonte, IDs, dados e notas de revisão. Ele usa diretórios temporários irmãos para a escrita e falha se pack, manifesto ou temporário já existir. Não remove ou substitui destino existente.

Os packs novos foram registrados em `system.json` como packs públicos do tipo Item: `armas-iniciais` e `armaduras-iniciais`. O pack `focos` permanece registrado uma única vez no caminho `packs/focos`; seu gerador não foi executado.

## Validação

- 27 armas geradas e validadas com o schema atual de arma.
- 7 linhas de armadura geradas e validadas com o schema atual de armadura.
- 6 focos existentes identificados pelo manifesto atual; IDs distintos e sem cópia em outro pack.
- Teste de geração em diretórios temporários, leitura dos LevelDB gerados, manifestos e recusa a sobrescrita.
- Não foram alteradas as implementações de rolagem de armas, redução de armadura ou efeitos de foco.
- Testes focados executados: 36 passaram e 2 falharam em testes existentes de `Arma de Manobra preserva a tipagem mágica e a seleção Versátil` e `Golpe de Retaguarda reutiliza a rolagem base e compõe bônus por alvo`. Ambos já constavam entre as falhas da suíte-base registrada no trabalho anterior desta branch; os serviços não foram alterados nesta tarefa.
- `system.json` registra os três compêndios solicitados como packs públicos de Items. Os LevelDB novos foram escritos e lidos em diretórios temporários; a abertura visual pelo navegador do Foundry requer validação manual na instância.
