# Central de regressivos

Aplicativo web para o time de QA cadastrar cenários de teste de 3 sistemas, registrar o resultado de cada ciclo de regressão e baixar o relatório executivo (HTML/PDF, Excel ou resumo em texto) sem montar nada à mão.

- Cadastro rápido de cenários, com importação do Excel (.xlsx, .csv ou colando as células).
- Ciclos de regressão: cada rodada tem seus resultados (Passou, Falhou, Bloqueado, N/A), observação e quem executou.
- Relatório automático: parecer, taxa de aprovação, resultado por sistema, falhas e bloqueios, evolução dos ciclos.
- Vários usuários ao mesmo tempo: as mudanças aparecem para todos em até 3 segundos.
- Sem dependências para instalar: o servidor usa só o Node.js. O front não usa internet externa (fontes e biblioteca de Excel já vêm no projeto).

## Como rodar

### Opção 1: Docker (recomendado)

```bash
docker compose up -d --build
```

Abra http://localhost:3000. Os dados ficam no volume `regressivos-data` e sobrevivem a reinícios e atualizações.

### Opção 2: Node.js direto

Precisa do Node.js 22.13 ou mais novo.

```bash
npm start
```

Abra http://localhost:3000. O banco fica em `./data/regressivos.db`. Para mudar porta e pasta: `PORT=8080 DATA_DIR=/var/regressivos npm start`.

## Configuração

| Variável | Para que serve | Padrão |
|---|---|---|
| `PORT` | Porta HTTP | `3000` |
| `DATA_DIR` | Pasta do banco SQLite | `./data` |
| `BASIC_AUTH_USER` e `BASIC_AUTH_PASS` | Se definidas, o app pede usuário e senha | desligado |
| `TRUST_PROXY_USER` | `1` lê o nome do usuário logado dos cabeçalhos de um proxy de SSO e preenche o campo "Seu nome" | desligado |

### Login da empresa (SSO)

O app não tem login próprio. Para usar o login corporativo (Entra ID, Okta, etc.), publique-o atrás de um proxy que autentique (por exemplo, oauth2-proxy, Azure App Service com autenticação ou o gateway da empresa) e defina `TRUST_PROXY_USER=1`. O app lê estes cabeçalhos: `X-MS-CLIENT-PRINCIPAL-NAME`, `X-Forwarded-Preferred-Username`, `X-Auth-Request-Email`, `X-Forwarded-Email`, `X-Forwarded-User`.

Importante: com `TRUST_PROXY_USER=1`, a porta do app não pode ficar acessível sem passar pelo proxy, senão qualquer pessoa consegue se passar por outra.

Sem proxy nem senha, quem alcançar a URL pode ler e alterar tudo. Use `BASIC_AUTH_*` ou restrinja a rede.

## Primeiro uso

1. Aba **Cenários**: use "Sistemas" para dar o nome dos 3 sistemas. Depois importe a planilha atual ("Importar do Excel") ou digite os cenários.
2. Aba **Execução**: clique em "Novo ciclo", marque o resultado de cada cenário.
   - **Atalhos:** clique numa linha (ou use Tab) e tecle `P` Passou, `F` Falhou (já leva para a observação), `B` Bloqueado, `N` N/A. Depois de marcar, o foco avança para a próxima linha. `↑`/`↓` (ou `K`/`J`) navegam e `/` abre a busca. Teclar a mesma letra de novo desfaz.
   - **Criar reteste:** gera um novo ciclo só com os cenários que falharam, ficaram bloqueados ou pendentes no ciclo atual. O ciclo original não muda.
3. Aba **Relatório**: escolha o ciclo e baixe o relatório.

Para ver o app com dados de exemplo, use "Carregar exemplo" na tela inicial (e "Remover exemplos" em Cenários, depois).

### Colunas reconhecidas na importação

Também é possível importar o relatório do Playwright em PDF (relatório HTML impresso): os testes são vinculados aos cenários pelo nome e o resultado vem do filtro usado na impressão (Passed, Failed...).

A primeira linha precisa ter os cabeçalhos. Só "Cenário" é obrigatória (aceita também Título, Caso de teste, Descrição). As demais são opcionais: **Sistema**, **Código** (ou ID), **Módulo** (agrupa os cenários e aparece no relatório), **Passos**, **Resultado esperado**, **Prioridade**, **Resultado** (ou Status), **Observação** (ou Bug) e **Responsável**.

- Se o arquivo .xlsx tiver uma aba por sistema, o nome da aba é usado para escolher o sistema. Dá para corrigir na tela antes de importar.
- Cenários com o mesmo código (ou o mesmo texto) no mesmo sistema são atualizados em vez de duplicados.
- Valores de resultado aceitos: OK, Passou, Falhou, Reprovado, Bloqueado, N/A (entre outros equivalentes).

## Regras do relatório

- **Taxa de aprovação** = cenários que passaram ÷ (total − N/A). Pendentes e bloqueados contam como não aprovados.
- **Parecer**: Reprovado se houver falha em cenário de prioridade Alta; Em andamento se ainda houver pendentes; Aprovado com ressalvas se houver falhas ou bloqueios; Aprovado nos demais casos.
- Ciclo **encerrado** não recebe cenários criados depois do encerramento.

Para mudar essas regras, edite `public/report.js` (funções `tally` e `verdict`).

## Backup

Todos os dados estão em um único arquivo SQLite (`regressivos.db`, mais `-wal` e `-shm` enquanto o app roda). Para copiar com segurança:

```bash
docker compose exec regressivos node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/regressivos.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp regressivos:/data/backup.db ./backup.db
```

## Estrutura

```
server/server.js   servidor HTTP e API (/api/sync, /api/doc, /api/me, /api/health)
server/store.js    armazenamento em SQLite
public/            o app (HTML, CSS e JavaScript sem build)
  app.js           telas e regras do app
  report.js        cálculos e geração do relatório
  storage.js       adaptador entre o app e a API do servidor
  vendor/, fonts/  bibliotecas e fontes locais (SheetJS 0.18.5 e IBM Plex)
test/e2e.test.js   teste ponta a ponta
```

Testes: `npm i --no-save jsdom && npm test`.

## Limites conhecidos

- Uma única instância do servidor. SQLite não foi pensado para vários servidores gravando no mesmo arquivo. Para o tamanho de um time de QA isso não costuma ser problema.
- As mudanças chegam por consulta a cada 3 segundos (15 s com a aba em segundo plano), não em tempo real instantâneo.
- Todos os usuários têm o mesmo poder: qualquer um pode editar ou excluir cenários, ciclos e resultados. Se precisar de perfis (por exemplo, PO só leitura), é preciso evoluir o servidor.
- Um ciclo guarda até cerca de 1.000 resultados por sistema (limite de 256 KB por documento). Acima disso, divida em dois ciclos.
- A licença do SheetJS 0.18.5 é Apache-2.0 e as fontes IBM Plex são SIL OFL 1.1 (arquivo em `public/fonts`).

## Publicar no repositório da empresa

```bash
git init
git add .
git commit -m "Central de regressivos"
git remote add origin <URL-DO-REPOSITORIO>
git push -u origin main
```
