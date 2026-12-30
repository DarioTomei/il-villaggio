'use strict'
/*
 * Controlla che un server faccia tutto quello che serve a Immortal.
 *   node prova.cjs http://localhost:3000
 * Crea un giocatore di prova (nome a caso), lo fa entrare, salva, rientra, e dice cosa va e cosa no.
 * Serve Node 18 o piu' nuovo.
 */
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '')
let passate = 0, fallite = 0
const dico = (ok, cosa, perche = '') => { ok ? passate++ : fallite++; console.log(`${ok ? '  ok ' : ' NO  '} ${cosa}${ok || !perche ? '' : '  →  ' + perche}`) }
const chiama = async (metodo, via, corpo, gettone) => {
  const r = await fetch(base + via, { method: metodo, headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), ...(gettone ? { Authorization: 'Bearer ' + gettone } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined })
  let o = null; const t = await r.text(); try { o = JSON.parse(t) } catch { /* non e' JSON */ } return { stato: r.status, o, t, r }
}
;(async () => {
  const nome = 'Prova' + Math.floor(Math.random() * 1e6), parola = 'segreta-' + Math.floor(Math.random() * 1e6), partita = v => JSON.stringify({ versione: 1, livello: v, aspetto: { nome }, prova: 'x'.repeat(2000) })
  let r = await chiama('GET', '/api/immortal'); dico(r.stato === 200 && r.o?.immortal === 1 && typeof r.o.nome === 'string', 'GET /api/immortal dice che è un server di Immortal', r.t.slice(0, 120))
  r = await chiama('GET', '/'); dico(r.stato === 200 && /text\/html/.test(r.r.headers.get('content-type') || '') && r.t.length > 10000, 'GET / consegna il gioco', `risposta ${r.stato}, ${r.t.length} caratteri`)
  r = await chiama('GET', '/versione.txt'); dico(r.stato === 200 && /^[\w.-]{1,40}$/.test(r.t.trim()), 'GET /versione.txt dice la versione del gioco', r.t.slice(0, 60))
  r = await chiama('POST', '/api/entra', { nome: 'x', parola }); dico(r.stato === 400 && r.o?.errore === 'nome', 'un nome troppo corto è rifiutato', r.t.slice(0, 120))
  r = await chiama('POST', '/api/entra', { nome, parola: 'abc' }); dico(r.stato === 400 && r.o?.errore === 'parola-corta', 'una parola segreta troppo corta è rifiutata', r.t.slice(0, 120))
  r = await chiama('POST', '/api/entra', { nome, parola }); const a = r.o?.gettone
  dico(r.stato === 200 && r.o?.ok && r.o.nuovo === true && r.o.partita === null && /^[0-9a-f]{48}$/.test(a || ''), 'il primo ingresso crea il giocatore, senza partita', r.t.slice(0, 160))
  r = await chiama('PUT', '/api/partita', { partita: partita(7), salvata: 1000, versione: 'prova' }, a); dico(r.stato === 200 && r.o?.ok, 'la partita si salva', r.t.slice(0, 120))
  r = await chiama('PUT', '/api/partita', { partita: 'non è una partita', salvata: 1001 }, a); dico(r.stato === 400, 'una partita illeggibile è rifiutata e non rovina quella buona', r.t.slice(0, 120))
  r = await chiama('PUT', '/api/partita', { partita: partita(8), salvata: 2000 }, 'f'.repeat(48)); dico(r.stato === 401, 'senza il gettone giusto non si salva', r.t.slice(0, 120))
  r = await chiama('POST', '/api/entra', { nome: nome.toUpperCase() + ' ', parola: 'sbagliata' }); dico(r.stato === 403 && r.o?.errore === 'parola', 'con la parola segreta sbagliata non si entra (maiuscole e spazi nel nome non contano)', r.t.slice(0, 120))
  r = await chiama('POST', '/api/entra', { nome, parola }); const b = r.o?.gettone
  dico(r.stato === 200 && r.o?.nuovo === false && r.o.partita === partita(7) && r.o.salvata === 1000, 'da un altro telefono si ritrova la partita salvata', r.t.slice(0, 160))
  r = await chiama('PUT', '/api/partita', { partita: partita(9), salvata: 3000 }, a); dico(r.stato === 409 && r.o?.errore === 'altrove', 'il telefono di prima non può più sovrascrivere (vince l’ultimo entrato)', r.t.slice(0, 120))
  r = await chiama('PUT', '/api/partita', { partita: partita(10), salvata: 4000 }, b); dico(r.stato === 200, 'il telefono nuovo salva', r.t.slice(0, 120))
  r = await chiama('POST', '/api/rientra', null, a); dico(r.stato === 200 && r.o?.partita === partita(10) && r.o.salvata === 4000, 'rientrando col gettone si riceve l’ultima partita', r.t.slice(0, 160))
  r = await chiama('PUT', '/api/partita', { partita: partita(11), salvata: 5000 }, a); dico(r.stato === 200, 'e dopo essere rientrati si salva di nuovo', r.t.slice(0, 120))
  r = await chiama('PUT', '/api/partita', { partita: partita(12), salvata: 5002, n: 2 }, a); const tardi = await chiama('PUT', '/api/partita', { partita: partita(11), salvata: 5001, n: 1 }, a); const poi = await chiama('POST', '/api/rientra', null, a)
  dico(r.stato === 200 && tardi.stato === 200 && poi.o?.partita === partita(12), 'un salvataggio arrivato in ritardo non copre quello più nuovo', poi.t.slice(0, 120))
  r = await chiama('PUT', '/api/partita', { partita: partita(11), salvata: 5003, n: 1 }, a); dico(r.stato === 200 && !r.o?.vecchia, 'dopo essere rientrati la numerazione riparte', r.t.slice(0, 120))
  r = await chiama('POST', '/api/presente', null, a); dico(r.stato === 200 && r.o?.ok, 'il segnale «sono qui» è accettato', r.t.slice(0, 120))
  r = await chiama('GET', '/api/immortal'); dico(r.o?.collegati >= 1, 'il server conta i giocatori collegati', r.t.slice(0, 120))
  if (/\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]|\/\/(localhost|127\.0\.0\.1|\[::1\])$/.test(base)) { r = await chiama('GET', '/api/collegati'); dico(r.stato === 200 && r.o?.giocatori?.some(g => g.nome === nome), 'dal computer del server si vedono i nomi di chi gioca (per il pannello)', r.t.slice(0, 160)) }
  r = await chiama('POST', '/api/esci', null, a); const dopo = await chiama('POST', '/api/rientra', null, a); dico(r.stato === 200 && dopo.stato === 401, 'dopo «esci» quel gettone non vale più', dopo.t.slice(0, 120))
  const c = (await chiama('POST', '/api/entra', { nome, parola })).o?.gettone
  r = await chiama('PUT', '/api/partita', { partita: JSON.stringify({ livello: 1, aspetto: {}, peso: 'x'.repeat(3 * 1024 * 1024) }), salvata: 6000 }, c).catch(e => ({ stato: 413, t: String(e) })); dico(r.stato === 413 || r.stato === 400, 'una partita enorme è rifiutata', `risposta ${r.stato}`)
  r = await chiama('POST', '/api/rientra', null, c); dico(r.stato === 200 && r.o?.partita === partita(11), 'e quella buona è rimasta al suo posto', r.t.slice(0, 120))
  console.log(`\n${fallite ? 'QUALCOSA NON VA' : 'TUTTO A POSTO'}: ${passate} controlli passati, ${fallite} falliti`)
  process.exit(fallite ? 1 : 0)
})().catch(e => { console.log(' NO   il server non risponde: ' + e.message); process.exit(1) })
