# Android 1.2.2 — abertura e recuperação

Relato: versão 1.2.1 permanece em “Preparando seu espaço”. Sem logs do aparelho, a etapa nativa exata ainda não está confirmada.

Bloqueio reproduzido: `refreshMobileReminderNotifications` mantinha a fila do banco ocupada enquanto aguardava o plugin de notificações. A leitura do estado inicial, notas e perfil aguardava essa mesma fila. Agora a fila cobre apenas a consulta SQLite; permissões e agendamento ficam fora dela. Os serviços de lembretes e sincronização iniciam após a primeira leitura dos cadernos. Perfil e listas também aguardam esse estado inicial.

A abertura passa a informar a etapa atual. Chamadas de inicialização têm prazo de resposta; erros nativos recebidos como texto são preservados. Em falha, a tela mostra a mensagem e “Reabrir aplicativo”, sem spinner permanente. Não são apagados dados. O prazo não cancela operações nativas pendentes: não se inicia outra conexão concorrente; a recuperação recarrega o aplicativo. O encerramento de uma conexão com erro não bloqueia a apresentação da falha.

Validação: 65 testes automatizados passaram. `tests/mobile-startup-ui.mjs` testa a interface React em 390 × 844, com bridge Capacitor simulada e SQLite real: notificações sem resposta permitem abrir, criar, salvar e reabrir uma nota; banco sem resposta mostra erro de prazo e recuperação; rejeição nativa em texto fica visível. Os cenários preservam a nota existente. Não houve teste num celular Android físico.

APK final: `release/1.2.2/Elo-Android-1.2.2-teste.apk`, versionCode 5, 13.770.561 bytes. SHA-256: `cc953795d637dcf4200722fabc61a2719f2a25f4280f29c3fc4d47380e769b2c`. Assinatura verificada; mesmo certificado de teste das versões anteriores. Bundle e HTML conferidos contra a compilação atual por `scripts/verify-android-startup.mjs`.

O APK é um artefato local e fica fora do versionamento. Para atualizar uma instalação existente, mantenha a mesma chave de assinatura e instale sem desinstalar a versão anterior.
