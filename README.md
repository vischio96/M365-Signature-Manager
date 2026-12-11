# Email Signature Manager

Applicazione web self-hosted (Docker) per gestire in modo centralizzato le firme email degli utenti di **uno o più tenant**, su tre piattaforme:

| | Piattaforma | Utenti | Firme |
|---|---|---|---|
| <img src="app/public/provider-m365.svg" width="22" alt=""> | **Microsoft 365** | letti dal tenant (Exchange Online) | impostate su Outlook sul web e nuovo Outlook |
| <img src="app/public/provider-google.svg" width="22" alt=""> | **Google Workspace** | letti dalla Directory di Google | impostate su Gmail (indirizzo principale) |
| <img src="app/public/provider-local.svg" width="22" alt=""> | **Locale** | creati a mano o importati da CSV | composte nell'app e scaricate in HTML |

- **Multi-tenant e multi-piattaforma**: ogni tenant ha la propria piattaforma, connessione, utenti, template, placeholder, pianificazioni e storico. Il logo della piattaforma compare accanto al tenant.
- **Firme per utente**: anteprima renderizzata, editor HTML ed **editor visuale completo** affiancati (caratteri, dimensioni, colori, allineamenti, rientri, elenchi, tabelle, link, immagini). Puoi anche incollare una firma copiata da una mail.
- **Attributi utente**: tutti gli attributi compilati (Microsoft 365: `Get-User` + `Get-EXOMailbox`, inclusi CustomAttribute1-15; Google Workspace: profilo della Directory e schemi personalizzati; locale: attributi liberi).
- **Contenuti remoti**: per ogni template e firma, l'elenco di immagini, link e risorse esterne con l'URL di destinazione, l'anteprima, i domini contattati e gli avvisi (http, immagini non raggiungibili, testo alternativo mancante).
- **Placeholder** collegati agli attributi, con valori di riserva e blocchi condizionali.
- **Template** applicabili in blocco a tutti gli utenti, a quelli selezionati o a quelli filtrati per attributo.
- **Pianificazioni** che riapplicano i template automaticamente, ad esempio quando cambiano gli attributi degli utenti.
- **Storico completo** nel database: firme (prima/dopo), attributi utente, caselle aggiunte e rimosse, template, placeholder, pianificazioni.
- **Accesso protetto** con OAuth **Microsoft 365 / Entra ID** e **Google Workspace**, più un amministratore locale di emergenza.
- **Aggiornamenti** controllati su GitHub, con changelog e installazione dall'interfaccia.

| | |
|---|---|
| ![Utenti](docs/screenshots/02-utenti.png) | ![Editor visuale](docs/screenshots/03-editor-visuale.png) |
| ![Template](docs/screenshots/06-template.png) | ![Contenuti remoti](docs/screenshots/17-contenuti-remoti.png) |
| ![Nuovo tenant](docs/screenshots/13-tenant.png) | ![Storico](docs/screenshots/11-storico-dettaglio.png) |

