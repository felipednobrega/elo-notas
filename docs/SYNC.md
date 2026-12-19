# Ponte de sincronização do Elo

A ponte expõe somente seu próprio router, em porta separada. Ela não publica a API desktop, arquivos de sessão do WhatsApp ou a pasta de dados. Por padrão, não abre nenhuma porta.

## Integração no processo local

```js
import { createSyncRouter, startSyncService } from './sync-service.js';
const sync = createSyncRouter(db, dataDir, emit);
sync.bindWhatsApp(wa);
// Estas operações pertencem SOMENTE à API local existente do desktop.
app.post('/api/sync/pair', (_req, res) => res.json(sync.createPairing()));
app.get('/api/sync/devices', (_req, res) => res.json(sync.listDevices()));
// Para revogar: sync.revokeDevice(id).
const listener = await startSyncService(sync);
// No encerramento: await listener.close(); sync.close();
```

`createSyncRouter(db, dataDir, emit, options?)` retorna `router`, `createPairing({name?})`, `listDevices()`, `revokeDevice(id)`, `status()`, `bindWhatsApp(wa)` e `close()`. `options.origins` configura origens exatas permitidas. `options.now` é usado somente nos testes.

Não monte `router` junto da API `/api/*` do desktop nem exponha `createPairing()` por endpoint remoto. O dono gera o código no computador já autorizado.

## Configuração explícita

- `ELO_SYNC_HOST`: ausente significa serviço desligado. `127.0.0.1` permite serviço HTTP local atrás de proxy HTTPS configurado pelo usuário.
- `ELO_SYNC_PORT`: porta independente, padrão `3443`.
- `ELO_SYNC_TLS_CERT` e `ELO_SYNC_TLS_KEY`: caminhos dos arquivos PEM. Obrigatórios para qualquer bind fora de loopback. O listener exige TLS 1.2 ou superior.
- `ELO_SYNC_ORIGINS`: lista de origens exatas separadas por vírgula, quando o cliente usa WebView. Exemplos: `capacitor://localhost,http://localhost,https://localhost`. Sem configuração, requisições com Origin são rejeitadas; clientes nativos sem Origin funcionam.

A conexão pela internet ou rede deve usar HTTPS com certificado confiável pelo dispositivo. Não há opção para aceitar certificado inválido. A ponte não configura automaticamente firewall, exposição à internet ou proxy. Cabeçalhos `X-Forwarded-Proto` não são aceitos como prova de HTTPS.

## Pareamento

`sync.createPairing()` retorna `{code,expiresAt,expires_at,ttl_seconds}`. O código tem oito dígitos, dura cinco minutos e só pode ser usado uma vez. Gerar outro código invalida o anterior.

Cliente envia `POST /pair/exchange` com JSON `{code,name}`. Resposta `201`: `{token,device:{id,name,created_at,last_seen_at},protocol:1}`. Guarde o token no armazenamento seguro do sistema operacional, nunca em URLs ou logs. O banco do serviço guarda somente seu hash. A revogação local bloqueia imediatamente novas requisições do dispositivo.

## Sincronização

Todas as rotas abaixo exigem `Authorization: Bearer <token>`:

- `GET /sync?limit=100&cursor=<opaque>`: lotes entre 1 e 200 mensagens. Não envie cursor na primeira chamada. Resposta: `{protocol,server_time,messages,notebooks,chats,authorized_chat_ids,reset,cursor,has_more}`.
- `GET /media/:uuid`: baixa anexo autorizado; o mesmo Bearer é obrigatório inclusive nas requisições Range.
- `GET /whatsapp/status`: estado e QR Code, quando disponível.
- `POST /whatsapp/connect` e `POST /whatsapp/disconnect`: inicia ou encerra o vínculo do WhatsApp.
- `GET /whatsapp/groups`: carrega somente nomes de grupos para seleção explícita.
- `PUT /whatsapp/rules`: JSON `{groups:[{id}],notebook_id,own_only,include_media}`. Valida contra a lista de grupos carregada. `notebook_id` usa `personal` por padrão. Substitui a seleção de grupos acompanhados.
- `POST /whatsapp/import`: JSON `{ids:[groupId]}`. Importa somente grupos atualmente autorizados.

`GET /health` é público e retorna apenas `{service:'elo-sync',protocol:1}`.

Os nomes das mensagens seguem o banco: `id`, `chat_id`, `sender`, `body`, `type`, `from_me`, `sent_at`, `created_at`, `media_path`, `media_name`, `media_mime`, mais `chat_name` e `notebook_id`. Timestamps são milissegundos. `chats` contém `chat_id`, `notebook_id`, `own_only`, `include_media` e `name`.

O cursor é opaco e usa a ordenação `(created_at,id)`. `has_more:true` pede outro lote. Cada lote também retorna a lista atual de grupos autorizados e seus cadernos. Mudanças de autorização produzem `reset:true`; o cliente deve reiniciar a importação daquele escopo, mesclar por `id` e remover conteúdo fora do escopo autorizado. Mudar `own_only` ou `include_media` também reinicia o escopo. Conteúdo não vira nota automaticamente: ele entra na caixa de entrada para confirmação da pessoa.

Para reprodução offline, o cliente baixa o anexo com Bearer e salva um arquivo local, passando o arquivo ao reprodutor. Não use URL de mídia sem autenticação em `<audio>` ou `<video>`. Não sincronize o token do dispositivo com backups comuns das notas.

A sincronização é uma ponte de mensagens e cadernos, não sincronização bidirecional de todas as edições de notas. O dono autorizado pode controlar o WhatsApp vinculado e selecionar os grupos, mas conversas individuais continuam excluídas de todas as consultas de sincronização.

## Verificação

`node --test tests/sync.test.js` cobre códigos, expiração, uso único, tokens, escopo de grupo, empate de cursor, anexos, revogação, limites, CORS, controle WhatsApp e bloqueio de HTTP na LAN.
