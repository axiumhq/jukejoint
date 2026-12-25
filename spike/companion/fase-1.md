# Fase 1 · Companion de replays

A [spec #38](https://github.com/axiumhq/jukejoint/issues/38) define o resultado. O jogador termina uma partida normal no Windows e abre o resumo pela bandeja. O registro continua disponível depois de reiniciar sem rede. Para concluir o marco completo da spec, também será necessário abrir um evento na [timeline #46](https://github.com/axiumhq/jukejoint/issues/46), prevista para a fase seguinte.

## Ordem de execução

| Ordem | Ticket | Demonstração para aceitar a entrega |
|---|---|---|
| 1 | [Leitor #2](https://github.com/axiumhq/deadlock-replay/issues/2) | Completar a conferência de tempos e alturas no cliente. Documentar o patch, os limites de cobertura e divergências. |
| 2 | [Conversão #3](https://github.com/axiumhq/deadlock-replay/issues/3) | Um DEM normal produz dados versionados. Uma entrada incompatível termina com erro identificável e sem publicar resultado parcial. |
| 3 | [Importação #41](https://github.com/axiumhq/jukejoint/issues/41) | Selecionar o DEM no desktop, abrir o resumo, importar de novo sem duplicar e reabrir offline. |
| 4 | [Biblioteca #44](https://github.com/axiumhq/jukejoint/issues/44) | Filtrar por data e herói, conferir espaço e excluir somente a cópia gerenciada. Pode avançar enquanto a coleta automática é investigada. |
| 5 | [Coleta #42](https://github.com/axiumhq/jukejoint/issues/42) | Após validar aquisição, detecção e importação, terminar uma partida normal pelo Steam e obter o mesmo resumo sem intervenção. |
| 6 | [Recuperação #43](https://github.com/axiumhq/jukejoint/issues/43) e [bandeja #45](https://github.com/axiumhq/jukejoint/issues/45) | Em paralelo após #42, testar retomada após interrupção e aviso único com acesso ao resumo. Pausar a coleta, reiniciar e confirmar que permanece pausada. |

## Primeira decisão técnica

Testar Clarity 5.2.1 em processo separado, com uma versão compatível da JVM e sem exigir Java pré-instalado no computador do jogador. Validar tamanho, licença de redistribuição e execução em Windows limpo antes de escolher o empacotamento. Preservar o isolamento do Modlock. Como o leitor é privado e o aplicativo é público, o build comum e os testes por amostras sintéticas devem funcionar sem credenciais da Axium.

Antes de congelar o formato, demonstrar que o próprio arquivo fornece identidade da partida, associação entre jogador e herói, data e referência temporal. A fase 0 usou metadados externos para parte da conferência. Se faltar um campo, indicar indisponibilidade e testar a importação sem rede. Não usar o horário do arquivo como data da partida. Distinguir índice de entidade, identificador de jogador e conta Steam. Guardar versão do formato, patch, base temporal, unidades, XYZ e indicadores de cobertura.

Repetir a comparação com a partida normal 159503602, se disponível. As 90 mortes e as 1.020 posições são referências para a amostragem do experimento. Comparar por vítima e instante para resolver empates. Conferir manualmente no cliente duas posições em alturas diferentes. Reproduzir a falha do modo 4 sem encerrar o desktop. Usar amostras sintéticas na integração contínua.

## Validações paralelas

- [Aquisição #1](https://github.com/axiumhq/deadlock-replay/issues/1) e [sessão #39](https://github.com/axiumhq/jukejoint/issues/39) podem compartilhar a mesma sessão de teste no Windows. Registrar início, fim, primeira disponibilidade, duração da transferência e processamento em separado. Confirmar a conta e a partida sem publicar identificadores pessoais. Testar reconexão, ausência no feed e replay expirado. URL ausente não prova expiração. O transporte HTTP observado continua desativado por padrão. Sem uma fonte permitida e confiável, manter #42 bloqueada.
- [Dados #1](https://github.com/axiumhq/deadlock-analytics/issues/1) aguarda decisão do Statlocker sobre a solicitação enviada. Quando houver aprovação, guardar a chave apenas no servidor, validar uma partida e um perfil autorizados e conferir quotas, atribuição, retenção, redistribuição e uso comercial. Simular 401, 403 e 429. Sem acesso, ocultar as métricas exclusivas. Nenhum ticket da fase 1 depende dessa chave.
- [Lobby #40](https://github.com/axiumhq/jukejoint/issues/40) permanece desligado. Aprovação de acesso a estatísticas não autoriza automaticamente uso durante a partida nem garante acesso ao replay.
