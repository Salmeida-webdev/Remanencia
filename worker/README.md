# API Remanência

O Worker `remanencia-api` protege o acesso aos registros da operação e conecta o D1 `remanencia-prod` ao bucket R2 privado `remanencia-evidence`.

## Rotas principais

- `POST /api/login`, `GET /api/me` e `POST /api/logout`: autenticação por e-mail e senha, sessão bearer e encerramento da sessão.
- `GET /api/bootstrap`: carrega dados conforme o perfil; profissionais recebem apenas visitas e clientes vinculados, supervisores recebem a operação completa.
- `POST /api/visits` e `PUT /api/visits/:id`: gravações autenticadas e autorizadas por vínculo de técnico.
- `POST /api/visits/:id/review`: revisão restrita a supervisores.
- `GET/POST /api/users` e `PATCH /api/users/:id/active`: gestão de acessos restrita ao administrador principal.
- `POST /api/visits/:id/evidence`, `GET /api/evidence/:id` e `PUT /api/visits/:id/evidence/sync`: fotos em R2 privado, servidas somente após autorização.
- `GET /health`: verifica as conexões com D1 e R2.

## Banco e migrations

`migrations/0001_initial_schema.sql` cria o esquema-base. `migrations/0002_auth_and_storage.sql` acrescenta usuários, sessões, limite de tentativas, auditoria, revisão e metadados das fotos. O banco de produção já tem as duas migrations aplicadas e registradas em `d1_migrations`.

Para um D1 vazio, aplique as migrations em ordem com Wrangler e provisione as contas iniciais e os dados do ambiente por um canal privado. Arquivos de seed com nomes, endereços e visitas não fazem parte do repositório público.

## Segredos e permissões

O administrador inicial é provisionado diretamente no D1 pelo operador; senhas e hashes nunca devem entrar no repositório. O Worker deriva senhas com PBKDF2 e sal aleatório, armazena somente o hash do token de sessão, limita tentativas de login e aplica permissões no servidor. O bucket R2 não possui domínio público.

Configure `ALLOWED_ORIGINS` para incluir o domínio do site e as origens locais de desenvolvimento necessárias. As bindings `DB` e `EVIDENCE`, o nome e o ID do D1 estão em `wrangler.toml`.

## Publicação do Worker

Após atualizar o código, aplicar as novas migrations e conferir bindings/origens, publique com `npx wrangler deploy --config worker/wrangler.toml`.
