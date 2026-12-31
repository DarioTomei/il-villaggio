'use strict'
/*
 * IMMORTAL · la parte del server che serve al gioco. Un file solo, nessun pacchetto da installare (basta Node 16 o piu' nuovo).
 *
 * Fa tre cose:
 *   1. consegna il gioco a chi apre l'indirizzo del server (lo scarica dal sito e lo tiene aggiornato da solo);
 *   2. fa entrare i giocatori con nome e parola segreta;
 *   3. custodisce la partita di ognuno (un file per giocatore) e la restituisce da qualsiasi telefono.
 *
 * DA SOLO:            node immortal.cjs            (porta 3000, oppure: node immortal.cjs 8080)
 * DENTRO UN SERVER:   const immortal = require('./immortal.cjs')({ cartella: './dati-immortal', nome: 'Server di Dario', registro: console.log })
 *                     http.createServer(async (req, res) => { if (await immortal.gestisci(req, res)) return; ...il resto... })
 *                     immortal.collegati()   ->  [{ nome, livello, da }]  chi sta giocando adesso
 *                     immortal.chiudi()      ->  da chiamare quando il server si ferma
 *
 * PER UN PANNELLO DI CONTROLLO sullo stesso computer:  GET http://localhost:3000/api/collegati  ->  { giocatori: [{ nome, livello, da }], iscritti }
 *                     (risponde solo al computer del server; da fuori chiunque puo' vedere solo QUANTI giocano, con GET /api/immortal)
 */
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib')

const PROTOCOLLO = 1, MONDO = 3 // dal 3: squadre fino a quattro, classifica, controllo delle partite, imperatore del server, boss del mondo e villaggi da visitare. Prima: MONDO: c'e' anche il mondo in comune (/api/mondo), dove i giocatori si vedono in diretta; dal 2 i mostri passano di mano quando chi li muove mette il gioco in pausa
const LIVELLO_MASSIMO = 1000 /* il gioco oggi arriva a 400: qui c'e' margine per quando crescera' */, ZAINO_MASSIMO = 2000, CLASSIFICA = 20, SQUADRA = 4, INVITO = 60000, RITORNO = 120000, EDITTO = 80, ORA = 3600000
const MASSIMO_CORPO = 2 * 1024 * 1024, TENTATIVI = 8, ATTESA = 60, GETTONI = 5, PRESENTE = 45000, OGNI_COPIA = 10 * 60000, OGNI_CONTROLLO = 10 * 60000

const impronta = t => crypto.createHash('sha256').update(t).digest('hex')
const uguali = (a, b) => { const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y) }
/** Il nome come lo vede la gente: senza caratteri invisibili, al massimo 16 lettere. */
function pulisciNome(n) {
  const p = String(n ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()
  const pezzi = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(p)].map(x => x.segment) : Array.from(p)
  return pezzi.slice(0, 16).join('').trim()
}
/** «Dario», «dario» e «DARIO » sono lo stesso giocatore. */
/** Due righe scritte da un giocatore: senza caratteri invisibili o di comando, e non piu' lunghe di tanto. */
const pulisciTesto = (t, n) => typeof t === 'string' ? t.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n) : ''
const chiaveDi = nome => pulisciNome(nome).toLocaleLowerCase('it')

