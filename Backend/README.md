# Backend RCRM

API Rust e Axum com persistência em Turso. O cookie de sessão identifica a conta proprietária em todas as rotas privadas. O backend mantém identificadores operacionais para relacionar os dados e cifra cada conteúdo comercial com AES-256-GCM, nonce aleatório e dados autenticados que vinculam conta, registro e revisão.

## Desenvolvimento local

Copie `.env.example` para `.env` e gere três segredos independentes de 32 bytes em Base64. Execute o comando uma vez por chave no PowerShell 7.

    [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))

Também é possível usar `openssl rand -base64 32`. As chaves são `AUTH_ENCRYPTION_KEY` para o perfil da conta, `AUTH_EMAIL_INDEX_KEY` para o índice HMAC do e-mail e `CRM_CLIENT_ENCRYPTION_KEY` para os registros comerciais. Mantenha os mesmos valores em todas as instâncias da base. Trocar uma chave de uma base existente exige migrar os dados e, quando aplicável, o índice.

Com `APP_MODE=local`, `cargo run` usa o caminho `TURSO_LOCAL_PATH` e escuta por padrão em `127.0.0.1:3001`.

## Produção no Render

Configure a raiz do serviço como `Backend`, o build como `cargo build --release --locked` e o comando de inicialização como `./target/release/ai-crm-backend`.

| Variável | Uso |
| --- | --- |
| `APP_MODE=cloud` | Usa SQL direto no Turso Cloud por HTTPS. As migrações são aplicadas na inicialização. |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Origem HTTPS ou libsql do banco e token de leitura e escrita. |
| `CORS_ORIGINS` | Origens HTTPS exatas do frontend separadas por vírgula e sem barra final. |
| `AUTH_ENCRYPTION_KEY`, `AUTH_EMAIL_INDEX_KEY`, `CRM_CLIENT_ENCRYPTION_KEY` | As três chaves independentes da base. |
| `AUTH_COOKIE_SAME_SITE` | `lax` por padrão. Em sites diferentes, `none` exige HTTPS e depende da aceitação de cookies de terceiros. |
| `BACKEND_HOST`, `BACKEND_PORT` | Padrão `0.0.0.0` em cloud. Omita `BACKEND_PORT` para usar `PORT`. |

Preferir frontend e API no mesmo site permite manter `SameSite=Lax`. Usar `credentials: "include"` nas chamadas do navegador e `Origin` autorizado nas mutações. CORS permite `GET`, `POST`, `PATCH` e `DELETE`, aceita `Content-Type`, `If-Match`, `Idempotency-Key` e `X-Time-Zone`, e expõe `ETag` e `X-No-Reply-Removed`.

O caminho remoto e o armazenamento local usam as mesmas consultas de domínio. As buscas por texto descriptografam os registros da conta em memória depois do filtro de proprietário por SQL. Avalie volume e latência com dados representativos antes da liberação.

## Sessão e erros

`POST /api/auth/register` retorna `202` inclusive para e-mail já cadastrado. `POST /api/auth/login` retorna `200` e um cookie HttpOnly, Secure na nuvem, que expira em oito horas. `GET /api/auth/session` retorna `{account:{id,name,email}}` e `POST /api/auth/logout` revoga a sessão.

Erros privados retornam `{code,message,fields?}`. Uma sessão ausente ou inválida recebe `401`, origem proibida `403` e ID ausente ou de outra conta `404`. Campos inválidos recebem `422`, mídia inválida `415`, corpo acima do limite `413` e serviço indisponível `503`. Respostas privadas usam `Cache-Control: no-store`. A sessão é revalidada no momento da escrita.

## Contratos do CRM

Os caminhos a seguir usam o prefixo `/api`. Para alterações e exclusões, encaminhe em `If-Match` o `ETag` recebido do recurso. Uma revisão ausente retorna `428` e uma desatualizada, `412`. Criações e lotes aceitam `Idempotency-Key` alfanumérica de até 96 caracteres, incluindo hífen e sublinhado. Repetir a mesma operação retorna o resultado anterior e reaproveitar a chave com outro conteúdo retorna `409`.

Envie datas em `AAAA-MM-DD`, horas opcionais em `HH:mm` ou `HH:mm:ss` e o fuso IANA do navegador em `X-Time-Zone`. O fuso padrão é `America/Sao_Paulo`. A paginação inicia em 1 e usa 25 itens por padrão, com máximo de 100. Listas por cursor usam até 50 itens. Os lotes aceitam até 500 registros e o corpo do CRM é limitado a 2 MiB.

### Clientes

O contrato estrito `POST /clients` permanece disponível e retorna `201 {"id":"…"}`. Exige empresa, e-mail ou telefone, produtos, presença digital e os cinco campos de abordagem. Exemplo válido:

    {"company":"Ateliê Aurora","email":"contato@example.test","products":"Decoração","digitalPresence":"Site próprio","difficulties":"Prazo","improvements":"Catálogo","positioning":"Sob medida","objections":"Custo","needs":"Organizar pedidos"}

