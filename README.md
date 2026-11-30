## Hi there 👋

<!--
**museu-mestre-bauer/museu-mestre-bauer** is a ✨ _special_ ✨ repository because its `README.md` (this file) appears on your GitHub profile.

Here are some ideas to get you started:

- 🔭 I’m currently working on ...
- 🌱 I’m currently learning ...
- 👯 I’m looking to collaborate on ...
- 🤔 I’m looking for help with ...
- 💬 Ask me about ...
- 📫 How to reach me: ...
- 😄 Pronouns: ...
- ⚡ Fun fact: ...
-->

# Catálogo administrativo do Museu Mestre Bauer

O catálogo organiza fichas, classificações, localização, conservação, histórico, fotografias e documentos do acervo. O repositório contém o código público. As fichas reais, os arquivos originais, os backups e as credenciais devem permanecer nos sistemas autorizados do museu.

## Operação local e desenvolvimento

- **Windows** — consulte o [guia da versão .NET](dotnet/LEIA-ME.md) e as [instruções do instalador](dotnet/Installer/LEIA-ME.txt). Faça um backup antes de atualizar. O [manual do acervo](LEIA-ME-ACERVO.md) descreve os campos, o uso de fotografias, a exportação e a versão local anterior.
- **Cloudflare local** — com Node.js 24, execute os comandos abaixo na raiz. Abra `http://127.0.0.1:8787`. O Wrangler cria D1 e R2 simulados para desenvolvimento em `.wrangler/`. Use dados de teste e recursos separados para homologação e produção.
- **GitHub** — abra um pull request para integrar alterações à `main`. A rotina [Validar integração](.github/workflows/validacao.yml) executa os testes do Worker, simula o empacotamento e verifica os projetos Go e .NET. Também pode ser acionada em **Actions**. A integração do código à `main` deixa a rotina de produção disponível para acionamento manual.

```sh
npm ci
npm run db:local
npm test
npm run dev
```

Para incluir o teste de anexos de 200 MB em Bash, execute `ACERVO_TESTE_200MB=1 npm test`.

## Configuração de produção

O piloto usa Workers Free e D1, com login pelo GitHub e perfis **administrador**, **catalogador** e **consulta**. O R2 fica desativado neste piloto, portanto fotos e anexos ficam disponíveis na instalação local. O cadastro de novos serviços sujeitos a cobrança exige autorização específica. Consulte as cotas e a recuperação no [guia da infraestrutura](cloudflare/LEIA-ME.md).

1. No painel Cloudflare, vá a **Storage & databases → D1** e prepare um banco vazio dedicado, por exemplo `museu-bauer-producao`. Copie o **Database ID**. Em **Workers & Pages**, confira o nome `museu-mestre-bauer` e a rota **workers.dev**.
2. No GitHub, em **Settings → Developer settings → OAuth Apps**, registre o app de login. Use `https://museu-mestre-bauer.museuharaldalbertobauer.workers.dev` em **Homepage URL** e acrescente `/auth/callback` à mesma URL em **Authorization callback URL**. Guarde o **Client ID** e o **Client secret**. Mantenha **Device Flow** desativado.
3. Na Cloudflare, em **My Profile → API Tokens**, crie um token personalizado limitado à conta do museu com **Account → Workers Scripts → Edit** e **Account → D1 → Edit**. No repositório, em **Settings → Secrets and variables → Actions → Secrets**, salve-o como `CLOUDFLARE_API_TOKEN`.
4. Na aba **Variables** da mesma tela, cadastre as seguintes variáveis. Mantenha as opções de R2 vazias para o piloto.

| Variável | Valor |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | ID exibido no painel da conta do museu |
| `CLOUDFLARE_WORKER_NAME` | `museu-mestre-bauer` |
| `D1_DATABASE_NAME` | Nome do banco D1 dedicado |
| `D1_DATABASE_ID` | UUID exibido na página do banco D1 |
| `PUBLIC_ORIGIN` | A **Homepage URL** do OAuth App, sem barra final |
| `GITHUB_OAUTH_CLIENT_ID` | **Client ID** do OAuth App |
| `MEMBERS_JSON` | Objeto JSON com IDs numéricos do GitHub e perfis. Para a conta do museu como administradora, use `{"363109065":"administrador"}` |
| `PRODUCTION_DEPLOYERS` | Logins GitHub autorizados a disparar a implantação, separados por vírgula |

## Implantação e teste

1. No GitHub, abra **Actions → Implantar produção deliberadamente → Run workflow**, selecione `main` e informe `IMPLANTAR PRODUCAO`. A conta que dispara a rotina precisa estar em `PRODUCTION_DEPLOYERS`. A rotina aplica as [migrações versionadas](cloudflare/migrations/) no D1 indicado e implanta o Worker. Confira o resultado em **Actions**.
2. Na Cloudflare, abra **Workers & Pages → museu-mestre-bauer → Settings → Variables and Secrets**. Adicione `GITHUB_OAUTH_CLIENT_SECRET` com o **Client secret** do OAuth App e `SESSION_SECRET` com um segredo aleatório de 32 bytes (por exemplo, gerado com `openssl rand -hex 32`). Use o tipo **Secret** para ambos.
3. Abra o [endereço do catálogo](https://museu-mestre-bauer.museuharaldalbertobauer.workers.dev/) em janela anônima. Confirme que o acervo exige login, que a conta permitida entra e que uma conta fora da lista é recusada. Em um ambiente de teste, confirme o cadastro e a edição de uma ficha fictícia e exporte um backup.
4. Se houver erro, consulte o primeiro passo que falhou em **Actions**. Para um 404 no endereço público, confira a implantação e **Settings → Domains & Routes** no Worker. Se o GitHub abrir e o login falhar ao retornar, confira o callback do OAuth, os dois segredos do Worker e o ID numérico em `MEMBERS_JSON`.

## Backup, importação e recuperação

Use **Baixar backup** com uma conta administradora para gerar o JSON portátil. Guarde uma cópia fora da Cloudflare. Valide o arquivo com `npm run catalog -- validate caminho/acervo.json`. Faça a restauração de ensaio em um destino isolado e vazio e confira as fichas e o histórico. Quando houver mídia, confira também o hash das fotos e dos anexos. O piloto D1 aceita somente backups sem mídia. A importação dos registros reais depende de autorização específica após a validação do ensaio.

Para reverter o código, veja **Workers & Pages → Deployments** e use uma versão compatível com o esquema D1. O rollback do Worker reverte apenas o código. O [guia de backup e recuperação](cloudflare/LEIA-ME.md#backup-e-restauração-independente) descreve a exportação, a verificação e a recuperação em novos recursos.

Para manutenção, monitore **Workers & Pages → Metrics** e **D1 → Metrics**. A produção é manual, o acesso administrativo é autenticado e a integração não publica fichas no futuro museu virtual.
