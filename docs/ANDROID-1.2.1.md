# Elo Android 1.2.1

- Corrige o erro de abertura “Queries can be performed using SQLiteDatabase query or rawQuery methods only”: PRAGMAs que retornam linhas passam pela consulta nativa, separados da execução do schema.
- Não percorre os anexos ao abrir. URLs locais são resolvidas sob demanda, com cache e deduplicação de consultas simultâneas.
- Registra a revisão do schema para evitar repetir a criação de tabelas e índices em cada abertura. Bancos anteriores sem revisão são atualizados preservando notas e perfil.
- Mantém o identificador do aplicativo e a assinatura de teste anterior para permitir instalação como atualização. Não é necessário desinstalar a versão anterior.

Validação: 62 testes automatizados passaram, incluindo reprodução da rejeição do SQLite Android, atualização de banco existente e abertura com 10 mil referências de anexos sem consultas ao sistema de arquivos. Os testes usam SQLite real e adaptadores nativos simulados; não medem o tempo de abertura em um celular físico.

APK: `release/1.2.1/Elo-Android-1.2.1-teste.apk`, versionCode 4. Continua sendo uma compilação de teste, não uma distribuição da Play Store.

Build final verificado: 13.912.397 bytes, SHA-256 `5474976adc1bc770a51eeb525c884d354b943c1bd9b43d55ed6b7f62501396ef`. Assinatura APK v2 válida e certificado igual ao 1.2.0. `scripts/verify-android-startup.mjs` confirma que o APK contém o bundle atual com as correções.

O APK é um artefato de compilação local e não faz parte do versionamento do código.
