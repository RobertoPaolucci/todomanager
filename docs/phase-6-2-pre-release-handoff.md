# Fase 6.2 · Blocchi pre-rilascio e ripresa dal PC di casa

**Rilascio sospeso.** Il candidato applicativo verificato è `63cd417278db943ec4e795f36078df0c3e2094e8` sul branch `phase-6-2-atomic-supplier-payments`. In produzione resta la Fase 6.1, SHA `09819da086af607d7b16ab1868788e317c3a5e7e`. La migrazione `20261203134724` è presente nel repository e non risulta applicata in produzione. La regola Vercel esclude il branch dedicato dai deploy automatici.

## Cinque blocchi da chiudere

1. **Recupero dopo perdita della risposta e ricarica.** La chiave nel browser si ritrova solo ricostruendo gli stessi campi. Un progressivo ricalcolato o una selezione massiva cambiata può impedire il recupero del risultato. Verificare che prenotazione, pagamento singolo e saldo massivo possano recuperare l’esito originale dopo ricarica, anche quando il modulo o il residuo sono cambiati. [Chiave del modulo](../lib/supplier-payment-intent.ts) · [Selezione massiva](../app/pagamenti/PaymentBulkSelector.tsx)
2. **Recupero dei HTTP 409 in Make.** La configurazione dello scenario `4910924` non è stata verificabile in sola lettura. Su uno scenario isolato, dimostrare che il conflitto temporaneo conservi il payload e consenta di ripetere lo stesso evento, e che il conflitto contabile venga conservato per revisione senza retry automatico. [Webhook Bókun](../app/api/webhooks/prenotazioni/route.ts)
3. **Storni di saldi storici.** Con cambio fornitore e modifica esplicita, un importo positivo in `supplier_amount_paid` può generare uno storno anche senza evidenza attribuibile alla prenotazione. Bloccare il caso ambiguo e provare su dati sintetici sia il rifiuto dello storno storico sia il trasferimento di un saldo verificabile. [RPC e movimento di storno](../supabase/migrations/20261203134724_atomic_supplier_payments.sql)
4. **Parità dello schema e storico delle migrazioni.** La migrazione è additiva per ispezione. La fixture SQL non riproduce tutti i vincoli, default e trigger di produzione. Lo storico remoto e quello nel repository divergono. Provare la singola migrazione su uno schema di produzione ripristinato in isolamento, prima con la Fase 6.1 e poi con il candidato aggiornato. Includere i writer Google Calendar, Viator e CSV e un aggiornamento concorrente al pagamento. Evitare un `supabase db push` generale. [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
5. **Backup e rollback.** Supabase Production non elencava backup fisici e riportava PITR disattivato. Procurare un backup pre-rilascio, provarne il ripristino in isolamento e registrare il punto di ripristino prima di ogni intervento in produzione.

## Riprendere dal PC di casa

Nel checkout di TodoManager, partire da `git status --short --branch`. Se il branch esiste già e il checkout non contiene modifiche tracciate in conflitto, eseguire:

```powershell
git fetch origin
git switch phase-6-2-atomic-supplier-payments
git pull --ff-only origin phase-6-2-atomic-supplier-payments
git rev-parse HEAD origin/phase-6-2-atomic-supplier-payments origin/main
```

Se il branch locale è assente, sostituire lo switch con `git switch --track origin/phase-6-2-atomic-supplier-payments`. I primi due SHA devono coincidere. In caso di divergenza, conservare le modifiche locali e verificare la cronologia prima di procedere. GitHub è il riferimento condiviso tra i due PC.

Riprendere dai cinque blocchi sul branch dedicato. Il commit di documentazione segue il candidato applicativo e non ne cambia i file. Per il candidato erano già passati 893 test e la build. Dopo le correzioni, verificare lo SHA aggiornato e attendere un’autorizzazione distinta per il rilascio.

## Sequenza di rilascio dopo autorizzazione

1. Approvare lo SHA aggiornato su GitHub e chiudere tutti i blocchi. Verificare il backup e sospendere i nuovi salvataggi contabili sui due PC, preservando gli eventi in coda.
2. Verificare lo SHA di `origin/main` e applicare a Supabase Production solo il file SQL approvato. Verificare tabella, firma della RPC e permessi. Se lo strumento non ha registrato la versione, allineare la sola voce della migrazione appena applicata.
3. Integrare in fast-forward il candidato in `main`, fare push di `main` e verificare lo SHA sul deployment Vercel `Production`. Controllare app e coda Make in sola lettura prima di riaprire i salvataggi. Conservare il branch dedicato.
4. Se la 6.2 non ha ancora elaborato scritture, mantenere o ripristinare il deployment 6.1 e lasciare gli oggetti additivi. Se la 6.2 ha già elaborato operazioni, sospendere le scritture, riconciliare gli esiti incerti e preservare movimenti e ricevute prima del rollback applicativo. Un ripristino del database richiede un’autorizzazione specifica.
