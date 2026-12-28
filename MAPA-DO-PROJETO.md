# Mapa do projeto: Sistema de Gestão de Projetos e Plano de Ação

Este arquivo explica, em português simples, onde fica cada coisa no projeto.
Para detalhes técnicos (regras de negócio, permissões, deploy), veja o `README.md`.

## Visão geral em uma frase

O sistema tem duas partes:

- **backend**: o "servidor". Guarda os dados no banco, faz login, aplica as permissões e responde em `/api/...`.
- **frontend**: a "tela". É o site em React que você vê no navegador.

No seu computador as duas partes rodam juntas em `http://localhost:4000`, usando o `Iniciar Sistema.bat`.
Em produção, elas rodam no Render, com um banco PostgreSQL próprio.

## Árvore resumida

```
Sistema de Gestão/
├── Iniciar Sistema.bat          ← duplo clique para usar o sistema no seu PC
├── abrir-com-log.bat            ← o mesmo, mas grava tudo em log-iniciar-sistema.txt
├── package.json                 ← atalhos da raiz (npm start, npm test)
├── README.md                    ← documentação técnica completa
├── INSTALAR-APP.md              ← como instalar no celular (PWA)
├── MAPA-DO-PROJETO.md           ← este arquivo
├── render.yaml                  ← receita de publicação no Render (produção)
├── scripts/
│   └── iniciar.js               ← o que o .bat realmente executa
├── *.ps1 / *.bat (raiz)         ← utilitários de ambiente e de produção (ver abaixo)
│
├── backend/                     ← SERVIDOR (Node.js + Express + PostgreSQL)
│   ├── src/
│   │   ├── server.js            ← liga o servidor
│   │   ├── app.js               ← monta as rotas e serve a tela pronta
│   │   ├── config.js            ← lê as configurações (.env)
│   │   ├── permissions.js       ← quem pode fazer o quê
│   │   ├── db/                  ← banco de dados
│   │   │   ├── connection.js    ← conexão com o PostgreSQL
│   │   │   ├── localDb.js       ← banco embutido usado no seu PC
│   │   │   ├── migrate.js       ← cria/atualiza as tabelas
│   │   │   ├── migrations/      ← cada mudança de tabela, em ordem (0001…0012)
│   │   │   └── seed.js          ← cria papéis e contas de demonstração
│   │   ├── routes/              ← os "endereços" da API (um arquivo por assunto)
│   │   ├── services/            ← regras de negócio reutilizáveis
│   │   ├── middleware/          ← login, permissões, limites, erros
│   │   ├── data/catalogs.js     ← listas fixas (status, prioridades…)
│   │   └── utils/dates.js       ← ajudantes de data
│   ├── scripts/                 ← tarefas avulsas (importar planilha, resetar banco…)
│   ├── data/seed/PROJETOS.xlsx  ← planilha original com as 401 ações
│   ├── data/uploads/            ← anexos enviados (não vai para o git)
│   ├── tests/                   ← testes automáticos (vitest)
│   └── .env.example             ← modelo de configuração
│
└── frontend/                    ← TELA (React + Vite + Tailwind)
    ├── index.html               ← página base
    ├── vite.config.js           ← porta 5173 e repasse de /api para o backend
    ├── public/                  ← ícones, manifest e service worker (app instalável)
    └── src/
        ├── main.jsx / App.jsx   ← ponto de partida e lista de páginas (rotas)
        ├── pages/               ← uma tela por arquivo
        ├── components/          ← peças reaproveitadas pelas telas
        ├── context/             ← login e avisos (toasts) compartilhados
        ├── hooks/               ← lógica reaproveitada (filtros, catálogos, listas)
        ├── api/client.js        ← como a tela conversa com o backend
        ├── utils/               ← formatação, datas, tema, constantes
        └── assets/              ← imagens (banner etc.)
```

## Arquivos da raiz

| Arquivo | Para que serve |
|---|---|
| `Iniciar Sistema.bat` | Jeito normal de usar no PC. Verifica o Node, instala o que falta, compila a tela e abre `http://localhost:4000`. Fechar a janela desliga o sistema. |
| `abrir-com-log.bat` | Igual ao anterior, mas salva toda a saída em `log-iniciar-sistema.txt`. Serve para investigar quando algo dá erro. |
| `scripts/iniciar.js` | O "motor" do .bat (é o mesmo que `npm start`). Também bloqueia o uso do banco de produção por engano. |
| `package.json` | Atalhos: `npm start` (inicia) e `npm test` (roda os testes do backend). |
| `render.yaml` | Diz ao Render como publicar: cria o banco `projetos-db` e o serviço `projetos-web`, com as variáveis de ambiente (JWT, SMTP, chave da IA etc.). |
| `README.md` | Documentação técnica completa. |
| `INSTALAR-APP.md` | Passo a passo para instalar o sistema como app no celular ou no PC. |
| `configurar-ambiente-teste.bat/.ps1` | Antigo: criava um PostgreSQL local para testes. Hoje o banco embutido (`localDb.js`) já faz isso sozinho. |
| `enviar-dados-para-producao.bat/.ps1` | Envia os dados do ambiente local para a produção. **Mexe em produção, use com cuidado.** |
| `rodar-seed-producao.bat/.ps1` | Cria papéis e contas de demonstração na produção. **Mexe em produção.** |
| `redefinir-senha-demo.bat/.ps1` | Troca a senha das 5 contas de demonstração. |
| `adminMigrateData.js` | Cópia solta de um endpoint temporário de migração (o original fica em `backend/src/routes/`). |

