# Replays (Beta) · revisão pós-jogo

Quem acabou de jogar deve conseguir se encontrar no placar, escolher uma morte e entender o que aconteceu no mapa. A interface usa o tema e o idioma do Jukejoint. O arquivo original fica no computador.

## Próxima rodada de validação

1. **Importação e biblioteca** ([#41](https://github.com/axiumhq/jukejoint/issues/41), [#44](https://github.com/axiumhq/jukejoint/issues/44)). No Windows, abrir um arquivo válido e outro inválido, sair durante a conversão e voltar. Reimportar, reiniciar offline e conferir duplicação, filtros e espaço após excluir. Verificar separação por conta. Hoje a pasta usa o ID da partida no perfil local do sistema.
2. **Placar e identidade**. Comparar os 12 nomes com o jogo. Conferir nomes repetidos, longos, em outros alfabetos e ausentes. Preservar o herói quando faltar o nome. Validar a escolha “Este sou eu” com homônimos antes de considerar o nome uma identificação confiável.
3. **Linha do tempo e mapa** ([#46](https://github.com/axiumhq/jukejoint/issues/46), [#47](https://github.com/axiumhq/jukejoint/issues/47)). Pedir que alguém encontre uma morte, volte oito segundos, identifique o objetivo mais próximo e siga o jogador. Registrar onde precisou de ajuda. Conferir eventos simultâneos, pausas, limites da partida e mudanças de velocidade. Distinguir dados ausentes da visão global da gravação.
4. **Idioma e acesso**. Repetir o fluxo em inglês e português com teclado, janela compacta e ampliação. Conferir a primeira execução sem preferência salva e a troca de idioma durante a revisão.

## Sequência proposta

Registrar evidências por critério na [épica #38](https://github.com/axiumhq/jukejoint/issues/38). Priorizar a coleta e a recuperação de partidas (#39, #42, #43, #45) depois de validar a revisão manual. Avaliar os dados do lobby (#40) separadamente. O histórico (#50) depende de identidade confiável. A câmera 3D (#48–49) e o treino (#51–53) ficam para as rodadas seguintes.
