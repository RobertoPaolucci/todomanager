# Fase 6.2 · Blocchi pre-rilascio e sincronizzazione dei due PC

**Rilascio sospeso.** Il candidato applicativo verificato il 4 dicembre 2026 sul PC di casa è `88998f83a4a097d114e65be6ecd93e94e23a61eb`, sul branch `phase-6-2-atomic-supplier-payments`. Il checkout è stato aggiornato in fast-forward da `0d2531d671fdddc1d1124bccbc948e1eb22347fc`, verificando la coincidenza con GitHub. Questa sessione modifica esclusivamente il presente documento. In produzione resta, secondo il passaggio precedente, la Fase 6.1, SHA `09819da086af607d7b16ab1868788e317c3a5e7e`; nessun rilascio o intervento sul database di produzione è stato eseguito. La migrazione `20261203134724` è stata applicata solo al database locale ripristinato. La regola Vercel esclude il branch dedicato dai deploy automatici.

## Stato dei cinque blocchi

1. **Recupero dopo perdita della risposta e ricarica. Correzione sul branch.** Nella stessa scheda, il pulsante «Verifica l’esito del salvataggio precedente» legge la ricevuta dell’operatore per prenotazione, pagamento singolo e saldo massivo. Funziona anche se progressivo, campi, selezione o residuo sono cambiati. La scheda conserva solo chiave e impronta. La verifica non reinvia il salvataggio. Se la ricevuta manca, l’esito resta incerto. Prima di sbloccare un nuovo invio, verificare manualmente l’operazione precedente. Provare i tre flussi dopo una risposta persa in un ambiente isolato. [Recupero](../components/SupplierPaymentRecovery.tsx)
2. **Recupero dei HTTP 409 in Make.** La configurazione dello scenario `4910924` non è stata verificabile in sola lettura. Su uno scenario isolato, dimostrare che il conflitto temporaneo conservi il payload e consenta di ripetere lo stesso evento, e che il conflitto contabile venga conservato per revisione senza retry automatico. [Webhook Bókun](../app/api/webhooks/prenotazioni/route.ts)
3. **Storni di saldi storici. Correzione verificata su dati sintetici.** La RPC consente lo storno solo se l’intero importo già pagato coincide con il saldo netto dei movimenti collegati alla prenotazione da ricevute confermate, per il fornitore e la business unit originari. Saldi storici senza collegamento, pagamenti aggregati e note a testo libero non costituiscono prova. La fixture verifica il rifiuto dello storno storico e il trasferimento di un saldo verificabile con rollback in caso di errore. [RPC](../supabase/migrations/20261203134724_atomic_supplier_payments.sql) · [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
4. **Parità dello schema: verifica locale superata; storico e collaudo applicativo ancora aperti.** Il 4 dicembre la singola migrazione è stata applicata allo schema ripristinato dal backup, preservando dati e oggetti preesistenti. Passati anche i test con connessioni PostgreSQL concorrenti e vincoli/default/trigger reali, descritti sotto. Lo storico remoto e quello nel repository restano da riconciliare: nessuno storico è stato modificato. Rimane il collaudo applicativo completo Fase 6.1/6.2 con i writer Google Calendar, Viator e CSV sullo schema ripristinato; le suite isolate Viator/Google e il test SQL di aggiornamento concorrente non sostituiscono tale collaudo. Evitare un `supabase db push` generale. [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
5. **Backup e rollback. Backup completato.** Backup Supabase del 3 dicembre 2026 eseguito sul PC di casa, 1,77 MB. Ripristino verificato in isolamento su 68 tabelle, 8.714 righe e 20 sequenze. Prima di un intervento in produzione, confermare il punto di ripristino previsto per quella finestra operativa.

## Verifiche del 4 dicembre 2026 · PC di casa

### Ambiente e migrazione

- Repository: `C:\progetti\todomanager`; candidato `88998f83a4a097d114e65be6ecd93e94e23a61eb`.
- Backup già esistente, **non ripetuto**: `C:\Users\Roberto\AppData\Local\TodoManagerBackups\supabase-20261203T164231Z\database.dump`.
- PostgreSQL **17.12** già disponibile in `C:\Users\Roberto\AppData\Local\TodoManagerTools\postgresql-17.12-2\pgsql\bin`; Node **24.15.0**, npm **12.0.2**, PGlite locale **0.5.8**. Nessuna installazione o modifica ai file `.env`.
- Destinazione verificata via SQL: `127.0.0.1:55432`, database `restore_20261203_165333`, cluster `C:\Users\Roberto\AppData\Local\TodoManagerBackups\restore-supabase-pg17`. Credenziali locali lette con `Get-BackupConnection -Local` dallo script già predisposto, senza stamparle.
- Prima della migrazione, assenti tabella ricevute e RPC 6.2; fingerprint delle **68 tabelle / 8.714 righe** coincidenti con quelli del backup esistente.
- Applicato soltanto `20261203134724_atomic_supplier_payments.sql` con `psql`, `ON_ERROR_STOP=1`, `SET ROLE postgres`. Nessun `db push`, ripristino aggiuntivo dall'archivio o modifica dello storico migrazioni.
- Dopo la migrazione: invariati fingerprint delle 68 tabelle, stato delle **20 sequenze**, colonne/default, vincoli, trigger, indici e funzioni pubbliche preesistenti. Aggiunte soltanto le strutture previste dalla migrazione. Ricontrollati i fingerprint anche dopo i test: database ripristinato invariato, ricevute ancora **0**.
- RPC `save_supplier_payment_operation(uuid,uuid,text,text,jsonb)` di proprietà `postgres`, `SECURITY INVOKER`, `search_path` vuoto; esecuzione negata ad `anon`/`authenticated`, consentita a `service_role`. Ricevute con RLS attiva; `service_role` può SELECT/INSERT/UPDATE ma non DELETE; lettura negata ai ruoli browser.
- **Anomalia preesistente, non corretta:** un vincolo non validato, `messages_payload_exclusive` su `realtime.messages`, già presente nel resoconto del ripristino del 3 dicembre. Indici invalidi: **0**. La versione `20261203134724` non è registrata in `supabase_migrations.schema_migrations` locale: applicazione SQL diretta, senza riallineamento dello storico.

### Recupero dei 17 test saltati

Eseguiti solo i test selezionati; non ripetuta la suite completa già superata. Risultato finale: **17 test principali + 83 sottotest Viator = 100 passati, 0 falliti, 0 saltati**.

| File / selezione | Test principali | Sottotest | Esito |
| --- | ---: | ---: | --- |
| `tests/google-calendar-migration.test.mjs` | 10 | 0 | PASS |
| `tests/viator-email-migration.test.mjs` | 4 | 0 | PASS |
| `tests/viator-email-phase2.test.mjs` | 1 | 83 | PASS |
| `tests/viator-backfill.test.mjs`, solo `migration adds nullable constrained source` | 1 | 0 | PASS |
| `tests/atomic-supplier-payments.test.mjs`, solo `isolated PostgreSQL:` | 1 | 0 | PASS |

Variabili impostate esclusivamente nei processi dei test:

```powershell
$engine = (Resolve-Path '.tmp/bokun-sql/node_modules/@electric-sql/pglite/dist/index.js').Path
$env:GCAL_TEST_PGLITE_MODULE = $engine
$env:VIATOR_TEST_PGLITE_MODULE = $engine
$env:PGLITE_TEST_MODULE = $engine
node --test --test-reporter=tap tests/google-calendar-migration.test.mjs tests/viator-email-migration.test.mjs tests/viator-email-phase2.test.mjs
node --test --test-reporter=tap --test-name-pattern='migration adds nullable constrained source' tests/viator-backfill.test.mjs

# Adattatore locale conservato tra gli artefatti, non installazione di embedded-postgres.
$env:ATOMIC_PAYMENTS_EMBEDDED_MODULE = 'C:\Users\Roberto\AppData\Local\TodoManagerBackups\phase62-verification-20261204\tm-phase62-native-postgres.mjs'
node --test --test-reporter=tap --test-name-pattern='isolated PostgreSQL:' tests/atomic-supplier-payments.test.mjs
```

Il modulo `embedded-postgres` non era installato. Per eseguire il test originale senza modificarlo è stato usato un adattatore temporaneo esterno al repository, che espone l'interfaccia richiesta usando `initdb`, `pg_ctl` e due sessioni persistenti `psql` già disponibili. Il cluster sintetico era separato, limitato a loopback, e viene arrestato/rimosso dal test. Non è una simulazione dei lock: il test osserva `pg_blocking_pids` su PostgreSQL nativo.

### Concorrenza e pagamenti sullo schema ripristinato

Per non alterare i dati ripristinati è stata creata la copia locale `phase62_verify_20261204` con `CREATE DATABASE ... TEMPLATE restore_20261203_165333`, senza rileggere il backup. Dati sintetici confinati a questa copia; connessioni concorrenti distinte, operazioni contabili eseguite come `service_role`, controlli di blocco con `pg_blocking_pids`.

Dieci verifiche aggiuntive **PASS**:

1. Creazione tramite RPC con default, vincoli e trigger reali.
2. Pagamenti concorrenti 70 + 70 su residuo 100: seconda richiesta bloccata, poi `payment_exceeds_residual`; saldo finale 70.
3. Pagamento residuo 30 e replay simultaneo della stessa chiave: una sola nuova registrazione; saldo finale 100 e due movimenti complessivi.
4. Modifica prenotazione con snapshot precedente a un pagamento: attesa del commit e rifiuto `booking_changed`, senza sovrascrivere il pagamento.
5. Aggiornamento SQL diretto del costo 100 → 40 mentre un pagamento attende: ricalcolo del residuo e rifiuto dell'importo eccessivo, senza movimento/ricevuta parziali.
6. Saldo massivo con residuo confermato.
7. Errore indotto sull'ultima scrittura: rollback di saldo, movimento e ricevuta; retry della stessa chiave riuscito dopo rimozione del solo vincolo di fault injection nella copia sintetica.
8. Cambio fornitore con pagamento collegato a ricevuta: storno -50 e nuovo pagamento 60 corretti.
9. Saldo storico positivo senza collegamento verificabile: rifiuto `legacy_payment_requires_review`, fornitore invariato.
10. Chiamata effettiva alla RPC e lettura delle ricevute negate ad `anon` e `authenticated`.

### Errori di esecuzione, artefatti e chiusura

Nessun errore applicativo rilevato nelle verifiche completate. Sono emersi due errori nei soli script temporanei di verifica: sostituzione involontaria dei segnaposto SQL del corpo della migrazione nell'adattatore (`42883`, RPC assente nel cluster sintetico) e una parentesi mancante nel runner aggiuntivo prima di eseguire SQL. Corretti esclusivamente gli script temporanei; ripetuti solo i tentativi interessati. Nessuna correzione a codice applicativo, migrazioni o test del repository.

Artefatti locali, **non versionati né presenti sul PC della fattoria**: `C:\Users\Roberto\AppData\Local\TodoManagerBackups\phase62-verification-20261204`. Contengono fingerprint prima/dopo/finali, confronto del catalogo, permessi, runner temporanei, log TAP e risultati della copia ripristinata. I runner di applicazione della migrazione e di popolamento sintetico sono monouso: non rieseguirli sui database già predisposti. Il cluster locale è stato arrestato in modo controllato; la copia sintetica è conservata per ispezione.

Build finale richiesta da `AGENTS.md` prima del commit: **`npm run build` PASS**, Next.js 16.3.3, compilazione, TypeScript e 17 pagine statiche completati. La build usa la configurazione locale esistente e include le normali letture del prerender; non effettua deploy o scritture contabili. ESLint non applicabile all'unico file modificato (Markdown); controllo finale con `git diff --check`. Nessun commit di codice, backup, credenziali, artefatti locali o file estranei.

## Riprendere da uno dei due PC

Nel checkout di TodoManager, partire da `git status --short --branch`. Se il branch esiste già e il checkout non contiene modifiche tracciate in conflitto, eseguire:

```powershell
git fetch origin
git switch phase-6-2-atomic-supplier-payments
git pull --ff-only origin phase-6-2-atomic-supplier-payments
git rev-parse HEAD origin/phase-6-2-atomic-supplier-payments origin/main
```

Se il branch locale è assente, sostituire lo switch con `git switch --track origin/phase-6-2-atomic-supplier-payments`. I primi due SHA devono coincidere. In caso di divergenza, conservare le modifiche locali e verificare la cronologia prima di procedere. GitHub è il riferimento condiviso tra i due PC.

**Ripresa dal PC della fattoria il 5 dicembre:** sincronizzare il branch dedicato e leggere questo documento dal nuovo commit di documentazione. I test qui riportati sono già superati sul candidato `88998f8`: non ripeterli senza nuove modifiche o motivi specifici. I percorsi di backup, database e artefatti elencati sopra appartengono al PC di casa; il pull trasferisce soltanto il documento.

Restano aperti il collaudo browser dei tre recuperi dopo risposta persa, Make/HTTP 409, il collaudo completo dei writer sul ripristino e l'allineamento dello storico migrazioni prima di un eventuale rilascio. Non applicare in produzione la migrazione sulla base del solo esito di questi test. Il rilascio richiede un’autorizzazione distinta.

## Verifiche del 5 dicembre 2026 · PC della fattoria

Branch dedicato allineato a GitHub sullo SHA `9f63f7a6b8341664991ec57f215a5c34e0c930ec` prima di aggiornare questo documento. I controlli già superati il 4 dicembre restano validi per lo stesso codice applicativo.

| Verifica | Esito |
| --- | --- |
| Recupero da browser per prenotazione, pagamento singolo e saldo massivo | Aperto. La configurazione locale punta al progetto Supabase remoto. Il progetto non espone branch di sviluppo e sul PC della fattoria non è stato trovato lo stack Supabase di test o il cluster ripristinato. |
| Writer Google Calendar, Viator e CSV su Fase 6.1 e 6.2 | Aperto per lo stesso prerequisito. Il ripristino e la copia sintetica documentati sono sul PC di casa. La directory PGlite locale serve alle suite isolate già coperte. |
| Migrazione `20261203134724` | Preflight in sola lettura completato. Sul remoto sono assenti la versione nello storico, la tabella delle ricevute e la firma RPC della 6.2. Sono presenti le sei tabelle applicative referenziate dalla funzione e i quattro ruoli attesi. Lo storico remoto ha 8 versioni contro 26 file locali e contiene versioni assenti dal repository. |

Riprendere dal PC di casa usando lo schema ripristinato e una configurazione applicativa Supabase isolata verificata prima di inviare richieste. Nei tre flussi browser lasciare completare la scrittura, interrompere la risposta e ricaricare la stessa scheda. Verificare che il pulsante legga la ricevuta e che saldo e movimenti confermino un solo salvataggio. Esercitare i tre writer attraverso le rispettive route o azioni, prima con la 6.1 e poi con la 6.2, includendo un aggiornamento concorrente a un pagamento. Make/HTTP 409 resta aperto.

### Applicazione della sola migrazione, dopo autorizzazione

1. Riconfermare il progetto di destinazione, il punto di ripristino, l'assenza degli oggetti e della versione e la sospensione delle scritture contabili. Il file approvato ha blob Git `d264e97194cb2e8b4cfcfdb202f6853ad6c011aa`. Apre e chiude la propria transazione e crea la tabella delle ricevute e la RPC con i relativi permessi.
2. Con una connessione confermata al database di produzione e il ruolo `postgres`, eseguire esclusivamente `psql -X -v ON_ERROR_STOP=1 -f supabase/migrations/20261203134724_atomic_supplier_payments.sql`. Fermarsi se il comando fallisce. In caso di esito incerto, controllare il catalogo prima di valutare un nuovo tentativo. [Riferimento psql](https://www.postgresql.org/docs/17/app-psql.html)
3. Dopo il commit SQL, verificare in lettura proprietà, firma, RLS e permessi della tabella e della RPC. Se la versione è ancora assente nello storico, registrare solo `20261203134724` come `applied` tramite `supabase migration repair`, verificando prima la sintassi e il target con l'help della CLI disponibile. Ricontrollare la singola voce. Evitare il `db push` generale. [Riferimento Supabase CLI](https://supabase.com/docs/reference/cli/supabase-migration-repair)

Le interrogazioni remote hanno letto solo catalogo e storico. Il vincolo preesistente `realtime.messages.messages_payload_exclusive` risulta ancora non validato. Confermata la decisione di lasciarlo fuori dall'intervento.

## Sequenza di rilascio dopo autorizzazione

1. Approvare lo SHA aggiornato su GitHub e chiudere tutti i blocchi. Verificare il backup e sospendere i nuovi salvataggi contabili sui due PC, preservando gli eventi in coda.
2. Verificare lo SHA di `origin/main` e applicare a Supabase Production solo il file SQL approvato. Verificare tabella, firma della RPC e permessi. Se lo strumento non ha registrato la versione, allineare la sola voce della migrazione appena applicata.
3. Integrare in fast-forward il candidato in `main`, fare push di `main` e verificare lo SHA sul deployment Vercel `Production`. Controllare app e coda Make in sola lettura prima di riaprire i salvataggi. Conservare il branch dedicato.
4. Se la 6.2 non ha ancora elaborato scritture, mantenere o ripristinare il deployment 6.1 e lasciare gli oggetti additivi. Se la 6.2 ha già elaborato operazioni, sospendere le scritture, riconciliare gli esiti incerti e preservare movimenti e ricevute prima del rollback applicativo. Un ripristino del database richiede un’autorizzazione specifica.