> Atenção: alguns desses scripts têm tokens e senhas escritos dentro deles.
> Esses arquivos estão no `.gitignore`: não os suba para o GitHub.
> O token de administração (`ADMIN_MIGRATE_TOKEN`) já esteve versionado no `render.yaml` e continua no
> histórico do git: considere-o exposto e troque-o ou apague-o no painel do Render.

## Backend em detalhe

### Rotas (`backend/src/routes/`): cada arquivo é um assunto da API

| Arquivo | O que atende |
|---|---|
| `auth.js` | Login, logout, esqueci a senha, redefinir senha |
| `me.js` | Dados do usuário logado, trocar a própria senha, perfil |
| `users.js` | Administração de usuários |
| `projects.js` | Projetos (lista, criar, editar, status, prioridade, listas de projetos) |
| `actions.js` | Ações do plano (o coração do sistema), anexos, edição em massa |
| `areas.js` | Áreas/processos |
| `teams.js` | Equipes e seus membros |
| `people.js` | Pessoas responsáveis e cadastro de equipe |
| `timeEntries.js` | Lançamento de horas |
| `dashboard.js` | Números e gráficos do painel |
| `reports.js` | Relatórios e exportação |
| `savedViews.js` | Filtros salvos pelo usuário |
| `audit.js` | Histórico de alterações (auditoria) |
| `chat.js` | Conversas entre usuários, equipes e projetos |
| `adminMigrateData.js` | Endpoint temporário de migração de dados (para remover depois) |

### Serviços (`backend/src/services/`): regras reaproveitadas

- `actionsService.js` e `actionFilters.js`: regras e filtros das ações.
- `auditService.js` e `auditLabels.js`: grava e traduz o histórico de alterações.
- `chatService.js` e `chatEvents.js`: quem participa de cada conversa e os avisos de mensagem nova.
- `exportService.js`: gera XLSX/CSV.
- `monthlySeries.js`: séries mensais para os gráficos.
- `passwordPolicy.js`: regras de senha forte.
- `mailService.js`: envio de e-mail (redefinição de senha via SMTP).
- `aiService.js`: botão "Reescrever com IA" (usa a API da Anthropic, se houver chave).

### Middleware (`backend/src/middleware/`): "porteiros" de cada pedido

- `auth.js`: confere se a pessoa está logada.
- `rbac.js`: confere o papel e o escopo (projeto/área).
- `rateLimiters.js`: limita tentativas de login.
- `errorHandler.js`: transforma erros em respostas claras.

### Banco de dados (`backend/src/db/`)

- No **seu PC**: `localDb.js` sobe um PostgreSQL embutido (PGlite), sem instalar nada. Os dados ficam em `%LOCALAPPDATA%\SistemaGestaoProjetos\banco-local`.
- Em **produção**: usa o PostgreSQL do Render (`DATABASE_URL`).
- `migrations/`: cada arquivo `.sql` é uma mudança nas tabelas, aplicada em ordem.

### Scripts avulsos (`backend/scripts/`)

- `import-xlsx.js`: importa a planilha `PROJETOS.xlsx`.
- `reset-db.js`: zera o banco local.
- `migrate-sqlite-to-postgres.js` e `export-postgres-to-json.js`: ferramentas da migração antiga para o Postgres.

### Testes (`backend/tests/`)

Um arquivo por assunto (permissões, filtros, horas, exportação, status…). Rode com `npm test` na raiz.

## Frontend em detalhe

### Telas (`frontend/src/pages/`)

| Arquivo | Tela |
|---|---|
| `Login.jsx`, `ForgotPassword.jsx`, `ResetPassword.jsx` | Entrar e recuperar senha |
| `Dashboard.jsx` | Painel com indicadores e gráficos |
| `ProjectsList.jsx` | Lista de projetos |
| `ProjectWorkspace.jsx` | Página de um projeto e suas ações |
| `ActionsList.jsx` | Lista geral de ações (com filtros) |
| `ActionDetail.jsx` | Detalhe de uma ação (inclui "Reescrever com IA") |
| `Hours.jsx` | Lançamento de horas |
| `Reports.jsx` | Relatórios e exportações |
| `Audit.jsx` | Histórico de alterações |
| `Conversations.jsx` | Conversas (particular, de equipe e de projeto) |
| `AdminUsers.jsx` | Gestão de usuários |
| `CatalogLists.jsx` | Listas e catálogos editáveis |
| `Settings.jsx` | Configurações: aparência |
| `Team.jsx` | Configurações: cadastro de equipe |
| `Forbidden.jsx`, `NotFound.jsx` | Sem permissão / página não existe |

### Componentes (`frontend/src/components/`)

Peças usadas por várias telas: formulários (`ActionFormModal`, `ProjectFormModal`, `QuickActionForm`), filtros (`FilterBar`, `FilterPanel`, `FilterMenu`, `SavedViewsMenu`), tabela (`ActionGridCells`, `ColumnChooser`, `BulkActionBar`), indicadores (`KpiCard`, `StatusChip`), anexos, senha, perfil, confirmações e o `Layout` (menu e cabeçalho).

## Como rodar

| Objetivo | Comando | Endereço |
|---|---|---|
| Usar o sistema | duplo clique em `Iniciar Sistema.bat` (ou `npm start` na raiz) | http://localhost:4000 |
| Desenvolver com a tela atualizando na hora | `npm run dev` em `backend` **e** `npm run dev` em `frontend` | http://localhost:5173 |
| Rodar os testes | `npm test` na raiz | — |

## Produção (Render)

- Arquivo de configuração: `render.yaml`.
- O Render publica a partir do branch `main`: compila o frontend, instala o backend, roda as migrations e inicia.
- Banco `projetos-db` (PostgreSQL 16, plano pago) e serviço web `projetos-web`.
- Variáveis sensíveis (chave da IA, SMTP) são preenchidas no painel do Render, nunca no código.
