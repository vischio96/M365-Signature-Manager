# Istruzioni per il progetto

## Versionamento (obbligatorio a ogni modifica)

Ogni modifica funzionale al progetto deve produrre una nuova versione:

1. Incrementa `app/VERSION` secondo semver: patch per correzioni, minor per nuove funzioni, major per modifiche incompatibili.
2. Aggiungi la sezione corrispondente in cima a `CHANGELOG.md`, con data e voci *Aggiunto / Modificato / Corretto*.
3. Fai il commit, crea il tag `vX.Y.Z` e pubblica il branch e il tag.
4. Crea la release GitHub con il changelog della versione:
   `gh release create vX.Y.Z --title "vX.Y.Z" --notes-file <note>`
   Il controllo aggiornamenti dell'app legge le release GitHub e mostra il loro testo come changelog.
5. Se cambia l'interfaccia, rigenera gli screenshot: scarica l'artifact `screenshots` dalla CI e copialo in `docs/screenshots/`.

Il tag deve coincidere con `app/VERSION`: il workflow *Release image* fallisce altrimenti.

## Regole

- Non inserire nel repository dati reali: nomi di persone, tenant ID, domini di clienti, segreti, template di clienti. Per gli esempi usa l'organizzazione fittizia *Contoso* (`contoso.example`).
- Il backend non ha dipendenze npm: usa solo moduli integrati di Node (incluso `node:sqlite`).
- `app/public/engine.js` è condiviso tra browser e server: deve restare compatibile con entrambi.
- Ogni modifica a firme, utenti, template, placeholder, pianificazioni e tenant va registrata con `logHistory`.
- Testi dell'interfaccia e documentazione in italiano.