function crea(opzioni = {}) {
  const cartella = path.resolve(opzioni.cartella || 'dati-immortal'), dirGiocatori = path.join(cartella, 'giocatori'), dirGioco = opzioni.gioco ? path.resolve(opzioni.gioco) : path.join(cartella, 'gioco')
  const nomeServer = String(opzioni.nome || 'Server di Immortal').slice(0, 40), registro = opzioni.registro || (() => {}), ora = opzioni.ora || Date.now
  const sito = opzioni.gioco ? null : opzioni.sito === undefined ? 'https://dariotomei.github.io/il-villaggio/' : opzioni.sito
  fs.mkdirSync(dirGiocatori, { recursive: true }); fs.mkdirSync(dirGioco, { recursive: true })

  // ---------- i giocatori ----------
  const giocatori = new Map(), gettoni = new Map(), sbagli = new Map(), copie = new Map(), presenti = new Map(), ordine = new Map()
  const file = chiave => path.join(dirGiocatori, Buffer.from(chiave, 'utf8').toString('hex') + '.json')
  for (const f of fs.readdirSync(dirGiocatori)) {
    if (!/^[0-9a-f]+\.json$/.test(f)) continue
    try { const g = JSON.parse(fs.readFileSync(path.join(dirGiocatori, f), 'utf8')), k = chiaveDi(g.nome); if (!k || file(k) !== path.join(dirGiocatori, f)) continue; giocatori.set(k, g); for (const t of g.gettoni || []) gettoni.set(t.i, k) }
    catch (e) { registro(`Non riesco a leggere ${f}: ${e.message}. Se serve, accanto c'è la copia di riserva (.copia)`) }
  }
  function scrivi(k) {
    const g = giocatori.get(k), f = file(k), tmp = f + '.tmp'
    // una copia di riserva ogni tanto: se il PC si spegne a meta' scrittura la partita non va persa
    if (fs.existsSync(f) && ora() - (copie.get(k) || 0) > OGNI_COPIA) { try { fs.copyFileSync(f, f.replace(/\.json$/, '.copia')); copie.set(k, ora()) } catch { /* pazienza */ } }
    fs.writeFileSync(tmp, JSON.stringify(g)); fs.renameSync(tmp, f)
  }
  const scrypt = (parola, sale) => crypto.scryptSync(String(parola), Buffer.from(sale, 'hex'), 32).toString('hex')
  function nuovoGettone(k) {
    const g = giocatori.get(k), t = crypto.randomBytes(24).toString('hex'), i = impronta(t)
    g.gettoni = [...(g.gettoni || []), { i, da: ora() }]; while (g.gettoni.length > GETTONI) gettoni.delete(g.gettoni.shift().i)
    gettoni.set(i, k); g.attivo = i; return t
  }
  /** Chi sta chiamando: dal gettone che il gioco manda in «Authorization: Bearer ...». */
  function chi(req) {
    const m = /^Bearer ([0-9a-f]{48})$/.exec(req.headers.authorization || ''); if (!m) return null
    const i = impronta(m[1]), k = gettoni.get(i); return k && giocatori.has(k) ? { k, i, g: giocatori.get(k) } : null
  }
  function visto(k) { const g = giocatori.get(k), p = presenti.get(k); g.visto = ora(); presenti.set(k, { da: p && ora() - p.ultimo < PRESENTE ? p.da : ora(), ultimo: ora() }) }
  const collegati = () => [...presenti].filter(([, p]) => ora() - p.ultimo < PRESENTE).map(([k, p]) => ({ nome: giocatori.get(k).nome, livello: giocatori.get(k).livello ?? null, da: p.da }))

  // ---------- il controllo delle partite ----------
  // Le partite le calcola il gioco, non il server: qui si ferma solo quello che non puo' esistere, e si prende nota di quello che e' strano
  // (un salto di tanti livelli in poco tempo, per esempio) in «controllo.txt», che chi tiene il server puo' leggere quando vuole.
  const intero = (v, da, a) => Number.isInteger(v) && v >= da && v <= a, fileControllo = path.join(cartella, 'controllo.txt')
  function annota(nome, che) { const riga = `${new Date(ora()).toLocaleString('it-IT')}  ${nome}: ${che}`; registro(`Controllo · ${nome}: ${che}`); try { if (fs.existsSync(fileControllo) && fs.statSync(fileControllo).size > 2 << 20) fs.renameSync(fileControllo, fileControllo.replace(/\.txt$/, '-vecchio.txt')); fs.appendFileSync(fileControllo, riga + '\n') } catch { /* pazienza */ } }
  const negativo = o => o && typeof o === 'object' && Object.values(o).some(v => typeof v === 'number' && !(v >= 0)) // anche NaN
  function controlla(p, g) {
    if (!intero(p.livello, 1, LIVELLO_MASSIMO)) return { no: `livello ${p.livello}`, dubbi: [] }
    for (const k of ['risorse', 'lingotti', 'materiali']) if (negativo(p[k])) return { no: `${k} sotto zero`, dubbi: [] }
    if (Array.isArray(p.zaino) && p.zaino.length > ZAINO_MASSIMO) return { no: `zaino con ${p.zaino.length} oggetti`, dubbi: [] }
    const dubbi = [], prima = Number.isFinite(g.livello) ? g.livello : null, minuti = Math.max(0, (ora() - (g.controllata || g.creato || ora())) / 60000)
    // salire di livello richiede tempo: qualche livello subito, poi pochi al minuto. Un salto piu' grande non e' vietato (puo' essere una partita portata da un altro telefono) ma si annota
    if (prima !== null && p.livello > prima + 5 + Math.ceil(minuti * 3)) dubbi.push(`dal livello ${prima} al ${p.livello} in ${minuti < 1 ? 'meno di un minuto' : Math.round(minuti) + ' minuti'}`)
    if (prima === null && p.livello > 5) dubbi.push(`prima partita salvata già al livello ${p.livello}`)
    const oro = p.risorse && p.risorse.oro; if (Number.isFinite(oro) && oro > 5e7) dubbi.push(`${Math.round(oro)} monete`)
    return { no: null, dubbi }
  }

  // ---------- il gioco da consegnare ----------
  let gioco = null // { versione, html, gz }
  function caricaGioco() {
    try {
      // un cartello dentro la pagina: cosi' il gioco sa subito che arriva da un server, senza chiederlo
      const grezzo = fs.readFileSync(path.join(dirGioco, 'index.html')), i = grezzo.indexOf('<head>'), cartello = Buffer.from(`<meta name="immortal-server" content="${nomeServer.replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';')}">`)
      const html = i < 0 ? grezzo : Buffer.concat([grezzo.subarray(0, i + 6), cartello, grezzo.subarray(i + 6)]); let versione = ''
      try { versione = fs.readFileSync(path.join(dirGioco, 'versione.txt'), 'utf8').trim() } catch { /* senza versione va bene lo stesso */ }
      gioco = { versione: versione || impronta(grezzo).slice(0, 12), html, gz: zlib.gzipSync(html, { level: 6 }) }; return true
    } catch { return false }
  }
  function scarica(indirizzo, giri = 0) {
    return new Promise((ok, no) => {
      const r = https.get(indirizzo, { headers: { 'User-Agent': 'immortal-server', 'Cache-Control': 'no-cache' }, timeout: 30000 }, s => {
        if (s.statusCode >= 300 && s.statusCode < 400 && s.headers.location && giri < 4) { s.resume(); return scarica(new URL(s.headers.location, indirizzo).href, giri + 1).then(ok, no) }
        if (s.statusCode !== 200) { s.resume(); return no(new Error('risposta ' + s.statusCode)) }
        const pezzi = []; s.on('data', p => pezzi.push(p)); s.on('end', () => ok(Buffer.concat(pezzi))); s.on('error', no)
      })
      r.on('timeout', () => r.destroy(new Error('tempo scaduto'))); r.on('error', no)
    })
  }
  let scaricando = null
  function aggiornaGioco() {
    if (!sito) return Promise.resolve(false)
    return scaricando ??= (async () => {
      try {
        const versione = (await scarica(sito + 'versione.txt?' + ora())).toString('utf8').trim()
        if (!/^[\w.-]{1,40}$/.test(versione)) throw new Error('versione illeggibile')
        if (gioco && gioco.versione === versione) return false
        const html = await scarica(sito + 'index.html?' + versione)
        if (html.length < 10000 || !html.includes('<html')) throw new Error('pagina del gioco non valida')
        fs.writeFileSync(path.join(dirGioco, 'index.html.tmp'), html); fs.renameSync(path.join(dirGioco, 'index.html.tmp'), path.join(dirGioco, 'index.html')); fs.writeFileSync(path.join(dirGioco, 'versione.txt'), versione)
        caricaGioco(); registro(`Gioco aggiornato alla versione ${versione}`); return true
      } catch (e) { registro(`Non riesco a scaricare il gioco (${e.message})${gioco ? ': tengo la versione ' + gioco.versione : ''}`); return false } finally { scaricando = null }
    })()
  }
  if (caricaGioco()) registro(`Gioco pronto, versione ${gioco.versione}`)
  const pronto = aggiornaGioco(), giro = sito ? setInterval(() => void aggiornaGioco(), OGNI_CONTROLLO) : null; if (giro && giro.unref) giro.unref()

  // ---------- le risposte ----------
  const TESTATE = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Max-Age': '86400', 'Access-Control-Allow-Private-Network': 'true' }
  const json = (res, stato, o) => { const t = JSON.stringify(o); res.writeHead(stato, { ...TESTATE, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(t) }); res.end(t) }
  function corpo(req) {
    return new Promise((ok, no) => {
      const pezzi = []; let n = 0
      req.on('data', p => { n += p.length; if (n > MASSIMO_CORPO) { no(Object.assign(new Error('troppo grande'), { stato: 413 })); req.destroy() } else pezzi.push(p) })
      req.on('end', () => { try { const o = JSON.parse(Buffer.concat(pezzi).toString('utf8') || '{}'); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; ok(o) } catch { no(Object.assign(new Error('non e\' JSON'), { stato: 400 })) } })
      req.on('error', no)
    })
  }
  function consegnaGioco(req, res, soloVersione) {
    if (!gioco) { const t = '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5"><meta name="viewport" content="width=device-width"><body style="background:#0b1420;color:#f4e9c8;font:18px sans-serif;padding:2em">Il server sta scaricando il gioco. Questa pagina si ricarica da sola tra pochi secondi…'; res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '5' }); res.end(t); void aggiornaGioco(); return }
    if (soloVersione) { res.writeHead(200, { ...TESTATE, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(gioco.versione); return }
    const etag = `"${gioco.versione}"`, testate = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' }
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, testate); res.end(); return }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || ''), dati = gz ? gioco.gz : gioco.html
    res.writeHead(200, { ...testate, ...(gz ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': dati.length }); res.end(req.method === 'HEAD' ? undefined : dati)
  }
  const ip = req => String(req.socket.remoteAddress || '')

  async function api(req, res, via) {
    if (req.method === 'OPTIONS') { res.writeHead(204, TESTATE); res.end(); return }
    if (via === 'immortal' && req.method === 'GET') return json(res, 200, { immortal: PROTOCOLLO, mondo: MONDO, nome: nomeServer, collegati: collegati().length, versione: gioco ? gioco.versione : null })
    // per il pannello di controllo: i nomi di chi sta giocando li puo' chiedere solo il computer del server
    if (via === 'collegati' && req.method === 'GET') return /^(::1|127\.|::ffff:127\.)/.test(ip(req)) ? json(res, 200, { ok: true, giocatori: collegati(), iscritti: giocatori.size }) : json(res, 403, { ok: false, errore: 'solo-dal-server' })
    if (via === 'entra' && req.method === 'POST') {
      const o = await corpo(req), nome = pulisciNome(o.nome), k = chiaveDi(nome), parola = typeof o.parola === 'string' ? o.parola : ''
      if (Array.from(k).length < 2) return json(res, 400, { ok: false, errore: 'nome' })
      if (parola.length < 4 || parola.length > 64) return json(res, 400, { ok: false, errore: 'parola-corta' })
      const s = sbagli.get(ip(req) + '|' + k); if (s && s.fino > ora()) return json(res, 429, { ok: false, errore: 'attesa', secondi: Math.ceil((s.fino - ora()) / 1000) })
      let g = giocatori.get(k), nuovo = false
      if (!g) { const sale = crypto.randomBytes(16).toString('hex'); g = { v: 1, nome, sale, impronta: scrypt(parola, sale), gettoni: [], attivo: null, partita: null, salvata: 0, versione: null, livello: null, creato: ora(), visto: ora() }; giocatori.set(k, g); nuovo = true; registro(`Nuovo giocatore: ${nome}`) }
      else if (!uguali(scrypt(parola, g.sale), g.impronta)) {
        const q = sbagli.get(ip(req) + '|' + k) || { n: 0, fino: 0 }; q.n++; if (q.n >= TENTATIVI) { q.n = 0; q.fino = ora() + ATTESA * 1000; registro(`Troppe parole segrete sbagliate per ${g.nome}: un minuto di attesa`) } sbagli.set(ip(req) + '|' + k, q)
        return json(res, 403, { ok: false, errore: 'parola' })
      }
      sbagli.delete(ip(req) + '|' + k); const gettone = nuovoGettone(k); soloAttivo(k); visto(k); scrivi(k); if (!nuovo) registro(`${g.nome} è entrato`)
      return json(res, 200, { ok: true, nuovo, nome: g.nome, gettone, partita: g.partita, salvata: g.salvata, mondo: MONDO })
    }
    if (via === 'rientra' && req.method === 'POST') {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      c.g.attivo = c.i; ordine.delete(c.i); soloAttivo(c.k); visto(c.k); scrivi(c.k); registro(`${c.g.nome} è rientrato`)
      return json(res, 200, { ok: true, nuovo: false, nome: c.g.nome, partita: c.g.partita, salvata: c.g.salvata, mondo: MONDO })
    }
    if (via === 'partita' && req.method === 'PUT') {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      if (c.g.attivo !== c.i) return json(res, 409, { ok: false, errore: 'altrove' }) // la stessa partita e' stata aperta da un altro telefono: vince l'ultimo entrato
      const o = await corpo(req); let p = null
      try { p = typeof o.partita === 'string' ? JSON.parse(o.partita) : null } catch { /* sotto */ }
      if (!p || typeof p !== 'object' || typeof p.livello !== 'number' || !p.aspetto) return json(res, 400, { ok: false, errore: 'partita' })
      // il controllo: quello che non puo' esistere non si salva; quello che e' solo strano si salva e si annota per chi tiene il server
      const esame = controlla(p, c.g); if (esame.no) { annota(c.g.nome, `partita rifiutata: ${esame.no}`); return json(res, 400, { ok: false, errore: 'partita' }) }
      for (const d of esame.dubbi) annota(c.g.nome, d)
      // il gioco numera i suoi salvataggi: uno partito prima e arrivato dopo non copre quello piu' nuovo
      if (Number.isInteger(o.n)) { if (o.n <= (ordine.get(c.i) ?? -1)) return json(res, 200, { ok: true, salvata: c.g.salvata, vecchia: true }); ordine.set(c.i, o.n) }
      c.g.partita = o.partita; c.g.salvata = Number.isFinite(o.salvata) ? o.salvata : ora(); c.g.versione = typeof o.versione === 'string' ? o.versione.slice(0, 40) : null; c.g.livello = p.livello; c.g.rango = intero(p.rango, 0, 99) ? p.rango : 0; c.g.capi = intero(p.capoBattuto, 0, 1e7) ? p.capoBattuto : 0; c.g.controllata = ora()
      visto(c.k); scrivi(c.k); return json(res, 200, { ok: true, salvata: c.g.salvata })
    }
    if (via === 'classifica' && req.method === 'GET') {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      const tutti = [...giocatori].filter(([, g]) => Number.isFinite(g.livello)).sort(([, a], [, b]) => b.livello - a.livello || (b.rango ?? 0) - (a.rango ?? 0) || (b.capi ?? 0) - (a.capi ?? 0) || a.creato - b.creato)
      const qui = new Set([...fili].filter(a => a.k).map(a => a.k)), voce = ([k, g], i) => ({ posto: i + 1, nome: g.nome, livello: g.livello, rango: g.rango ?? 0, capi: g.capi ?? 0, qui: qui.has(k), tu: k === c.k })
      const io = tutti.findIndex(([k]) => k === c.k)
      return json(res, 200, { ok: true, iscritti: giocatori.size, primi: tutti.slice(0, CLASSIFICA).map(voce), tu: io >= CLASSIFICA ? voce(tutti[io], io) : null })
    }
    if (via === 'impero' && (req.method === 'GET' || req.method === 'POST')) {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      turno()
      if (req.method === 'POST') {
        const o = await corpo(req)
        if (typeof o.voto === 'string') { const k = chiaveDi(o.voto); if (!giocatori.has(k)) return json(res, 404, { ok: false, errore: 'nome' }); impero.voti[c.k] = k; scriviImpero() }
        else if (o.voto === null && impero.voti[c.k]) { delete impero.voti[c.k]; scriviImpero() }
        if (typeof o.editto === 'string') { if (impero.imperatore !== c.k) return json(res, 403, { ok: false, errore: 'non-imperatore' }); impero.editto = pulisciTesto(o.editto, EDITTO); scriviImpero(); aChiGioca(diImpero()) }
      }
      const voto = impero.voti[c.k], qui = new Set([...fili].filter(a => a.k).map(a => a.k))
      return json(res, 200, { ok: true, ...diImpero(), t: undefined, tu: impero.imperatore === c.k, ogni: TURNO, mio: voto && giocatori.has(voto) ? giocatori.get(voto).nome : null, voti: conta().map(v => ({ nome: giocatori.get(v.k).nome, voti: v.voti })),
        candidati: [...giocatori].filter(([, g]) => Number.isFinite(g.livello)).sort(([, a], [, b]) => b.livello - a.livello || a.creato - b.creato).slice(0, 60).map(([k, g]) => ({ nome: g.nome, livello: g.livello, qui: qui.has(k), tu: k === c.k })) })
    }
    if (via === 'giocatore' && req.method === 'GET') { // la scheda di un giocatore, per andare a vedere il suo villaggio: solo quello che si vede da fuori, niente zaino ne' monete
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      let nome = ''; try { nome = new URL(req.url, 'http://x').searchParams.get('nome') || '' } catch { /* sotto */ }
      const k = chiaveDi(nome), g = giocatori.get(k); let p = null; try { p = g && g.partita ? JSON.parse(g.partita) : null } catch { /* sotto */ }
      if (!g || !p || typeof p !== 'object') return json(res, 404, { ok: false, errore: 'nome' })
      const piccolo = (v, n = 4096) => { try { return v && typeof v === 'object' && JSON.stringify(v).length <= n ? v : null } catch { return null } }
      return json(res, 200, { ok: true, nome: g.nome, livello: g.livello ?? null, rango: g.rango ?? 0, capi: g.capi ?? 0, visto: g.visto ?? null, qui: [...fili].some(a => a.k === k), imperatore: impero.imperatore === k,
        aspetto: piccolo(p.aspetto, 600), arma: piccolo(p.arma), armatura: piccolo(p.armatura), scudo: piccolo(p.scudo), lame: piccolo(p.lame, 12000), edifici: piccolo(p.edifici, 2000), barriere: piccolo(p.notte && p.notte.livelli, 200), aura: p.aure && typeof p.aure.attiva === 'string' ? p.aure.attiva.slice(0, 24) : null, poteri: Array.isArray(p.poteri) ? p.poteri.filter(x => typeof x === 'string').slice(0, 8) : [] })
    }
    if (via === 'presente' && req.method === 'POST') { const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' }); visto(c.k); return json(res, 200, { ok: true, altrove: c.g.attivo !== c.i }) }
    if (via === 'esci' && req.method === 'POST') {
      const c = chi(req); if (!c) return json(res, 200, { ok: true })
      c.g.gettoni = c.g.gettoni.filter(t => t.i !== c.i); gettoni.delete(c.i); ordine.delete(c.i); if (c.g.attivo === c.i) c.g.attivo = null; presenti.delete(c.k); esciSquadra(c.k); for (const a of [...fili]) if (a.i === c.i) chiudiFilo(a, 1000); scrivi(c.k); registro(`${c.g.nome} è uscito`)
      return json(res, 200, { ok: true })
    }
    return json(res, 404, { ok: false, errore: 'sconosciuto' })
  }
  // ---------- il mondo in comune: chi e' nello stesso posto si vede e gioca insieme, in diretta ----------
  // Un filo (WebSocket) per giocatore. Il server non conosce le regole del gioco: mette insieme chi e' nella stessa «stanza»
  // (un luogo del gioco) e passa i messaggi dall'uno agli altri. Il primo entrato in una stanza ne e' il «capo»: e' il suo gioco a muovere i mostri.
  const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', MASSIMO_MESSAGGIO = 64 * 1024, MESSAGGI_AL_SECONDO = 150, CODA_PIENA = 4 << 20
  const fili = new Set(), stanze = new Map(), seme = crypto.randomBytes(4).readUInt32LE(0), agganciati = new WeakSet(); let prossimoFilo = 1
  function trama(dati, codice = 1) {
    const p = Buffer.isBuffer(dati) ? dati : Buffer.from(dati, 'utf8'), n = p.length; let t
    if (n < 126) t = Buffer.from([0x80 | codice, n]); else if (n < 65536) t = Buffer.from([0x80 | codice, 126, n >> 8, n & 255]); else { t = Buffer.alloc(10); t[0] = 0x80 | codice; t[1] = 127; t.writeUInt32BE(n, 6) }
    return Buffer.concat([t, p])
  }
  const scriviFilo = (f, t) => { if (!f.aperto) return; if (f.socket.writableLength > CODA_PIENA) return chiudiFilo(f, 1013); f.socket.write(t) }
  const manda = (f, o) => scriviFilo(f, trama(JSON.stringify(o)))
  const aTutti = (s, o, tranne) => { const t = trama(typeof o === 'string' ? o : JSON.stringify(o)); for (const a of s.fili) if (a !== tranne) scriviFilo(a, t) }
  function chiudiFilo(f, codice = 1000) {
    if (!f.aperto) return; f.aperto = false
    try { const c = Buffer.alloc(2); c.writeUInt16BE(codice); f.socket.write(trama(c, 8)); f.socket.end() } catch { /* gia' chiuso */ }
    setTimeout(() => f.socket.destroy(), 2000).unref?.(); finito(f)
  }
  function finito(f) { if (!fili.delete(f)) return; f.aperto = false; clearTimeout(f.attesa); lascia(f) }
  function lascia(f) {
    const s = f.stanza && stanze.get(f.stanza); f.stanza = null; f.p = null; if (!s) return
    s.fili.delete(f); if (!s.fili.size) { stanze.delete(s.k); return }
    aTutti(s, { t: 'via', id: f.id })
    if (s.capo === f) { s.capo = null; scegliCapo(s) }
  }
  /** Il capo muove i mostri per tutti: dev'essere uno che sta giocando davvero, non uno che ha messo il gioco in secondo piano. */
  function scegliCapo(s) {
    if (s.capo && s.fili.has(s.capo) && !s.capo.assente) return
    let n = null; for (const a of s.fili) if (!a.assente) { n = a; break }
    n = n || (s.capo && s.fili.has(s.capo) ? s.capo : s.fili.values().next().value)
    if (n && n !== s.capo) { s.capo = n; aTutti(s, { t: 'capo', id: n.id }) }
  }
  // ---------- le squadre: fino a quattro amici che restano insieme anche in posti diversi ----------
  // Una squadra e' di giocatori, non di fili: se a uno cade la linea ha due minuti per tornare e la ritrova.
  const squadre = new Map() /* id → { id, capo: chiave, membri: Set<chiave>, via: Map<chiave, da quando manca> } */, squadraDi = new Map() /* chiave → id */, inviti = new Map() /* "chi|a chi" → quando */; let prossimaSquadra = 1
  const filoDi = k => { for (const a of fili) if (a.k === k && a.aperto) return a; return null }
  const nessuna = { t: 'sq', f: 'stato', id: 0, chi: [] }
  function statoSquadra(q) {
    return { t: 'sq', f: 'stato', id: q.id, chi: [...q.membri].map(k => { const a = filoDi(k), g = giocatori.get(k); return { id: a ? a.id : 0, nome: g.nome, livello: g.livello ?? null, k: a ? a.stanza : null, p: a && a.p ? [a.p[0], a.p[1]] : null, vita: a && a.p && Number.isFinite(a.p[5]) ? a.p[5] : null, pausa: !!(a && (a.assente || (a.p && a.p[4] & 4))), qui: !!a, capo: q.capo === k } }) }
  }
  function diciSquadra(q) { const t = trama(JSON.stringify(statoSquadra(q))); for (const k of q.membri) { const a = filoDi(k); if (a) scriviFilo(a, t) } }
  function esciSquadra(k) {
    const q = squadre.get(squadraDi.get(k)); squadraDi.delete(k); const a = filoDi(k); if (a) manda(a, nessuna); if (!q) return
    q.membri.delete(k); q.via.delete(k)
    if (q.membri.size < 2) { for (const r of q.membri) { squadraDi.delete(r); const b = filoDi(r); if (b) manda(b, nessuna) } squadre.delete(q.id); return }
    if (q.capo === k) q.capo = [...q.membri].find(r => filoDi(r)) ?? q.membri.values().next().value
    diciSquadra(q)
  }
  function squadra(f, o) {
    const altro = Number.isInteger(o.a) ? [...fili].find(a => a.id === o.a && a.k && a.aperto && a.k !== f.k) : null, mia = squadre.get(squadraDi.get(f.k))
    if (o.f === 'esci') return esciSquadra(f.k)
    if (o.f === 'stato') return manda(f, mia ? statoSquadra(mia) : nessuna)
    if (!altro) return manda(f, { t: 'sq', f: 'no', perche: 'assente' })
    if (o.f === 'invita') {
      if (ora() - (f.invitatoIl || 0) < 1500) return; f.invitatoIl = ora()
      if (mia && mia.membri.has(altro.k)) return
      if (mia && mia.membri.size >= SQUADRA) return manda(f, { t: 'sq', f: 'no', perche: 'piena' })
      inviti.set(f.k + '|' + altro.k, ora()); return manda(altro, { t: 'sq', f: 'invito', id: f.id, nome: f.nome })
    }
    if (o.f === 'rifiuta') { if (inviti.delete(altro.k + '|' + f.k)) manda(altro, { t: 'sq', f: 'no', perche: 'rifiuta', nome: f.nome }); return }
    if (o.f === 'accetta') {
      const quando = inviti.get(altro.k + '|' + f.k); inviti.delete(altro.k + '|' + f.k)
      if (!(ora() - quando < INVITO)) return manda(f, { t: 'sq', f: 'no', perche: 'scaduto' })
      let q = squadre.get(squadraDi.get(altro.k))
      if (q && q.membri.has(f.k)) return
      if (q && q.membri.size >= SQUADRA) return manda(f, { t: 'sq', f: 'no', perche: 'piena' })
      if (mia) esciSquadra(f.k)
      if (!q) { q = { id: prossimaSquadra++, capo: altro.k, membri: new Set([altro.k]), via: new Map() }; squadre.set(q.id, q); squadraDi.set(altro.k, q.id) }
      q.membri.add(f.k); squadraDi.set(f.k, q.id); return diciSquadra(q)
    }
  }
  // ogni due secondi ogni squadra sa dov'e' e come sta ciascuno; chi manca da troppo esce
  const giroSquadre = setInterval(() => {
    for (const [k, quando] of inviti) if (ora() - quando > INVITO) inviti.delete(k)
    for (const q of [...squadre.values()]) {
      for (const k of [...q.membri]) { if (filoDi(k)) q.via.delete(k); else if (!q.via.has(k)) q.via.set(k, ora()); else if (ora() - q.via.get(k) > RITORNO) esciSquadra(k) }
      if (squadre.has(q.id)) diciSquadra(q)
    }
  }, 2000); giroSquadre.unref?.()

  // ---------- l'imperatore del server: lo votano i giocatori veri, ogni due giorni ----------
  const TURNO = Number(opzioni.turno) > 0 ? Number(opzioni.turno) : 48 * ORA, fileImpero = path.join(cartella, 'impero.json')
  let impero = { imperatore: null /* la chiave di chi regna */, editto: '', fino: ora() + TURNO, voti: {} /* chi vota → chi ha votato */, turni: 0 }
  try { const o = JSON.parse(fs.readFileSync(fileImpero, 'utf8')); if (o && typeof o === 'object' && Number.isFinite(o.fino)) impero = { imperatore: giocatori.has(o.imperatore) ? o.imperatore : null, editto: typeof o.editto === 'string' ? o.editto.slice(0, EDITTO) : '', fino: o.fino, voti: o.voti && typeof o.voti === 'object' && !Array.isArray(o.voti) ? o.voti : {}, turni: Number(o.turni) || 0 } } catch { /* ancora nessuna votazione */ }
  const scriviImpero = () => { try { fs.writeFileSync(fileImpero + '.tmp', JSON.stringify(impero)); fs.renameSync(fileImpero + '.tmp', fileImpero) } catch (e) { registro(`Non riesco a salvare la votazione: ${e.message}`) } }
  const aChiGioca = o => { const t = trama(JSON.stringify(o)); for (const a of fili) if (a.k) scriviFilo(a, t) }
  /** I voti contati: vince chi ne ha di piu'; alla pari, chi e' di livello piu' alto. */
  const conta = () => { const c = new Map(); for (const [da, a] of Object.entries(impero.voti)) if (giocatori.has(da) && giocatori.has(a)) c.set(a, (c.get(a) || 0) + 1); return [...c].map(([k, voti]) => ({ k, voti })).sort((a, b) => b.voti - a.voti || (giocatori.get(b.k).livello ?? 0) - (giocatori.get(a.k).livello ?? 0) || giocatori.get(a.k).creato - giocatori.get(b.k).creato) }
  const diImpero = () => ({ t: 'impero', imperatore: impero.imperatore && giocatori.has(impero.imperatore) ? giocatori.get(impero.imperatore).nome : null, editto: impero.editto, tra: Math.max(0, impero.fino - ora()) })
  function turno() {
    if (ora() < impero.fino) return
    const primo = conta()[0]; while (impero.fino <= ora()) impero.fino += TURNO
    if (primo) { if (primo.k !== impero.imperatore) impero.editto = ''; impero.imperatore = primo.k; registro(`Votazione: l'imperatore del server è ${giocatori.get(primo.k).nome}, con ${primo.voti} vot${primo.voti === 1 ? 'o' : 'i'}`) }
    impero.voti = {}; impero.turni++; scriviImpero(); aChiGioca(diImpero())
  }

  // ---------- il boss del mondo: arriva a ogni ora per tutti, e resta venti minuti o finche' non lo battono ----------
  // Il server tiene solo l'orologio e chi l'ha battuto: il mostro lo muovono i giochi, come tutti gli altri.
  const BOSS_OGNI = Number(opzioni.bossOgni) > 0 ? Number(opzioni.bossOgni) : ORA, BOSS_DURA = Math.min(BOSS_OGNI, Number(opzioni.bossDura) > 0 ? Number(opzioni.bossDura) : 20 * 60000)
  let bossBattuto = -1, bossDa = [], bossDetto = ''
  function diBoss() { const n = Math.floor(ora() / BOSS_OGNI), da = n * BOSS_OGNI, attivo = ora() - da < BOSS_DURA && bossBattuto !== n; return { t: 'boss', n, attivo, tra: Math.max(0, attivo ? da + BOSS_DURA - ora() : da + BOSS_OGNI - ora()), vinto: bossBattuto === n ? bossDa : null } }
  const giroMondo = setInterval(() => { turno(); const b = diBoss(), d = b.n + '|' + b.attivo; if (d !== bossDetto) { bossDetto = d; if (fili.size) aChiGioca(b) } }, Math.max(250, Math.min(5000, BOSS_DURA / 4, TURNO / 4))); giroMondo.unref?.()

  /** Quando un giocatore entra da un altro telefono, il filo di quello di prima si chiude. */
  function soloAttivo(k) { const g = giocatori.get(k); for (const a of [...fili]) if (a.k === k && a.i !== g.attivo) { manda(a, { t: 'no', perche: 'altrove' }); chiudiFilo(a, 4002) } }
  const scheda = io => { if (!io || typeof io !== 'object' || Array.isArray(io)) return null; try { return JSON.stringify(io).length <= 4096 ? io : null } catch { return null } }
  function ricevi(f, o) {
    if (!f.k) {
      // la prima cosa da dire e' chi si e': lo stesso gettone con cui si salva la partita
      const i = o.t === 'ciao' && typeof o.g === 'string' ? impronta(o.g) : '', k = gettoni.get(i), g = k && giocatori.get(k)
      if (!g) { manda(f, { t: 'no', perche: 'gettone' }); return chiudiFilo(f, 4001) }
      if (g.attivo !== i) { manda(f, { t: 'no', perche: 'altrove' }); return chiudiFilo(f, 4002) }
      for (const a of [...fili]) if (a.k === k && a !== f) { manda(a, { t: 'no', perche: 'altrove' }); chiudiFilo(a, 4002) }
      f.k = k; f.i = i; f.nome = g.nome; clearTimeout(f.attesa); visto(k)
      manda(f, { t: 'ciao', id: f.id, seme, nome: g.nome, mondo: MONDO })
      const q = squadre.get(squadraDi.get(k)); if (q) { q.via.delete(k); diciSquadra(q) } // e' tornato: ritrova la sua squadra
      turno(); manda(f, diImpero()); manda(f, diBoss())
      return
    }
    const s = f.stanza ? stanze.get(f.stanza) : null
    if (o.t === 'p') { // dove sono e che cosa sto facendo: molte volte al secondo, va a chi e' nella stessa stanza
      if (!s || !Array.isArray(o.p) || o.p.length > 16 || !o.p.every(Number.isFinite)) return
      f.p = o.p; return aTutti(s, `{"t":"p","id":${f.id},"p":${JSON.stringify(o.p)}}`, f)
    }
    if (o.t === 'e') { // un fatto del gioco (un colpo, i mostri del capo...): a tutti nella stanza, oppure a uno solo
      if (!s || o.e === undefined) return
      const t = trama(`{"t":"e","id":${f.id},"e":${JSON.stringify(o.e)}}`)
      if (Number.isInteger(o.a)) { for (const a of s.fili) if (a.id === o.a) scriviFilo(a, t) } else for (const a of s.fili) if (a !== f) scriviFilo(a, t)
      return
    }
    if (o.t === 'stanza') {
      if (o.io !== undefined) f.io = scheda(o.io)
      const k = typeof o.k === 'string' && o.k.length > 0 && o.k.length <= 48 ? o.k : null
      if (k !== f.stanza || !k) lascia(f)
      if (!k) return manda(f, { t: 'stanza', k: null, capo: 0, chi: [] })
      let n = stanze.get(k); if (!n) stanze.set(k, n = { k, fili: new Set(), capo: f })
      if (!n.fili.has(f)) { aTutti(n, { t: 'arriva', id: f.id, nome: f.nome, io: f.io }); n.fili.add(f); f.stanza = k; scegliCapo(n) }
      return manda(f, { t: 'stanza', k, capo: n.capo.id, chi: [...n.fili].filter(a => a !== f).map(a => ({ id: a.id, nome: a.nome, io: a.io, p: a.p })) })
    }
    if (o.t === 'sq') return squadra(f, o)
    if (o.t === 'boss') { // chi lo batte lo dice, e lo sanno tutti: per quest'ora non torna
      const b = diBoss(); if (o.f !== 'battuto') return manda(f, b)
      if (!b.attivo || o.n !== b.n) return
      bossBattuto = b.n; bossDa = [...(s ? s.fili : [f])].filter(a => a.k).map(a => a.nome).slice(0, 12); bossDetto = b.n + '|false'; registro(`Il boss del mondo è stato battuto da ${bossDa.join(', ')}`); return aChiGioca(diBoss())
    }
    if (o.t === 'assente') { f.assente = !!o.si; if (s) scegliCapo(s); return } // il gioco e' in secondo piano (o e' tornato): i mostri li muove chi sta giocando
    if (o.t === 'io') { f.io = scheda(o.io); if (s) aTutti(s, { t: 'io', id: f.id, io: f.io }, f); return }
    if (o.t === 'chi') return manda(f, { t: 'chi', chi: [...fili].filter(a => a.k).map(a => ({ id: a.id, nome: a.nome, livello: giocatori.get(a.k)?.livello ?? null, k: a.stanza, p: a.p ? [a.p[0], a.p[1]] : null })) })
    if (o.t === 'dico') { // due parole a tutti quelli collegati, non piu' di una volta al secondo
      const testo = pulisciTesto(o.testo, 140)
      if (!testo || ora() - f.dettoIl < 1000) return; f.dettoIl = ora()
      const t = trama(JSON.stringify({ t: 'dico', id: f.id, nome: f.nome, testo })); for (const a of fili) if (a.k) scriviFilo(a, t)
    }
  }
  function leggiFilo(f, d) {
    f.resto = f.resto.length ? Buffer.concat([f.resto, d]) : d
    while (f.aperto) {
      const b = f.resto; if (b.length < 2) return
      const fine = b[0] & 0x80, codice = b[0] & 15; let n = b[1] & 127, da = 2
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); da = 4 } else if (n === 127) { if (b.length < 10) return; n = b.readUInt32BE(2) ? Infinity : b.readUInt32BE(6); da = 10 }
      if (n > MASSIMO_MESSAGGIO) return chiudiFilo(f, 1009)
      if (!(b[1] & 0x80)) return chiudiFilo(f, 1002) // i messaggi del browser sono sempre mascherati
      if (b.length < da + 4 + n) return
      const p = Buffer.allocUnsafe(n); for (let i = 0; i < n; i++) p[i] = b[da + 4 + i] ^ b[da + (i & 3)]
      f.resto = b.subarray(da + 4 + n); f.vivo = ora()
      if (codice === 8) return chiudiFilo(f, 1000)
      if (codice === 9) { scriviFilo(f, trama(p, 10)); continue }
      if (codice === 10) continue
      if (codice === 1) f.pezzi = [p]; else if (codice === 0 && f.pezzi) f.pezzi.push(p); else return chiudiFilo(f, 1003)
      if (!fine) { if (f.pezzi.reduce((t, x) => t + x.length, 0) > MASSIMO_MESSAGGIO) return chiudiFilo(f, 1009); continue }
      const testo = (f.pezzi.length === 1 ? f.pezzi[0] : Buffer.concat(f.pezzi)).toString('utf8'); f.pezzi = null
      const sec = Math.floor(ora() / 1000); if (sec !== f.secondo) { f.secondo = sec; f.conta = 0 } if (++f.conta > MESSAGGI_AL_SECONDO) return chiudiFilo(f, 1008)
      let o = null; try { o = JSON.parse(testo) } catch { /* sotto */ }
      if (!o || typeof o !== 'object') return chiudiFilo(f, 1007)
      try { ricevi(f, o) } catch (e) { registro(`Errore nel mondo: ${e.message}`) }
    }
  }
  /** Prende in carico una richiesta di collegamento in diretta (evento «upgrade» del server). Restituisce true se era per Immortal. */
  function aggancia(req, socket, head) {
    let via = ''; try { via = new URL(req.url, 'http://x').pathname } catch { /* non e' per noi */ }
    if (via !== '/api/mondo') return false
    const chiave = req.headers['sec-websocket-key']
    if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || typeof chiave !== 'string') { socket.destroy(); return true }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(chiave + GUID).digest('base64')}\r\n\r\n`)
    socket.setNoDelay(true); socket.setTimeout(0)
    const f = { id: prossimoFilo++, socket, aperto: true, k: null, i: null, nome: '', stanza: null, io: null, p: null, resto: Buffer.alloc(0), pezzi: null, conta: 0, secondo: 0, vivo: ora(), dettoIl: 0, attesa: null }
    fili.add(f); f.attesa = setTimeout(() => { if (!f.k) chiudiFilo(f, 4000) }, 10000)
    socket.on('data', d => leggiFilo(f, d)); socket.on('close', () => finito(f)); socket.on('error', () => socket.destroy())
    if (head && head.length) leggiFilo(f, head)
    return true
  }
  /** Collega il mondo in comune a un server http. Chi usa «gestisci» non deve fare niente: succede da solo alla prima richiesta. */
  function collega(server) {
    if (!server || typeof server.on !== 'function' || agganciati.has(server)) return
    agganciati.add(server); server.on('upgrade', (req, socket, head) => { if (!aggancia(req, socket, head) && server.listenerCount('upgrade') === 1) socket.destroy() })
  }
  // ogni tanto un colpetto su ogni filo: chi non risponde da piu' di un minuto se n'e' andato senza salutare
  const battito = setInterval(() => { for (const f of [...fili]) { if (ora() - f.vivo > 70000) { f.socket.destroy(); finito(f) } else { scriviFilo(f, trama('', 9)); if (f.k) visto(f.k) } } }, 25000); battito.unref?.()
  const nelMondo = () => [...fili].filter(a => a.k).map(a => ({ nome: a.nome, livello: giocatori.get(a.k)?.livello ?? null, stanza: a.stanza }))

  /** Risponde alle richieste che riguardano Immortal. Restituisce true se ha risposto lei, false se la richiesta non e' sua. */
  async function gestisci(req, res) {
    collega(req.socket && req.socket.server)
    let via; try { via = decodeURIComponent(new URL(req.url, 'http://x').pathname) } catch { return false }
    if (via.startsWith('/api/')) {
      try { await api(req, res, via.slice(5)) } catch (e) { if (!res.headersSent) json(res, e.stato || 500, { ok: false, errore: e.stato === 413 ? 'grande' : e.stato === 400 ? 'richiesta' : 'server' }); if (!e.stato) registro(`Errore: ${e.message}`) }
      return true
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (via === '/' || via === '/index.html' || via === '/versione.txt')) { consegnaGioco(req, res, via === '/versione.txt'); return true }
    return false
  }
  return { gestisci, collega, aggancia, collegati, nelMondo, pronto, aggiornaGioco, chiudi() { if (giro) clearInterval(giro); clearInterval(battito); clearInterval(giroSquadre); clearInterval(giroMondo); for (const f of [...fili]) chiudiFilo(f, 1001) }, get versione() { return gioco ? gioco.versione : null }, nome: nomeServer }
}
crea.pulisciNome = pulisciNome; crea.PROTOCOLLO = PROTOCOLLO
module.exports = crea

if (require.main === module) {
  const porta = Number(process.argv[2] || process.env.PORT || 3000), scritto = t => console.log(`[${new Date().toLocaleTimeString('it-IT')}] ${t}`)
  const immortal = crea({ cartella: process.env.IMMORTAL_DATI || path.join(__dirname, 'dati-immortal'), nome: process.env.IMMORTAL_NOME, gioco: process.env.IMMORTAL_GIOCO, registro: scritto, turno: process.env.IMMORTAL_TURNO, bossOgni: process.env.IMMORTAL_BOSS_OGNI, bossDura: process.env.IMMORTAL_BOSS_DURA })
  const server = http.createServer(async (req, res) => { if (await immortal.gestisci(req, res)) return; res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Qui non c\'è niente') })
  immortal.collega(server)
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') console.log(`\nLa porta ${porta} è già occupata: c'è un altro server acceso su questo computer.\nFermalo e riprova, oppure scegli un'altra porta:  node immortal.cjs 3005\n`); else console.log('\nIl server non parte: ' + e.message + '\n')
    process.exit(1)
  })
  server.listen(porta, () => {
    // gli indirizzi di questo computer sulla rete di casa: sono quelli da dare agli amici collegati allo stesso Wi-Fi
    const casa = Object.values(require('os').networkInterfaces()).flat().filter(i => i && !i.internal && (i.family === 'IPv4' || i.family === 4)).map(i => `http://${i.address}:${porta}`)
    scritto(`Server di Immortal acceso sulla porta ${porta}`)
    console.log(`\n  Su questo computer:        http://localhost:${porta}${casa.length ? '\n  Dagli altri, stesso Wi-Fi: ' + casa.join('   ') : ''}\n  Le partite sono in:        ${path.resolve(process.env.IMMORTAL_DATI || path.join(__dirname, 'dati-immortal'))}\n\n  Lascia aperta questa finestra: se la chiudi il server si ferma.\n`)
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { immortal.chiudi(); server.close(); process.exit(0) })
}
