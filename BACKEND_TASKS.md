# Backend do RCRM — tarefas de implementação e integração

Este documento registra o escopo da migração do CRM comercial do armazenamento no navegador para o backend Rust. A API atende os fluxos comerciais atuais, e a recuperação voluntária continua disponível para registros das versões antigas.

## Referências e fluxos encontrados

| Entrada ou recurso | Fluxo observado e fonte | Tarefas |
|---|---|---|
| `/`, `/registro`, `/crm` | Cadastro → login → confirmação do cookie → shell protegido. Perfil, saída e recuperação da sessão. [Páginas](Frontend/src/pages), [formulários](Frontend/src/components/auth), [sessão](Frontend/src/util/crm-session.ts) | 001, 004, 026 |
| Novo cliente, `#contatos[/id]` | Cadastro manual em três abas ou CSV, busca, filtros, paginação, ficha Geral / Info / Histórico. Links antigos de persona/análise abrem a ficha. [Formulários](Frontend/src/lib/crm/forms.ts), [telas](Frontend/src/lib/crm/views.ts), [CSV](Frontend/src/lib/crm/contact-csv.ts) | 002–006, 010, 013, 017–019 |
| `#conversas[/id]` | Diretório, conversa por cliente, filtro por dia, registro próprio ou recebido, edição, exclusão, importação e marcação sem resposta. [Conversa](Frontend/src/lib/crm/conversation-view.ts), [eventos](Frontend/src/lib/crm/conversation-history.ts) | 007–010, 014, 017 |
| `#funil` e ficha Geral | Quadro de seis etapas, busca, inclusão por coluna, edição, movimento por seletor ou arraste, histórico na ficha e captura de um fechamento. [Cartões](Frontend/src/lib/crm/views.ts), [ações](Frontend/src/lib/crm/app.ts) | 011, 012, 015–018 |
| `#assistente` | Avaliador de rascunho com seletor de cliente, abas de mensagens e persona, critérios, chance simulada e sugestões. [Avaliação](Frontend/src/lib/crm/views.ts) | 005, 009, 019, 020 |
| `#treinamento[/id]` | A tela lista estimativas. Um ID de exemplo abre o editor a partir da busca. O funil expõe “Registrar exemplo”. [Estimativas](Frontend/src/lib/crm/model-workspace.ts), [captura](Frontend/src/lib/crm/app.ts) | 015, 016, 018, 022 |
| `#dashboard` | Indicadores comerciais, resultados por dia/mês, distribuição e clientes por potencial com próxima ação. [Painel](Frontend/src/lib/crm/dashboard.ts) | 018, 021 |
| Shell, busca global e agente | Busca com atalho, navegação por hash, ações rápidas, interpretação de comandos e confirmação em modal. [Shell](Frontend/src/components/crm/CrmShell.astro), [comandos](Frontend/src/lib/crm/agent.ts) | 004, 022, 023 |
| Dados anteriores | Recuperação de quatro versões do navegador. [Armazenamento](Frontend/src/lib/crm/store.ts) | 024, 026 |

**Documentação confrontada com o código.** O [README da raiz](README.md), o [README do Frontend](Frontend/README.md) e o [README do Backend](Backend/README.md) descrevem Astro, o proxy de desenvolvimento, Render, Rust/Axum e Turso. A referência de implementação atual está no [roteador](Backend/src/main.rs), nas [migrações 001–004](Backend/migrations), no [cadastro de clientes](Backend/src/auth/clients.rs) e no [módulo de autenticação](Backend/src/auth). O grafo Graphify da raiz orientou a leitura das dependências de `initializeCrm`. As regras abaixo foram conferidas nos arquivos-fonte.

## Contratos compartilhados

