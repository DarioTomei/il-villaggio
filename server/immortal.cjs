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

const PROTOCOLLO = 1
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
    if (via === 'immortal' && req.method === 'GET') return json(res, 200, { immortal: PROTOCOLLO, nome: nomeServer, collegati: collegati().length, versione: gioco ? gioco.versione : null })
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
      sbagli.delete(ip(req) + '|' + k); const gettone = nuovoGettone(k); visto(k); scrivi(k); if (!nuovo) registro(`${g.nome} è entrato`)
      return json(res, 200, { ok: true, nuovo, nome: g.nome, gettone, partita: g.partita, salvata: g.salvata })
    }
    if (via === 'rientra' && req.method === 'POST') {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      c.g.attivo = c.i; ordine.delete(c.i); visto(c.k); scrivi(c.k); registro(`${c.g.nome} è rientrato`)
      return json(res, 200, { ok: true, nuovo: false, nome: c.g.nome, partita: c.g.partita, salvata: c.g.salvata })
    }
    if (via === 'partita' && req.method === 'PUT') {
      const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' })
      if (c.g.attivo !== c.i) return json(res, 409, { ok: false, errore: 'altrove' }) // la stessa partita e' stata aperta da un altro telefono: vince l'ultimo entrato
      const o = await corpo(req); let p = null
      try { p = typeof o.partita === 'string' ? JSON.parse(o.partita) : null } catch { /* sotto */ }
      if (!p || typeof p !== 'object' || typeof p.livello !== 'number' || !p.aspetto) return json(res, 400, { ok: false, errore: 'partita' })
      // il gioco numera i suoi salvataggi: uno partito prima e arrivato dopo non copre quello piu' nuovo
      if (Number.isInteger(o.n)) { if (o.n <= (ordine.get(c.i) ?? -1)) return json(res, 200, { ok: true, salvata: c.g.salvata, vecchia: true }); ordine.set(c.i, o.n) }
      c.g.partita = o.partita; c.g.salvata = Number.isFinite(o.salvata) ? o.salvata : ora(); c.g.versione = typeof o.versione === 'string' ? o.versione.slice(0, 40) : null; c.g.livello = p.livello
      visto(c.k); scrivi(c.k); return json(res, 200, { ok: true, salvata: c.g.salvata })
    }
    if (via === 'presente' && req.method === 'POST') { const c = chi(req); if (!c) return json(res, 401, { ok: false, errore: 'gettone' }); visto(c.k); return json(res, 200, { ok: true, altrove: c.g.attivo !== c.i }) }
    if (via === 'esci' && req.method === 'POST') {
      const c = chi(req); if (!c) return json(res, 200, { ok: true })
      c.g.gettoni = c.g.gettoni.filter(t => t.i !== c.i); gettoni.delete(c.i); ordine.delete(c.i); if (c.g.attivo === c.i) c.g.attivo = null; presenti.delete(c.k); scrivi(c.k); registro(`${c.g.nome} è uscito`)
      return json(res, 200, { ok: true })
    }
    return json(res, 404, { ok: false, errore: 'sconosciuto' })
  }
  /** Risponde alle richieste che riguardano Immortal. Restituisce true se ha risposto lei, false se la richiesta non e' sua. */
  async function gestisci(req, res) {
    let via; try { via = decodeURIComponent(new URL(req.url, 'http://x').pathname) } catch { return false }
    if (via.startsWith('/api/')) {
      try { await api(req, res, via.slice(5)) } catch (e) { if (!res.headersSent) json(res, e.stato || 500, { ok: false, errore: e.stato === 413 ? 'grande' : e.stato === 400 ? 'richiesta' : 'server' }); if (!e.stato) registro(`Errore: ${e.message}`) }
      return true
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (via === '/' || via === '/index.html' || via === '/versione.txt')) { consegnaGioco(req, res, via === '/versione.txt'); return true }
    return false
  }
  return { gestisci, collegati, pronto, aggiornaGioco, chiudi() { if (giro) clearInterval(giro) }, get versione() { return gioco ? gioco.versione : null }, nome: nomeServer }
}
crea.pulisciNome = pulisciNome; crea.PROTOCOLLO = PROTOCOLLO
module.exports = crea

if (require.main === module) {
  const porta = Number(process.argv[2] || process.env.PORT || 3000), scritto = t => console.log(`[${new Date().toLocaleTimeString('it-IT')}] ${t}`)
  const immortal = crea({ cartella: process.env.IMMORTAL_DATI || path.join(__dirname, 'dati-immortal'), nome: process.env.IMMORTAL_NOME, gioco: process.env.IMMORTAL_GIOCO, registro: scritto })
  const server = http.createServer(async (req, res) => { if (await immortal.gestisci(req, res)) return; res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Qui non c\'è niente') })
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
