'use strict'
/*
 * Controlla che un server faccia tutto quello che serve a Immortal.
 *   node prova.cjs http://localhost:3000
 * Crea un giocatore di prova (nome a caso), lo fa entrare, salva, rientra, e dice cosa va e cosa no.
 * Serve Node 18 o piu' nuovo (22 per provare anche il mondo in comune).
 */
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '')
let passate = 0, fallite = 0
const dico = (ok, cosa, perche = '') => { ok ? passate++ : fallite++; console.log(`${ok ? '  ok ' : ' NO  '} ${cosa}${ok || !perche ? '' : '  →  ' + perche}`) }
const chiama = async (metodo, via, corpo, gettone) => {
  const r = await fetch(base + via, { method: metodo, headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), ...(gettone ? { Authorization: 'Bearer ' + gettone } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined })
  let o = null; const t = await r.text(); try { o = JSON.parse(t) } catch { /* non e' JSON */ } return { stato: r.status, o, t, r }
}
/** Il mondo in comune: due giocatori nello stesso posto si vedono, si passano dove stanno e che cosa fanno. */
async function mondo(nome, parola) {
  if (typeof WebSocket === 'undefined') { console.log('  --  il mondo in comune non si può provare con questo Node: serve la versione 22 o più nuova'); return }
  const info = await chiama('GET', '/api/immortal'); dico(info.o?.mondo >= 1, 'il server ha il mondo in comune (i giocatori si vedono in diretta)', 'è il file di prima: metti immortal.cjs nuovo'); if (!(info.o?.mondo >= 1)) return
  const entra = async n => (await chiama('POST', '/api/entra', { nome: n, parola })).o?.gettone
  const filo = g => new Promise((ok, no) => {
    const w = new WebSocket(base.replace(/^http/, 'ws') + '/api/mondo'), visti = []; w.visti = visti
    w.aspetta = (t, quanto = 3000) => new Promise((si, mai) => { const da = Date.now(), giro = () => { const i = visti.findIndex(m => m.t === t); if (i >= 0) return si(visti.splice(i, 1)[0]); if (Date.now() - da > quanto) return mai(new Error('non è mai arrivato «' + t + '»')); setTimeout(giro, 10) }; giro() })
    w.squadra = (f, quanto = 4000, vale = () => true) => new Promise((si, mai) => { const da = Date.now(), giro = () => { const i = visti.findIndex(m => m.t === 'sq' && m.f === f && vale(m)); if (i >= 0) { const m = visti[i]; for (let j = visti.length - 1; j >= 0; j--) if (visti[j].t === 'sq' && visti[j].f === f && j <= i) visti.splice(j, 1); return si(m) } if (Date.now() - da > quanto) return mai(new Error('non è mai arrivato «sq ' + f + '»')); setTimeout(giro, 10) }; giro() })
    w.trova = (vale, quanto = 4000) => new Promise((si, mai) => { const da = Date.now(), giro = () => { const i = visti.findIndex(vale); if (i >= 0) return si(visti.splice(i, 1)[0]); if (Date.now() - da > quanto) return mai(new Error('non è mai arrivato quello che aspettavo')); setTimeout(giro, 10) }; giro() })
    w.onmessage = e => { try { visti.push(JSON.parse(e.data)) } catch { /* non per noi */ } }; w.onopen = () => { w.send(JSON.stringify({ t: 'ciao', g })); ok(w) }; w.onerror = () => no(new Error('il filo /api/mondo non si apre'))
  })
  const fili = []
  try {
    const uno = nome + 'a', due = nome + 'b', A = await entra(uno), B = await entra(due), stanza = 'mondo|libera|0|0'
    const a = await filo(A); fili.push(a); const ca = await a.aspetta('ciao'); dico(ca.id > 0 && Number.isInteger(ca.seme) && ca.nome === uno && (info.o.mondo < 2 || ca.mondo === info.o.mondo), 'un giocatore apre il filo e il server lo riconosce', JSON.stringify(ca))
    a.send(JSON.stringify({ t: 'stanza', k: stanza, io: { livello: 5 } })); const sa = await a.aspetta('stanza'); dico(sa.capo === ca.id && sa.chi.length === 0, 'entra in un posto vuoto', JSON.stringify(sa))
    a.send(JSON.stringify({ t: 'p', p: [100, 200, 3, 4, 0, 100] }))
    const b = await filo(B); fili.push(b); const cb = await b.aspetta('ciao'); b.send(JSON.stringify({ t: 'stanza', k: stanza, io: { livello: 9 } })); const sb = await b.aspetta('stanza')
    dico(sb.capo === ca.id && sb.chi.length === 1 && sb.chi[0].id === ca.id && sb.chi[0].io?.livello === 5 && sb.chi[0].p?.[0] === 100, 'il secondo trova il primo: sa chi è e dov’è', JSON.stringify(sb).slice(0, 200))
    const ar = await a.aspetta('arriva'); dico(ar.id === cb.id && ar.nome === due && ar.io?.livello === 9, 'il primo viene avvisato che è arrivato un amico', JSON.stringify(ar))
    b.send(JSON.stringify({ t: 'p', p: [5, 6, 1, 2, 0, 50] })); const pa = await a.aspetta('p'); dico(pa.id === cb.id && pa.p[0] === 5 && pa.p[5] === 50 && !b.visti.some(m => m.t === 'p'), 'i movimenti passano dall’uno all’altro (e non tornano indietro)', JSON.stringify(pa))
    a.send(JSON.stringify({ t: 'e', e: { c: 'colpo', lungo: 'x'.repeat(30000) } })); const eb = await b.aspetta('e'); dico(eb.id === ca.id && eb.e.c === 'colpo' && eb.e.lungo.length === 30000, 'quello che succede nel gioco arriva agli altri, anche se è lungo', JSON.stringify(eb).slice(0, 120))
    b.send(JSON.stringify({ t: 'e', a: ca.id, e: { c: 'solo-a-te' } })); dico((await a.aspetta('e')).e.c === 'solo-a-te', 'oppure a un giocatore solo')
    b.send(JSON.stringify({ t: 'io', io: { livello: 10 } })); const ia = await a.aspetta('io'); dico(ia.id === cb.id && ia.io.livello === 10, 'chi cambia arma o livello lo fa sapere')
    b.send(JSON.stringify({ t: 'chi' })); const chi = await b.aspetta('chi'); dico(chi.chi.some(c => c.nome === uno && c.k === stanza && c.p?.[1] === 200), 'la lista degli amici dice chi c’è e dove', JSON.stringify(chi).slice(0, 200))
    a.send(JSON.stringify({ t: 'dico', testo: '  ciao a tutti  ' })); const db = await b.aspetta('dico'); dico(db.testo === 'ciao a tutti' && db.nome === uno, 'due parole scritte arrivano a tutti', JSON.stringify(db))
    a.send(JSON.stringify({ t: 'stanza', k: 'miniera|libera|7|1' })); await a.aspetta('stanza'); const via = await b.aspetta('via'), capo = await b.aspetta('capo'); dico(via.id === ca.id && capo.id === cb.id, 'quando uno se ne va gli altri lo sanno, e i mostri passano a chi resta', JSON.stringify([via, capo]))
    a.send(JSON.stringify({ t: 'p', p: [1, 1, 0, 0, 0, 1] })); await new Promise(f => setTimeout(f, 150)); dico(!b.visti.some(m => m.t === 'p'), 'chi è in un altro posto non si vede')
    // i mostri li muove un gioco solo (il «capo» del posto): se quel giocatore apre un menu, passano a chi sta giocando
    a.send(JSON.stringify({ t: 'stanza', k: stanza })); const sa2 = await a.aspetta('stanza'); await b.aspetta('arriva'); dico(sa2.capo === cb.id, 'chi torna trova come capo chi era rimasto', JSON.stringify(sa2).slice(0, 120))
    if (info.o.mondo >= 2) {
      b.send(JSON.stringify({ t: 'assente', si: true })); const c1 = await a.aspetta('capo'), c2 = await b.aspetta('capo'); dico(c1.id === ca.id && c2.id === ca.id, 'chi mette il gioco in pausa passa i mostri a chi sta giocando', JSON.stringify([c1, c2]))
      b.send(JSON.stringify({ t: 'assente', si: false })); a.send(JSON.stringify({ t: 'assente', si: true })); const c3 = await b.aspetta('capo'); dico(c3.id === cb.id, 'e li riprende quando l’altro si ferma a sua volta', JSON.stringify(c3))
      a.send(JSON.stringify({ t: 'assente', si: false }))
    } else console.log('  --  è il server di prima: funziona, ma se chi muove i mostri apre un menu i mostri si fermano per tutti. Per sistemarlo sostituisci immortal.cjs con quello nuovo')
    if (info.o.mondo >= 3) {
      // le squadre: fino a quattro, restano insieme anche in posti diversi, e chi perde la linea la ritrova
      const tre = nome + 'c', C = await entra(tre), c = await filo(C); fili.push(c); const cc = await c.aspetta('ciao'); c.send(JSON.stringify({ t: 'stanza', k: 'foresta|libera|0|0' })); await c.aspetta('stanza')
      const nomi = m => m.chi.map(q => q.nome).sort().join()
      a.send(JSON.stringify({ t: 'sq', f: 'invita', a: cb.id })); const inv = await b.squadra('invito'); dico(inv.id === ca.id && inv.nome === uno, 'un giocatore ne invita un altro in squadra', JSON.stringify(inv))
      b.send(JSON.stringify({ t: 'sq', f: 'accetta', a: ca.id })); const s1 = await a.squadra('stato', 4000, m => m.chi.length === 2), s1b = await b.squadra('stato', 4000, m => m.chi.length === 2)
      dico(s1.id > 0 && nomi(s1) === [uno, due].sort().join() && s1.chi.find(q => q.nome === uno).capo && s1.chi.find(q => q.nome === due).id === cb.id && nomi(s1b) === nomi(s1), 'chi accetta entra in squadra: tutti e due sanno chi c’è', JSON.stringify(s1).slice(0, 200))
      c.send(JSON.stringify({ t: 'sq', f: 'accetta', a: ca.id })); const no1 = await c.squadra('no'); dico(no1.perche === 'scaduto', 'senza invito non si entra in una squadra', JSON.stringify(no1))
      await new Promise(f => setTimeout(f, 1600)); a.send(JSON.stringify({ t: 'sq', f: 'invita', a: cc.id })); await c.squadra('invito'); c.send(JSON.stringify({ t: 'sq', f: 'accetta', a: ca.id }))
      const s2 = await c.squadra('stato', 4000, m => m.chi.length === 3); dico(nomi(s2) === [uno, due, tre].sort().join(), 'la squadra cresce (fino a quattro)', JSON.stringify(s2).slice(0, 200))
      // ognuno sa dov'e' e come sta chi e' in un altro posto
      b.send(JSON.stringify({ t: 'p', p: [321, 654, 0, 0, 0, 37] })); const s3 = await c.squadra('stato', 5000, m => m.chi.find(q => q.nome === due)?.vita === 37); const q3 = s3.chi.find(q => q.nome === due)
      dico(q3.k === stanza && q3.p?.[0] === 321 && q3.p?.[1] === 654 && q3.qui === true, 'la squadra sa dov’è e come sta ognuno, anche in un altro posto', JSON.stringify(q3))
      // cade la linea a uno: resta in squadra, segnato come assente, e tornando la ritrova
      c.close(); const s4 = await a.squadra('stato', 6000, m => m.chi.find(q => q.nome === tre)?.qui === false); dico(s4.chi.length === 3, 'chi perde la linea resta in squadra per un po’', JSON.stringify(s4).slice(0, 200))
      const c2 = await filo(C); fili.push(c2); await c2.aspetta('ciao'); const s5 = await c2.squadra('stato', 5000, m => m.chi.length === 3); dico(s5.chi.find(q => q.nome === tre).qui === true, 'e quando torna la ritrova', JSON.stringify(s5).slice(0, 200))
      b.send(JSON.stringify({ t: 'sq', f: 'esci' })); const s6 = await b.squadra('stato', 4000, m => m.id === 0), s7 = await a.squadra('stato', 4000, m => m.chi.length === 2); dico(s6.chi.length === 0 && nomi(s7) === [uno, tre].sort().join(), 'chi esce dalla squadra non la vede più, gli altri restano', JSON.stringify(s7).slice(0, 200))
      a.send(JSON.stringify({ t: 'sq', f: 'esci' })); const s8 = await c2.squadra('stato', 4000, m => m.id === 0); dico(s8.chi.length === 0, 'una squadra rimasta con uno solo si scioglie', JSON.stringify(s8))
      c2.close()
      // l'imperatore e il boss del mondo: il server li dice a chi entra, e a tutti quando cambiano
      const d = await filo(B); fili.push(d); await d.aspetta('ciao'); const im = await d.aspetta('impero'), bo = await d.aspetta('boss')
      dico('imperatore' in im && typeof im.editto === 'string' && im.tra >= 0 && Number.isInteger(bo.n) && typeof bo.attivo === 'boolean' && bo.tra >= 0, 'chi entra sa subito chi regna e quando arriva il boss del mondo', JSON.stringify([im, bo]).slice(0, 200))
      if (bo.tra < 8000) { // server di prova, con un boss ogni pochi secondi
        d.send(JSON.stringify({ t: 'stanza', k: 'mondo|libera|0|0' })); await d.aspetta('stanza')
        const b1 = bo.attivo && bo.tra > 800 ? bo : await d.trova(m => m.t === 'boss' && m.attivo, 12000)
        d.send(JSON.stringify({ t: 'boss', f: 'battuto', n: b1.n })); const b2 = await a.trova(m => m.t === 'boss' && m.n === b1.n && !m.attivo, 4000); dico(b2.vinto?.includes(due), 'quando qualcuno batte il boss del mondo lo sanno tutti, e per quel giro non torna', JSON.stringify(b2))
        const b3 = await a.trova(m => m.t === 'boss' && m.n > b1.n && m.attivo, 12000); dico(b3.vinto === null, 'al giro dopo torna', JSON.stringify(b3))
      }
      d.close()
    } else console.log('  --  è il server di prima: funziona, ma non ha le squadre né la classifica. Per averle sostituisci immortal.cjs con quello nuovo')
    const chiuso = new Promise(f => { a.onclose = e => f(e.code) }); await entra(uno); const no = await a.aspetta('no'); dico(no.perche === 'altrove' && await chiuso === 4002, 'entrando da un altro telefono il filo di prima si chiude', JSON.stringify(no))
    const x = await filo('f'.repeat(48)); fili.push(x); dico((await x.aspetta('no')).perche === 'gettone', 'senza essere entrati nel server non si entra nel mondo')
  } catch (e) { dico(false, 'il mondo in comune funziona fino in fondo', e.message) }
  for (const f of fili) try { f.close() } catch { /* gia' chiuso */ }
}
;(async () => {
  const nome = 'Prova' + Math.floor(Math.random() * 1e6), parola = 'segreta-' + Math.floor(Math.random() * 1e6), partita = v => JSON.stringify({ versione: 1, livello: v, aspetto: { nome }, prova: 'x'.repeat(2000) })
  let r = await chiama('GET', '/api/immortal'); dico(r.stato === 200 && r.o?.immortal >= 1 && typeof r.o.nome === 'string', 'GET /api/immortal dice che è un server di Immortal', r.t.slice(0, 120))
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
  if ((await chiama('GET', '/api/immortal')).o?.mondo >= 3) {
    // il controllo delle partite e la classifica
    const strana = o => JSON.stringify({ versione: 1, livello: 11, aspetto: { nome }, ...o })
    r = await chiama('PUT', '/api/partita', { partita: strana({ livello: 0 }), salvata: 7000 }, c); const alto = await chiama('PUT', '/api/partita', { partita: strana({ livello: 99999 }), salvata: 7001 }, c), mezzo = await chiama('PUT', '/api/partita', { partita: strana({ livello: 11.5 }), salvata: 7002 }, c)
    dico(r.stato === 400 && alto.stato === 400 && mezzo.stato === 400, 'un livello che non può esistere è rifiutato', `risposte ${r.stato}, ${alto.stato}, ${mezzo.stato}`)
    r = await chiama('PUT', '/api/partita', { partita: strana({ risorse: { oro: -50, legno: 3 } }), salvata: 7003 }, c); dico(r.stato === 400, 'monete o materiali sotto zero sono rifiutati', `risposta ${r.stato}`)
    r = await chiama('POST', '/api/rientra', null, c); dico(r.o?.partita === partita(11), 'e la partita buona è sempre al suo posto', r.t.slice(0, 120))
    r = await chiama('PUT', '/api/partita', { partita: strana({ livello: 300, rango: 4, capoBattuto: 12 }), salvata: 7004 }, c); dico(r.stato === 200, 'un salto di tanti livelli non è vietato (si annota in controllo.txt per chi tiene il server)', `risposta ${r.stato}`)
    r = await chiama('GET', '/api/classifica'); dico(r.stato === 401, 'la classifica è solo per chi gioca su questo server', `risposta ${r.stato}`)
    r = await chiama('GET', '/api/classifica', null, c); const io = r.o?.primi?.find(q => q.tu) ?? r.o?.tu
    dico(r.stato === 200 && Array.isArray(r.o?.primi) && r.o.primi.length >= 1 && r.o.primi.every((q, i) => q.posto === i + 1 && (i === 0 || r.o.primi[i - 1].livello >= q.livello)) && io?.nome === nome && io.livello === 300 && io.rango === 4 && io.capi === 12, 'la classifica mette in fila i giocatori per livello, e dice il tuo posto', r.t.slice(0, 200))
    // la scheda di un giocatore, per visitare il suo villaggio: quello che si vede da fuori, mai lo zaino o le monete
    r = await chiama('PUT', '/api/partita', { partita: strana({ edifici: { fucina: 3, mercato: 1 }, arma: { id: 'a', tipo: 'spada' }, zaino: [{ id: 'segreto' }], risorse: { oro: 777 } }), salvata: 7005 }, c)
    r = await chiama('GET', '/api/giocatore?nome=' + encodeURIComponent(nome.toUpperCase()), null, c); dico(r.stato === 200 && r.o?.nome === nome && r.o.livello === 11 && r.o.edifici?.fucina === 3 && r.o.arma?.tipo === 'spada' && r.o.aspetto?.nome === nome && !('zaino' in r.o) && !('risorse' in r.o) && !r.t.includes('segreto') && !r.t.includes('777'), 'la scheda di un giocatore dice com’è il suo villaggio, non che cosa ha nello zaino', r.t.slice(0, 200))
    r = await chiama('GET', '/api/giocatore?nome=NessunoCosi', null, c); const senza = await chiama('GET', '/api/giocatore?nome=' + nome); dico(r.stato === 404 && senza.stato === 401, 'la scheda è solo per chi gioca qui, e solo di chi esiste', `risposte ${r.stato}, ${senza.stato}`)
    // l'imperatore del server: si vota fra giocatori veri
    r = await chiama('GET', '/api/impero', null, c); dico(r.stato === 200 && 'imperatore' in (r.o ?? {}) && r.o.tra >= 0 && r.o.ogni > 0 && r.o.candidati?.some(q => q.nome === nome && q.tu) && Array.isArray(r.o.voti), 'il server dice chi regna, quando si vota e chi si può votare', r.t.slice(0, 200))
    const turno = r.o?.ogni ?? 0
    r = await chiama('POST', '/api/impero', { voto: 'NessunoCosi' }, c); const votato = await chiama('POST', '/api/impero', { voto: nome }, c)
    dico(r.stato === 404 && votato.stato === 200 && votato.o?.mio === nome && votato.o.voti.find(q => q.nome === nome)?.voti === 1, 'si vota un giocatore del server (uno che non esiste no)', votato.t.slice(0, 200))
    if (!votato.o?.tu) { r = await chiama('POST', '/api/impero', { editto: 'Comando io' }, c); dico(r.stato === 403, 'solo l’imperatore scrive l’editto', `risposta ${r.stato}`) }
    if (turno > 0 && turno <= 10000) { // un server acceso apposta per le prove, con votazioni ogni pochi secondi
      await new Promise(f => setTimeout(f, turno + 700)); r = await chiama('GET', '/api/impero', null, c); dico(r.o?.imperatore === nome && r.o.tu === true && r.o.voti.length === 0, 'alla votazione vince chi ha più voti, e i voti ripartono da zero', r.t.slice(0, 200))
      r = await chiama('POST', '/api/impero', { editto: '  Oggi tutti alla miniera!  ' }, c); dico(r.stato === 200 && r.o?.editto === 'Oggi tutti alla miniera!', 'l’imperatore scrive il suo editto', r.t.slice(0, 160))
    }
    r = await chiama('PUT', '/api/partita', { partita: partita(11), salvata: 7006 }, c); dico(r.stato === 200, 'la partita torna quella di prima', `risposta ${r.stato}`)
  }
  await mondo(nome, parola)
  console.log(`\n${fallite ? 'QUALCOSA NON VA' : 'TUTTO A POSTO'}: ${passate} controlli passati, ${fallite} falliti`)
  process.exit(fallite ? 1 : 0)
})().catch(e => { console.log(' NO   il server non risponde: ' + e.message); process.exit(1) })
