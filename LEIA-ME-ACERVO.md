# Acervo do Museu Mestre Bauer

O sistema usa uma interface em laranja e marrom para cadastrar, consultar, editar e arquivar fichas. Registra alterações de localização e situação no histórico de cada item.

## Executar no Windows

1. Baixe `MuseuMestreBauer.exe` para Windows de 64 bits.
2. Abra o executável. A janela do aplicativo mostra o endereço local, e a interface abre no navegador padrão.
3. Mantenha a janela do aplicativo aberta durante o uso. Para encerrar, pressione Ctrl+C na janela.

O arquivo de dados fica em `%APPDATA%\Museu Mestre Bauer\acervo.json` por padrão. O programa cria o arquivo ao salvar a primeira ficha. Use **Baixar backup** para guardar as fichas, fotos, arquivos de referência e o histórico em JSON. **Exportar CSV** gera uma planilha com os campos das fichas. Para abrir uma cópia JSON, encerre o aplicativo e inicialize com `-data caminho\acervo.json`. Para recuperar o inventário padrão, feche o aplicativo e substitua o arquivo de dados pela cópia escolhida.

O inventário começa vazio. Os registros do protótipo hospedado anteriormente ficam vinculados ao navegador e ao endereço daquele protótipo.

## Fichas e logotipo

A ficha segue as seções Identificação, Caracterização, Descrição, Aquisição e Imagens. O número de identificação mantém a pontuação do catálogo físico. O código Thesaurus é guardado como texto para preservar zeros iniciais.

Cada ficha aceita até quatro fotos JPEG ou PNG de até 2 MB por imagem. O backup JSON inclui as imagens. O CSV inclui os campos de texto e o nome do arquivo de referência. A seção **História e contexto** aceita um texto opcional e um arquivo de referência de até 200 MB (200.000.000 bytes) por ficha. O conteúdo do arquivo faz parte do backup JSON.

Para usar o logotipo oficial, salve a imagem como `logo.png` ou `logo.jpg` na mesma pasta do arquivo de dados e reinicie o aplicativo. No Windows, a pasta padrão é `%APPDATA%\Museu Mestre Bauer`. O logotipo pode ter até 4 MB.

## Hospedar em um servidor Linux

O binário em `release/` inclui a interface e a API. Use uma instância por arquivo de dados e guarde esse arquivo em disco persistente. Configure `ACERVO_USUARIO` e `ACERVO_SENHA` no serviço antes de iniciar.

```sh
./museu-mestre-bauer-linux-amd64 -serve -listen 127.0.0.1:18473 -data /var/lib/acervo/acervo.json
```

Configure o proxy reverso HTTPS para encaminhar as requisições a `127.0.0.1:18473`. Para aceitar um anexo de 200 MB junto das fotos, configure o proxy para aceitar requisições de pelo menos 280 MiB (por exemplo, `client_max_body_size 280m;` no Nginx) e ajuste os tempos de espera para conexões lentas. Esta versão usa uma credencial compartilhada para o acervo hospedado. Mantenha cópias periódicas do arquivo de dados e reserve acesso ao diretório para o usuário do serviço.

## Compilar

Use Go 1.23 ou mais recente a partir deste diretório.

```sh
go test ./...
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -buildvcs=false -trimpath -o release/MuseuMestreBauer.exe .
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -buildvcs=false -trimpath -o release/museu-mestre-bauer-linux-amd64 .
```

## Integração Cloudflare e GitHub

Para desenvolver localmente com Wrangler, preparar produção manual, consultar as cotas gratuitas e testar backup e restauração, veja [Infraestrutura do Museu Mestre Bauer](cloudflare/LEIA-ME.md).
