# M365 Signature Manager

Applicazione web self-hosted (Docker) per gestire in modo centralizzato le firme di Outlook degli utenti di **uno o più tenant Microsoft 365**.

- **Multi-tenant**: ogni tenant ha la propria connessione, i propri utenti, template, placeholder, pianificazioni e storico.
- **Firme per utente**: anteprima renderizzata, editor HTML ed **editor visuale completo** affiancati (caratteri, dimensioni, colori, allineamenti, rientri, elenchi, tabelle, link, immagini). Puoi anche incollare una firma copiata da una mail.
- **Attributi utente**: tutti gli attributi compilati (`Get-User` + `Get-EXOMailbox`, inclusi CustomAttribute1-15).
- **Placeholder** collegati agli attributi, con valori di riserva e blocchi condizionali.
- **Template** applicabili in blocco a tutti gli utenti, a quelli selezionati o a quelli filtrati per attributo.
- **Pianificazioni** che riapplicano i template automaticamente, ad esempio quando cambiano gli attributi degli utenti.
- **Storico completo** nel database: firme (prima/dopo), attributi utente, caselle aggiunte e rimosse, template, placeholder, pianificazioni.
- **Accesso protetto** con OAuth **Microsoft 365 / Entra ID** e **Google Workspace**, più un amministratore locale di emergenza.
- **Aggiornamenti** controllati su GitHub, con changelog e installazione dall'interfaccia.

| | |
|---|---|
| ![Utenti](docs/screenshots/02-utenti.png) | ![Editor visuale](docs/screenshots/03-editor-visuale.png) |
| ![Template](docs/screenshots/06-template.png) | ![Storico](docs/screenshots/11-storico-dettaglio.png) |