As tarefas registram os contratos propostos para a migração. Os endpoints publicados e as condições de operação estão no [README do Backend](Backend/README.md#contratos-do-crm). Nas tarefas, caminhos iniciados por `/` têm o prefixo `/api`. Um nome entre chaves no caminho é um parâmetro obrigatório. As telas usam navegação por hash.

**Tipos de domínio.** Nomes JSON em camelCase. Nas tabelas e tarefas, `?` indica propriedade opcional e `|` separa alternativas de tipo. A tabela descreve o dado entregue ao consumidor e o mapeamento para [model.ts](Frontend/src/lib/crm/model.ts). `Id` é string opaca. `Day` é data civil válida `AAAA-MM-DD`. `Time` é hora local `HH:mm` ou `HH:mm:ss`. O adaptador conserva `""` nos campos textuais vazios que a interface já usa. Referências opcionais podem ser nulas no banco. Nas escritas comuns, IDs, dono, histórico de etapas e cópia de contexto são controlados pelo servidor.

| Tipo | Campos e relações |
|---|---|
| `Account`, `Identity` | Conta autenticada `{id,name,email}`. Identidade de cliente para listas `{id,name,company}`, todos strings. Uma conta possui vários clientes e exemplos. A empresa e o responsável são campos do mesmo cadastro. |
| `Contact` | `id` e strings `company,name,role,email,phone,location,notes,segment,products,audience,size,digitalPresence,status,nextContact`. Strings opcionais `interests,goals,needs,difficulties`. `nextContact` é Day ou vazio. Distinguir nome do contato e empresa mesmo quando o manual os preenche com o mesmo valor. |
| `Persona`, `Profile` | Zero ou uma persona por cliente, mesmo ID. `{id,store:MapTexto,owner:MapTexto}`, onde `MapTexto = Record<string,string>`. Atuais: loja `improvements,positioning`, responsável `objections`. Legado: loja `audience,needs`, responsável `goals,interests,behavior,challenges,communication,priorities,motivations`. `Profile={contact:Contact,persona:Persona\|null}`. |
| `Conversation`, `NoReplyDay` | Cliente 1:N registros. `{id,contactId,channel,date,time?,message,reply,replyDate?,replyTime?,objections,interests,signal}`. Textos strings, datas Day, horas Time ou ausentes. Resposta sem dia próprio usa `date`. Uma marcação é `{contactId,date}`, única por par. |
| `Event` | Projeção: `{kind:"sent"\|"received"\|"note",date,time,text,recordId,channel,details?:{objections:string,interests:string,signal:string}}` ou `{kind:"no-reply",date,time:""}`. Um registro pode originar dois eventos com o mesmo `recordId`. Incluir details na resposta recebida ou na mensagem sem resposta associada, conforme messageBubble. O editor carrega o registro inteiro pelo ID. |
| `Opportunity` | Cliente 1:N oportunidades. `{id,contactId,title,stage,notes,changes:StageChange[]}`. `StageChange={stage,date:Day}`. Preservar ordem de inserção inclusive em mudanças no mesmo dia. |
| `Example`, `Context` | Forma de `TrainingExample`: campos de Conversation exceto `signal`, mais strings `title,outcome,outcomeDate,notes,sourceId`, `opportunityId?` e `context?`. Vínculos a cliente, conversa e oportunidade podem ficar vazios. `Context={company:MapTexto,owner:MapTexto,personas:{store:MapTexto,owner:MapTexto},history:HistoryItem[],negotiation:StageChange[]}`. `HistoryItem` tem canal, data, mensagem, resposta, data de resposta, objeções, interesses e sinal, sem IDs. |
| `Estimate` | `{client:Identity,score:number,total:number,factors:{label:string,points:number}[],positives:string[],negatives:string[],actions:string[],pending:string,confidence:"Alta"\|"Moderada"\|"Baixa",basis:string,status:string,hasRecentHistory:boolean,lastMessageDate?:Day,reviewedReply?:{text:string,date:Day},method:"heuristic-v1"}`. O detalhe da oportunidade usa o mesmo tipo. |
| `Evaluation` | `{score:number,criteria:{label:string,points:number,detail:string}[],observations:{label:string,detail:string}[],revisions:string[],positiveReplyChance:number,replyChanceBasis:string,method:"heuristic-v1"}`. |
| Coleções e importações | `Page<T>={items:T[],page:number,pageSize:number,total:number}`, páginas iniciam em 1. Onde indicado, `Slice<T>={items:T[],nextCursor:string\|null}`, com cursor opaco e ordem estável. `Batch<T>={rows:{line:number,value:T}[]}`. `Report={valid:number,duplicates:number,invalid:number,inserted:number,rows:{line:number,status:"valid"\|"inserted"\|"duplicate"\|"invalid",id?:Id,reason?:string}[]}`. Preservar os números físicos do arquivo no relatório. |

**Vocabulário persistido.** Relacionamento: Ativo, Prospect, Inativo. Porte: MEI, Micro, Pequeno, Médio, Grande. Presença digital: Sem presença digital, Redes sociais, Site próprio, Site e redes sociais, Outra. Canal: WhatsApp, E-mail, Ligação, Reunião, Observação, Outro. Sinal: Sem sinal explícito, Interesse inicial, Solicitou proposta, Discutiu condições. Resultado: Sem resultado, Compra realizada, Negociação perdida. Etapas em ordem de exibição: Prospecção, Contato, Negociação, Proposta, Venda concluída, Venda perdida. As duas últimas encerram uma oportunidade.

**Convenções transversais para cada tarefa.**

- JSON em UTF-8, `credentials:"include"`, origem permitida em mutações e respostas privadas com `Cache-Control: no-store`. O servidor resolve a conta pelo cookie e aplica esse escopo também a joins, totais, buscas, lotes e objetos desvinculados. A UI nunca envia `accountId` para escolher um dono.
- Erro do CRM: `{code:string,message:string,fields?:Record<string,string>}`. Usar 400 para sintaxe/parâmetro inválido, 401 para sessão ausente/expirada, 403 para origem recusada, 404 para recurso ausente ou de outra conta, 409 para conflito de estado, 413 para limite de corpo, 415 para mídia, 422 para campos inválidos e 503 para indisponibilidade. 429 quando houver limitação. Os erros específicos abaixo complementam essa lista.
- Listagens retornam 200 com coleção vazia. Na primeira leitura, apresentar carregamento. Durante atualização, manter a última leitura válida identificada como tal. Exibir falha com nova tentativa, separada de “nenhum registro”. Em gravações, bloquear envio duplo, manter os valores e o foco em caso de erro, indicar o campo e só confirmar depois da persistência. Em 401 de uma rota protegida, limpar dados privados em memória e seguir o fluxo de sessão. No login, credenciais inválidas mantêm o usuário no formulário.
- Proposta para concorrência: recursos editáveis devolvem uma revisão opaca em `ETag` individual. O adaptador envia `If-Match` em edições/exclusões baseadas em leitura. Revisão desatualizada retorna 412 e permite recarregar antes de reaplicar. POSTs de criação/lote da nova API aceitam `Idempotency-Key` por conta/operação: repetir a mesma entrada devolve o mesmo resultado, reutilizar a chave com conteúdo diferente retorna 409. Preservar os clientes já existentes do POST legado.
- Datas civis, janelas de análise e “hoje” devem concordar entre chat, gráfico e agente. Proposta: transmitir o fuso IANA do navegador em `X-Time-Zone` nas operações dependentes de calendário e calcular o instante atual no servidor. Hora ausente é informação desconhecida. Definir na TASK-002 o padrão para chamadas sem fuso, limites de lote/página e chaves de desempate estáveis.
- Busca textual do cadastro: normalização de `searchable` (NFD, remoção de diacríticos, minúsculas e trim), substring sobre `name,company,role,segment,email,phone,location,products,audience,digitalPresence,interests,goals,needs,difficulties`. Manter as diferenças entre essa busca, a busca do diretório e a deduplicação de e-mail do CSV.

## Divergências e decisões pendentes

| Evidência | Encaminhamento |
|---|---|
| O modal exige apenas empresa. O POST plano exige também meio de contato, produtos, presença digital e os cinco textos de abordagem. Aceita somente chaves conhecidas. O CSV e o legado aceitam dados parciais, nomes distintos e até URLs como presença digital. | TASK-002 define a política por origem. A proposta preserva o POST existente e usa um contrato de perfil compatível com o formulário e com o acervo. TASK-003 lê também os clientes já criptografados. |
| As chaves locais pertencem ao navegador e não identificam a conta. Uma base vazia pode significar conta nova, leitura falha ou armazenamento corrompido. | TASK-024 trata recuperação identificada e voluntária. TASK-004 e TASK-026 separam erro de leitura de base vazia e removem a gravação comercial implícita em memória. |
| Exclusão de cliente preserva exemplos e o texto capturado, que pode identificar pessoas. As fontes não definem prazo de retenção, expurgo ou titularidade compartilhada. | TASK-017 explicita o efeito no diálogo e requer decisão de retenção antes de liberar exclusões reais. A unidade de acesso observada é a conta. |
| “Treinamento” é um hash legado. A tela exibe estimativas. Existem handlers para exemplo manual, captura de conversa e exclusão de exemplo, sem controles equivalentes identificados nas telas. | TASK-015/016 cobrem dados, editor e entradas realmente expostas. Manter as demais ações disponíveis apenas conforme decisão de produto. |
| Estimativas, interpretação de persona e avaliador usam regras do backend. O playground ONNX global foi removido. | TASK-018–020 descrevem cálculos reproduzíveis sobre dados reais com identificação da simulação. Qualquer modelo comercial futuro exige definição do alvo, dados autorizados e validação própria. |
| O README da raiz orienta configurar duas chaves de autenticação. A inicialização atual também exige a chave de clientes. O CORS permite apenas GET/POST. Consultas sobre o conteúdo cifrado não podem presumir campos disponíveis para SQL textual. | TASK-001, 003 e 026 alinham configuração, consultas e documentação antes da troca definitiva. |

## Ordem de execução

Os IDs seguem ordem topológica. As dependências indicam pré-requisitos diretos. Após a fundação, clientes, conversas e funil podem avançar em paralelo conforme os IDs indicados. Cada tarefa termina na sua própria evidência de aceite. Os testes descritos são trabalho futuro.

## TASK-001 — Preservar autenticação e aplicar autorização comum ao CRM

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** Nenhuma.
- **Descrição:** Reutilizar sessão, política de origem e armazenamento de contas já existentes nas novas rotas. Corrigir o preflight para os métodos realmente integrados.
- **Regras de negócio:** Preservar cadastro não enumerável, credenciais inválidas indistinguíveis, expiração de oito horas, revogação, Argon2id e cookie HttpOnly/Secure em cloud. Verificar propriedade inclusive dos IDs relacionados e durante a gravação. Manter limites de tentativas e evitar textos pessoais nos logs.
- **Resultado esperado:** Cada conta obtém somente seus próprios dados, usando o login atual.
- **Contrato com o Frontend:**
  - `POST /auth/register {name,email,password} → 202 registration_received`, `POST /auth/login {email,password} → 200 signed_in`, `GET /auth/session → 200 {account:Account}`, `POST /auth/logout → 200 signed_out`. Respostas por código incluem mensagem. 401 invalid_credentials/session_expired conforme rota. Preservar 400/403/413/415/422/429/503 e 8 KiB em auth. Permitir preflight dos novos métodos e cabeçalhos e expor ETag às origens autorizadas.
  - Integrar `auth-api.ts`, `auth-form.ts`, `crm-session.ts` e `Backend/src/auth`. Após registro, autenticar e confirmar a sessão antes de abrir CRM. Preservar formulário em falha, carregamento da sessão e nova tentativa. Conta autenticada pode não ter registros. Em 401 de sessão, o guard usa /?sessao=expirada; indisponibilidade permite tentar novamente.
- **Testes esperados:**
  - [ ] Sucesso — Cadastrar, entrar, consultar perfil e sair revoga o cookie.
  - [ ] Falha — Cookie expirado, origem recusada e ID de outra conta não dão acesso.
  - [ ] Validação de dados — Nome aparado 2–100, e-mail até 254 bytes com IDNA, senha exata 8–128 caracteres Unicode, confirmação só no navegador.
  - [ ] Casos de borda — Registro repetido recebe 202 sem alterar senha. E-mails com pontos ou + distintos permanecem distintos.
  - [ ] Compatibilidade com o Frontend — Proxy e origem HTTPS separada suportam cookie, preflight, recarga e retorno pelo histórico.
- **Critérios de aceite:**
  - [ ] Duas sessões independentes não leem, alteram nem enumeram objetos uma da outra.
  - [ ] Os testes de autenticação existentes continuam atendidos e cada família de rotas privadas tem teste de isolamento.

## TASK-002 — Fixar contratos de escrita, calendário e compatibilidade

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** Nenhuma.
- **Descrição:** Publicar esquemas compartilhados e exemplos de ida e volta para modal, importação, dados SQL preexistentes e armazenamento histórico. Esta tarefa resolve as divergências antes de criar rotas.
- **Regras de negócio:** Proposta: manter intacto o POST plano estrito e oferecer perfil comercial em rota própria. No manual, empresa aparada é obrigatória, nome acompanha a empresa salvo nome histórico distinto, status inicial Prospect, campos opcionais podem ser vazios. Registrar critérios de validação diferentes para dados novos e valores herdados. Definir limites por campo, fuso padrão, lote, paginação e repetição.
- **Resultado esperado:** Backend e Frontend têm um contrato verificável por canal de entrada.
- **Contrato com o Frontend:**
  - Atual: `POST /clients` recebe strings company,email,phone,status,notes,segment,size,products,digitalPresence,difficulties,improvements,positioning,objections,needs → 201 {id}`. Sem campos novos, limite 128 KiB. Proposta do modal: `POST /client-profiles {contact,persona?} → 201 Profile`. Tradução explícita: improvements/positioning → persona.store, objections → persona.owner, difficulties/needs → contact. Campos e protocolos comuns estão acima.
  - Referências: `forms.ts:contactFields/readContactFields`, `contact-csv.ts`, `model.ts`, `auth/clients.rs`. Especificar 422 com caminhos de campo que levam à aba correta. O modal aceita cliente sem persona. Nenhum indicador de rede é necessário para consultar o esquema.
- **Testes esperados:**
  - [ ] Sucesso — Validar um payload completo aceito pelo contrato atual e um mínimo do novo.
  - [ ] Falha — Recusar chave desconhecida no POST estrito e empresa em branco nos dois.
  - [ ] Validação de dados — Registrar e exemplificar limites de texto, e-mail, telefone, enum e regras por origem.
  - [ ] Casos de borda — Dar round-trip em nome distinto, URL histórica, data bissexta e hora omitida.
  - [ ] Compatibilidade com o Frontend — Converter um payload de cada origem em Profile consumível sem preencher dados fictícios.
- **Critérios de aceite:**
  - [ ] Há exemplos válidos e inválidos com status/resposta para manual, CSV e legado.
  - [ ] As decisões pendentes sobre campos, datas, limites e controle de concorrência estão registradas e refletidas nos esquemas dos dois lados.

## TASK-003 — Persistir o domínio comercial e ler clientes já cadastrados

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-001, TASK-002.
- **Descrição:** Evoluir as migrações idempotentes após 004 e o acesso local/cloud. Implementar dados relacionais de propriedade e identidade, conteúdo comercial protegido e índices para as consultas previstas.
- **Regras de negócio:** Reaproveitar crm_clients e decifrar payloads AES-256-GCM com o AAD original conta+cliente. Mapear registros planos para Profile preservando IDs. Modelar persona 0..1, conversas, marcações únicas, oportunidades, mudanças ordenadas, exemplos com vínculos opcionais e contexto. Usar transações e relações que impeçam cruzar contas. Garantir leitura após escrita na nuvem.
- **Resultado esperado:** Registros sobrevivem a reinícios e são consultáveis por conta nos dois modos.
- **Contrato com o Frontend:**
  - Camada interna, sem rota adicional. Entrada: registros 004 e DTOs do catálogo. Saída: domínio tipado para as rotas. Falha de decifragem ou banco chega como erro de serviço, nunca como lista vazia. Proteger conteúdo também de conversas, perfis e snapshots. Planejar busca por conta, índices de relações/datas e estratégia para substrings sobre texto protegido.
  - Integra `Backend/migrations`, `auth/store.rs`, `auth/store/remote.rs`, `database.rs` e coleções de `store.ts`. UI aguarda o endpoint consumidor e distingue zero registros de indisponibilidade.
- **Testes esperados:**
  - [ ] Sucesso — Migrar base vazia e base com cadastro do POST real, conservando ID e conteúdo.
  - [ ] Falha — Chave incompatível ou falha a meio da transação produz erro sem gravação parcial.
  - [ ] Validação de dados — Recusar FK de outro dono, par de marcação duplicado e ordem de etapa inconsistente.
  - [ ] Casos de borda — Reaplicar migração sem duplicar persona ou alterar vínculos nulos.
  - [ ] Compatibilidade com o Frontend — Ler a mesma fixture em modo local e no caminho SQL cloud produz o mesmo Profile.
- **Critérios de aceite:**
  - [ ] Migração é retomável, dados existentes continuam legíveis e as duas conexões preservam atomicidade.
  - [ ] Consultas por dono, cliente, data e etapa têm planos verificados em uma base de referência, sem expor texto sensível em logs ou novos índices sem justificativa.

## TASK-004 — Conectar o shell a um cliente HTTP do CRM

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-001, TASK-002.
- **Descrição:** Trocar a premissa síncrona de initializeCrm por leitura por tela e comandos assíncronos, reaproveitando a configuração de auth. Conectar os consumidores conforme as tarefas seguintes liberarem os endpoints.
- **Regras de negócio:** Sessão confirmada precede leituras. Não carregar CrmData inteiro, não misturar cache de contas e ignorar respostas de rota/cliente já abandonado. Invalidar as projeções afetadas por mutações. Repetir escrita ambígua somente com a mesma chave de operação.
- **Resultado esperado:** O usuário sabe se a operação está em andamento, falhou ou foi confirmada.
- **Contrato com o Frontend:**
  - Adaptador sobre rotas deste documento, sem rota própria. Entrada: método, caminho, query, DTO e revisão quando aplicável. Saída: DTO validado, vazio/204 ou erro comum. Reusar `PUBLIC_API_URL`, proxy `/api`, credentials e tratamento de timeout; distinguir resposta inválida de dados ausentes.
  - Integra `app.ts:render/submitRecord/notify`, `CrmShell.astro`, `util/auth-api.ts`, `util/crm-session.ts` e `astro.config.mjs`. Preservar rascunho, abas, filtro, foco, diálogo e rolagem conforme a tela. Limpar memória ao sair, revalidar em pageshow e tratar 401 pelo fluxo de sessão expirada.
- **Testes esperados:**
  - [ ] Sucesso — Uma ação atualiza o dado real e só então mostra sucesso.
  - [ ] Falha — Timeout, rede fora, 503 e JSON inesperado permitem recuperar a tela sem falso sucesso.
  - [ ] Validação de dados — Rejeitar resposta com shape incompatível e ligar fields ao campo visível.
  - [ ] Casos de borda — Atrasar uma resposta e trocar de conta/rota não repinta dados anteriores.
  - [ ] Compatibilidade com o Frontend — Carga inicial, recarga, zero itens, duplo clique e erro de campo ficam distinguíveis no shell.
- **Critérios de aceite:**
  - [ ] O adaptador atende consulta, criação e atualização concorrente com fixtures do contrato.
  - [ ] Falha de rede nunca aciona saveData como confirmação ou gravação comercial de contingência.

## TASK-005 — Cadastrar, editar e consultar o perfil de cliente

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-003, TASK-004.
- **Descrição:** Integrar o modal manual, a identidade e os dados comerciais da ficha em uma unidade de gravação com a persona.
- **Regras de negócio:** Manter os campos ocultos e chaves históricas durante edição parcial. Somente criar persona quando houver informação ou perfil preexistente. Reaproveitar mapeamento e validação aprovados na TASK-002; não impor a regra de duplicidade de importação ao cadastro manual.
- **Resultado esperado:** Cliente cadastrado em uma aba do navegador aparece após recarga em outra e pode ser editado sem perder histórico.
- **Contrato com o Frontend:**
  - `POST /client-profiles {contact:campos de Contact sem id,persona?:{store,owner}} → 201 Profile`; `GET /client-profiles/{id} → 200 Profile`; `PATCH /client-profiles/{id} {contact?:campos alterados,persona?:mapas parciais} → 200 Profile`. Campo omitido mantém valor, vazio explícito limpa o campo editável. 404/412/422/503.
  - Substitui `app.ts:editContact` e upsert local. Integra `forms.ts` e `views.ts:clientDetail/clientInfo`. Selecionar a aba do erro, reter dados enquanto salva. ID removido exibe “Cliente indisponível”, persona ausente mantém a ficha utilizável.
- **Testes esperados:**
  - [ ] Sucesso — Criar com empresa e depois salvar abordagem nos três grupos do formulário.
  - [ ] Falha — Simular falha salvando persona e verificar rollback do contato.
  - [ ] Validação de dados — Validar campos por origem e rejeitar ID/dono no corpo.
  - [ ] Casos de borda — Renomear a empresa preserva nome pessoal distinto, atributos legados e lembrete.
  - [ ] Compatibilidade com o Frontend — Reabrir Geral e Info após recarga reproduz o perfil retornado, inclusive campos vazios.
- **Critérios de aceite:**
  - [ ] Um único envio confirma os dados das três abas e retorna o ID definitivo.
  - [ ] Atualização concorrente sinaliza conflito antes de sobrescrever edição anterior.

## TASK-006 — Listar, filtrar e selecionar clientes

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-005.
- **Descrição:** Fornecer a tabela paginada, opções de filtro e identidades para seletores usados no funil, avaliador e editor de exemplo.
- **Regras de negócio:** Manter ordem local observável (novos primeiro, editar não reposiciona), filtros exatos de status e segmento, busca compartilhada e oito registros por página na tabela. Segmentos únicos não vazios com ordenação pt-BR sobre a conta inteira.
- **Resultado esperado:** Filtros e seletores encontram clientes fora da página visível.
- **Contrato com o Frontend:**
  - `GET /clients?q&status&segment&page&pageSize → 200 Page<Identity + {segment,status}>`; `GET /clients/facets → 200 {segments:string[],statuses:string[]}` com valores presentes. Seletor consome páginas até a seleção, com GET de perfil para o ID atual. O parâmetro pending será incorporado na TASK-010. 400 em paginação inválida.
  - Integra `views.ts:clientList/clientRows`, `forms.ts:clientPicker/clientOptions` e filtros em `app.ts`. Reiniciar página ao filtrar, ajustar à última após exclusão; distinguir base vazia, filtro sem resultado e erro de consulta.
- **Testes esperados:**
  - [ ] Sucesso — Consultar 9 clientes em duas páginas e selecionar o nono em um formulário.
  - [ ] Falha — Uma falha de página oferece repetição mantendo os filtros.
  - [ ] Validação de dados — Busca por palavra acentuada, cargo ou produto respeita a lista de campos compartilhada.
  - [ ] Casos de borda — Segmentos vazios não viram opção e excluir o último item da página ajusta a navegação.
  - [ ] Compatibilidade com o Frontend — Contagem, botões de página, subtítulo e seleção por ID coincidem com a tabela atual.
- **Critérios de aceite:**
  - [ ] total é calculado após os filtros e antes da paginação.
  - [ ] Uma pesquisa nunca exige baixar todas as fichas nem descriptografar dados de outras contas.

## TASK-007 — Gravar conversas, mensagens manuais e lembretes

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-005.
- **Descrição:** Persistir tanto o formulário de interação quanto o compositor e a edição de mensagem. Expor agendamento isolado para o agente.
- **Regras de negócio:** Exigir mensagem/anotação ou resposta, canal e sinal válidos, datas reais até hoje e resposta em dia igual ou posterior. Resposta sem dia usa o da interação. Aceitar só resposta. Registro do chat distingue Você/cliente e grava WhatsApp manualmente. Edição simples pode mudar direção/canal. Preservar metadados e horas dos lados mantidos em data inalterada. Edição de conversa não limpa lembrete.
- **Resultado esperado:** Mensagens e próximo contato estão disponíveis em qualquer sessão autorizada sem acionar envio a WhatsApp ou e-mail.
- **Contrato com o Frontend:**
  - `POST /clients/{id}/conversations {record:Conversation sem ids,nextContact?:Day|""} → 201 Conversation`; `GET/PATCH /conversations/{id} → 200 Conversation` (PATCH recebe campos editados); `PATCH /clients/{id}/reminder {nextContact:Day|""} → 200 {nextContact}`. Na inclusão via modal, data explícita substitui e vazio retira o lembrete na mesma transação. Compositor omite o campo. 404/412/422.
  - Substitui `editConversation,editChatMessage,submitChatComposer,storeChatMessage` em `app.ts` e `forms.ts`. Manter rascunho/direção enquanto salva e após erro. Ausência de conversa permite o primeiro registro. Usar registro completo para par, anotação ou registro sem hora.
- **Testes esperados:**
  - [ ] Sucesso — Gravar enviada com resposta posterior e atualizar lembrete no mesmo envio.
  - [ ] Falha — Falha no lembrete faz rollback do registro. Recusar data/hora futura conforme precisão da UI.
  - [ ] Validação de dados — Recusar textos vazios dos dois lados, data impossível e resposta anterior.
  - [ ] Casos de borda — Editar um lado único com segundos e um par sem horário sem perder metadados.
  - [ ] Compatibilidade com o Frontend — Ao reabrir o editor correto, remetente, canal, texto, data e próximo contato correspondem à gravação.
- **Critérios de aceite:**
  - [ ] Dados do chat e formulário persistem com ID estável e sem duplicação em repetição.
  - [ ] Limpar explicitamente um lembrete difere de omitir a propriedade na escrita.

## TASK-008 — Manter marcações de dia sem resposta

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-007.
- **Descrição:** Persistir marcação diária, remoção confirmada e reconciliação com respostas de qualquer origem.
- **Regras de negócio:** Um par cliente/dia só pode ocorrer uma vez, inclusive sem mensagem enviada anterior. Proibir dias futuros e dias com resposta efetiva. Inserir ou editar resposta remove a marcação do dia em transação. Mover/apagar a resposta não recria uma marcação antiga.
- **Resultado esperado:** Histórico e pendências deixam de depender de dois arrays alterados separadamente.
- **Contrato com o Frontend:**
  - `POST /clients/{id}/no-reply-days {date:Day} → 201 NoReplyDay`; `DELETE /clients/{id}/no-reply-days/{date} → 204`. 409 para já marcado ou respondido, 422 para data, 404 para ausência. Em gravação de conversa, indicar remoção no cabeçalho proposto `X-No-Reply-Removed: true` e expô-lo no CORS para o aviso existente.
  - Integra `app.ts:markNoReply/deleteNoReply`, `store.ts:upsertConversation/removeNoReplyDay` e filtro de dia. Bloquear enquanto grava, manter data no erro e usar mensagem específica por conflito. Histórico sem marcações é válido.
- **Testes esperados:**
  - [ ] Sucesso — Marcar um dia e removê-lo pela confirmação.
  - [ ] Falha — Marcar o mesmo dia duas vezes e marcar dia já respondido retornam conflito.
  - [ ] Validação de dados — Data bissexta válida e data futura têm resultados distintos.
  - [ ] Casos de borda — Marcação e resposta concorrentes jamais deixam as duas presentes.
  - [ ] Compatibilidade com o Frontend — Adicionar uma resposta ao dia marcado remove o evento e informa o motivo no chat.
- **Critérios de aceite:**
  - [ ] A mesma regra transacional é reutilizável por formulário, edição e importação.
  - [ ] Dois clientes podem ter marcações distintas na mesma data.

## TASK-009 — Consultar diretório, linha do tempo e histórico de interações

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-006, TASK-008.
- **Descrição:** Servir três projeções distintas para o chat, a ficha e as consultas por registro do agente. Resolver a prévia do diretório sem uma requisição por cliente.
- **Regras de negócio:** Diretório inclui clientes sem eventos, filtra por nome/empresa e ordena por data/hora do último evento e nome pt-BR. Na linha do tempo, ordenar por dia e hora crescentes, hora ausente no fim do dia e empate estável. Mensagem em Observação vira nota, resposta vira recebida mesmo nesse canal. Marca diária é evento próprio. “Interação” do agente conta registros e usa data/hora efetiva da resposta.
- **Resultado esperado:** Chat, ficha e avaliador reutilizam os mesmos fatos com seleção e ordenação próprias.
- **Contrato com o Frontend:**
  - `GET /inbox?q&cursor → Slice<{client:Identity,lastEvent:{kind,date,time,preview:string}|null}>`; `GET /clients/{id}/events?date&kinds&order&cursor → Slice<Event> + {daysWithoutReply:number|null}`; `GET /clients/{id}/conversations?page&pageSize → Page<Conversation>` por data efetiva decrescente. Sucesso 200, filtro inválido 400, cliente ausente 404. Prévia compacta espaços e limita texto a 100 caracteres conforme o diretório.
  - Integra `conversation-view.ts`, `conversation-history.ts`, `views.ts:clientMessageLog/evaluationHistory` e `app.ts:filterChatDate`. Chat cronológico, ficha somente sent/received recentes primeiro, avaliador todos em ordem inversa. Separar sem clientes, nenhum selecionado, conversa vazia, filtro por dia vazio e erro. Preservar posição e recuperar páginas anteriores. O indicador de dias sem resposta usa o histórico completo mesmo com filtro por dia ou paginação.
- **Testes esperados:**
  - [ ] Sucesso — Exibir envio e resposta com o mesmo recordId em dias distintos e abrir o editor correto.
  - [ ] Falha — Falha ao buscar a próxima página mantém eventos já visíveis.
  - [ ] Validação de dados — Validar dia, kinds e sentido de ordenação permitidos.
  - [ ] Casos de borda — Dois eventos sem hora no mesmo dia não mudam de ordem entre consultas paginadas.
  - [ ] Compatibilidade com o Frontend — As três superfícies exibem os mesmos fatos com seus filtros e sentidos de leitura.
- **Critérios de aceite:**
  - [ ] Clientes sem histórico continuam selecionáveis e têm prévia vazia.
  - [ ] Paginar não duplica nem pula eventos de um registro pareado.

## TASK-010 — Calcular pendências e aplicar o filtro de acompanhamento

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-006, TASK-009.
- **Descrição:** Implementar a regra de retorno uma vez para tabela de clientes, agente e análise de conversão.
- **Regras de negócio:** Inativo nunca fica pendente. Data agendada até hoje tem precedência; agendamento futuro suprime as demais pendências. Sem agendamento, sinalizar espera a partir de três dias ou com marca recente posterior ao último dia respondido. Sem trocas, sinalizar primeiro contato quando não houver espera prioritária. Contar do primeiro envio ou marca posterior à última resposta, excluir notas e futuro. No mesmo dia, só inferir envio posterior quando as duas horas permitem.
- **Resultado esperado:** Filtro retorna clientes realmente acionáveis para o calendário da sessão.
- **Contrato com o Frontend:**
  - Acrescentar `pending=true` a `GET /clients` da TASK-006 e `pending:string` à projeção quando solicitada. 200 Page com total filtrado, 400 em booleano inválido. A mesma função alimenta Estimate. Texto vazio significa sem pendência.
  - Integra `assess` em `intelligence.ts`, `daysWithoutReply`, filtro Atividades de `views.ts` e comando pendentes. Carregar ao trocar filtro, preservar seleção em erro e mostrar lista vazia quando todos estiverem em dia.
- **Testes esperados:**
  - [ ] Sucesso — Cliente sem trocas e retorno vencido aparecem pelos motivos correspondentes.
  - [ ] Falha — Sessão de outra conta não vê pendências ou totais alheios.
  - [ ] Validação de dados — Validar limite entre dois e três dias e janela da marca recente.
  - [ ] Casos de borda — Testar inativo com retorno vencido, retorno futuro com espera, nota isolada e resposta sem hora.
  - [ ] Compatibilidade com o Frontend — Agente e tabela produzem os mesmos IDs para “contatos pendentes”.
- **Critérios de aceite:**
  - [ ] Fixtures com relógio fixo cobrem precedência, mesma data e virada de mês.
  - [ ] Paginação e total consideram a pendência antes de fatiar a lista.

## TASK-011 — Criar, editar e consultar oportunidades

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-005, TASK-006.
- **Descrição:** Persistir oportunidades e fornecer quadro do funil e cartões da ficha com identidade do cliente, contagens e histórico de etapas.
- **Regras de negócio:** Exigir cliente da conta, título até 200 e notas até 4000. Aceitar várias oportunidades para o mesmo cliente. Inicializar histórico com etapa escolhida e data local de criação; padrão Prospecção. Nos cartões da ficha, mostrar histórico em ordem inversa. Etapas vazias permanecem visíveis no funil.
- **Resultado esperado:** Uma oportunidade criada pelo topo ou pelo botão de coluna aparece na ficha e na coluna correspondente.
- **Contrato com o Frontend:**
  - `POST /opportunities {contactId,title,stage,notes} → 201 Opportunity`; `GET /opportunities/{id} → 200 Opportunity`; `GET /opportunities?q&contactId&stage&cursor → 200 {items:(Opportunity + {client:Identity})[],counts:Record<Stage,number>,nextCursor:string|null}`. Busca por contactMatches ou substring em título/notas. 404/412/422. Alteração de etapa/dono pelo PATCH usa as regras da TASK-012. Implementar nesta tarefa o PATCH para título/notas; habilitar campos stage/contactId com a TASK-012.
  - Integra `opportunityFields`, `app.ts:editOpportunity`, `views.ts:pipelineRows/opportunityCard/clientOverview`. Distinguir base sem clientes, coluna vazia e busca sem correspondência. Marcar cartões em carregamento sem apresentar zeros por erro.
- **Testes esperados:**
  - [ ] Sucesso — Cadastrar duas oportunidades do mesmo cliente em etapas diferentes.
  - [ ] Falha — Cliente inexistente/estrangeiro impede criação.
  - [ ] Validação de dados — Recusar título em branco ou etapa fora do catálogo.
  - [ ] Casos de borda — Uma coluna vazia e ficha sem oportunidades continuam acessíveis.
  - [ ] Compatibilidade com o Frontend — Contagens, busca por nota e data “etapa atual desde” concordam com o quadro.
- **Critérios de aceite:**
  - [ ] A criação grava oportunidade e primeira mudança juntas.
  - [ ] Os seis totais respeitam busca e conta, inclusive quando os itens estão paginados.

## TASK-012 — Mover etapa e reatribuir oportunidade

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-011.
- **Descrição:** Integrar seletor, arraste e edição com um único serviço de transição. Tratar reatribuição do cliente como mudança de vínculo.
- **Regras de negócio:** Permitir saltos, fechamento e reabertura. Mover para a mesma etapa não acrescenta evento. Mudanças no mesmo dia mantêm sequência. Trocar cliente reinicia histórico na etapa escolhida em hoje e desvincula a oportunidade de exemplos antigos preservando os demais campos.
- **Resultado esperado:** O quadro, a ficha e os fechamentos passam a refletir o mesmo estado confirmado.
- **Contrato com o Frontend:**
  - `PATCH /opportunities/{id} {stage?,contactId?,title?,notes?} → 200 Opportunity` e nova revisão. Ações de arraste/seletor enviam apenas stage. 404/412/422. A ordem em changes é a ordem de gravação, não uma ordenação alfabética das etapas. A revisão individual pode ser obtida antes de iniciar arraste/edição ou entregue como campo revision do cartão para o If-Match.
  - Substitui `moveOpportunity` e `app.ts:updateStage/editOpportunity`. Enquanto aguarda, impedir segundo movimento conflitante. Em erro restaurar posição e foco no seletor; quando a coluna perde seu último cartão, apresentar estado vazio.
- **Testes esperados:**
  - [ ] Sucesso — Mover, fechar e reabrir mantém o histórico das três alterações.
  - [ ] Falha — Revisão desatualizada não acrescenta mudança nem move cartão.
  - [ ] Validação de dados — Recusar etapa ou cliente inválidos antes de alterar dados.
  - [ ] Casos de borda — Repetir etapa e depois reatribuir no mesmo dia gera só o novo histórico previsto.
  - [ ] Compatibilidade com o Frontend — Teclado e arraste produzem o mesmo cartão, contagem e data.
- **Critérios de aceite:**
  - [ ] Histórico, vínculo com exemplos e etapa são atualizados na mesma transação.
  - [ ] Após recarga, cards abertos e encerrados mostram as ações correspondentes.

## TASK-013 — Importar clientes e personas por CSV

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-005, TASK-006.
- **Descrição:** Manter leitura do arquivo e mapeamento de colunas no navegador. Validar, deduplicar e persistir na conta com prévia e confirmação de lote.
- **Regras de negócio:** Usar aliases de contact-csv.ts, empresa obrigatória, colunas de empresa/nome distintas, sobrenome composto quando aplicável, status normalizado ou Prospect, data ISO/DD/MM/AAAA válida. Duplicata no lote ou acervo por e-mail não vazio aparado em minúsculas OU par nome/empresa normalizado. Campo livre histórico de porte/presença segue TASK-002. Preservar campos importados inclusive persona opcional.
- **Resultado esperado:** A prévia informa válidos, duplicados e problemas por linha e permite importar apenas os válidos.
- **Contrato com o Frontend:**
  - `POST /clients/imports?mode=preview|commit` com `Batch<{contact:Contact sem id,persona?:{store,owner}}>` → 200 Report. Prévia não grava. Revalidar contra a base no commit, contabilizar concorrência, manter sequência das linhas aceitas. 400 mapeamento/envelope, 413 lote excedido, 422 modo/dados inválidos conforme o nível do erro. Falha de infraestrutura não confirma lote parcial.
  - Integra `csv.ts`, `contact-csv.ts`, `contact-import.ts`, `app.ts:importContacts`. Manter BOM UTF-8/UTF-16 LE/BE, fallback Windows-1252, separadores vírgula/ponto e vírgula/tab, diretiva sep=, aspas duplas e quebra dentro da célula. Mesclar erros locais e remotos por linha física. Mostrar até cinco válidos e vinte erros na prévia; vazio desabilita confirmação. Troca de arquivo invalida a leitura anterior.
- **Testes esperados:**
  - [ ] Sucesso — Arquivo misto importa somente válidos e vincula cada persona ao ID correto.
  - [ ] Falha — Falha de commit após prévia permite retomar sem duplicar.
  - [ ] Validação de dados — Cobrir colunas irregulares, empresa vazia, e-mail, data e status inválidos.
  - [ ] Casos de borda — Dois lotes concorrentes, CSV com cabeçalho apenas, aspas escapadas, multiline e duplicata por apenas uma das chaves.
  - [ ] Compatibilidade com o Frontend — Confirmar redefine filtros, abre Clientes e exibe a contagem realmente inserida.
- **Critérios de aceite:**
  - [ ] A soma de inseridos/duplicados/inválidos explica as linhas de dados no resultado final.
  - [ ] A prévia não depende de baixar todos os contatos nem muda o acervo.

## TASK-014 — Importar histórico de um cliente por CSV

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-008, TASK-009.
- **Descrição:** Converter linhas mapeadas em registros de mensagem vinculados ao cliente selecionado e reconciliá-las com o histórico real.
- **Regras de negócio:** Exigir data, tipo e mensagem; hora e canal opcionais. Reconhecer aliases de direção, normalizar canal com padrão WhatsApp e recusar Observação neste fluxo. Validar dia/hora até o minuto atual, aceitar segundos conforme o parser. Duplicar se data, hora canônica, direção, texto aparado com LF e canal coincidirem no cliente, inclusive com metade de um registro pareado.
- **Resultado esperado:** Importação preserva cronologia, mensagens recebidas e remoção de marcas de ausência de resposta.
- **Contrato com o Frontend:**
  - `POST /clients/{id}/conversation-imports?mode=preview|commit` com `Batch<{date:Day,time?:Time,kind:"sent"|"received",text:string,channel:string}>` → 200 Report. Usar o envelope de lote, os limites, a numeração das linhas de origem e a semântica de repetição definidos no catálogo comum. 404 cliente, 413 lote, 422 contrato de lote inválido. Erros individuais retornam 200 com status invalid no Report.
  - Integra `conversation-import.ts`, `csv.ts`, `app.ts:importConversations`. Preservar modelo CSV baixável, seleção do arquivo, mapeamento, prévia, erro de parsing e confirmação desabilitada sem mensagens aceitas. Após sucesso, atualizar diretório e timeline do cliente.
- **Testes esperados:**
  - [ ] Sucesso — Importar uma enviada e uma recebida remove apenas a marca do dia respondido.
  - [ ] Falha — Troca de cliente, sessão expirada ou falha transacional não insere no cliente errado.
  - [ ] Validação de dados — Recusar texto vazio, direção desconhecida, canal de anotação e data impossível.
  - [ ] Casos de borda — Segundos zero/equivalentes, quebras CRLF e duplicata já presente em par geram contagem correta.
  - [ ] Compatibilidade com o Frontend — Prévia e chat após confirmação mostram dia, remetente, canal e quantidade corretos.
- **Critérios de aceite:**
  - [ ] Reimportar o mesmo arquivo deixa o total do cliente inalterado.
  - [ ] Conflitos de marcação/resposta são resolvidos também em importação concorrente.

## TASK-015 — Persistir edição e consulta de exemplos comerciais

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-003, TASK-004, TASK-007, TASK-011.
- **Descrição:** Implementar o ciclo de vida do exemplo que o editor abre pelo hash ou pela busca, inclusive exemplos antigos sem cliente vinculado.
- **Regras de negócio:** Título e texto de interação/contexto ou resposta obrigatórios. Em ganho/perda, resultado tem data entre a última interação efetiva e hoje. Sem resultado limpa outcomeDate. Validar consistência entre cliente, conversa e oportunidade. Ao editar o cliente, retirar referências que passaram a pertencer a outro. Snapshot é gerenciado pela TASK-016.
- **Resultado esperado:** Exemplo permanece editável e pesquisável independentemente da sessão ou do vínculo atual.
- **Contrato com o Frontend:**
  - `GET /examples/{id} → 200 Example`; `POST /examples {campos editáveis de Example,sourceId?,opportunityId?} → 201 Example`; `PATCH /examples/{id} {campos alterados} → 200 Example`; `DELETE /examples/{id} → 204`. Campo context não é editável pelo consumidor normal. 404/409/412/422. A captura usa o mesmo serviço na TASK-016.
  - Integra `forms.ts:trainingFields/readExample`, `app.ts:editExample/confirmDelete/routeChanged`. Abrir modal para ID válido, informar ID removido em link antigo; manter texto em falha. `#treinamento` continua mostrando estimativas. Os handlers sem botão não exigem criar um catálogo novo.
- **Testes esperados:**
  - [ ] Sucesso — Salvar e editar exemplo vinculado e consultar exemplo sem vínculo.
  - [ ] Falha — IDs estrangeiros não podem ser anexados nem consultados.
  - [ ] Validação de dados — Validar título, texto, outcome e cronologia incluindo resposta posterior ao envio.
  - [ ] Casos de borda — Mudar resultado para Sem resultado limpa data, sem apagar o texto.
  - [ ] Compatibilidade com o Frontend — Resultado de busca abre o editor certo e preserva campos, inclusive após recarga.
- **Critérios de aceite:**
  - [ ] Objetos persistem com dono próprio e exclusão de exemplo só afeta esse exemplo.
  - [ ] Entradas acessíveis, handlers latentes e decisão sobre sua exposição estão discriminados no contrato.

## TASK-016 — Capturar fechamento e congelar o contexto do exemplo

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-012, TASK-015.
- **Descrição:** Preencher o formulário a partir da oportunidade fechada e capturar o contexto no servidor apenas quando o usuário salvar. Reaproveitar exemplares já associados à origem.
- **Regras de negócio:** Derivar ganho/perda da etapa e data da última transição. Selecionar a primeira conversa na ordem de historyFor cuja data inicial não ultrapasse o fechamento. Omitir resposta posterior e seus interesses/objeções. Sem fonte, usar data do fechamento, canal Observação e notas ou título. Duas oportunidades podem usar a mesma conversa. Captura direta de conversa é um handler latente.
- **Resultado esperado:** Abrir “Registrar exemplo” recupera o existente ou um rascunho coerente. Salvar duas vezes não duplica a mesma captura.
- **Contrato com o Frontend:**
  - `GET /opportunities/{id}/example-draft → 200 {existingId:Id|null,draft:campos de Example}`; opção para handler existente `GET /conversations/{id}/example-draft` com a mesma forma. Persistir via POST/PATCH da TASK-015. 409 se a oportunidade estiver aberta ou reabrir entre prévia e salvamento, 404 se removida. Revalidar origem no commit.
  - Integra `app.ts:captureOpportunity`, o snapshot no backend e o botão do funil. Data de corte = outcomeDate ou replyDate ou date. Com resultado, excluir eventos do próprio dia do desfecho; sem data de resultado, incluir o limite. Remover resposta além do corte com seus sinais; incluir só etapas não terminais. Copiar campos comerciais e mapas de persona atuais. Preservar snapshot ao editar sem mudar cliente, oportunidade ou datas de interação/resposta/resultado. Sem cliente, admitir contexto ausente. Erro mantém modal aberto.
- **Testes esperados:**
  - [ ] Sucesso — Capturar venda ganha e perdida, com e sem conversa, e reabrir o mesmo exemplo.
  - [ ] Falha — Recusar origem de outro cliente ou oportunidade aberta.
  - [ ] Validação de dados — Servidor reconstrói contexto de fontes autorizadas e ignora/rejeita snapshot forjado.
  - [ ] Casos de borda — Desfecho e resposta no mesmo dia, resposta posterior, dois negócios com a mesma fonte e edição só de título.
  - [ ] Compatibilidade com o Frontend — Prévia, resultado e notas do modal correspondem a editExample e o original não muda ao cancelar.
- **Critérios de aceite:**
  - [ ] Testes com datas fixas demonstram ausência de resposta futura e etapa terminal no snapshot.
  - [ ] Editar o cadastro depois da captura não altera o snapshot já salvo. A limitação de usar o perfil atual na captura fica documentada.

## TASK-017 — Excluir registros e preservar vínculos históricos

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-008, TASK-012, TASK-015, TASK-016.
- **Descrição:** Conectar as confirmações destrutivas às exclusões reais. Formalizar o tratamento dos textos que sobrevivem em exemplos e snapshots.
- **Regras de negócio:** Excluir cliente remove persona, conversas, marcações e oportunidades/mudanças. Exemplos associados sobrevivem com contactId, sourceId e opportunityId vazios. Excluir só conversa limpa sourceId; excluir só oportunidade limpa opportunityId. Preservar snapshot conforme comportamento observado, documentar retenção aprovada ou ajustar explicitamente política e diálogo antes da liberação.
- **Resultado esperado:** Após confirmar, todas as telas refletem uma exclusão integral da conta correta.
- **Contrato com o Frontend:**
  - `DELETE /clients/{id}`, `DELETE /conversations/{id}`, `DELETE /opportunities/{id} → 204`, sem corpo. Usar revisão e sessão, com 404/412/503. Remoção de exemplo e de marcação usam seus contratos próprios. Liberar botões apenas com as relações dependentes protegidas.
  - Substitui `store.ts:deleteRecord` e `app.ts:confirmDelete`. Exibir impacto do cliente, aviso de que par envio/resposta apaga ambos e confirmação antes da requisição. Em falha manter registro visível; em sucesso limpar seleção/avaliação, invalidar listas, painel e histórico.
- **Testes esperados:**
  - [ ] Sucesso — Excluir cliente com toda a árvore e recuperar o exemplo desvinculado pela busca.
  - [ ] Falha — Falha no meio faz rollback, inclusive das referências dos exemplos.
  - [ ] Validação de dados — Não excluir outro dono nem objeto alterado desde o diálogo.
  - [ ] Casos de borda — Excluir apenas conversa pareada ou oportunidade usada por mais de um exemplo.
  - [ ] Compatibilidade com o Frontend — Cancelar não gera requisição. Confirmar a remoção do último cliente leva ao estado vazio.
- **Critérios de aceite:**
  - [ ] Consulta posterior encontra zero filhos do cliente e o snapshot segue a política decidida.
  - [ ] As três exclusões têm fixtures de isolamento, integridade referencial e contagem após recarga.

## TASK-018 — Servir estimativas e fatores de conversão

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-010, TASK-012.
- **Descrição:** Implementar a régua de assess/rankedClients no servidor sobre conversas, personas, lembretes e oportunidades reais. Alimentar ficha, funil, ranking e distribuição a partir da mesma regra.
- **Regras de negócio:** Janela inclusiva de hoje menos 30 dias até hoje. Base 20, atividade recente +8, até duas respostas a +10, intenção explícita 0/12/28/38 ou positiva textual 12/24 usando a maior. Resposta negativa -22/-12 anula a intenção positiva. Interesses +10; Proposta +8 ou Negociação +4; usar o pior entre penalidade textual e até duas objeções a -8. Espera e histórico antigo -8 cada. Limitar 0–99. Faixas Alto ≥70, Moderado ≥45, Baixo abaixo disso. Manter ordem e negações de readReplySignals.
- **Resultado esperado:** Cada percentual apresentado vem acompanhado do método, evidências e limite da simulação.
- **Contrato com o Frontend:**
  - `GET /clients/{id}/estimate?opportunityId → 200 Estimate`; `GET /estimates?cursor → 200 Slice<Estimate>`. Validar oportunidade do cliente; 404/422. Projeções em lote para cartões visíveis evitam GET por cartão (cada item de `GET /opportunities?include=estimate` inclui `estimate:Estimate|null`, com `null` em etapa encerrada). Geral usa as oportunidades abertas; cartão usa a própria etapa. Marcador recente também conta para hasRecentHistory.
  - Integra `intelligence.ts:assess/rankedClients`, `model-workspace.ts`, painel de conversão e cards de `views.ts`. Estimativas inclui inativos e ordena histórico recente primeiro, depois score decrescente e nome pt-BR. Oculta percentual sem histórico recente nessa lista, conserva baseline na ficha e oculta previsão de cartão encerrado. Distinguir sem histórico, desatualizado e cálculo indisponível. Evidência de resposta com trecho até 220 caracteres na tela.
- **Testes esperados:**
  - [ ] Sucesso — Reproduzir score, fatores, total bruto, ação, status e resposta considerada para fixtures fixas.
  - [ ] Falha — Não calcular com evidência de outra conta, data futura ou oportunidade de outro cliente.
  - [ ] Validação de dados — Confiança Alta com ≥3 registros distintos, ≥2 respostas recentes e duas personas preenchidas; Moderada com ≥1 registro e (resposta ou duas personas); demais Baixa.
  - [ ] Casos de borda — Testar limites 44/45 e 69/70, pontuação limitada, recusa com sinal explícito e marca sem mensagem.
  - [ ] Compatibilidade com o Frontend — Ficha, ranking e cartão retornam as diferenças previstas para o mesmo cliente.
- **Critérios de aceite:**
  - [ ] Fixtures de paridade com intelligence.ts documentam cada fator e as precedências.
  - [ ] Respostas identificam heuristic-v1 e a UI não apresenta o score como probabilidade calibrada.

## TASK-019 — Interpretar persona com evidência rastreável

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-005, TASK-009.
- **Descrição:** Servir as sugestões de abordagem de loja e responsável usadas na ficha e disponibilizar os mesmos campos de contexto ao avaliador.
- **Regras de negócio:** Preservar prioridade de interpretPersonas: melhoria da loja → dificuldade → necessidade legada; público atual → legado; objetivo → motivações → prioridades → objetivo legado → interesse registrado; objeção da persona → objeção registrada. Ordenar temas de histórico pela interação efetiva, eliminar repetições e exibir somente inferências com evidência.
- **Resultado esperado:** A ficha diferencia dado declarado e sugestão associada a um trecho de origem.
- **Contrato com o Frontend:**
  - `GET /clients/{id}/persona-insights → 200 {store:{text:string,evidence:string}[],owner:{text:string,evidence:string}[]}`. Dados originais vêm de GET Profile. 404/503. Sem cobertura retornar dois arrays vazios.
  - Integra `intelligence.ts:interpretPersonas`, `views.ts:approachPanel/evaluationPersona`. Mostrar dados disponíveis durante carregamento das sugestões e permitir recuperar só o painel em erro. Campo histórico ausente permanece vazio.
- **Testes esperados:**
  - [ ] Sucesso — Gerar uma sugestão para necessidade e outra para objeção com as respectivas evidências.
  - [ ] Falha — Cliente indisponível não expõe trechos de histórico.
  - [ ] Validação de dados — Validar que toda sugestão tem evidência não vazia da conta.
  - [ ] Casos de borda — Sem persona explícita, usar temas quando existirem e retornar vazio quando não existirem.
  - [ ] Compatibilidade com o Frontend — A ficha exibe a evidência e o avaliador conserva comportamento, prioridades e comunicação históricos.
- **Critérios de aceite:**
  - [ ] Fixtures verificam cada precedência e cobertura parcial de apenas uma persona.
  - [ ] Atualização do cadastro ou histórico aparece na próxima consulta sem modificar o dado original.

## TASK-020 — Avaliar rascunhos de mensagens no servidor

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-005, TASK-009.
- **Descrição:** Integrar o botão Avaliar mensagem à avaliação contextual. Preservar rascunho e resultado transitórios por cliente no navegador.
- **Regras de negócio:** Exigir texto aparado com pelo menos uma letra Unicode e até 4000 caracteres. Calcular Clareza, Personalização, Objetivo do contato, Próximo passo e Tom (0–2 cada) sobre texto e contexto; nota é a soma. Chance simulada usa máximo entre 5 e 12 + 7 × nota + ajuste (metade dos pontos do sinal de resposta recente, ou +4 se houver resposta recente sem sinal, senão zero). Incluir observações sobre persuasão e objeções e sugestões de reformulação.
- **Resultado esperado:** O usuário avalia explicitamente um rascunho usando dados da conta, sem publicar mensagem nem criar conversa.
- **Contrato com o Frontend:**
  - `POST /clients/{id}/message-evaluations {message:string} → 200 Evaluation`; 404/413/422/503. Servidor carrega contexto do próprio cliente, histórico e respostas da janela. Sem histórico, ainda pode avaliar o texto e explicar a base.
  - Integra `views.ts:assistantView/evaluationFeedback`, `app.ts:updateEvaluation` e `intelligence.ts:evaluateMessage`. Manter estado aguardando avaliação, carregando e falha recuperável. Editar texto invalida resultado e trocar cliente não mistura rascunhos ou respostas atrasadas. Limpar em saída/exclusão.
- **Testes esperados:**
  - [ ] Sucesso — Avaliar texto com objetivo claro e referência a um termo cadastrado e conferir as cinco notas.
  - [ ] Falha — Erro de rede preserva rascunho e não apresenta chance inventada.
  - [ ] Validação de dados — Testar vazio, só números, letras acentuadas, limite de 4000 e excesso.
  - [ ] Casos de borda — Recusa recente, falta de histórico e preferência por linguagem formal alteram os fatores previstos.
  - [ ] Compatibilidade com o Frontend — Botão, abas de contexto, score/10, chance e lista de revisões funcionam sem criar evento no chat.
- **Critérios de aceite:**
  - [ ] Resultado coincide com fixtures de evaluateMessage, incluindo justificativa da chance.
  - [ ] Cada avaliação é isolada por cliente e retorna método explícito, sem persistir o texto do rascunho por padrão.

## TASK-021 — Agregar indicadores e série temporal do dashboard

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-012, TASK-018.
- **Descrição:** Servir contagens, fechamentos e distribuição de potencial com as mesmas populações e períodos do painel atual.
- **Regras de negócio:** Total abrange todos os clientes; em acompanhamento exclui Inativo. Elegíveis são os acompanhados sem negócio encerrado ou com pelo menos um aberto. Em conversa conta elegíveis distintos com mensagem/resposta em canal diferente de Observação. Ganhos/perdas contam oportunidades no estado atual. Série usa a última mudança da oportunidade ainda encerrada até hoje; reabertura remove seu fechamento. Calcular distribuição sobre elegíveis e arredondar porcentagens como dashboard.ts.
- **Resultado esperado:** Cards, gráfico e listas por faixa concordam entre si depois de editar, fechar ou reabrir negócios.
- **Contrato com o Frontend:**
  - `GET /dashboard?period=day|month → 200 {total:number,active:number,eligible:number,talking:number,won:number,lost:number,buckets:{key:string,won:number,lost:number}[],groups:{band:string,count:number,percent:number}[]}`; `GET /dashboard/clients?band&cursor → 200 Slice<{client:Identity,score:number,action:string,lastMessageDate?:Day}>`. 400 se período/faixa inválidos. Grupos em ordem Alto, Moderado, Baixo.
  - Integra `dashboard.ts:dashboard/resultsChart/priorityClients` e `app.ts:renderResults`. Série com sete dias ou seis meses civis, incluindo atual e baldes zerados. Abrir primeira faixa não vazia, ordenar por score/nome, oferecer link aos fatores. Falha no gráfico não vira “Nenhum fechamento”.
- **Testes esperados:**
  - [ ] Sucesso — Um cliente com uma venda e uma oportunidade aberta continua elegível e conta uma única vez em conversa.
  - [ ] Falha — Erro de consulta ou conta sem acesso não devolve indicadores globais.
  - [ ] Validação de dados — Conferir denominador, soma de contagens das faixas e legenda do período.
  - [ ] Casos de borda — Zero elegíveis, virada de ano, fechamento fora da janela e negócio reaberto.
  - [ ] Compatibilidade com o Frontend — Trocar período altera gráfico/legenda e preserva a coerência dos demais cards.
- **Critérios de aceite:**
  - [ ] Fixtures de dashboard.ts reproduzem métricas, séries e ordem das prioridades.
  - [ ] O carregamento inicial não transfere históricos completos nem faz uma consulta por cliente.

## TASK-022 — Integrar busca global de clientes e exemplos

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-006, TASK-015.
- **Descrição:** Substituir a varredura dos arrays locais pela busca limitada e agrupada da conta.
- **Regras de negócio:** Busca do cliente usa os campos compartilhados; exemplo usa substring normalizada de título. Até sete clientes e quatro exemplos, na ordem do acervo. Consulta vazia mostra instrução, sem pesquisar.
- **Resultado esperado:** A paleta abre ficha ou editor mesmo quando o item está fora da página de origem.
- **Contrato com o Frontend:**
  - `GET /search?q → 200 {clients:Identity[],examples:{id:Id,title:string,outcome:string}[]}`; 400 para parâmetro fora do contrato. Exemplos desvinculados continuam pesquisáveis por seu dono.
  - Integra `CrmShell.astro`, `views.ts:searchResults`, `app.ts:openSearch`. Preservar Ctrl+K, foco, fechamento e hashes. Debounce/cancelamento da busca, aviso em erro, orientação sem termo e “Nenhum resultado” após sucesso vazio.
- **Testes esperados:**
  - [ ] Sucesso — Encontrar cliente por segmento e exemplo pelo título na mesma busca.
  - [ ] Falha — Uma resposta atrasada não substitui resultado de termo mais recente.
  - [ ] Validação de dados — Verificar limites por grupo e equivalência de acentos/caixa.
  - [ ] Casos de borda — Dois clientes com o mesmo nome e exemplo sem vínculo navegam por ID.
  - [ ] Compatibilidade com o Frontend — Atalho, links e retorno pelo histórico abrem a tela ou modal correto.
- **Critérios de aceite:**
  - [ ] A API retorna somente campos exibidos e respeita os limites mesmo com centenas de coincidências.
  - [ ] Resultado de outra conta não aparece em nenhum grupo.

## TASK-023 — Integrar os comandos do agente aos serviços de domínio

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-007, TASK-010, TASK-017, TASK-022.
- **Descrição:** Manter o interpretador determinístico local e substituir a resolução de clientes, filtros, histórico e confirmações por operações autenticadas.
- **Regras de negócio:** Navegação e ajuda são locais. Busca geral usa contactMatches. Comando de ação procura nome/empresa e prefere coincidência exata; em ambiguidade, listar até oito e pedir identificação. Resolver candidatos sobre toda a conta antes de limitar. Criar, registrar conversa, agendar e excluir abrem formulários/confirmações existentes.
- **Resultado esperado:** Os comandos operam sobre os mesmos registros e regras das telas, sem executar escrita na interpretação do texto.
- **Contrato com o Frontend:**
  - `GET /clients/resolve?q&scope=all|identity → 200 {items:Identity[],total:number}` após preferência por exatos; filtros usam facets/listagem, histórico `GET /clients/{id}/conversations?page=1&pageSize=3`, com total real. Mostrar até três trechos de 130 caracteres. Reutilizar POST Profile/conversa, PATCH reminder e DELETE cliente. 400/404/409/412/422.
  - Integra `agent.ts:parseAgentCommand` e `app.ts:runAgent/prefillAgentForm`. Mostrar buscando, sem cliente, filtro inexistente, ambiguidade e erro de serviço. No cadastro usar empresa ou nome informado; agendamento aceita dia civil válido. Cancelar modal não grava.
- **Testes esperados:**
  - [ ] Sucesso — Localizar e consultar histórico, confirmar retorno e registrar conversa pelo agente.
  - [ ] Falha — Comando de exclusão ambíguo ou cancelado não modifica dados.
  - [ ] Validação de dados — Rejeitar data inexistente e filtro categórico que não aparece na conta.
  - [ ] Casos de borda — Oitavo e nono homônimos não são tratados como correspondência única por truncamento.
  - [ ] Compatibilidade com o Frontend — Mesmo comando e ação manual produzem o mesmo resultado após recarga.
- **Critérios de aceite:**
  - [ ] Ajuda e navegação continuam utilizáveis sem uma rota de execução de comandos.
  - [ ] Todas as ações com efeito usam o mesmo serviço e confirmação da tela correspondente.

## TASK-024 — Recuperar dados comerciais das versões locais

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-013, TASK-014, TASK-016, TASK-017.
- **Descrição:** Oferecer migração voluntária para quem já usou o CRM neste navegador. Converter a estrutura relacional completa, além dos dois CSVs que só cobrem parte dos dados.
- **Regras de negócio:** Detectar rcrm:v4, rcrm:v3, nexo-crm:v2 e nexo-crm:v1 na ordem de store.ts. Validar a estrutura antes de importar. No v1 converter interactions, descartar tipo Negócio e órfãos, usar Observação como fallback. Aplicar filtro de demonstração das versões antigas (IDs reservados de contatos, history-1..10, deal-{um dos oito IDs de demonstração}, demo-sales-* e example-1/2 conforme os conjuntos exatos do código). Nunca atribuir automaticamente o conteúdo de um navegador compartilhado à conta que entrou.
- **Resultado esperado:** O titular pode conferir a conta de destino, ver os dados recuperáveis e repetir uma recuperação sem duplicar ou perder vínculos.
- **Contrato com o Frontend:**
  - `POST /legacy-imports?mode=preview|commit {sourceVersion:string,importId:string,data:CrmData normalizado com IDs locais} → 200 {counts:Record<coleção,{accepted:number,skipped:number,conflicts:number}>,issues:{collection:string,localId?:Id,reason:string}[],completed:boolean}`. CrmData agrupa contatos, personas, conversas, noReplyDays, oportunidades e exemplos. No servidor, mapear (conta, importação, coleção, ID antigo) a ID real, inclusive para fontes e oportunidades, preservando o snapshot histórico. Reusar chave na retomada. 409 para associação ambígua, 413 para limite e 422 para estrutura inválida.
  - Integra apenas a leitura de recuperação de `store.ts`. Mostrar prévia e conflitos sem escrever, confirmação com identidade da conta, progresso e resumo; sem dados locais, dispensar o fluxo. Arquivo inválido ou quota inacessível não apaga as chaves. Prever lotes retomáveis quando o total superar o limite de uma requisição.
- **Testes esperados:**
  - [ ] Sucesso — Migrar cada versão com dados relacionados e reabrir os mesmos perfis, históricos, exemplos e etapas pelo novo ID.
  - [ ] Falha — Interromper e retomar não deixa filhos órfãos nem atribui dados à conta seguinte.
  - [ ] Validação de dados — Detectar colisões com clientes já criados no servidor e referências inválidas; exigir resolução explícita antes de associar.
  - [ ] Casos de borda — Versão sem marcações/oportunidades, demo filtrada, cópia anterior válida e exemplo já sem vínculo.
  - [ ] Compatibilidade com o Frontend — Prévia mostra conta de destino, quantidades e conflitos, permitindo cancelar sem alterar acervo.
- **Critérios de aceite:**
  - [ ] Reexecutar a mesma importação mantém totais, vínculos, marcas e snapshots equivalentes.
  - [ ] A recuperação conserva dados originais e distingue dados do usuário, demonstração, conflito e erro de leitura.

## TASK-025 — Definir o destino e o isolamento da inferência ONNX existente

- [ ] Status de implementação
- **Prioridade:** Média.
- **Dependências:** TASK-001, TASK-002.
- **Descrição:** Remover o playground de upload e inferência ONNX, que já estava desativado no roteador.
- **Regras de negócio:** Preservar o endpoint de saúde com sinalização fixa de modelo inativo. A futura integração do modelo comercial terá seu próprio contrato.
- **Resultado esperado:** A configuração implantada e a documentação concordam sobre disponibilidade, acesso e duração do modelo.
- **Contrato com o Frontend:**
  - `GET /health → 200 {status:"ok",modelLoaded:false}`. `POST /model` e `POST /infer` retornam 404. [Roteador](Backend/src/main.rs)
- **Testes esperados:**
  - [ ] Sucesso — Consultar saúde e verificar que `modelLoaded` é falso.
  - [ ] Falha — As rotas de upload e inferência retornam 404.
  - [ ] Compatibilidade com o Frontend — Ao abrir Avaliador ou Estimativas, nenhuma tela solicita arquivo ONNX nem chama o playground.
- **Critérios de aceite:**
  - [ ] Existe decisão registrada sobre habilitação, exposição dos dados e descrição correta nos READMEs.
  - [ ] Uma conta não consegue substituir/usar o modelo de outra na configuração suportada; a disponibilidade do CRM comercial independe de upload.

## TASK-026 — Concluir a troca da fonte de dados e validar os fluxos integrados

- [ ] Status de implementação
- **Prioridade:** Alta.
- **Dependências:** TASK-004, TASK-013, TASK-014, TASK-017, TASK-018, TASK-019, TASK-020, TASK-021, TASK-022, TASK-023, TASK-024, TASK-025.
- **Descrição:** Remover os caminhos de leitura/gravação comercial local que ainda sobraram após as integrações, deixando acesso às chaves antigas somente na recuperação. Alinhar instruções de configuração e verificar a jornada em ambiente integrado.
- **Regras de negócio:** A API é a autoridade por conta. Manter locais navegação, foco, expansão de painéis, filtros e rascunhos transitórios. Nenhuma falha remota pode produzir toast de sucesso, repovoar demos ou acionar fallback silencioso para memória/localStorage. Preservar proteção de sessão e aliases de URL.
- **Resultado esperado:** Um segundo navegador autenticado recupera o mesmo acervo, e uma segunda conta inicia com sua própria base.
- **Contrato com o Frontend:**
  - Sem endpoint novo. Validar em conjunto contratos de auth, perfis, lotes, timeline, funil, exemplos, análises e dashboard. Conferir respostas 200/201/202/204, listas vazias, sessão expirada, conflitos, 422 e falhas de transporte. Verificar proxy local e PUBLIC_API_URL HTTPS com CORS/cookies na topologia publicada.
  - Revisar `app.ts:initializeCrm/render/submitRecord`, `store.ts:loadData/saveData`, cálculos de `intelligence.ts`, rotas Astro, componentes do shell e os três READMEs. Documentar as três chaves independentes, SQL local/cloud, recuperação, origem permitida e método das análises. Conferir teclado, filtros e rascunhos durante carregamento, falha e nova tentativa.
- **Testes esperados:**
  - [ ] Sucesso — Cadastro/login → cliente → conversa → oportunidade → fechamento → exemplo → dashboard, seguido de recarga e login em outro navegador.
  - [ ] Falha — Simular rede interrompida, 401, 412 e falha de banco em gravação. Verificar recuperação sem duplicação.
  - [ ] Validação de dados — Comparar contratos e fixtures do cliente com as respostas reais em dev e configuração de produção.
  - [ ] Casos de borda — Conta vazia, centenas de registros, duas abas concorrentes, migração repetida e retorno via histórico após logout.
  - [ ] Compatibilidade com o Frontend — Percorrer todos os hashes do inventário, atalhos, estados vazios e erros sem depender de dados pré-carregados.
- **Critérios de aceite:**
  - [ ] Uma inspeção do bundle/código e do tráfego confirma que todo registro comercial exibido/gravado vem das rotas previstas, exceto a leitura explícita para recuperação.
  - [ ] Checklist integrado executado com resultados registrados para os dois modos de persistência, isolamento, desempenho de consultas e equivalência das regras de tela.
