# Il server di Immortal

Un file solo, `immortal.cjs`. Non c'è niente da installare a parte Node.js (versione 16 o più nuova).

Fa quattro cose:

1. **consegna il gioco** a chi apre l'indirizzo del server (lo scarica dal sito e lo tiene aggiornato da solo, ogni 10 minuti);
2. **fa entrare i giocatori** con nome e parola segreta;
3. **custodisce la partita di ognuno**: tutto l'eroe, gli oggetti, i livelli, il villaggio. Un file per giocatore nella cartella `dati-immortal/giocatori`, con una copia di riserva accanto.

4. **mette i giocatori nello stesso mondo**: chi è nello stesso posto si vede camminare e combattere in diretta, con il nome, il livello e quello che indossa, e **combatte gli stessi mostri e gli stessi boss**. C'è la lista di chi è in gioco, il tasto per raggiungere un amico e due righe per scriversi.

La parola segreta non viene mai scritta in chiaro: nel file c'è solo la sua impronta.

**Se avevi già il file di prima:** basta sostituire `immortal.cjs` con quello nuovo e riavviare il server. Con il file di prima ci si vede e si combattono gli stessi mostri lo stesso, ma se il giocatore che li muove apre un menu i mostri si fermano per tutti: con quello nuovo passano a chi sta giocando. Le partite nella cartella `dati-immortal` restano dove sono.

## Provarlo subito, da solo

1. Metti `immortal.cjs` e `Avvia-Immortal.bat` nella stessa cartella.
2. Doppio clic su `Avvia-Immortal.bat` (su Mac o Linux: `node immortal.cjs`).
3. Sul computer del server apri `http://localhost:3000`. Gli amici sullo stesso Wi-Fi aprono l'indirizzo che compare nella finestra nera, del tipo `http://192.168.1.20:3000`.

La porta 3000 deve essere libera: se è già acceso un altro server su quella porta, prima fermalo.

**Non cancellare la cartella `dati-immortal`: lì dentro ci sono le partite di tutti.** Per una copia di sicurezza basta copiare quella cartella.

## Collegarlo a un server che esiste già (porta 3000)

```js
const immortal = require('./immortal.cjs')({
  cartella: './dati-immortal',        // dove tenere le partite
  nome: 'Server di Dario',            // il nome che i giocatori leggono entrando
  registro: riga => console.log(riga) // le righe per il registro dei messaggi («Dario è entrato»…)
})

http.createServer(async (req, res) => {
  if (await immortal.gestisci(req, res)) return   // PRIMA di ogni altra risposta
  // …il resto del server…
})
```

- In un progetto che usa `import`: `import creaImmortal from './immortal.cjs'`, poi `const immortal = creaImmortal({ … })`.
- Con Express: `app.use(async (req, res, next) => { if (!(await immortal.gestisci(req, res))) next() })`, messo **prima** di `express.json()` (il corpo delle richieste lo legge lui).
- `immortal.gestisci` risponde a `/`, `/index.html`, `/versione.txt` e a tutto quello che comincia con `/api/`. Per il resto restituisce `false` e non tocca niente.
- **Il mondo in comune** viaggia su un collegamento in diretta (WebSocket) all'indirizzo `/api/mondo`. Con `http.createServer` + `immortal.gestisci` non c'è niente da fare: si attacca da solo alla prima richiesta. Se il server usa già dei WebSocket suoi (per esempio la libreria `ws`), quelli devono lasciar passare `/api/mondo` senza rispondere al posto suo; in quel caso si può anche chiamare a mano `immortal.collega(server)` oppure, dentro il proprio `server.on('upgrade', …)`, `if (immortal.aggancia(req, socket, head)) return`.
- `immortal.collegati()` dà chi sta giocando adesso: `[{ nome, livello, da }]`. `immortal.nelMondo()` dà chi ha il filo in diretta aperto e in che posto è: `[{ nome, livello, stanza }]`.
- Se il server gira come programma a parte, un pannello sullo stesso computer può chiedere `GET http://localhost:3000/api/collegati` → `{ giocatori: [{ nome, livello, da }], iscritti }`. Risponde solo al computer del server.
- `immortal.chiudi()` quando il server si ferma.

Impostazioni per l'avvio da solo (variabili d'ambiente): `PORT` (porta), `IMMORTAL_NOME` (nome del server), `IMMORTAL_DATI` (cartella delle partite), `IMMORTAL_GIOCO` (una cartella con `index.html`, se non si vuole scaricare il gioco dal sito).

## Controllare che funzioni

```
node prova.cjs http://localhost:3000
```

Crea dei giocatori di prova, li fa entrare, salva, rientra da un «altro telefono», li mette nello stesso mondo, e alla fine deve scrivere **TUTTO A POSTO**. (Serve Node 18 o più nuovo; per provare anche il mondo in comune, Node 22. Lascia tre giocatori di prova nella cartella dei dati: i file si possono cancellare.)

## Cose da sapere

- Gli amici devono aprire il gioco **dall'indirizzo del server**. La pagina del sito (`https://…github.io`) non può parlare con un server di casa: i browser lo vietano.
- Fuori casa serve aprire la porta **3000** sul router (mai quella del pannello).
- Se lo stesso giocatore entra da due telefoni, gioca l'ultimo entrato: l'altro si ferma e può riprendere con «Gioca qui».
- Se il server si spegne mentre si gioca, il gioco continua e salva sul telefono; quando il server torna, la partita gli arriva da sola.
- Otto parole segrete sbagliate di fila fanno aspettare un minuto.
- Nello stesso mondo ci si vede **nei posti all'aperto** (il villaggio e il mondo, le terre, la foresta, il bosco, i piani della miniera). Nelle case, nella reggia e nelle prove di rango ognuno sta per conto suo.
- **I mostri sono gli stessi per tutti** quelli che stanno nello stesso posto. Li muove il gioco di un giocatore solo (il primo arrivato in quel posto) e gli altri mandano i loro colpi: il server passa soltanto i messaggi, non conosce le regole. Il premio va a ognuno di quelli che hanno colpito; per boss, guardie e giganti basta essere lì vicino.
- La forza dei mostri (livello, volte che un boss è già stato battuto) è quella del giocatore che li muove.
- Se quel giocatore esce, apre un menu o mette il gioco in secondo piano, i mostri passano a un altro senza sparire. Chi ha un menu aperto è «in pausa»: gli altri lo leggono sopra la sua testa e i mostri lo lasciano stare.
