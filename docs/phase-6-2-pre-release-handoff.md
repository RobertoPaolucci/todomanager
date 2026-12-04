# Fase 6.2 · Blocchi pre-rilascio e sincronizzazione dei due PC

**Rilascio sospeso.** Le correzioni pre-rilascio sono sul branch `phase-6-2-atomic-supplier-payments`, sincronizzato sul PC della fattoria a partire dallo SHA `0d2531d671fdddc1d1124bccbc948e1eb22347fc`. In produzione resta la Fase 6.1, SHA `09819da086af607d7b16ab1868788e317c3a5e7e`. La migrazione `20261203134724` è presente nel repository e non risulta applicata in produzione. La regola Vercel esclude il branch dedicato dai deploy automatici.

## Stato dei cinque blocchi

1. **Recupero dopo perdita della risposta e ricarica. Correzione sul branch.** Nella stessa scheda, il pulsante «Verifica l’esito del salvataggio precedente» legge la ricevuta dell’operatore per prenotazione, pagamento singolo e saldo massivo. Funziona anche se progressivo, campi, selezione o residuo sono cambiati. La scheda conserva solo chiave e impronta. La verifica non reinvia il salvataggio. Se la ricevuta manca, l’esito resta incerto. Prima di sbloccare un nuovo invio, verificare manualmente l’operazione precedente. Provare i tre flussi dopo una risposta persa in un ambiente isolato. [Recupero](../components/SupplierPaymentRecovery.tsx)
2. **Recupero dei HTTP 409 in Make.** La configurazione dello scenario `4910924` non è stata verificabile in sola lettura. Su uno scenario isolato, dimostrare che il conflitto temporaneo conservi il payload e consenta di ripetere lo stesso evento, e che il conflitto contabile venga conservato per revisione senza retry automatico. [Webhook Bókun](../app/api/webhooks/prenotazioni/route.ts)
3. **Storni di saldi storici. Correzione verificata su dati sintetici.** La RPC consente lo storno solo se l’intero importo già pagato coincide con il saldo netto dei movimenti collegati alla prenotazione da ricevute confermate, per il fornitore e la business unit originari. Saldi storici senza collegamento, pagamenti aggregati e note a testo libero non costituiscono prova. La fixture verifica il rifiuto dello storno storico e il trasferimento di un saldo verificabile con rollback in caso di errore. [RPC](../supabase/migrations/20261203134724_atomic_supplier_payments.sql) · [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
4. **Parità dello schema e storico delle migrazioni.** La migrazione è additiva per ispezione. La fixture SQL non riproduce tutti i vincoli, default e trigger di produzione. Lo storico remoto e quello nel repository divergono. Provare la singola migrazione su uno schema di produzione ripristinato in isolamento, prima con la Fase 6.1 e poi con il candidato aggiornato. Includere i writer Google Calendar, Viator e CSV e un aggiornamento concorrente al pagamento. Evitare un `supabase db push` generale. [Fixture SQL](../tests/atomic-supplier-payments.test.mjs)
5. **Backup e rollback. Backup completato.** Backup Supabase del 3 dicembre 2026 eseguito sul PC di casa, 1,77 MB. Ripristino verificato in isolamento su 68 tabelle, 8.714 righe e 20 sequenze. Prima di un intervento in produzione, confermare il punto di ripristino previsto per quella finestra operativa.

## Riprendere da uno dei due PC

Nel checkout di TodoManager, partire da `git status --short --branch`. Se il branch esiste già e il checkout non contiene modifiche tracciate in conflitto, eseguire:

```powershell
git fetch origin
git switch phase-6-2-atomic-supplier-payments
git pull --ff-only origin phase-6-2-atomic-supplier-payments
git rev-parse HEAD origin/phase-6-2-atomic-supplier-payments origin/main
```

Se il branch locale è assente, sostituire lo switch con `git switch --track origin/phase-6-2-atomic-supplier-payments`. I primi due SHA devono coincidere. In caso di divergenza, conservare le modifiche locali e verificare la cronologia prima di procedere. GitHub è il riferimento condiviso tra i due PC.

Proseguire sul branch dedicato dopo aver confrontato lo SHA locale con quello di GitHub. I punti Make, parità dello schema e collaudo isolato rimangono aperti. Il rilascio richiede un’autorizzazione distinta.

## Sequenza di rilascio dopo autorizzazione

1. Approvare lo SHA aggiornato su GitHub e chiudere tutti i blocchi. Verificare il backup e sospendere i nuovi salvataggi contabili sui due PC, preservando gli eventi in coda.
2. Verificare lo SHA di `origin/main` e applicare a Supabase Production solo il file SQL approvato. Verificare tabella, firma della RPC e permessi. Se lo strumento non ha registrato la versione, allineare la sola voce della migrazione appena applicata.
3. Integrare in fast-forward il candidato in `main`, fare push di `main` e verificare lo SHA sul deployment Vercel `Production`. Controllare app e coda Make in sola lettura prima di riaprire i salvataggi. Conservare il branch dedicato.
4. Se la 6.2 non ha ancora elaborato scritture, mantenere o ripristinare il deployment 6.1 e lasciare gli oggetti additivi. Se la 6.2 ha già elaborato operazioni, sospendere le scritture, riconciliare gli esiti incerti e preservare movimenti e ricevute prima del rollback applicativo. Un ripristino del database richiede un’autorizzazione specifica.
