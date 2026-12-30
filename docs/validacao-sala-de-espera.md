# Sala de espera • validação no jogo

## Decisão provisória

O aplicativo inicia o treino com o jogo fechado. Se o Deadlock já estiver aberto, o grupo mantém acesso à votação e à prontidão. A fila indicada pelo líder é uma escolha manual. O aplicativo não inicia matchmaking, não aceita partidas e não fecha o Deadlock. O líder pode encerrar o treino. O fim observado da sessão do Modlock invalida o código.

A sala vive em memória e aceita reconexão do líder durante cinco minutos. Reiniciar a API perde a sala. O navegador exige login Steam e recebe a lista e os votos. O código P2P segue apenas para membros conectados com autenticação do app. Configurar APP_SITE_URL no build desktop para compartilhar o convite web. Sem isso, o link abre apenas no app.

## #67 • fila oficial

Ainda sem execução no Windows. O ticket original prevê Modlock v0.1.73. Repetir também com a versão empacotada pelo app (v0.1.159 nesta revisão). Registrar versão do Windows, build do Deadlock, versão do Modlock, data e número de PCs. Em cada cenário anotar a condição inicial, os passos, a mensagem exata em caso de erro e o estado final do cliente, do servidor local e do daemon. Omitir códigos de convite, tokens e identificadores pessoais.

1. Com o jogo fechado, abrir a sala, escolher a fila e iniciar Mira. Verificar se o host recebe alvos e se um segundo PC entra pelo app. Repetir com Movimento. Os checkpoints medem distância horizontal e altura relativa à largada. Verificar se o percurso é viável no mapa e se os avisos são legíveis.
2. Testar separadamente Standard, Street Brawl e Ranked, registrando indisponibilidade quando aplicável. Durante o treino, abrir o menu oficial. Se o jogo oferecer a busca, iniciar e cancelar. Conferir continuidade do treino e da votação.
3. Em outra tentativa, concluir a entrada em uma partida oficial. Verificar o segundo PC e a possibilidade de jogar normalmente. Conferir se o processo do treino termina e se o código deixa de ser oferecido. Se permanecer ativo, registrar o caso antes de encerrar o treino pelo app. Não automatizar essa transição sem sinal confiável.
4. Com o jogo já em fila, abrir a sala. Verificar que as atividades sociais funcionam e que tentar hospedar não interrompe a fila.
5. Testar Duelo com dois PCs e verificar a indicação de lotação em um terceiro. Encerrar e iniciar outra rodada. Em caso de queda, aguardar a reconexão, conferir a lista e reabrir o treino se necessário.

## #68 • acesso direto opcional

O [comando play v0.1.73](https://github.com/paralin/modlock/blob/v0.1.73/cmd/modlock/play.go) informa conexão local em loopback e permite escolher uma porta UDP. O [lançador do host](https://github.com/paralin/modlock/blob/v0.1.73/session/host.go) repassa a porta ao servidor. Isso não comprova acesso remoto por um cliente sem Modlock.

Começar com dois PCs em LAN autorizada, mapa nativo e cliente convidado sem JJ nem Modlock. Confirmar o endereço de escuta e a porta do processo. Testar a conexão pelo console do convidado e verificar entrada, saída, identificação no host e funcionamento dos alvos. Se o servidor aceitar somente loopback ou o jogo exigir conteúdo local, registrar a limitação e interromper o teste.

Somente com autorização da rede e acesso LAN comprovado, comparar uma rede com IPv4 público e outra com CGNAT. Registrar disponibilidade de UPnP, sucesso da conexão externa e remoção de qualquer mapeamento temporário. Nenhuma porta foi aberta no desenvolvimento. Até haver evidência, usar P2P com o app e convite web para atividades sociais.
