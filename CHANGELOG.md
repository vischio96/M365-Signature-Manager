# Changelog

Tutte le modifiche rilevanti del progetto. Il formato segue [Keep a Changelog](https://keepachangelog.com/it-IT/1.1.0/) e il [versionamento semantico](https://semver.org/lang/it/).

## [1.2.0] - 2026-12-09

### Aggiunto
- **Utenti disabilitati**: puoi escludere singole caselle, o quelle selezionate, dalla gestione delle firme, cioè da panoramica, invii massivi e pianificazioni. Nuovo filtro *Abilitati / Disabilitati / Tutti*, avviso nel dettaglio utente e registrazione nello storico. L'account Microsoft 365 non viene modificato.
- Nel **menu dei tenant**: voce *＋ Aggiungi tenant…* e stato delle roaming signatures accanto al nome (*✓ posticipate*, *⚠ attive*, *○ da configurare*).
- **Guida dettagliata** per la configurazione del tenant, nella scheda Tenant e nel README: registrazione app, permesso `Exchange.ManageAsApp`, certificato, assegnazione del ruolo *Amministratore di Exchange* (con e senza PIM) e alternativa PowerShell con l'Application ID già compilato.

### Modificato
- **Pagina di accesso** ridisegnata: pannello di presentazione e scheda di accesso. Con OAuth configurato, l'accesso amministratore locale diventa un'opzione secondaria.
- **Panoramica** in formato esteso: firme una sotto l'altra, a tutta larghezza, con altezza adattata al contenuto e solo per gli utenti abilitati.

## [1.1.0] - 2026-12-09

### Aggiunto
- Variabile `PORT` nel file `.env` per scegliere la porta dell'interfaccia web: `docker-compose.yml` la usa sia nel container sia nella porta pubblicata sull'host (predefinita `8080`).

## [1.0.0] - 2026-12-09

Prima versione pubblica.

### Aggiunto
- Applicazione web containerizzata (Docker) con backend Node.js e database SQLite integrato.
- Gestione **multi-tenant**: per ogni tenant connessione, utenti, template, placeholder, pianificazioni e storico separati.
- Connessione ai tenant con registrazione app Entra ID e **certificato** (generabile dall'app, con download del `.cer`) tramite worker PowerShell `ExchangeOnlineManagement`.
- Accesso all'applicazione con **OAuth Microsoft 365 / Entra ID** e **Google Workspace**, elenchi di email e domini autorizzati, utente locale `admin` di emergenza.
- **Editor visuale completo**: carattere, dimensione, grassetto/corsivo/sottolineato/barrato, colori del testo e di evidenziazione, allineamenti, interlinea, rientri, elenchi, tabelle (inserimento, righe, colonne, proprietà delle celle), link, immagini, linea orizzontale, rimozione formato.
- Modifica dei **link** con testo, indirizzo e apertura in una nuova finestra.
- Inserimento dei **placeholder nel punto del cursore** (editor HTML o visuale).
- **Pianificazioni** dei template (frequenze predefinite o cron), con destinatari per elenco o per attributo e opzione "solo se cambiata".
- **Storico** completo nel database: firme (prima/dopo), modifiche esterne rilevate, attributi utente, caselle aggiunte e rimosse, template, placeholder, pianificazioni, tenant e impostazioni.
- **Controllo degli aggiornamenti** su GitHub con changelog e installazione dall'interfaccia (con ritorno automatico alla versione dell'immagine se l'aggiornamento non si avvia).
- Numero di versione nell'intestazione.
- Importazione ed esportazione dei template in JSON e download delle firme in HTML.
- Modalità dimostrativa (`DEMO=true`) con dati fittizi.
- CI con test unitari, test delle API, verifica del worker PowerShell e generazione degli screenshot. Pubblicazione dell'immagine su GHCR a ogni release.
