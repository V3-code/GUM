# Motor temporal do GUM

O motor usa o relógio do mundo do Foundry. Uma hora fora do jogo só conta se a mesa avançar o relógio. Para uma recuperação de 1 PV por hora, duas passagens de 30 minutos completam o mesmo intervalo.

## Primeira passagem

1. Como mestre principal, abra **Passagem do Tempo** pelo Escudo do Mestre ou pela ampulheta nas ferramentas de Tokens.
2. Escolha **Mundo inteiro** para avançar o relógio ou selecione personagens para antecipar apenas as suas Condições. Quando o mundo alcançar o horário antecipado, esse trecho não será contado de novo.
3. Informe uma duração ou um horário de destino. Escolha a atividade e as circunstâncias, se forem relevantes.
4. Confira a prévia e confirme. Para corrigir a hora sem gerar ocorrências, use o ajuste do relógio. Retroceder não desfaz alterações nas fichas.

| O que você precisa fazer | Onde consultar |
| --- | --- |
| Criar uma regeneração ou um efeito periódico | [Configurar uma Condição](#configurar-uma-condição) |
| Resolver apenas parte de um lote | [Revisão seletiva](#revisão-seletiva) |
| Conferir uma falha ou desconexão | [Retomar uma passagem interrompida](#retomar-uma-passagem-interrompida) |
| Experimentar sem alterar a campanha | [Teste em um mundo de ensaio](#teste-em-um-mundo-de-ensaio) |

## Contexto narrativo e limites

Abra **Passagem do tempo** pela ampulheta nas ferramentas de Tokens ou pelo botão **Tempo** ao lado de **Solicitar Teste** no Escudo do Mestre. Escolha uma atividade e digite circunstâncias separadas por vírgulas. O contexto vale somente para aquele avanço e para o grupo escolhido. Para aplicar atividades diferentes no mesmo período, antecipe cada grupo separadamente antes de avançar o mundo. Avanços sem contexto, inclusive os de combate, usam tempo comum e nenhuma circunstância.

Em **Condição → Gatilho → Intervalo periódico → Contexto narrativo e limites**, marque uma ou mais atividades permitidas. Sem seleção, todas valem. Sono e descanso são escolhas independentes. Em atividade personalizada, identifique a situação por uma circunstância, como meditação. Todas as circunstâncias exigidas precisam estar presentes. Uma única impedida bloqueia a regra. Maiúsculas e espaços extras são ignorados. Acentos são significativos.

Se o contexto não corresponder, **Pausar** preserva a fração acumulada, **Reiniciar** zera essa fração e **Continuar sem aplicar efeitos** mantém o ritmo do relógio e descarta ocorrências no período inválido. Nenhum desses casos consome o limite. Um limite positivo conta avaliações em intervalos válidos, inclusive avaliações adiadas, recursos cheios ou expressões falsas. Zero significa ilimitado. A configuração anterior sem regras continua válida.

As expressões de Efeitos vinculados recebem a atividade em `eventData.context.activity` e a lista normalizada em `eventData.context.tags`. Os códigos são `common`, `rest`, `sleep`, `travel`, `strenuous` e `custom`. Os lotes pendentes mantêm a ordem e os contextos originais. A expressão continua consultando o estado da ficha na hora da execução.

No [exemplo de repouso na natureza](examples/temporal/gum-teste-contexto-narrativo.json), adicione a Condição a uma ficha com PF abaixo do máximo. Selecione descanso e informe solo natural. Avance cinco minutos. Acrescente chuva e avance outros dez. Retire chuva e avance mais cinco para recuperar 1 PF. O processo para após três ocorrências válidas.

O relógio é o do mundo do Foundry. O mestre ativo principal processa avanços positivos recebidos com o mundo aberto. Tempo real, períodos sem mestre ativo e intervalos não comunicados pelo relógio não geram crédito. O processamento não avança o relógio. Módulos que atualizam o tempo mundial podem acionar a contagem.

## Horário e contexto das ocorrências

O horário do gatilho fica em `eventData.worldTime`, em segundos mundiais. O GUM guarda o primeiro vencimento e a quantidade de cada lote de pulsos consecutivos. Uma pausa, um salto sem efeitos ou uma mudança de atividade ou circunstâncias separa os lotes. A revisão parcial mantém o próximo vencimento. O calendário configurado no momento da execução converte o horário salvo em `eventData.components`. O relógio do mundo não é alterado durante a revisão.

Em pendências anteriores à T4, o GUM usa o último horário registrado quando falta o vencimento exato. Nesses casos, `eventData.timeKnown` vale `false`. Para executar uma regra exclusivamente noturna com horário comprovado, use esta expressão na Condição.

```js
eventData.timeKnown && eventData.components && (eventData.components.hour >= 18 || eventData.components.hour < 6)
```

Os valores condicionais dos Itens Efeito aceitam, por exemplo, `se(todos(atividade("rest"), circunstancia("solo natural")), 2, 1)`. Para modificar o dano com base no horário, use `se(eventData.components.hour >= 18, "2d6", "1d6")` com um calendário disponível. As macros recebem uma cópia de `eventData`. As expressões JavaScript podem consultar `eventData.context.activity` e `eventData.context.tags`. Em fórmulas de dados, use campos numéricos como `@eventData.intervalSeconds`.

O contexto acompanha a solicitação de resistência até a resposta. Evite colocar segredos nas circunstâncias, pois elas podem ser gravadas nos dados do cartão de teste. A atividade e as circunstâncias vêm do avanço em que o intervalo se completou. Os atributos consultados continuam sendo os atuais da ficha. A recuperação simples de PV e PF permanece agregada, sem executar uma expressão a cada intervalo.

## Atualizações agrupadas por personagem

Ao avançar o tempo, o GUM registra em uma única atualização da ficha o progresso de todas as Condições afetadas daquele personagem. Depois de registrar o progresso de todos os personagens, reúne as recuperações simples consecutivas de PV e PF. Cada recuperação respeita o espaço restante até o máximo do recurso.

Um efeito que executa ações próprias interrompe o agrupamento. Se houver uma cura, um efeito de dano e outra cura, o dano considera a primeira cura e a segunda cura considera o dano. O limite de revisão continua contando ocorrências individuais, mesmo quando várias delas são gravadas juntas.

O motor mantém em memória a lista de personagens com possíveis gatilhos e a atualiza quando mudam Condições, equipamentos, personagens, tokens ou cenas. A revisão continua incluindo pendências de fontes removidas.

## Retomar uma passagem interrompida

O mestre principal registra a operação em uma configuração de mundo antes de alterar o relógio pela ferramenta ou gravar os contadores. Cada contador recebe o identificador da operação na mesma atualização que grava o progresso. Quando a operação termina, o registro temporário é retirado. O registro contém identificadores, dados de tempo e contexto narrativo. Como outras configurações de mundo, não é um local para informações secretas.

Se o Foundry demorar a notificar a mudança do relógio, o GUM aguarda até 1,5 segundo pela notificação. Depois que ela chega, a execução dos efeitos não tem esse limite. Sem confirmação, o GUM indica uma operação incompleta. Se a notificação chegar depois, a operação ainda poderá terminar.

Após uma falha, abra **Passagem do Tempo**. A retomada confere quais gravações faltam sem avançar novamente o relógio. Os contadores já registrados são preservados. Abra a revisão para decidir sobre as ocorrências pendentes, inclusive as de equipamentos.

- Se o relógio continua no horário inicial, confira o horário e cancele a solicitação antes de iniciar outra.
- Se uma fonte mudou ou desapareceu, restaure-a antes de retomar. Ignorar conflitos deixa de registrar as linhas incompatíveis.
- Uma ação interrompida após a reserva do pulso exige conferência manual. Verifique a ficha e o chat antes de dar baixa. A retomada não desfaz nem repete automaticamente macros, dano ou mensagens.
- Se ocorrerem outros avanços externos durante a interrupção, retome as operações na ordem registrada.

As recuperações simples consultam novamente o recurso durante o processamento. Na mesma sessão, elas compartilham a fila do personagem com as regiões do GUM. O controle local não garante exclusão de alterações simultâneas enviadas diretamente por outros clientes ou módulos. Avanços externos recebidos antes da gravação do registro dependem da disponibilidade do mestre principal e do servidor.

## Revisão seletiva

Use o menu geral ou o do personagem para definir a ação das Condições aptas. Depois ajuste cada linha e clique em **Confirmar decisões**. Para tratar apenas uma Condição, escolha **Manter pendente** no menu geral e **Aplicar** na linha desejada. **Adiar** fecha a janela sem executar as decisões.

O rodapé recalcula quantas ocorrências serão aplicadas, resolvidas manualmente, descartadas ou mantidas. Adiar uma fila longa disponibiliza o limite de 25 efeitos individuais para as demais. Recuperações simples continuam fora desse limite.

Se uma execução foi interrompida, confira a ficha e o chat. Depois de acertar o resultado, escolha **Resolvi só a interrompida** para baixar uma única ocorrência e preservar as seguintes com seus horários originais. **Resolvi todas manualmente** encerra a linha inteira. As duas ações dispensam a execução automática do efeito.

Ao retomar uma passagem, confira as quantidades já registradas, ainda a registrar e os conflitos. Se houver outras operações na fila, o GUM apresenta cada uma para confirmação antes da revisão.

## Proteção das pendências

A revisão do mestre mantém as ocorrências no portador original mesmo quando a arma está guardada, foi transferida ou deixou de existir. O novo portador começa com um contador próprio. Guardar o equipamento pausa o progresso. Ao reativá-lo, as pendências compatíveis voltam ao lote comum.

Enquanto houver pendências, resolva-as antes de mudar frequência, recuperação, contexto, limites, expressão ou vínculos da Condição. A revisão confere novamente os dados antes de executar. Se a definição mudar externamente, o contador incompatível fica reservado até a resolução. A nova regra para essa fonte não acumula ocorrências nesse intervalo.

Quando há exceções, todas as linhas começam em **Manter pendente**. Os menus de grupo não alteram as exceções. Escolha a ação em cada uma antes de confirmar.

- **Aplicar recuperação original** usa o valor salvo por ocorrência e respeita o máximo atual de PV ou PF do portador. Só aparece para recuperações simples, com dados suficientes e sem interrupção.
- **Resolvido manualmente** e **Descartar ocorrências** encerram as ocorrências sem executar efeitos. Use a primeira opção se já ajustou a ficha e a segunda quando a regra não deve ser aplicada.
- Para um efeito vinculado, reative a fonte original compatível antes de aplicar o lote ou resolva a situação manualmente. A revisão não executa uma cópia antiga de uma expressão ou de um efeito removido.

## Condições concedidas por equipamentos

No Modificador de Equipamento, adicione uma funcionalidade do tipo **Conceder Condição**. Use a lupa ou arraste uma Condição do diretório ou de um compêndio. Aceita expressões e intervalos periódicos. Vínculos de status permanecem na configuração de status. Para conceder duas Condições, crie duas funcionalidades.

Escolha quando a regra vale para o portador. Enquanto carregado inclui o equipamento em uso. Enquanto possuído inclui o equipamento guardado. Enquanto ativo acompanha o interruptor do item. Enquanto equipado exige que o item esteja equipado.

O portador vê a origem em Condições e na prévia temporal. O contador pertence à combinação de portador, equipamento, modificador e funcionalidade. Desativar ou guardar a arma pausa a contagem quando o requisito deixa de ser atendido. Remover a fonte encerra a contagem e preserva ocorrências pendentes. O novo portador começa sem tempo acumulado. A Condição de origem precisa permanecer acessível.

- **Uma vez por Condição** escolhe uma fonte por UUID entre os equipamentos com essa opção.
- **Maior recuperação de PV ou PF** escolhe a maior taxa de recuperação simples em pontos por segundo, separadamente por recurso. Nas demais Condições funciona como uma vez por UUID.
- **Acumular por fonte** mantém os relógios independentes. Condições adicionadas diretamente à ficha também são independentes.

Use o [pacote Lâmina da Aurora](examples/temporal/gum-teste-condicoes-equipamento.json) para testar. Importe pelo GUM em um compêndio novo e arraste apenas a espada para o portador. Em um minuto, com recursos abaixo do máximo, a arma carregada concede 1 PV, equipada concede 1 PV e 2 PF e guardada não concede recuperação.

## Combate e exploração

Por padrão, o GUM configura o contador nativo do Foundry para avançar um segundo por rodada completa e zero por troca de turno. A abertura da primeira rodada não acrescenta tempo. Avançar da rodada 1 para a 2 completa o primeiro segundo. As Condições periódicas recebem apenas a passagem do relógio mundial, inclusive fora do combate. Gatilhos de turno e rodada continuam independentes.

O relógio é compartilhado pelo mundo. Avançar duas trilhas de combate separadas ou usar a ferramenta mundial durante um combate soma os respectivos avanços. Para encontros simultâneos, use uma única trilha ou coordene o relógio externamente. Se outro módulo já avança o relógio em combate, desative **Avançar um segundo por rodada de combate** nas configurações do GUM e recarregue o mundo. O GUM continuará ouvindo os avanços do relógio.

Para testar, configure uma Condição de recuperação de 1 PV por minuto em um personagem ferido. Avance 58 segundos pela Tela do Mestre e inicie um combate. Na rodada 2 deverá faltar um segundo. Ao entrar na rodada 3, o personagem deve recuperar 1 PV. Retroceder e repetir o mesmo trecho não concede nova recuperação. O relógio não desfaz alterações da ficha.

## Permissões, calendários e módulos externos

O mestre principal ativo executa as Condições comuns e periódicas ligadas ao relógio mundial, mesmo se outro usuário iniciou o avanço. O GUM consulta a autoridade novamente ao processar os eventos em fila. Sem mestre ativo, o GUM não registra novos avanços. Ao reconectar, confira o relógio e as fichas antes de compensar o tempo perdido.

- **Por duração** usa intervalos fixos de GURPS. Um minuto equivale a 60 segundos, uma hora a 3.600 segundos e um dia a 86.400 segundos. As Condições já configuradas mantêm esses intervalos.
- **Por horário** considera as horas, os minutos e os segundos do calendário mundial. Num mundo com dias de 20 horas de 60 minutos, avançar de hoje às 8h até amanhã às 8h acrescenta 20 horas. Escolher uma duração de um dia acrescenta 24 horas.
- **Relógio externo** precisa alterar o tempo mundial do Foundry. Alterar apenas a data interna de um módulo não dispara o motor. O GUM não soma novamente uma notificação repetida. Dois avanços reais em sequência contam separadamente.
- **Falha de calendário** antes de preparar um efeito deixa a ocorrência pendente. Depois de corrigir o calendário, retome a operação e revise a pendência. Uma interrupção durante a execução do efeito continua exigindo conferência manual.

Para validar em um mundo de teste, conecte dois mestres e um jogador. Use uma Condição de 1 PV por segundo e um personagem com pelo menos 3 PV faltantes. Faça dois avanços de meio segundo e confira o ganho de apenas 1 PV. Troque o mestre principal e avance mais um segundo. Confira o segundo PV e verifique se o modo de ajustar somente o relógio não concede o terceiro.

## Passagem do tempo na Tela do Mestre

Na lateral da Tela do Mestre, abra **Passagem do tempo** como mestre ativo principal. Defina o período pelos atalhos ou pelos campos de dias, horas, minutos e segundos.

- **Mundo inteiro** avança o relógio do Foundry. Calendários, módulos e gatilhos de tempo podem reagir imediatamente. A prévia sinaliza efeitos ativos que alcançam sua duração em segundos. Quem gerencia cada efeito determina o momento da remoção.
- **Personagens selecionados** antecipa as Condições periódicas dos personagens marcados. Os tokens controlados com Condições periódicas vêm selecionados. Cada Condição registra até quando já recebeu tempo. Se antecipar oito horas e depois avançar o mundo dez horas, ela receberá apenas as duas horas restantes. Repetir um avanço individual soma tempo ao período já antecipado.

A prévia calcula recuperações simples até o máximo e indica o número de avaliações dos demais efeitos. Não executa expressões, dados ou macros. Alterações nas condições ou nos recursos relevantes podem exigir nova confirmação. A partir de 24 horas ou acima de dez ocorrências, marque a confirmação adicional. A revisão de efeitos em lote acontece depois do avanço. Adiar a revisão não retrocede o relógio. O botão **Revisar pendências** mostra o mundo inteiro nos dois modos. Confira a decisão em cada linha antes de confirmar.

## Configurar uma Condição

Na aba **Gatilho**, selecione **Intervalo periódico** no modo da condição. Defina um número inteiro positivo e escolha segundos, minutos, horas ou dias de 24 horas.

- **Recuperar PV** e **Recuperar PF** usam uma quantidade fixa por intervalo até o máximo. Deixe a expressão vazia e retire vínculos antes de escolher a recuperação simples.
- **Executar efeitos vinculados** usa os itens da aba Efeitos. Todos os vínculos participam de cada intervalo. A expressão é opcional e serve como filtro no momento da execução. As fases configuradas para o modo anterior ficam preservadas para quando voltar a ele.

Se houver saldo parcial, a ficha pede confirmação para reiniciar a contagem ao trocar o intervalo, a ação ou a quantidade. Trocar entre unidades equivalentes em uma mesma atualização preserva o tempo. Resolva primeiro as pendências pelo botão **Revisar todas** no item do personagem. A revisão inclui o mundo inteiro.

## Teste em um mundo de ensaio

1. Importe [as duas Condições de teste](examples/temporal/gum-teste-temporal.json) em um compêndio novo pelo importador GUM. Adicione somente a Condição por hora a um personagem com PV abaixo do máximo.
2. Como mestre, execute uma macro de script com `await game.time.advance(1800)`. Nada deve ser curado após a primeira meia hora. Recarregue o mundo e repita para recuperar 1 PV.
3. Remova essa Condição, adicione a de 1 PV por segundo e execute `await game.time.advance(3600)`. O relógio de todo o mundo avançará uma hora. A confirmação se refere apenas aos efeitos periódicos do GUM. Outros efeitos, módulos e calendários podem reagir imediatamente ao salto.
4. Adie a aplicação e reabra com `await game.gum.temporal.review()`. A ação **Aplicar** recupera até o máximo. Resolvido manualmente dá baixa nas ocorrências comuns listadas sem executar suas ações. Remova a Condição ao concluir.

## Contrato técnico

Cada Item Condição da ficha com `flags.gum.periodic` usa exclusivamente este mecanismo. Os modelos antigos mantêm seu comportamento. Não use em vínculos de status. A configuração fica nas flags do documento, fora de system.

- `{"seconds":3600,"recovery":"hp","amount":1}` restaura PV incondicionalmente. Também aceita `fp`. Use inteiros positivos, sem fórmula ou efeitos adicionais. O cálculo respeita o máximo efetivo e o excesso não fica em reserva.
- `{"seconds":60}` avalia a expressão da Condição por intervalo e executa todos os vínculos. O evento recebe `type = world_time`, `phase = advance`, `reason = periodicInterval`, `delta = intervalSeconds` e o horário de vencimento de cada ocorrência em `worldTime`. A expressão é avaliada no estado da ficha durante a resolução. Não há reconstrução cronológica entre Condições.
- A desativação manual pausa e conserva o saldo parcial. Ao remover a Condição, um relógio sem pendências é descartado. A revisão da configuração distingue os contadores antigos dos atuais.
- O ator guarda o maior horário processado, o saldo em segundos e as ocorrências pendentes em `flags.gum.temporal`, por ID da Condição. Retroceder não desfaz efeitos. Voltar ao horário já processado não repete o crédito.
- Mais de 10 ocorrências elegíveis para execução automática no mesmo avanço exigem revisão. As linhas que já tinham pendências continuam aguardando decisão. Uma aprovação executa as recuperações simples em bloco e até 25 pulsos individuais ao todo. Pendências anteriores aguardam revisão. Uma interrupção em um pulso exige conferência manual para evitar repetição de efeitos parcialmente executados.
- Para diagnóstico pelo mestre principal, `game.gum.temporal.pending()` lista as entradas e `await game.gum.temporal.review()` abre a revisão seletiva. São recursos internos, fora da [API pública versionada](API.pt-BR.md).

As durações dos efeitos existentes continuam sob controle do Foundry e dos mecanismos de combate do GUM. Importar os exemplos é opcional. Instalar o GUM não altera os compêndios existentes.
