# Replays (Beta) · revisão pós-jogo

Quem acabou de jogar deve conseguir se encontrar no placar, escolher uma morte e entender o que aconteceu no mapa. A interface usa o tema e o idioma do Jukejoint. O arquivo original fica no computador.

## Próxima rodada de validação

1. **Importação e biblioteca** ([#41](https://github.com/axiumhq/jukejoint/issues/41), [#44](https://github.com/axiumhq/jukejoint/issues/44)). No Windows, abrir um arquivo válido e outro inválido, sair durante a conversão e voltar. Reimportar, reiniciar offline e conferir duplicação, filtros e espaço após excluir. Verificar separação por conta. Verificar o perfil local sem Steam e a migração das partidas identificadas na conta ativa.
2. **Placar e identidade**. Comparar os 12 nomes com o jogo. Conferir nomes repetidos, longos, em outros alfabetos e ausentes. Preservar o herói quando faltar o nome. Validar a escolha “Este sou eu” com homônimos e confirmar que a seleção persiste por conta, partida e slot.
3. **Linha do tempo e mapa** ([#46](https://github.com/axiumhq/jukejoint/issues/46), [#47](https://github.com/axiumhq/jukejoint/issues/47)). Pedir que alguém encontre uma morte, volte oito segundos, identifique o objetivo mais próximo e siga o jogador. Registrar onde precisou de ajuda. Conferir eventos simultâneos, pausas, limites da partida e mudanças de velocidade. Distinguir dados ausentes da visão global da gravação.
4. **Idioma e acesso**. Repetir o fluxo em inglês e português com teclado, janela compacta e ampliação. Conferir a primeira execução sem preferência salva e a troca de idioma durante a revisão.

## Sequência proposta

Registrar evidências por critério na [épica #38](https://github.com/axiumhq/jukejoint/issues/38). Priorizar a coleta e a recuperação de partidas (#39, #42, #43, #45) depois de validar a revisão manual. Avaliar os dados do lobby (#40) separadamente. O histórico (#50) depende de identidade confiável. A câmera 3D (#48–49) e o treino (#51–53) ficam para as rodadas seguintes.

## P0.4 · Conferência do mapa 2D

Na pasta desktop, execute `node scripts/audit-replay.mjs <pasta-da-partida>` com uma ou mais pastas processadas pelo leitor. A conferência usa os registros locais e não imprime nomes nem contas. Compara coordenadas XY nos instantes amostrados, contagens de mortes, associação de autor por vítima e instante, quedas de estruturas e navegação a partir dos oito segundos anteriores em seis velocidades.

Na amostra de quatro DEMs, três conversões nos builds 10854 e 10932 permitiram conferir 271.565 posições, 201 mortes e 59 quedas de estruturas. Uma partida tinha três pausas. A gravação continuava cerca de 40 segundos após o Patron nos três casos. A quarta conversão retornou código 11 por uma atualização de entidade que o Clarity não conseguiu interpretar. Os eventos simultâneos foram exercitados com dados sintéticos.

Ainda é preciso comparar com o cliente do jogo. Em dois pontos do mapa com alturas diferentes, conferir posição, alinhamento e instante antes e depois de retroceder. Comparar também uma morte e uma estrutura ao alterar a velocidade. A auditoria mede a consistência com o leitor e não detecta um erro compartilhado entre o leitor e os arquivos extraídos.

## P0.5 e P0.6 · Evidências locais de aceite

Em 29/12/2026, o build integrado do frontend passou com 152 testes web, 37 testes do desktop e 74 testes Rust. As suítes Go da API e de sinalização passaram com `go vet ./...` e `go test ./...`. Os testes de Modlock cobrem descoberta do executável, hash, inicialização e falhas. O teste com dois clientes no jogo continua pendente.

| Critério | Evidência | Validação restante |
| --- | --- | --- |
| [#41](https://github.com/axiumhq/jukejoint/issues/41) | O leitor compacto Linux abriu um DEM do build 10932 sem Java no PATH. Uma cópia truncada retornou 10. | Abrir pelo seletor do app instalado no Windows sem JDK. |
| [#44](https://github.com/axiumhq/jukejoint/issues/44) | O teste de integração importou, reimportou, reabriu e excluiu a cópia sem apagar o original. A migração testou isolamento, conflitos e repetição. | Alternar contas Steam no Windows e reabrir offline. |
| [#46](https://github.com/axiumhq/jukejoint/issues/46) | A auditoria local conferiu 62.172 posições, 90 mortes com autoria e 17 objetivos. O fim da partida antecedeu o fim da gravação em 39,75 s. | Comparar com o cliente conforme P0.4. |
| [#47](https://github.com/axiumhq/jukejoint/issues/47) | Chromium com dados reais e nome sintético longo, português e inglês, escalas simuladas de 125% e 150%. Ao abrir uma morte pelo teclado, o foco chegou ao controle de pausa. Trocar de idioma preservou o instante. | Repetir em WebView2 com uma pessoa que desconheça o fluxo. |

O leitor Linux com runtime reduzido ocupou 54 MiB. Em uma conversão, o processo Java levou cerca de 5,1 s e atingiu 365 MiB de memória residente. Medir separadamente o tamanho do instalador NSIS e o pico de memória do app e do leitor no Windows.

### Aceite do instalador Windows

1. Em um perfil de teste sem Java no PATH e sem JJ_READER, instalar o NSIS e abrir Replays pelo menu. Confirmar que o processo Java parte da pasta reader do app.
2. Importar um DEM normal e outro truncado. Fechar a tela durante uma conversão, voltar e conferir o resultado. Reabrir offline e revisar uma morte sem baixar recursos.
3. Testar outra conta Steam, voltar à primeira e conferir biblioteca, identidade e recuperação. Excluir apenas a cópia de teste e confirmar que o DEM original continua intacto.
4. Com dois clientes de teste, criar e entrar em um lobby, iniciar o modo com Modlock e sair. Conferir o retorno ao menu e a abertura dos replays.

### Reabertura sem rede e seleção de abates

No Chromium, com o frontend de produção, recursos de desktop locais e requisições externas bloqueadas, a ponte Tauri simulada entregou os arquivos extraídos de um DEM real. A biblioteca exibiu uma partida antes e depois de recarregar a página. Os filtros de herói e período permitiram abrir a mesma partida nas duas tentativas. O filtro Abates preservou os 90 eventos atribuídos ao selecionar o primeiro lance. A câmera seguiu o autor (slot 1), em vez da vítima (slot 10), a partir de 1min14s. Essa verificação cobre a interface. A persistência em disco foi exercitada separadamente pelo teste Rust. A instalação no Windows ainda precisa ser conferida.