Altre schermate sono nella sezione [Interfaccia](#interfaccia).

---

## Indice

1. [Come funziona](#come-funziona)
2. [Installazione con Docker](#installazione-con-docker)
3. [Collegare un tenant Microsoft 365](#collegare-un-tenant-microsoft-365)
4. [Accesso con OAuth (Microsoft 365 e Google Workspace)](#accesso-con-oauth)
5. [Roaming signatures: cosa sapere](#roaming-signatures-cosa-sapere)
6. [Placeholder](#placeholder)
7. [Pianificazioni](#pianificazioni)
8. [Storico](#storico)
9. [Aggiornamenti](#aggiornamenti)
10. [Interfaccia](#interfaccia)
11. [Backup e sicurezza](#backup-e-sicurezza)
12. [Sviluppo](#sviluppo)

---

## Come funziona

```
Browser ──HTTPS──▶ Node.js (web, API, OAuth, scheduler, SQLite)
                        │
                        ├── worker PowerShell 7 per tenant
                        │     └─ ExchangeOnlineManagement (app-only con certificato)
                        │          ├─ Get-User / Get-EXOMailbox            → utenti e attributi
                        │          ├─ Get/Set-MailboxMessageConfiguration  → firme
                        │          └─ Get/Set-OrganizationConfig           → roaming signatures
                        └── /data (volume): database, chiave, aggiornamenti
```

- Microsoft non offre API Graph per le firme. L'unico metodo supportato è **`Set-MailboxMessageConfiguration`**, che imposta la firma di **Outlook sul web** e del **nuovo Outlook per Windows**.
- Ogni tenant si collega con una **registrazione app Entra ID e un certificato**, senza password né login interattivi. È il metodo previsto da Microsoft per i processi automatici e permette le pianificazioni.
- Segreti e certificati sono **cifrati** nel database (AES-256-GCM).

## Installazione con Docker

Requisiti: Docker con Docker Compose, architettura **amd64**.

```bash
git clone https://github.com/vischio96/M365-Signature-Manager.git
cd M365-Signature-Manager
cp .env.example .env        # imposta almeno BASE_URL e ADMIN_PASSWORD
docker compose up -d        # usa l'immagine pubblicata su GHCR (oppure: docker compose up -d --build)
```

Apri `BASE_URL` (predefinito `http://localhost:8080`; la porta si cambia con `PORT` nel file `.env`) e accedi con l'utente **`admin`** e la password di `ADMIN_PASSWORD`. Se non l'hai impostata, ne viene generata una al primo avvio e stampata nei log (`docker compose logs`).

In produzione pubblica l'app dietro un reverse proxy con HTTPS (Traefik, Caddy, Nginx…). Imposta `BASE_URL=https://…` e `TRUST_PROXY=true`.

Per provare l'applicazione senza collegare un tenant avvia con `DEMO=true`: viene creato un tenant dimostrativo con dati fittizi.

### Variabili d'ambiente principali

| Variabile | Descrizione |
|---|---|
| `PORT` | Porta dell'interfaccia web, sia nel container sia sull'host (predefinita `8080`) |
| `BASE_URL` | URL pubblico dell'app, usato per gli URI di reindirizzamento OAuth |
| `TRUST_PROXY` | `true` se dietro un reverse proxy |
| `APP_SECRET` | Chiave di cifratura dei segreti. Se vuota viene generata nel volume. **Non cambiarla** dopo l'uso |
| `ADMIN_PASSWORD` | Password dell'utente locale `admin` |
| `LOCAL_LOGIN` | `false` per disattivare l'accesso locale (con OAuth configurato) |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT_ID` | OAuth Microsoft (in alternativa alla UI) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_HOSTED_DOMAIN` | OAuth Google (in alternativa alla UI) |
| `ALLOWED_EMAILS`, `ALLOWED_DOMAINS` | Elenchi di accesso (separati da virgola) |
| `UPDATE_CHECK`, `UPDATE_REPO`, `GITHUB_TOKEN` | Controllo aggiornamenti |
| `TZ` | Fuso orario delle pianificazioni (predefinito `Europe/Rome`) |
| `DEMO` | `true` per il tenant dimostrativo |

L'elenco completo è in [`.env.example`](.env.example).

## Collegare un tenant Microsoft 365

Nella scheda **Tenant** premi **+ Nuovo tenant**, inserisci un nome e salva. Puoi farlo anche dal menu dei tenant in alto, con **＋ Aggiungi tenant…**. La stessa guida è disponibile nella scheda Tenant.

Serve un account **Amministratore globale** nel tenant da collegare, oppure *Amministratore applicazioni cloud* per i passaggi 1–3 e *Amministratore ruoli con privilegi* per il passaggio 4. Console: [entra.microsoft.com](https://entra.microsoft.com).

**1. Registra l'applicazione**
1. **Identità › Applicazioni › Registrazioni app › + Nuova registrazione**.
2. Nome, ad esempio `Signature Manager`. Tipi di account: *Solo account in questa directory organizzativa*. Lascia vuoto l'URI di reindirizzamento e premi **Registra**.
3. Nella **Panoramica** copia l'**ID applicazione (client)** nel campo *Application ID*.
4. Il **dominio del tenant** è il dominio `…onmicrosoft.com` (**Identità › Panoramica**).

**2. Concedi il permesso Exchange**
1. **Autorizzazioni API › + Aggiungi un'autorizzazione**.
2. Scheda **API usate dalla mia organizzazione**: cerca **Office 365 Exchange Online** (non *Microsoft Graph*).
3. **Autorizzazioni applicazione › Exchange ›** `Exchange.ManageAsApp` **› Aggiungi autorizzazioni**.
4. **Concedi consenso amministratore per &lt;tenant&gt;**: lo stato deve diventare verde, *Concesso*.

**3. Carica il certificato**
1. Nell'app premi **Genera nuovo certificato** e poi **Scarica certificato pubblico (.cer)**. In alternativa puoi caricare un tuo `.pfx`.
2. In Entra: **Certificati e segreti › Certificati › Carica certificato**, seleziona il `.cer` e premi **Aggiungi**.
3. Controlla che l'identificazione personale (thumbprint) coincida con quella mostrata dall'app.

**4. Assegna il ruolo Amministratore di Exchange all'app**
1. **Identità › Ruoli e amministratori › Ruoli e amministratori**. Il ruolo si assegna da qui, non dalla registrazione app.
2. Cerca **Exchange** e apri **Amministratore di Exchange** (*Exchange Administrator*).
3. **+ Aggiungi assegnazioni › Nessun membro selezionato**: cerca l'app con il nome della registrazione, selezionala e premi **Seleziona**.
4. **Senza PIM**: premi **Aggiungi**. **Con PIM** (Entra ID P2): premi **Avanti**, scegli **Attiva** e **Assegnata in modo permanente** (non *Idonea*), inserisci una motivazione e premi **Assegna**.
5. Verifica in **Applicazioni aziendali ›** la tua app **› Ruoli e amministratori**: il ruolo deve risultare attivo.

Se l'app non compare nella ricerca, apri la registrazione app › **Panoramica** e clicca *Applicazione gestita nella directory locale*: così l'applicazione aziendale viene creata.

In alternativa puoi assegnare il ruolo da PowerShell, con il modulo `Microsoft.Graph`:

```powershell
Connect-MgGraph -Scopes "RoleManagement.ReadWrite.Directory","Application.Read.All"
$sp   = Get-MgServicePrincipal -Filter "appId eq '<APPLICATION-ID>'"
$role = Get-MgRoleManagementDirectoryRoleDefinition -Filter "displayName eq 'Exchange Administrator'"
New-MgRoleManagementDirectoryRoleAssignment -PrincipalId $sp.Id -RoleDefinitionId $role.Id -DirectoryScopeId "/"
```

**5. Collega il tenant**
Inserisci dominio e Application ID, premi **Salva** e poi **Verifica connessione**. Ruolo e permessi possono impiegare **da qualche minuto fino a circa 30 minuti** per diventare effettivi.

Il certificato generato dura 2 anni. La scadenza è visibile nella scheda Tenant.

Il menu dei tenant in alto mostra accanto a ogni nome lo stato delle roaming signatures: *✓ posticipate*, *⚠ attive* oppure *○ da configurare*.

### Utenti disabilitati

Dalla scheda **Utenti** puoi **disabilitare** singole caselle oppure quelle selezionate, ad esempio ex dipendenti o account di servizio. Le caselle disabilitate sono escluse da panoramica, invii massivi e pianificazioni, e restano consultabili con il filtro *Disabilitati*. L'account Microsoft 365 non viene modificato. Abilitazioni e disabilitazioni sono registrate nello storico.

## Accesso con OAuth

Le impostazioni sono nella scheda **Impostazioni**, oppure nelle variabili d'ambiente. Gli **URI di reindirizzamento** da registrare sono mostrati nella pagina e hanno questa forma:

- Microsoft: `BASE_URL/auth/callback/microsoft`
- Google: `BASE_URL/auth/callback/google`

**Microsoft 365 / Entra ID**: crea una registrazione app con piattaforma **Web** e l'URI qui sopra, poi un **client secret**. Gli ambiti richiesti sono `openid email profile`, senza consenso amministratore. Se indichi il **Tenant ID** (o il dominio), possono accedere solo gli account di quel tenant.

**Google Workspace**: in Google Cloud Console crea delle **credenziali OAuth** di tipo *Applicazione web* con l'URI qui sopra. Con **Dominio Workspace consentito** possono accedere solo gli account di quel dominio.

**Chi può accedere**:
- Se compili *Email autorizzate* e/o *Domini autorizzati*, accede solo chi è in elenco.
- Senza elenchi accedono solo gli account del tenant Microsoft o del dominio Google configurati.

Gli utenti che hanno effettuato l'accesso compaiono in *Impostazioni › Utenti dell'applicazione*, dove puoi disabilitarli. L'utente locale `admin` resta disponibile come accesso di emergenza, finché non lo disattivi.

## Roaming signatures: cosa sapere

Con le **roaming signatures** (impostazione predefinita di Microsoft 365) le firme create dagli utenti sono salvate nella casella in un formato **non accessibile tramite API pubbliche**. Per questo:

- le firme create dagli utenti in Outlook sul web non sono leggibili dall'app e risultano vuote;
- le firme impostate dall'app vengono **ignorate** da Outlook sul web e dal nuovo Outlook.

Per gestire le firme dall'app devi **posticipare** le roaming signatures del tenant (`Set-OrganizationConfig -PostponeRoamingSignaturesUntilLater $true`), dal banner o dal badge in alto. È un'impostazione per tutto il tenant. Prima recupera le firme che vuoi conservare: copiale da Outlook sul web e incollale nell'**editor visuale**.

**Outlook classico per Windows e Outlook per Mac** usano firme proprie, che questo metodo non modifica.

## Placeholder

| Sintassi | Effetto |
|---|---|
| `{{Nome}}` | Valore del placeholder personalizzato o dell'attributo `Nome` (maiuscole/minuscole indifferenti) |
| `{{Nome\|testo}}` | Usa *testo* se il valore è vuoto |
| `{{#Nome}}…{{/Nome}}` | Il blocco compare solo se `Nome` è valorizzato |
| `{{^Nome}}…{{/Nome}}` | Il blocco compare solo se `Nome` è vuoto |

I **placeholder personalizzati** (scheda *Placeholder*, uno per tenant) associano un nome a un attributo, ad esempio `Cellulare → MobilePhone`, oppure a una combinazione di attributi, ad esempio `{{StreetAddress}}, {{PostalCode}} {{City}}`.

Clicca un placeholder (chip o tabella attributi) per inserirlo **nel punto del cursore**, sia nell'editor HTML sia in quello visuale.

## Pianificazioni

Ogni template può avere una o più pianificazioni (scheda *Template › Pianificazioni*). Puoi impostare:

- **frequenza**: ogni ora, ogni giorno, giorni feriali, ogni settimana, ogni mese, oppure un'espressione cron;
- **destinatari**: tutte le caselle, quelle con un attributo (es. `Department` contiene `Vendite`), oppure caselle specifiche, eventualmente solo utenti o solo condivise;
- **opzioni**: sincronizzare gli attributi prima di applicare, applicare solo se la firma risultante è cambiata, flag nuovi messaggi/risposte, versione testo, saltare gli utenti con placeholder vuoti.

Ogni esecuzione registra un riepilogo e il dettaglio per casella nello storico.

## Storico

Il database (SQLite, nel volume `/data`) conserva:

- ogni modifica di firma, manuale, massiva o pianificata, con **HTML prima e dopo**;
- le **modifiche esterne** rilevate durante le scansioni;
- le variazioni degli **attributi utente** e le caselle aggiunte o rimosse;
- le modifiche a template, placeholder, pianificazioni, tenant e impostazioni, con l'autore.

Dalla scheda **Storico** puoi confrontare prima e dopo e ricaricare una versione nell'editor per ripristinarla.

## Aggiornamenti

L'app controlla le **release GitHub** di questo repository e, se ne trova di più recenti, mostra il changelog e chiede se aggiornare.

- **Aggiorna ora** scarica il codice della release nel volume dati e riavvia l'applicazione. Se la nuova versione non parte, il launcher torna da solo alla versione dell'immagine.
- Le modifiche che richiedono una nuova immagine (PowerShell, modulo Exchange) vanno installate con `docker compose pull && docker compose up -d`.

Le versioni seguono il [versionamento semantico](https://semver.org/lang/it/) e sono elencate nel [CHANGELOG](CHANGELOG.md).

## Interfaccia

| Accesso | Utenti |
|---|---|
| ![](docs/screenshots/01-login.png) | ![](docs/screenshots/02-utenti.png) |
| **Editor visuale con pannello link** | **Struttura delle tabelle e strumenti tabella** |
| ![](docs/screenshots/03-editor-visuale.png) | ![](docs/screenshots/04-editor-tabelle.png) |
| **Panoramica firme** | **Template con anteprima per utente** |
| ![](docs/screenshots/05-panoramica.png) | ![](docs/screenshots/06-template.png) |
| **Pianificazioni** | **Modifica pianificazione** |
| ![](docs/screenshots/07-pianificazioni.png) | ![](docs/screenshots/08-pianificazione-modifica.png) |
| **Placeholder** | **Storico** |
| ![](docs/screenshots/09-placeholder.png) | ![](docs/screenshots/10-storico.png) |
| **Confronto prima/dopo** | **Attributi modificati** |
| ![](docs/screenshots/11-storico-dettaglio.png) | ![](docs/screenshots/12-storico-attributi.png) |
| **Configurazione tenant** | **Guida: assegnazione del ruolo** |
| ![](docs/screenshots/13-tenant.png) | ![](docs/screenshots/16-tenant-guida-ruolo.png) |
| **Utente disabilitato** | **Impostazioni** |
| ![](docs/screenshots/15-utente-disabilitato.png) | ![](docs/screenshots/14-impostazioni.png) |

Gli screenshot sono generati automaticamente dalla CI con il tenant dimostrativo (`DEMO=true`), che usa i dati fittizi dell'organizzazione di esempio *Contoso*.

## Backup e sicurezza

- **Backup**: salva il volume `/data` (database `signature-manager.db`, eventuale `.app_secret`, aggiornamenti installati). Senza la stessa `APP_SECRET` i segreti salvati non sono leggibili.
- Le API richiedono una sessione valida. Le richieste di modifica richiedono un header anti-CSRF e i cookie sono `HttpOnly` e `SameSite=Lax`.
- Le anteprime delle firme sono isolate in iframe sandbox senza script. L'HTML incollato viene ripulito da script e attributi pericolosi.
- I certificati dei tenant non lasciano mai il server, tranne la parte pubblica (`.cer`).

## Sviluppo

Requisiti: Node.js ≥ 22.13 (consigliato 24) e, per i tenant reali, PowerShell 7 con `ExchangeOnlineManagement`.

```bash
cd app
DEMO=true ADMIN_PASSWORD=dev-password-123 node --disable-warning=ExperimentalWarning server.js
node --test "../tests/unit/*.test.js"
```

Il backend non ha dipendenze npm: usa solo moduli integrati di Node, incluso `node:sqlite`.

La CI (GitHub Actions) esegue i test unitari, costruisce l'immagine, avvia un container in modalità demo, verifica il worker PowerShell e le API e rigenera gli screenshot. Il workflow *Release image* pubblica l'immagine su GHCR a ogni tag `vX.Y.Z`.
