# RCRM

CRM em Astro e TypeScript, com API em Rust e persistência em Turso. Cada conta consulta e grava seu próprio acervo. O login continua na página inicial e o painel em `/crm`.

## Desenvolvimento local

Copie `Backend/.env.example` para `Backend/.env` e gere as três chaves independentes descritas na [configuração do backend](Backend/README.md#desenvolvimento-local). Em terminais separados, execute:

    cd Backend
    cargo run

    cd Frontend
    npm install
    npm run dev

O Astro encaminha `/api` ao Rust na mesma origem. Veja também as instruções para [publicar o backend](Backend/README.md#produção-no-render) e [configurar o frontend](Frontend/README.md#produção).

As estimativas, a interpretação de personas e as avaliações são heurísticas demonstrativas calculadas a partir dos registros da conta. Consulte os [contratos da API](Backend/README.md#contratos-do-crm) e os [critérios de validação](BACKEND_TASKS.md).