O modal do CRM usa `POST /client-profiles`, `GET/PATCH /client-profiles/{id}` e `DELETE /clients/{id}`. Para criar um perfil pelo modal, basta a empresa. Campos opcionais omitidos são devolvidos vazios, o nome acompanha a empresa e o relacionamento começa como Prospect. Exemplo de envio e do resultado parcial:

    POST {"contact":{"company":"Ateliê Aurora"},"persona":{"store":{"positioning":"Sob medida"}}}
    201  {"contact":{"id":"…","company":"Ateliê Aurora","name":"Ateliê Aurora","status":"Prospect","phone":""},"persona":{"id":"…","store":{"positioning":"Sob medida"},"owner":{}}}

Empresa em branco retorna `422` com `fields.company`. Presença digital aceita Sem presença digital, Redes sociais, Site próprio, Site e redes sociais ou Outra. Porte aceita MEI, Micro, Pequeno, Médio ou Grande. A leitura dos cadastros cifrados anteriores conserva o ID e converte os campos planos de abordagem para contato e persona. CSV e recuperação aceitam valores herdados, como presença digital por URL, preservando a compatibilidade com acervos antigos.

### Rotas comerciais

| Recurso | Rotas |
| --- | --- |
| Listas e busca | `GET /clients`, `/clients/facets`, `/clients/resolve`, `/search` |
| Conversas e pendências | `GET /inbox`, `GET/POST /clients/{id}/conversations`, `GET /clients/{id}/events`, `GET/PATCH/DELETE /conversations/{id}`, `PATCH /clients/{id}/reminder`, `POST /clients/{id}/no-reply-days`, `DELETE /clients/{id}/no-reply-days/{date}` |
| Oportunidades | `GET/POST /opportunities`, `GET/PATCH/DELETE /opportunities/{id}` |
| Exemplos | `POST /examples`, `GET/PATCH/DELETE /examples/{id}`, `GET /conversations/{id}/example-draft`, `GET /opportunities/{id}/example-draft` |
| Painel e análises | `GET /dashboard`, `/dashboard/clients`, `/estimates`, `/clients/{id}/estimate`, `/clients/{id}/persona-insights`, `POST /clients/{id}/message-evaluations` |

### Importações e retenção

`POST /clients/imports` e `POST /clients/{id}/conversation-imports` recebem `?mode=preview` ou `?mode=commit`, com `{"rows":[{"line":2,"value":{…}}]}`. Cada linha retorna estado e motivo quando aplicável. Por exemplo, na importação de clientes use um valor `{"contact":{"company":"Ateliê Aurora"}}` e o relatório da prévia indica `status:"valid"` para a linha 2. Na importação de conversas, as linhas são convertidas pelo frontend para o formato de registro comercial antes da prévia.

`POST /legacy-imports` recebe `sourceVersion`, `importId` e `data` com as listas contacts, personas, conversations, noReplyDays, opportunities e examples. A prévia estima aceitos, ignorados e conflitos. Confirme o mesmo lote para obter `completed:true`. A identificação estável permite repetir um lote sem duplicar. A recuperação exige confirmação para a conta exibida e mantém as chaves originais do navegador. Um cliente cujo histórico exceda o limite de um lote tem sua recuperação bloqueada na interface.

A exclusão normal remove o cliente e os filhos do acervo visível. Se a exclusão desvincular exemplos com contexto, a API bloqueia a ação até aprovação da política de retenção. Configure `CRM_EXAMPLE_RETENTION=retain-detached` somente após aprovação para conservar esses textos e snapshots com vínculos vazios. O valor padrão mantém o bloqueio. A exclusão explícita do exemplo também está disponível. Essa política trata os registros ativos do CRM, com backups e expurgo físico a cargo da operação da base.

### Análises

`heuristic-v1` identifica as análises por regras. Em `POST /api/clients/{id}/message-evaluations`, a nota, as sugestões e o campo `positiveReplyChance` seguem esse método. A resposta também inclui `candidateProbe` com a saída experimental do modelo local.

O backend incorpora os dois arquivos em `Backend/models`, valida o SHA-256 do ONNX e executa as operações do grafo em Rust. O TF-IDF usa o rascunho e até duas mensagens anteriores, separadas por remetente. O vocabulário desse modelo contém termos somente para os canais de conversa.

`candidateProbe.score` vai de 0 a 1 e tem como alvo `gym_final_success`, a decisão final em diálogos sintéticos de vendas B2C de academia em inglês. Quando o vocabulário não reconhece termos no rascunho, `score` é `null`. O resultado é experimental e tem uso restrito ao cenário do treino.

`GET /api/health` informa em `modelLoaded` se o par modelo e vetorizador foi carregado. Se estiver indisponível, `candidateProbe` é `null` e a avaliação por regras continua disponível. `POST /api/model` e `POST /api/infer` retornam `404`.

## Validação

Ao liberar execução, rodar `cargo test --locked` e verificar a jornada em uma base local e em uma base Turso isolada com duas contas e dois navegadores. O [checklist de aceite](../BACKEND_TASKS.md) cobre isolamento, sessão, importação, falhas de transporte, conflitos e desempenho.
