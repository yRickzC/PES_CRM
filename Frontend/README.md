# Frontend RCRM

Interface Astro, TypeScript e Tailwind CSS 4. A API autentica as sessões e é a fonte dos clientes, conversas, oportunidades, exemplos, avaliações, estimativas e indicadores. O navegador mantém filtros, seleção e rascunhos transitórios durante o uso.

## Desenvolvimento

Com Node.js 22.23.4 ou superior e o backend rodando, use `npm install` e `npm run dev`. O proxy do Astro encaminha `/api` na mesma origem e usa `BACKEND_PORT` ou `PORT` do ambiente ou de `Backend/.env`, com padrão `3001`.

## Produção

Use `npm run build`. Defina `PUBLIC_API_URL` com a origem pública HTTPS do backend caso a interface acesse outra origem. Com proxy reverso de `/api` no mesmo site, deixe a variável vazia. Inclua a origem exata do frontend em `CORS_ORIGINS` do backend e configure a política de cookies de acordo com a topologia. Somente a URL pública da API é colocada no bundle. [Configuração do backend](../Backend/README.md#produção-no-render).

## Dados comerciais

Nos CSVs, o navegador lê o arquivo local e encaminha os campos mapeados para prévia e confirmação no servidor. A opção **Recuperar dados locais**, em Clientes, permite revisar um acervo antigo e confirmar a importação para a conta exibida. Faça a recuperação somente na conta à qual os dados pertencem.

Use `npm run preview` para servir a compilação localmente. As telas comerciais usam as rotas da API e os aliases de navegação por hash. O backend calcula avaliações e estimativas por regras com os dados cadastrados, até a integração do modelo treinado. [Contratos do CRM](../Backend/README.md#contratos-do-crm).
