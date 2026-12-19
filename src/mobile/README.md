# Armazenamento nativo móvel

`storage.js` usa o plugin Capacitor Community SQLite no Android/iOS e Filesystem no diretório privado `Directory.Data`. Não usa LocalStorage como banco e não acessa o serviço HTTP para operações locais.

Contratos:

- `initMobileStorage()` abre `elo`, cria schema e quatro cadernos iniciais. A revisão persistida evita repetir a criação de tabelas e índices nas próximas aberturas. PRAGMAs que retornam linhas usam `query`, conforme exigido pelo Android. Não instala exemplos como dados pessoais.
- `mobileApi(path, options)` replica a API local consumida pela interface. Escritas são serializadas; importações, backup e associação de mensagens usam transações.
- `await mobileMediaUrl(id)` resolve a URL local sob demanda, com cache e compartilhamento de consultas simultâneas para o mesmo arquivo. Arquivos ausentes retornam string vazia. A abertura não percorre a biblioteca de anexos.
- `getMobileDb()` expõe SQLiteDBConnection. Preferir `applySyncPage()` para evitar concorrência com transações locais.
- `applySyncPage(page)` aceita a página do serviço, verifica `authorized_chat_ids`, insere somente grupos autorizados e mensagens permitidas pelo filtro `own_only`. Não cria notas nem guarda mensagens automaticamente. A revogação de grupos não apaga notas já guardadas.
- `persistMobileMedia(id,{base64})` salva arquivo privado e atualiza o cache de URL. O chamador de sincronização deve verificar autorização antes de fazer download e persistir.
- `getSyncSettings()` e `saveSyncSettings()` mantêm vínculo e cursor locais. Estes dados não entram no backup exportado.
- `/whatsapp/*` delega ao módulo `sync.js`; as demais operações funcionam sem internet.

Backup móvel: JSON com `format: "elo-mobile"`, `version: 1`, tabelas e anexos Base64. Tem formato diferente do backup ZIP `.elo` do desktop, que deve ser restaurado no computador. A interface deve usar extensão `.elo-mobile` para distinguir os arquivos. Limite de 64 MB de anexos por backup móvel; importação limita 90 MB de arquivo JSON. Arquivos indisponíveis não entram no backup, preservando suas referências para informar a ausência.

Anexos locais: até dez arquivos por envio, com até 20 MB por arquivo. Imagens, vídeos, áudios, PDF e texto são aceitos. Download de anexos do WhatsApp depende da disponibilidade no serviço vinculado.

Pesquisa sem acentos usa colunas normalizadas e consultas com parâmetros vinculados. As listas têm limites de 60 notas, 50 mensagens da entrada e 100 mensagens da nota por página. Os índices cobrem caderno/status/datas e relacionamentos. A busca textual com LIKE faz varredura do conteúdo filtrado; não há promessa de FTS indexado no plugin móvel nesta versão.

Validação: `tests/mobile-storage.test.js` usa SQLite real em memória e mocks das interfaces nativas para verificar o contrato. Isso não substitui compilação de SDK nem testes em aparelho Android/iOS.
