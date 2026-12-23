# Detecção de sessão e lobby · Jukejoint #39 e #40

## Resultado de 23/12/2026

O [contrato público](https://api.deadlock-api.com/openapi.json) limita o feed active às 200 partidas da aba de espectadores. Na amostra havia 150 partidas, das quais 29 tinham game_mode=1 e match_mode=1. As 29 produziram início no modelo ao selecionar a primeira conta da respectiva partida. Isso não estima a cobertura da população.

recently-fetched informa partidas obtidas nos últimos dez minutos, não necessariamente encerradas nesse intervalo. Nenhuma interseção foi observada com os IDs ativos na segunda coleta. A conta pode ficar fora de um dos feeds. Não deduzir término por ausência, encerramento de processo ou queda de conexão. Não usar os feeds como único mecanismo de coleta automática.

## Reprodução

Em Python 3.10+, executar nesta pasta `python -B -m unittest`. Os casos sintéticos cobrem pausa, reconexão, duplicatas, modos personalizados, conta errada e dados de lobby. Para um teste consentido no Windows, iniciar `python observe.py ACCOUNT_ID` antes de entrar pelo Steam e comparar os dois horários UTC em segundos com o início e o fim no cliente. O identificador numérico da conta fica local. A consulta lê o feed geral uma vez por minuto por até 90 minutos, sem Modlock, captura de tela ou leitura de memória. Ctrl+C encerra o teste. O resultado inconclusivo mantém #39 aberto. A prova de console não instala monitoramento no desktop.

## Decisão de produto

Manter a tela Live desativada. Os [termos da Steam](https://store.steampowered.com/subscriber_agreement/) não oferecem aqui confirmação específica para exibição de perfis adversários ao vivo. A existência de uma API de espectador não constitui essa autorização. Verificar permissões da Valve e dos provedores para esse uso e redistribuição antes de habilitar. Não correlacionar identidades ocultas nem persistir perfis de adversários. O [Statlocker](https://statlocker.gg/api) exige chave e atribuição. Confirmar que a finalidade se enquadra no acesso concedido.

Exemplo sintético com permissão simulada: 72 (estimado) para inferência, 72 (confirmado) para dado explícito da fonte. Sem autorização ou sem dado, mostrar “Indisponível”. Pontuação de desempenho, média do lobby e rank individual não são intercambiáveis. Manter recomendações no pós-jogo.
