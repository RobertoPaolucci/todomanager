# Istruzioni permanenti per TodoManager

## Contesto e ambito

- TodoManager è un gestionale operativo reale per prenotazioni turistiche. Evitare modifiche speculative, ampliamenti non richiesti e refactoring non necessari alla richiesta corrente.
- Prima di modificare una funzionalità, leggere integralmente i file coinvolti e comprendere il comportamento esistente, incluse dipendenze, Server Actions, route API e componenti collegati.
- Conservare tutte le funzionalità esistenti, salvo esplicita richiesta di modificarle.
- Non risolvere problemi preesistenti non correlati alla richiesta senza prima segnalarli. Distinguere chiaramente eventuali problemi preesistenti da quelli introdotti dalla modifica corrente.
- Fare modifiche piccole, mirate e facilmente verificabili. Evitare di riscrivere interi file quando non è necessario.
- Riutilizzare componenti, funzioni, query e convenzioni esistenti quando possibile.
- Mantenere la compatibilità e il comportamento dell'interfaccia sia su desktop sia su dispositivi mobili.

## Supabase e segreti

- Non modificare lo schema o i dati Supabase senza esplicita autorizzazione.
- `SUPABASE_SERVICE_ROLE_KEY` deve essere utilizzata esclusivamente lato server e non deve mai essere importata, inclusa o esposta nel codice client, nelle risposte API o nei log.
- Non modificare file `.env`, `.env.local` o altri file contenenti configurazioni riservate o segreti.
- Non modificare mapping di esperienze, canali o business unit senza una richiesta specifica.

## Funzionalità operative critiche

- Prestare particolare attenzione a webhook, import Google Calendar, prenotazioni, canali, fornitori e pagamenti: sono funzionalità operative e ogni cambiamento deve preservarne il comportamento esistente salvo richiesta contraria.
- Le regole di parsing e mapping dell'import Google Calendar non devono essere semplificate, aggregate, sostituite o rimosse incidentalmente.
- Prima di intervenire su webhook o importazioni, verificare i flussi di inserimento, aggiornamento, cancellazione, deduplicazione, riconciliazione e gestione degli errori già presenti.

## Verifica delle modifiche

- Durante lo sviluppo iterativo locale, dopo ogni modifica non eseguire automaticamente `npm run build`.
- Se il server `npm run dev` è già attivo, lasciare che l'utente verifichi prima la modifica nel browser.
- Dopo una modifica, limitare i controlli automatici al file o ai file modificati quando utile, ad esempio con ESLint mirato.
- Eseguire `npm run build` solo quando:
  1. l'utente conferma che la modifica è corretta o conclusa;
  2. l'utente chiede esplicitamente il build;
  3. si sta preparando un commit finale.
- Prima di un commit eseguire sempre `npm run build`.
- Se il build fallisce a causa della modifica effettuata, correggere gli errori prima di terminare il lavoro.
- Se il build passa, mostrare il riepilogo delle modifiche e proporre un messaggio di commit.
- Se una verifica fallisce per un problema preesistente o ambientale, segnalarlo chiaramente senza modificarlo se non rientra nella richiesta.
- Prima di eseguire `npm run dev` su Windows, verificare se è già attiva una precedente istanza del server Next.js e terminarla in modo controllato, così da evitare che il nuovo server venga avviato sulla porta 3001 o successive.

## Git e sicurezza operativa

- Non eseguire `git commit` o `git push` senza autorizzazione esplicita dell'utente.
- Non eseguire `git merge`, `git reset --hard` o altre operazioni Git distruttive senza esplicita richiesta dell'utente.
- Preservare le modifiche locali dell'utente e non sovrascrivere o annullare cambiamenti non collegati al lavoro richiesto.

## Resoconto finale obbligatorio

Al termine di ogni lavoro indicare chiaramente:

1. i file modificati;
2. cosa è stato cambiato;
3. il risultato dei controlli eseguiti, specificando quando `npm run build` non è stato eseguito secondo il flusso di sviluppo;
4. eventuali problemi o aspetti da verificare manualmente.

## Fine lavoro

- Quando l'utente scrive esattamente `fine lavoro`, considerare la frase come autorizzazione esplicita a completare autonomamente la chiusura del lavoro corrente, senza chiedere ulteriori conferme.
- Eseguire `git status` e controllare le modifiche presenti.
- Esaminare `git diff` per verificare che le modifiche siano coerenti con il lavoro appena svolto.
- Non includere mai nel commit file o modifiche estranee al lavoro corrente.
- Eseguire ESLint mirato sui file modificati, quando applicabile.
- Se ESLint segnala esclusivamente problemi preesistenti e non introdotti dal lavoro corrente, segnalarli senza modificare codice estraneo per correggerli.
- Eseguire sempre `npm run build`.
- Se build o TypeScript falliscono a causa delle modifiche appena fatte, correggere autonomamente il problema e ripetere i controlli.
- Se la build finale non passa, non eseguire commit o push e spiegare il problema all'utente.
- Se tutti i controlli sono corretti, eseguire `git add` esclusivamente sui file relativi al lavoro corrente.
- Creare autonomamente un messaggio di commit breve e descrittivo, preferibilmente in formato Conventional Commits (`fix:`, `feat:`, `chore:` e simili).
- Eseguire il commit e quindi `git push` sul branch corrente.
- La frase esatta `fine lavoro` costituisce già autorizzazione esplicita per `git add`, `git commit` e `git push`.
- Al termine mostrare soltanto un riepilogo breve contenente: file modificati, controlli eseguiti, risultato della build, messaggio e hash del commit, risultato del push.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
