# Fase 6.2 · Blocchi pre-rilascio e sincronizzazione dei due PC

## Chiusura del rilascio · 5 dicembre 2026

**Fase 6.2 rilasciata in produzione. Programma di revisione straordinaria concluso.**

- Backup Supabase delle 13:43 CET verificato e disponibile sul PC di casa. Durante la migrazione sono stati sospesi i salvataggi manuali e le elaborazioni Make, con gli eventi in ingresso recuperabili.
- Su Supabase Production è stata applicata e registrata solo la migrazione `20261203134724`. Verificate la tabella `supplier_payment_operations` con RLS attiva, la firma della RPC `save_supplier_payment_operation(uuid,uuid,text,text,jsonb)` e i permessi di `service_role`. Le otto voci preesistenti dello storico sono rimaste intatte.
- `main` è stato aggiornato in fast-forward a `2cff4ece922385ede39145ed2347bb2d5296ae66`. Il check Vercel associato al commit è riuscito. L’operatore ha confermato **Production / Ready / main / `2cff4ec`** e l’accesso a Todo Manager. [Deployment Vercel](https://vercel.com/robertopaoluccis-projects/todomanager/EeJQmdrqKabCDBadZ15FeMgaFM4d)
- L’operatore ha confermato il ripristino delle pianificazioni originali dei tre scenari Make: Integration Email (`6965871`), Integration Google Calendar (`5591922`) e Integration Webhooks (`4910924`).
- Il controllo immediato in sola lettura ha confermato lo SHA di `main` su GitHub, la presenza dei due oggetti e della singola voce di migrazione su Supabase e zero attese di lock nel database nell’istantanea osservata. Lo stato di Production e la riattivazione Make sono stati confermati dall’operatore.

**Rischi residui accettati al rilascio.** Restano senza evidenza integrativa il percorso completo Next/Auth/PostgREST su Supabase isolato e il comportamento effettivo di Make sui due tipi di HTTP 409, compresi conservazione del payload, retry del conflitto temporaneo e revisione del conflitto contabile. I risultati dei collaudi isolati e le istruzioni di rollback restano documentati sotto.

## Resoconto storico pre-rilascio

**Rilascio ancora sospeso dopo i collaudi locali del 5 dicembre 2026.** Il branch `phase-6-2-atomic-supplier-payments` sul PC di casa è stato sincronizzato in fast-forward a `bc813c9c3ad9c995698ef17b401de92fa1c79efe`. Il codice applicativo resta quello di `88998f83a4a097d114e65be6ecd93e94e23a61eb`; questa sessione modifica esclusivamente il presente documento. Superate 16 verifiche aggiuntive, con i limiti descritti nella sezione del 5 dicembre sul PC di casa: componenti browser, azioni e route reali collegati a PostgreSQL nativo tramite adattatore di test, senza lo stack Supabase/Next completo. Restano da certificare quel percorso autenticato e la gestione dei 409 nello scenario Make. In produzione resta, secondo il passaggio precedente, la Fase 6.1, SHA `09819da086af607d7b16ab1868788e317c3a5e7e`; nessun rilascio o intervento sul database di produzione è stato eseguito. La migrazione `20261203134724` è stata applicata solo al database locale ripristinato. La regola Vercel esclude il branch dedicato dai deploy automatici.

## Stato dei cinque blocchi

1. **Recupero dopo perdita della risposta e ricarica: PASS nei componenti browser isolati.** Il 5 dicembre Edge ha eseguito prenotazione, pagamento singolo e saldo massivo: commit PostgreSQL, perdita della risposta HTTP, ricarica della stessa scheda e recupero con dati del modulo o residui cambiati. Il pulsante ha letto la ricevuta senza nuove scritture; controllati i saldi e i movimenti finali. La scheda conserva solo chiave e impronta. Resta la verifica nell'app Next autenticata contro uno stack Supabase isolato: il collaudo ha sostituito autenticazione, trasporto delle Server Actions e refresh Next con raccordi locali. Se la ricevuta manca, l’esito resta incerto; verificare manualmente l’operazione precedente prima di sbloccare un nuovo invio. [Recupero](../components/SupplierPaymentRecovery.tsx)
2. **HTTP 409: contratto applicativo PASS; Make ancora aperto.** Il webhook reale su HTTP loopback e PostgreSQL ripristinato ha restituito `409` con `retryable: true` dopo una scrittura contabile concorrente; il medesimo payload conservato ha poi ottenuto `200`, seguito da replay `unchanged`. Il conflitto contabile ha restituito `409` senza `retryable: true`, lasciando invariati gli importi. Payload sintetici e risposte conservati localmente; nessuna prenotazione reale coinvolta. La configurazione dello scenario `4910924` e uno scenario Make isolato non erano disponibili: conservazione del bundle, retry temporaneo e revisione senza retry automatico devono ancora essere dimostrati in Make. [Webhook Bókun](../app/api/webhooks/prenotazioni/route.ts)
3. **Storni di saldi storici. Correzione verificata su dati sintetici.** La RPC consente lo storno solo se l’intero importo già pagato coincide con il saldo netto dei movimenti collegati alla prenotazione da ricevute confermate, per il fornitore e la business unit originari. Saldi storici senza collegamento, pagamenti aggregati e note a testo libero non costituiscono prova. La fixture verifica il rifiuto dello storno storico e il trasferimento di un saldo verificabile con rollback in caso di errore. [RPC](../supabase/migrations/20261203134724_atomic_supplier_payments.sql) · [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
4. **Parità dello schema e writer locali: verifiche superate; integrazione completa e storico ancora aperti.** Il 4 dicembre la singola migrazione è stata applicata allo schema ripristinato dal backup, preservando dati e oggetti preesistenti. Il 5 dicembre sono passati i percorsi selezionati delle route/azioni Google Calendar, Viator e CSV, sia con codice/schema 6.1 sia con 6.2, e tre sovrapposizioni writer/pagamento sulla 6.2. Vincoli, trigger e RPC sono quelli del ripristino; il trasporto dati usa un adattatore SQL locale, non PostgREST. Non è quindi attestato il percorso completo Next/Auth/PostgREST, né ogni variante dei writer. Lo storico remoto e quello nel repository restano da riconciliare: nessuno storico è stato modificato. Evitare un `supabase db push` generale. [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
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

Per lo stato aggiornato dei collaudi leggere anche la sezione del 5 dicembre sul PC di casa: non ripetere i casi già superati. Restano aperti il percorso completo Next/Auth/PostgREST isolato, Make e l'allineamento dello storico migrazioni prima di un eventuale rilascio. Non applicare in produzione la migrazione sulla base del solo esito di questi test. Il rilascio richiede un’autorizzazione distinta.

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

## Collaudi del 5 dicembre 2026 · PC di casa

### Ambiente e confini della verifica

- Partenza locale `9f63f7a`, `git fetch` e `git pull --ff-only` fino a `bc813c9c3ad9c995698ef17b401de92fa1c79efe`, coincidente con GitHub. Preservati i tre archivi `audit-gcal-*.zip` e `supabase/.temp/` non tracciati.
- Riutilizzati PostgreSQL 17.12 su `127.0.0.1:55432`, Node, TypeScript, React, il bundler già incluso in Next e Microsoft Edge già installati. Nessuna installazione, modifica `.env`, nuovo backup, nuovo audit generale o accesso in scrittura alla produzione.
- Create con `CREATE DATABASE ... TEMPLATE restore_20261203_165333` le copie `phase61_acceptance_20261205` e `phase62_acceptance_20261205`. Solo nella copia 6.1 sono state rimosse RPC e tabella delle ricevute 6.2, per confrontare il codice `09819da` con il candidato attuale. Nessuna migrazione applicata o riallineamento dello storico in questa sessione.
- Fixture con fornitori/esperienze `960051`–`960056`, riferimenti, email ed eventi sintetici. Le configurazioni sintetiche sono confinate alle copie; nessun mapping operativo preesistente modificato. Le scritture applicative usano `service_role`; preparazione fixture tramite amministratore locale.
- Route e azioni TypeScript originali eseguite tramite loader, con adattatore delle query Supabase verso sessioni `psql` native. L'adattatore conserva filtri, vincoli e RPC; autenticazione delle Server Actions e funzioni Next sono raccordi di test. Non era disponibile uno stack locale Auth/PostgREST, né uno scenario Make isolato. Nessuna chiamata dei collaudi è stata indirizzata al progetto Supabase remoto.
- Postcondizione di isolamento: fingerprint di tutte le tabelle del ripristino originale, ricevute incluse, e stato delle sequenze identici agli artefatti finali del 4 dicembre. Il ripristino originale e la copia `phase62_verify_20261204` non sono stati usati per le scritture dei nuovi collaudi.

### Writer e HTTP 409: 12 verifiche aggiuntive PASS

| Percorso esercitato | 6.1 | 6.2 | Evidenza |
| --- | --- | --- | --- |
| Azione CSV Bókun: inserimento, pagamento, reimport con partecipanti/stato diversi | PASS | PASS | Un solo booking; import storico resta insert-only; costo 100 e pagamento 20 preservati. |
| Route email Viator, parser e RPC: conferma, pagamento e stesso messaggio ripetuto | PASS | PASS | Booking unico e saldo 20 preservato; archivio riconosce il duplicato. |
| Webhook Google, azione di import staging e osservazione successiva | PASS | PASS | Booking sintetico importato e collegato; costo e saldo 20 preservati. |
| Cancellazione Viator dopo pagamento | PASS | — | Cancellazione applicata senza eliminare il saldo già pagato. |
| Cancellazione Viator durante pagamento 6.2 | — | PASS | Osservato `pg_blocking_pids`: la RPC di cancellazione attende il pagamento, poi conserva saldo 30. |
| Reimport CSV durante pagamento 6.2 non ancora confermato | — | PASS | Duplicato saltato durante la transazione; dopo il commit saldo 30, senza nuova prenotazione. |
| Osservazione Google durante pagamento 6.2 non ancora confermato | — | PASS | Aggiornamento dello staging sovrapposto alla transazione; saldo del booking collegato 30 dopo il commit. Non è una prova di contesa fra due aggiornamenti economici del booking. |
| Webhook Bókun: conflitto temporaneo su HTTP loopback | — | PASS | Lettura precedente al pagamento, attesa del lock e fallimento del compare-and-set: `409 retryable`; stesso JSON conservato, retry `200 updated`, replay `unchanged`; saldo 20 e nuovo costo 150. |
| Webhook Bókun: conflitto contabile sintetico | — | PASS | Fixture `paid` senza importo, proposta di variazione costo: `409` senza indicazione di retry; costo 150 invariato; payload e risposta conservati per revisione, nessun reinvio del caso contabile. |

Queste sono nuove prove di integrazione sullo schema ripristinato, non la ripetizione delle suite già superate il 4 dicembre. I 409 sono stati osservati su richieste HTTP reali a un server loopback che esegue la route originale; non provano il comportamento dello scenario Make. I casi Google verificano staging/import e protezione del collegamento pagato, non tutte le politiche di riconciliazione Google già coperte dalle suite precedenti.

### Tre recuperi in Edge e controllo contabile finale: 4 verifiche PASS

Il browser ha montato i componenti originali `BookingForm`, `SupplierPaymentForm`, `PaymentBulkSelector` e `SupplierPaymentRecovery`. Un raccordo HTTP locale ha invocato le azioni originali e la RPC reale. Solo dopo aver verificato il commit e la ricevuta è stata interrotta la connessione della risposta. Nessuna simulazione del risultato del salvataggio o della ricevuta. Autenticazione, protocollo Server Actions e navigazione/refresh Next non fanno parte di questo collaudo; non è un controllo visivo del layout dell'app.

1. **Prenotazione:** creazione salvata, risposta persa, ricarica della stessa scheda con riferimento diverso. Il pulsante recupera il booking originario; nessun secondo inserimento.
2. **Pagamento singolo:** 30 euro salvati, risposta persa, ricarica con importo del modulo cambiato a 70. Il recupero conferma la ricevuta dei 30 euro senza reinviare il pagamento.
3. **Saldo massivo:** due movimenti da 50 e 100 euro salvati, risposta persa, ricarica con residui azzerati e nessuna riga selezionabile. Il pulsante resta disponibile e conferma due movimenti.
4. **Controllo finale:** una sola nuova prenotazione, tre nuove ricevute e tre movimenti complessivi, importi `30 / 50 / 100`, saldo totale 180. La sessionStorage sopravvive alla ricarica e viene svuotata dal recupero. Ciascun recupero esegue una sola lettura HTTP e nessuna nuova scrittura/RPC contabile.

Edge ha ritrasmesso le POST di pagamento singolo e saldo massivo dopo la chiusura della connessione (tre invocazioni ciascuna, una per la creazione); tutte precedono il recupero e conservano la stessa chiave. Le ricevute e i movimenti finali dimostrano l'idempotenza anche di queste ritrasmissioni. L'asserzione del runner che ipotizzava una sola POST di trasporto è stata corretta; si è eseguito soltanto il controllo SQL finale, senza ripetere i tre recuperi già riusciti.

### Errori del runner, artefatti e decisione

Nessun difetto applicativo bloccante rilevato nei casi eseguiti. Corretti esclusivamente gli script/fixture temporanei: riferimenti CSV non conformi al contratto Bókun, tour grade sintetico non corrispondente al parser, compilazione dei moduli `.mjs` nel loader e attesa browser basata su una frase diversa da quella effettiva. Un primo tentativo browser aveva già salvato la prenotazione prima del timeout del runner: rimossi solo quel booking sintetico non pagato e la relativa ricevuta nella copia di test, prima di riprendere il caso non completato. I pass già ottenuti sono stati conservati e saltati nei tentativi successivi. Non modificati codice applicativo, test versionati, migrazioni o mapping operativi.

Artefatti **solo sul PC di casa**, non versionati: `C:\Users\Roberto\AppData\Local\TodoManagerBackups\phase62-acceptance-20261205`. Comprendono `results.json` (12 casi), `browser-results.json` (3 recuperi), `browser-after.json` (controllo finale), screenshot `recovery-*.png`, payload/risposte `409-*.json`, fingerprint finali e runner temporanei. Non contengono credenziali esportate; la connessione locale usa il file DPAPI preesistente. I runner popolano fixture e non vanno rilanciati indiscriminatamente sulle copie già collaudate. Browser e server HTTP terminati; cluster PostgreSQL arrestato con `pg_ctl -m fast -w stop`; copie conservate per ispezione.

**Fase 6.2 non ancora pronta per il rilascio definitivo.** Le verifiche locali richieste sono avanzate fino a componenti browser, azioni/route e SQL reali, ma mancano due evidenze necessarie per chiudere il passaggio: percorso completo nell'app Next autenticata su Supabase isolato e comportamento effettivo dello scenario Make isolato sui due tipi di 409. Restano inoltre le condizioni operative di rilascio già documentate: allineamento mirato dello storico migrazioni, punto di ripristino per la finestra e autorizzazione distinta alla produzione. Non installati strumenti né alterata la produzione per aggirare i prerequisiti mancanti.

Chiusura della sessione: **`npm run build` PASS**, Next.js 16.3.3, compilazione, TypeScript e 17 pagine statiche completati; log `final-build.log`. La build usa la configurazione `.env.local` esistente e le normali letture del prerender, senza deploy o scritture contabili. ESLint non applicabile all'unico file modificato (Markdown); **`git diff --check` PASS**. Commit e push autorizzati dall'utente esclusivamente sul branch dedicato; lo SHA del commit di questo documento e il confronto con GitHub sono riportati nel resoconto finale della sessione.

## Sequenza di rilascio dopo autorizzazione

1. Approvare lo SHA aggiornato su GitHub e chiudere tutti i blocchi. Verificare il backup e sospendere i nuovi salvataggi contabili sui due PC, preservando gli eventi in coda.
2. Verificare lo SHA di `origin/main` e applicare a Supabase Production solo il file SQL approvato. Verificare tabella, firma della RPC e permessi. Se lo strumento non ha registrato la versione, allineare la sola voce della migrazione appena applicata.
3. Integrare in fast-forward il candidato in `main`, fare push di `main` e verificare lo SHA sul deployment Vercel `Production`. Controllare app e coda Make in sola lettura prima di riaprire i salvataggi. Conservare il branch dedicato.
4. Se la 6.2 non ha ancora elaborato scritture, mantenere o ripristinare il deployment 6.1 e lasciare gli oggetti additivi. Se la 6.2 ha già elaborato operazioni, sospendere le scritture, riconciliare gli esiti incerti e preservare movimenti e ricevute prima del rollback applicativo. Un ripristino del database richiede un’autorizzazione specifica.
