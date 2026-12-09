# Remanência

Aplicativo web instalável para organizar visitas técnicas, checklists, evidências e revisão da equipe.

## Arquitetura

- Interface estática em JavaScript, CSS e HTML, publicada pela Netlify a partir de `dist/`.
- API autenticada no Cloudflare Workers (`worker/index.js`).
- Registros relacionais, contas, sessões e auditoria no Cloudflare D1 (`remanencia-prod`).
- Fotografias privadas no Cloudflare R2 (`remanencia-evidence`).
- Cache de leitura e fila de escrita offline no IndexedDB. As alterações pendentes são enviadas ao D1 quando a conexão retorna.
- CSP e cabeçalhos de segurança em `_headers`.

## Desenvolvimento

```sh
npm run build
```

O resultado é produzido em `dist/`. A compilação não copia `seed.js` para o site público. Para abrir a interface localmente, use um servidor estático e mantenha a origem local permitida em `worker/wrangler.toml`.

## Cloudflare

O Worker usa o binding `DB` para o D1 e `EVIDENCE` para o R2. Os nomes e o ID do banco estão em `worker/wrangler.toml`; o ID não é uma credencial. A lista de origens permitidas deve corresponder ao domínio do app.

O banco existente foi criado com `worker/migrations/0001_initial_schema.sql`. A migração `0002_auth_and_storage.sql` acrescenta autenticação, sessões, auditoria, nota de revisão e metadados para fotos privadas. Os arquivos com nomes, endereços e registros de visita não são publicados no repositório; dados do ambiente de produção permanecem no D1.

Credenciais de produção nunca devem ser versionadas. A carga SQL de demonstração inclui somente hashes PBKDF2 de uma senha pública e restrita aos perfis fictícios. O primeiro acesso administrativo é provisionado diretamente no D1 pelo operador. Senhas são derivadas com PBKDF2 e sal aleatório; sessões armazenam apenas o hash do token.

## Acesso e permissões

- Profissionais de campo consultam e editam somente as visitas atribuídas à sua conta.
- A supervisão consulta toda a operação e revisa registros; o administrador principal também cria e administra acessos.
- Apenas o administrador principal pode criar outras contas de supervisão e ativar ou desativar acessos.
- A API valida sessão, perfil e propriedade da visita antes de cada gravação.
- Fotos são entregues pela API após autenticação; o bucket R2 não é público.

## Publicação

A Netlify executa `npm run build` e publica `dist/`. O Worker é publicado separadamente pela configuração declarada em `worker/wrangler.toml`. Faça a migração e a configuração da infraestrutura antes da publicação do site.


## Perfis de demonstração

A tela de login oferece dois atalhos públicos: supervisão e campo. Ambos preenchem a senha compartilhada de demonstração Segundo@12. Eles usam somente o Worker remanencia-demo-api, o D1 remanencia-demo e o bucket privado remanencia-demo-evidence, com registros fictícios; a conta administradora e os dados de produção ficam no serviço original.

Os e-mails demonstrativos são supervisao@demo.remanencia.test e campo@demo.remanencia.test. Não use esses perfis para dados reais. A configuração reproduzível está em worker/wrangler.demo.toml e os registros iniciais em worker/demo-seed.sql.