Altre schermate sono nella sezione [Interfaccia](#interfaccia).

---

## Indice

1. [Come funziona](#come-funziona)
2. [Installazione con Docker](#installazione-con-docker)
3. [Creare un tenant: scegliere la piattaforma](#creare-un-tenant-scegliere-la-piattaforma)
4. [Collegare un tenant Microsoft 365](#collegare-un-tenant-microsoft-365)
5. [Collegare Google Workspace](#collegare-google-workspace)
6. [Tenant locale](#tenant-locale)
7. [Accesso con OAuth (Microsoft 365 e Google Workspace)](#accesso-con-oauth)
8. [Roaming signatures: cosa sapere](#roaming-signatures-cosa-sapere)
9. [Placeholder](#placeholder)
10. [Contenuti remoti](#contenuti-remoti)
11. [Pianificazioni](#pianificazioni)
12. [Storico](#storico)
13. [Aggiornamenti](#aggiornamenti)
14. [Interfaccia](#interfaccia)
15. [Backup e sicurezza](#backup-e-sicurezza)
16. [Sviluppo](#sviluppo)
17. [Da M365 Signature Manager a Email Signature Manager](#da-m365-signature-manager-a-email-signature-manager)

---

## Come funziona

```
Browser ──HTTPS──▶ Node.js (web, API, OAuth, scheduler, SQLite)
                        │
                        ├── Microsoft 365: worker PowerShell 7 per tenant
                        │     └─ ExchangeOnlineManagement (app-only con certificato)
                        │          ├─ Get-User / Get-EXOMailbox            → utenti e attributi
                        │          ├─ Get/Set-MailboxMessageConfiguration  → firme
                        │          └─ Get/Set-OrganizationConfig           → roaming signatures
                        │
                        ├── Google Workspace: API REST (account di servizio + delega a livello di dominio)
                        │     ├─ Admin SDK Directory API  users.list       → utenti e attributi
                        │     └─ Gmail API  users.settings.sendAs          → firme
                        │
                        ├── Locale: utenti e firme solo nel database (download in HTML)
                        │
                        └── /data (volume): database, chiave, aggiornamenti
```

- **Microsoft 365**: Microsoft non offre API Graph per le firme. L'unico metodo supportato è **`Set-MailboxMessageConfiguration`**, che imposta la firma di **Outlook sul web** e del **nuovo Outlook per Windows**. Ogni tenant si collega con una **registrazione app Entra ID e un certificato**, senza password né login interattivi.
- **Google Workspace**: un **account di servizio** con **delega a livello di dominio** legge gli utenti (impersonando un amministratore) e imposta la firma Gmail di ciascun utente (impersonando l'utente). Il token è firmato dall'app con la chiave JSON, senza librerie esterne.
- **Locale**: nessuna connessione. Gli utenti si creano a mano o da CSV, la firma si compone con template e placeholder e si scarica in HTML.
- Segreti, certificati e chiavi degli account di servizio sono **cifrati** nel database (AES-256-GCM).

## Installazione con Docker

Requisiti: Docker con Docker Compose, architettura **amd64**.

```bash
git clone https://github.com/vischio96/Email-Signature-Manager.git
cd Email-Signature-Manager
cp .env.example .env        # imposta almeno BASE_URL e ADMIN_PASSWORD
docker compose up -d        # usa l'immagine pubblicata su GHCR (oppure: docker compose up -d --build)
```

Apri `BASE_URL` (predefinito `http://localhost:8080`; la porta si cambia con `PORT` nel file `.env`) e accedi con l'utente **`admin`** e la password di `ADMIN_PASSWORD`. Se non l'hai impostata, ne viene generata una al primo avvio e stampata nei log (`docker compose logs`).

In produzione pubblica l'app dietro un reverse proxy con HTTPS (Traefik, Caddy, Nginx…). Imposta `BASE_URL=https://…` e `TRUST_PROXY=true`.

Per provare l'applicazione senza collegare un tenant avvia con `DEMO=true`: vengono creati tre tenant dimostrativi (Microsoft 365, Google Workspace e locale) con dati fittizi.

Per i tenant Google Workspace e locali PowerShell non serve: l'immagine lo include per i tenant Microsoft 365.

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
| `DEMO` | `true` per i tenant dimostrativi |

L'elenco completo è in [`.env.example`](.env.example).

## Creare un tenant: scegliere la piattaforma

Nella scheda **Tenant** premi **+ Nuovo tenant**, oppure usa **＋ Aggiungi tenant…** dal menu dei tenant in alto. Scegli la piattaforma:

- **Microsoft 365**: dominio del tenant, Application ID e certificato, come descritto più sotto.
- **Google Workspace**: dominio, email dell'amministratore e chiave JSON dell'account di servizio.
- **Locale**: basta un nome. Gli utenti li crei tu.

La piattaforma si sceglie alla creazione e non si può cambiare in seguito. Il suo logo compare nella lista dei tenant, nella scheda del tenant e accanto al menu dei tenant in alto. Il menu indica anche lo stato: per Microsoft 365 *✓ roaming posticipate*, *⚠ roaming attive*, oppure *○ da configurare*.

Le funzioni dell'interfaccia si adattano alla piattaforma del tenant attivo:

| Funzione | Microsoft 365 | Google Workspace | Locale |
|---|---|---|---|
| Sincronizzazione utenti e attributi | ✓ | ✓ | — (manuale o CSV) |
| Lettura e scansione delle firme esistenti | ✓ | ✓ | — (firme salvate nell'app) |
| Scrittura della firma | Outlook sul web, nuovo Outlook | Gmail (indirizzo principale) | Download in HTML |
| Caselle condivise | ✓ | — | ✓ |
| *Aggiungi ai nuovi messaggi / risposte*, versione testo | ✓ | — (Gmail usa la firma come predefinita) | — |
| Roaming signatures | ✓ | — | — |
| Template, placeholder, invio massivo, pianificazioni, storico, contenuti remoti | ✓ | ✓ | ✓ |

## Collegare un tenant Microsoft 365

Crea il tenant scegliendo **Microsoft 365**, inserisci un nome e salva. La stessa guida è disponibile nella scheda Tenant.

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

## Collegare Google Workspace

Le firme sono quelle di **Gmail sul web** per l'indirizzo principale di ogni utente, impostate con la Gmail API (`users.settings.sendAs`). Gli utenti e i loro attributi arrivano dalla **Admin SDK Directory API**. Serve un **super amministratore** di Google Workspace e un progetto in [Google Cloud Console](https://console.cloud.google.com). La stessa guida è disponibile nella scheda Tenant.

**1. Crea il progetto e abilita le API**
1. In Google Cloud Console crea un progetto (es. `signature-manager`) o scegline uno esistente.
2. **API e servizi › Libreria**: abilita **Admin SDK API** e **Gmail API**.

**2. Crea l'account di servizio e la chiave JSON**
1. **IAM e amministrazione › Account di servizio › + Crea account di servizio**, ad esempio `signature-manager`. Non servono ruoli sul progetto.
2. Apri l'account di servizio › **Chiavi › Aggiungi chiave › Crea nuova chiave › JSON**: il file viene scaricato.
3. Nell'app crea il tenant scegliendo **Google Workspace**, salva e carica il file JSON in *Account di servizio Google* con **Carica chiave**. L'app mostra il **Client ID** dell'account di servizio.

Se la creazione della chiave è bloccata, l'organizzazione applica il criterio `iam.disableServiceAccountKeyCreation`: un amministratore dell'organizzazione Cloud deve disattivarlo per il progetto (**IAM e amministrazione › Criteri dell'organizzazione**).

**3. Autorizza la delega a livello di dominio**
1. In [admin.google.com](https://admin.google.com), come super amministratore: **Sicurezza › Accesso e controllo dei dati › Controlli API › Gestisci delega a livello di dominio › Aggiungi nuovo**.
2. **ID client**: il Client ID mostrato dall'app.
3. **Ambiti OAuth** (separati da virgola; l'app li mostra già pronti da copiare):
   ```
   https://www.googleapis.com/auth/admin.directory.user.readonly,https://www.googleapis.com/auth/gmail.settings.basic
   ```
4. Premi **Autorizza**.

**4. Collega il dominio**
1. Inserisci il **dominio principale** e l'**email di un amministratore** che può leggere gli utenti della directory (super amministratore o ruolo con il privilegio *Utenti › Lettura*). Premi **Salva**.
2. Premi **Verifica connessione**: l'app legge un utente dalla directory e le impostazioni Gmail dell'amministratore. La delega può impiegare **da qualche minuto fino a 24 ore**: se ricevi `unauthorized_client`, aspetta e riprova.

Cosa sapere:
- Gli attributi seguono i nomi usati per Microsoft 365, così placeholder e template funzionano su entrambe le piattaforme: `DisplayName`, `FirstName`, `LastName`, `Title`, `Department`, `Company`, `Office`, `Phone`, `MobilePhone`, `StreetAddress`, `City`, `PostalCode`, `StateOrProvince`, `CountryOrRegion`, `WebPage`, `PrimarySmtpAddress`, più `EmployeeId`, `Manager`, `CostCenter`, `OrgUnitPath`, `Building` e i campi degli **schemi personalizzati** come `NomeSchema.NomeCampo`.
- Gli utenti **sospesi** o **archiviati** non vengono importati. Gli utenti senza Gmail attivo risultano in errore di lettura.
- Gmail non ha le opzioni *aggiungi ai nuovi messaggi / risposte*: la firma impostata diventa quella predefinita. Non c'è la versione solo testo.
- L'app di Gmail per dispositivi mobili ha una firma propria, che questo metodo non modifica.

## Tenant locale

Il tenant **locale** non si collega a nessun servizio. Serve quando gli utenti non sono su Microsoft 365 o Google Workspace, oppure quando la firma va installata a mano (Outlook classico, Thunderbird, Apple Mail, client mobili…).

- Nella scheda **Utenti** premi **+ Nuovo utente**: indirizzo email, nome visualizzato, tipo (utente o casella condivisa) e gli **attributi** che vuoi, ad esempio `Title`, `Phone`, `Department`. I nomi degli attributi sono liberi e si usano nei template come `{{NomeAttributo}}`.
- Con **Importa CSV…** crei o aggiorni più utenti insieme. La prima riga contiene i nomi degli attributi, la colonna `Email` è obbligatoria, `DisplayName` e `Tipo` sono facoltative. Il separatore (`;`, `,` o tabulazione) viene riconosciuto da solo. **Scarica un CSV di esempio** fornisce un modello.
- Componi la firma con i **template** e i **placeholder**, come per le altre piattaforme. **Salva firma** e l'invio massivo la salvano nell'app (con lo storico), **⬇ Scarica HTML** la scarica con i placeholder risolti, pronta da installare nel client di posta.
- Le modifiche agli attributi, gli utenti creati ed eliminati e le firme salvate finiscono nello **storico**.

### Utenti disabilitati

Dalla scheda **Utenti** puoi **disabilitare** singole caselle oppure quelle selezionate, ad esempio ex dipendenti o account di servizio. Le caselle disabilitate sono escluse da panoramica, invii massivi e pianificazioni, e restano consultabili con il filtro *Disabilitati*. L'account sulla piattaforma non viene modificato. Abilitazioni e disabilitazioni sono registrate nello storico.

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

Questa sezione riguarda solo i tenant **Microsoft 365**.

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

## Contenuti remoti

Nella scheda **Template**, sotto l'editor, la sezione **Contenuti remoti** elenca tutto ciò che la firma carica o apre dall'esterno. La stessa sezione, richiudibile, è disponibile nel dettaglio di ogni utente.

- **Immagini**: anteprima, URL di origine, testo alternativo, dimensioni dichiarate e reali, tipo (https, http, incorporata in base64, `cid:`…). Le immagini che il browser non riesce a scaricare sono segnalate come *non raggiungibili*.
- **Link**: testo del link (o *[immagine]* per i loghi cliccabili) e **dove punta**, con il tipo: sito, `mailto:`, `tel:`.
- **Altre risorse**: sfondi (`background`, `url()` negli stili), fogli di stile, immagini VML di Outlook.
- **Domini esterni**: l'elenco dei domini contattati all'apertura della mail o al clic.

Gli URL che contengono placeholder (es. `mailto:{{Email}}`) vengono mostrati così come sono nel template e, sotto, risolti per l'utente scelto per l'anteprima. Gli avvisi segnalano i problemi più comuni: link e immagini in `http`, percorsi relativi, immagini incorporate pesanti, URL che richiedono autenticazione (SharePoint, OneDrive, Outlook), testo alternativo mancante.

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
| **Contenuti remoti del template** | **Guida Google Workspace** |
| ![](docs/screenshots/17-contenuti-remoti.png) | ![](docs/screenshots/18-tenant-google.png) |
| **Tenant locale** | **Utente locale e attributi** |
| ![](docs/screenshots/19-tenant-locale.png) | ![](docs/screenshots/20-utente-locale.png) |

Gli screenshot sono generati automaticamente dalla CI con i tenant dimostrativi (`DEMO=true`), che usano i dati fittizi dell'organizzazione di esempio *Contoso*.

## Backup e sicurezza

- **Backup**: salva il volume `/data` (database `signature-manager.db`, eventuale `.app_secret`, aggiornamenti installati). Senza la stessa `APP_SECRET` i segreti salvati non sono leggibili.
- Le API richiedono una sessione valida. Le richieste di modifica richiedono un header anti-CSRF e i cookie sono `HttpOnly` e `SameSite=Lax`.
- Le anteprime delle firme sono isolate in iframe sandbox senza script. L'HTML incollato viene ripulito da script e attributi pericolosi.
- I certificati dei tenant non lasciano mai il server, tranne la parte pubblica (`.cer`). Lo stesso vale per le chiavi degli account di servizio Google: l'interfaccia mostra solo email e Client ID.
- La delega Google è limitata a due ambiti: lettura degli utenti della directory e impostazioni di base di Gmail (`gmail.settings.basic`), senza accesso ai messaggi.

## Sviluppo

Requisiti: Node.js ≥ 22.13 (consigliato 24) e, per i tenant Microsoft 365 reali, PowerShell 7 con `ExchangeOnlineManagement`.

```bash
cd app
DEMO=true ADMIN_PASSWORD=dev-password-123 node --disable-warning=ExperimentalWarning server.js
node --test "../tests/unit/*.test.js"
```

Il backend non ha dipendenze npm: usa solo moduli integrati di Node, incluso `node:sqlite`.

La CI (GitHub Actions) esegue i test unitari, costruisce l'immagine, avvia un container in modalità demo, verifica il worker PowerShell e le API e rigenera gli screenshot. Il workflow *Release image* pubblica l'immagine su GHCR a ogni tag `vX.Y.Z`.

## Da M365 Signature Manager a Email Signature Manager

Dalla versione 2.0.0 il progetto si chiama **Email Signature Manager** e il repository è `vischio96/Email-Signature-Manager`.

- I **dati non cambiano**: il database viene aggiornato da solo all'avvio e i tenant esistenti diventano tenant *Microsoft 365*.
- L'immagine Docker ora è `ghcr.io/vischio96/email-signature-manager`. Ogni release viene pubblicata anche con il nome precedente `ghcr.io/vischio96/m365-signature-manager`, quindi le installazioni esistenti continuano ad aggiornarsi con `docker compose pull`. Per passare al nuovo nome aggiorna `image:` nel tuo `docker-compose.yml`.
- Se nel file `.env` hai impostato `UPDATE_REPO=vischio96/M365-Signature-Manager`, cambialo in `vischio96/Email-Signature-Manager`. GitHub reindirizza comunque il vecchio indirizzo.
- Se cambi `container_name` o la cartella del progetto Compose, assicurati di riusare lo **stesso volume** dei dati (`signature-data`).
