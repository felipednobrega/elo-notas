# Compilar APK Android no Windows

O projeto nativo está em `android/` (Capacitor, API 36). O build de teste usa a assinatura de depuração padrão do Android; publicação na Play Store requer chave de produção e um AAB assinado.

O script `scripts/android-build.ps1` mantém JDK, SDK e caches em `.tools/` neste projeto. As variáveis JAVA_HOME, ANDROID_HOME e GRADLE_USER_HOME são alteradas apenas no processo e restauradas ao terminar. Nenhuma instalação global é necessária.

Em PowerShell 7, na pasta do projeto:

```powershell
# Verificar as ferramentas disponíveis
& .\scripts\android-build.ps1 -Action Check

# Baixar JDK 21 e ferramentas oficiais do SDK depois de autorizar seus termos
& .\scripts\android-build.ps1 -Action Prepare -SdkDownloadAuthorized

# Ler e aceitar as licenças do Android, respondendo aos prompts
& .\scripts\android-build.ps1 -Action Licenses

# Instalar API 36 e Build Tools
& .\scripts\android-build.ps1 -Action Install

# Compilar frontend, sincronizar Capacitor e gerar APK debug
& .\scripts\android-build.ps1 -Action Build
```

Também é possível usar instalações existentes com `-JavaHome 'C:\caminho\jdk' -SdkRoot 'C:\caminho\sdk'`.

A preparação inicial baixa aproximadamente 350 MB de JDK e ferramentas de linha de comando, além de plataformas Android, Gradle e dependências Maven no primeiro build. Reserve pelo menos 3 GB livres; os downloads podem ultrapassar 1 GB. Builds seguintes reutilizam os caches locais.

O script valida os downloads usando os hashes publicados pelos repositórios oficiais. Não cria arquivos de licença nem envia respostas de aceitação automaticamente. Neste atendimento, o usuário autorizou explicitamente baixar o SDK e aceitar seus termos antes da compilação.

Fontes oficiais: [Android SDK](https://developer.android.com/studio), [sdkmanager](https://developer.android.com/tools/sdkmanager), [Adoptium API](https://adoptium.net/installation/ci-scripts/).
