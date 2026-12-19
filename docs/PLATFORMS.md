# Versões nativas e limites da entrega

O projeto tem alvos independentes para **Windows, macOS, Android e iOS**. Não usa service worker, manifest de instalação de site ou servidor remoto para abrir notas no celular. Android/iOS usam Capacitor 8 com SQLite e arquivos privados do dispositivo; desktop usa Electron com Node embarcado.

## O que pode ser validado nesta máquina

Esta máquina tem Windows e Node 24. O SDK Android e o JDK 21 foram preparados localmente na pasta .tools, com autorização do usuário. Os builds e testes Android dependem da conclusão da compilação e de validação em aparelho/emulador. macOS e Xcode não estão disponíveis aqui: os projetos Apple estão preparados, mas IPA e DMG não foram compilados ou validados.

## Android

1. Instale Android Studio compatível com Capacitor 8, JDK 21 e Android SDK 36.
2. `pnpm install`, `pnpm build`, `pnpm exec cap sync android`.
3. `cd android` e `gradlew.bat assembleDebug` (Windows) ou `./gradlew assembleDebug` (macOS/Linux).
4. O APK de teste será `android/app/build/outputs/apk/debug/app-debug.apk`.

O APK de debug tem assinatura de desenvolvimento. Para distribuição oficial, gere sua chave de release e APK/AAB assinado; nunca adicione a chave ao repositório.

## iPhone/iPad

1. Em um Mac com Xcode compatível com Capacitor 8: `pnpm install`, `pnpm build`, `pnpm exec cap sync ios`.
2. `pnpm exec cap open ios`. No Xcode, selecione sua equipe Apple e o iPhone de destino.
3. Use Product → Archive e a distribuição da sua conta Apple (TestFlight/App Store ou método autorizado para os dispositivos).

Um ZIP de simulador não instala em um iPhone real. A entrega de IPA distribuível exige certificados e perfil do proprietário; eles não foram fornecidos nesta sessão.

## macOS

Em um Mac com Node 24: `pnpm install` e `pnpm dist:mac`. O processo inclui o Node correto da arquitetura do Mac e gera DMG/ZIP em `release/`. Distribuição pública exige assinatura Developer ID e notarização. O projeto não contém certificado Apple e não altera as proteções do sistema para instalar versões não assinadas.

## Compilação automatizada

`.github/workflows/native-builds.yml` prepara jobs manuais para APK Android de teste, macOS não assinado e iOS simulador. A execução é iniciada pela aba Actions do GitHub. Só conta como build validado após execução e teste dos artefatos nas respectivas plataformas.

## Sincronização vinculada

A ponte aceita apenas grupos explicitamente escolhidos, com autorização por dispositivo. Ela sincroniza mensagens e arquivos para a caixa de entrada; as notas são organizadas localmente. Não existe, nesta versão, sincronização bidirecional de edição de notas entre dispositivos.

Configure o serviço com certificado HTTPS confiável e endereço acessível pelos celulares. Consulte `docs/SYNC.md`. No computador, Configurações → gerar código de vínculo; no celular, informe a URL HTTPS e o código. A ponte precisa estar ligada para receber mensagens; notas locais e mídias baixadas continuam disponíveis offline. O serviço não foi hospedado automaticamente e nenhuma conta WhatsApp pessoal foi conectada.

## Backup móvel

O backup móvel é JSON próprio com mensagens, notas e mídias; o backup desktop é ZIP com SQLite. Os formatos precisam ser identificados claramente na interface. Não presumir que renomear a extensão converte os formatos. Use a sincronização vinculada para trazer mensagens ao celular.

## Artefatos gerados nesta sessão
Windows: release/1.1.0/Elo-Instalador-1.1.0.exe. Android: release/1.1.0/Elo-Android-1.1.0-teste.apk, compilação debug concluída. O pacote Windows foi iniciado com runtime próprio e validou salvamento de lembrete e integridade SQLite. Android compilado não equivale a teste em aparelho real. Apple ainda depende de Mac/Xcode e credenciais de distribuição. O atalho Elo Notas na área de trabalho aponta para a versão Windows 1.1.0.
