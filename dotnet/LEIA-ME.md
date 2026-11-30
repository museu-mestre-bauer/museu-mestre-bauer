# Acervo do Museu Mestre Bauer em C#/.NET

## Windows

1. Extraia todo o ZIP para uma pasta.
2. Feche a versão anterior do catálogo. Abra `MuseuMestreBauer.exe` na pasta extraída.
3. O catálogo abre em uma janela própria. A distribuição Windows inclui o runtime .NET, e a interface usa o [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

O aplicativo funciona localmente sem internet depois que o WebView2 está instalado. O arquivo padrão é `%APPDATA%\Museu Mestre Bauer\acervo.json`. A versão .NET lê as fichas, fotos, histórico e anexos desse mesmo arquivo. Se você usava outro caminho, execute `MuseuMestreBauer.exe -data "C:\caminho\acervo.json"`.

O backup JSON é compatível com o formato anterior. Para restaurar uma cópia, feche o catálogo e abra a cópia com a opção `-data`. Para usar o logotipo do museu, coloque `logo.png` ou `logo.jpg` junto do arquivo JSON.

## Hospedagem opcional

O pacote separado do servidor requer o **ASP.NET Core Runtime 10** e roda em Windows ou Linux. Use uma instância por arquivo de acervo em disco persistente. Configure `ACERVO_USUARIO` e `ACERVO_SENHA` nas variáveis de ambiente do serviço.

No Windows, por exemplo:

```powershell
dotnet Acervo.Server.dll -serve -listen 127.0.0.1:18473 -data "C:\Acervo\acervo.json"
```

Configure um proxy HTTPS à frente do aplicativo. Para permitir um anexo de 200 MB junto das fotos, aceite requisições de pelo menos 280 MiB e ajuste os tempos de espera. Fotos e anexos continuam no JSON, portanto o consumo de memória cresce com o tamanho do acervo.

## Compilar

A partir da raiz do código, use o SDK do .NET 10:

```text
dotnet publish dotnet/Windows/Acervo.Windows.csproj -c Release -r win-x64 --self-contained true
dotnet publish dotnet/Server/Acervo.Server.csproj -c Release --self-contained false -p:UseAppHost=false
```

A compilação incorpora os arquivos sob `web/` ao servidor .NET.
