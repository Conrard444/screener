#!/usr/bin/env node
// Logische audit op de echte paginacode (via test-harnas.js): invarianten en
// randgevallen die statisch niet te zien zijn. Elke controle hieronder is een
// eigenschap die de app moet houden; faalt er één, dan is er een echte regressie.
//
// Aanleiding: de eigenaar vroeg een grondige logische test. Deze audit vond
// (en borgt) vier gaten die met de hand niet opvallen:
//  - weights() deelde door nul als alle vier de schuiven op 0 stonden -> NaN-score;
//  - etfWeights() gaf dan alle gewichten 0 -> elk fonds op de bodem;
//  - passesFilters(undefined) wierp een TypeError;
//  - een archief in een oudere opslagvorm (zonder 'etfs'-tak) stopte stil met bewaren.
// Draait mee in check-all.sh (en dus in CI en de pre-commit hook).
"use strict";
var harnas = require("./test-harnas");
var maakSandbox = harnas.maakSandbox;
var teller = harnas.maakChecker();
var check = teller.check;

var h = maakSandbox({});
var C = h.ctx;
// echte standaardweging uit de HTML (10/0/15/75); de stub zet sliderwaarden niet
h.el("wm").value = "10"; h.el("wv").value = "0"; h.el("wg").value = "15"; h.el("wq").value = "75";

var inBereik = function (v) { return v != null && !isNaN(v) && v >= 0 && v <= 100; };
var T = function (d) { return C.totalScore(d); };

// ---------------- A. Scoremethodiek
console.log("\nA. Scoremethodiek");
check("clampScore(null) = null", C.clampScore(null) === null);
check("clampScore(NaN) = null", C.clampScore(NaN) === null);
check("clampScore(-5) = 0", C.clampScore(-5) === 0);
check("clampScore(150) = 100", C.clampScore(150) === 100);
check("clampScore(50.6) = 51", C.clampScore(50.6) === 51);

// ---------------- A2. Kandidaat-factor volatiliteit
console.log("\nA2. Kandidaat-factor volatiliteit");
check("volScore(null) = null", C.volScore(null) === null);
check("volScore zonder vol = null", C.volScore({}) === null);
check("volScore: lage volatiliteit scoort hoger", C.volScore({ vol: 15 }) > C.volScore({ vol: 40 }),
  "werd " + C.volScore({ vol: 15 }) + " vs " + C.volScore({ vol: 40 }));
check("volScore klemt in 0..100", inBereik(C.volScore({ vol: 120 })), "werd " + C.volScore({ vol: 120 }));
check("volScore(35) = 50 (neutraal midden)", C.volScore({ vol: 35 }) === 50, "werd " + C.volScore({ vol: 35 }));

// ---------------- A2b. Volatiliteitskorting in totalScore (drievoudig bevestigd)
console.log("\nA2b. Volatiliteitskorting");
var VK = C.volKorting;
check("volKorting: onbekende volatiliteit = geen korting (1)", VK({}) === 1 && VK({ vol: null }) === 1);
check("volKorting: 30% is de drempel, geen korting", VK({ vol: 30 }) === 1 && VK({ vol: 25 }) === 1);
check("volKorting: 37,5% = 10% korting, 45%+ = plafond 20%", VK({ vol: 37.5 }) === 0.9 && VK({ vol: 45 }) === 0.8 && VK({ vol: 70 }) === 0.8);
check("totalScore: zelfde cijfers, hogere volatiliteit = lagere score",
  T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2, vol: 20 })
    > T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2, vol: 50 }),
  "werd " + T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2, vol: 20 })
    + " vs " + T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2, vol: 50 }));
check("totalScore: zonder volatiliteit geen straf t.o.v. lage volatiliteit",
  T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2 })
    === T({ pe: 20, revG: 5, epsG: 5, roe: 15, margin: 10, de: 0.5, chg: 1, mom1m: 2, vol: 15 }));

// ---------------- A2c. Retroactieve volatiliteit uit de koershistorie (meting-dekking)
console.log("\nA2c. Retroactieve volatiliteit");
var maakBars = function (n, startMs, dagRend) {
  var b = [];
  for (var i = 0; i < n; i++) b.push({ t: startMs + i * 86400000, c: 100 * Math.pow(1 + dagRend, i) });
  return b;
};
var VR = C.volRetroactief;
var barsLang = maakBars(400, Date.now() - 400 * 86400000, 0.002);
check("volRetroactief: voldoende bars t\u00f2t de opnamedatum geeft een waarde",
  VR(barsLang, Date.now()) != null && !isNaN(VR(barsLang, Date.now())));
check("volRetroactief: geen bars na de opnamedatum gebruiken (lookout-verbod)",
  VR(barsLang, barsLang[60].t) === VR(barsLang.slice(0, 61), barsLang[60].t) && VR(barsLang, barsLang[60].t) != null,
  "werd " + VR(barsLang, barsLang[60].t));
check("volRetroactief: te weinig bars v\u00f3\u00f3r de opnamedatum = null",
  VR(barsLang, barsLang[30].t) === null,
  "werd " + VR(barsLang, barsLang[30].t));
check("volRetroactief: zonder bars of zonder datum = null", VR(null, Date.now()) === null && VR(barsLang, 0) === null);
var barsZigzag = (function () {
  var b = [], c = 100;
  for (var i = 0; i < 300; i++) { b.push({ t: Date.now() - (300 - i) * 86400000, c: c }); c = c * (i % 2 ? 1.02 : 0.98); }
  return b;
})();
check("volRetroactief: dagrendementen van \u00b12% annualiseren naar \u00b1 32% jaarvolatiliteit",
  Math.abs(VR(barsZigzag, Date.now()) - 31.7) < 1,
  "werd " + VR(barsZigzag, Date.now()));

// ---------------- A3. Groei-tempo: tastbare groeisnelheid (verdubbelingstijd van de winst)
console.log("\nA3. Groei-tempo");
var GT = C.VELD.groeiTempo;
check("groeiTempo: 7% winstgroei verdubbelt in 10 jaar", GT.tekst({ epsG: 7 }) === "\u00d72 in 10 j", "werd " + GT.tekst({ epsG: 7 }));
check("groeiTempo: krimpende winst halveert", GT.tekst({ epsG: -10 }) === "\u00bd in 7 j", "werd " + GT.tekst({ epsG: -10 }));
check("groeiTempo: ~0% is stagnatie", GT.tekst({ epsG: 0 }) === "stagnatie", "werd " + GT.tekst({ epsG: 0 }));
check("groeiTempo: zonder enkele groeidata een streepje", GT.tekst({}) === "\u2014", "werd " + GT.tekst({}));
check("groeiTempo: 5-jaars winstgroei gaat voor 1-jaars", GT.waarde({ epsG5Y: 12, epsG: 3 }).v === 12, JSON.stringify(GT.waarde({ epsG5Y: 12, epsG: 3 })));
check("groeiTempo: valt terug op ingeprijste groei (DCF) zonder gerealiseerde", GT.waarde({ impliedGrowth: 8 }).v === 8 && GT.waarde({ impliedGrowth: 8 }).impl === true);
check("groeiTempo: kleur groen >= 7%, rood < 0%, neutraal ertussen", GT.kleur({ epsG: 9 }) === "pos" && GT.kleur({ epsG: -2 }) === "neg" && GT.kleur({ epsG: 4 }) === "", JSON.stringify([GT.kleur({ epsG: 9 }), GT.kleur({ epsG: -2 }), GT.kleur({ epsG: 4 })]));
check("groeiTempo: traag groeier krijgt langer tempo dan snelle groeier", (70 / 3 > 70 / 14) === (GT.verdubbeling(GT.waarde({ epsG: 3 })) > GT.verdubbeling(GT.waarde({ epsG: 14 }))));
check("groeiTempo: uitleg noemt de vuistregel van 70", GT.uitleg({ epsG: 5, impliedGrowth: 3, divYield: 3.5 }).indexOf("70") > -1);

var leeg = {};
// ontbrekende factordata valt terug op 40 (norm/pctRank-conventie in deze app), niet 50;
// belangrijkste invariant is dat de score bestaat en binnen de schaal blijft
check("totalScore({}) bestaat en is in 0..100", inBereik(T(leeg)), "werd " + T(leeg));
check("totalScore({}) valt terug op de factor-default (40)", T(leeg) === 40, "werd " + T(leeg));

var extreem = { pe: -999, roe: -500, margin: -900, revG: 5000, epsG: -5000, de: 999, chg: -99, dd: -99, pb: -1, peg: -1 };
check("totalScore(extreme waarden) in 0..100", inBereik(T(extreem)), "werd " + T(extreem));

var gezond = { chg: 3, mom1m: 8, pe: 18, pb: 3, revG: 12, epsG: 15, roe: 22, margin: 18, de: 0.4, piotroski: 8, roicSpread: 6, altmanZ: 4 };
check("totalScore(gezond aandeel) in 0..100", inBereik(T(gezond)), "werd " + T(gezond));
check("totalScore(gezond) > totalScore(extreem)", T(gezond) > T(extreem), T(gezond) + " vs " + T(extreem));

check("compounderScore({}) = 50", C.compounderScore({}) === 50, "werd " + C.compounderScore({}));
check("gecombineerdeScore({}) in 0..100", inBereik(C.gecombineerdeScore({})), "werd " + C.gecombineerdeScore({}));

check("retentieGraad zonder P/E = null", C.retentieGraad({ divYield: 2 }) === null);
check("retentieGraad 0% dividend = 100", C.retentieGraad({ pe: 20, divYield: 0 }) === 100);
check("retentieGraad 50% uitkering = 50", Math.round(C.retentieGraad({ pe: 20, divYield: 2.5 })) === 50, "werd " + C.retentieGraad({ pe: 20, divYield: 2.5 }));
check("retentieGraad zware uitkering klemt op 0", C.retentieGraad({ pe: 20, divYield: 10 }) === 0, "werd " + C.retentieGraad({ pe: 20, divYield: 10 }));

var w1 = C.weights();
check("weights() telt op tot 1", Math.abs(w1.wm + w1.wv + w1.wg + w1.wq - 1) < 1e-9, JSON.stringify(w1));
check("weights() met wv=0 geeft wv=0", w1.wv === 0, JSON.stringify(w1));

h.el("wm").value = "0"; h.el("wv").value = "0"; h.el("wg").value = "0"; h.el("wq").value = "0";
var w2 = C.weights();
check("weights() met alles 0 bevat geen NaN", !isNaN(w2.wm) && !isNaN(w2.wv) && !isNaN(w2.wg) && !isNaN(w2.wq), JSON.stringify(w2));
check("weights() met alles 0 valt terug op de standaardweging (10/0/15/75)", Math.abs(w2.wm - 0.10) < 1e-9 && Math.abs(w2.wg - 0.15) < 1e-9 && Math.abs(w2.wq - 0.75) < 1e-9, JSON.stringify(w2));
check("totalScore bij wegingen alle 0 is geen NaN", inBereik(T(leeg)), "werd " + T(leeg));

h.el("wm").value = ""; h.el("wv").value = ""; h.el("wg").value = ""; h.el("wq").value = "";
var wLeeg = C.weights();
check("weights() met lege velden valt terug op de standaardweging", Math.abs(wLeeg.wq - 0.75) < 1e-9, JSON.stringify(wLeeg));

h.el("wm").value = "25"; h.el("wv").value = "25"; h.el("wg").value = "25"; h.el("wq").value = "25";

var dekLeeg = C.dekkingAandeel({});
check("dekkingAandeel({}) pct = 0", dekLeeg && dekLeeg.pct === 0, JSON.stringify(dekLeeg));
var dekVol = C.dekkingAandeel({ chg: 1, pe: 20, revG: 5, roe: 10 });
check("dekkingAandeel(alles aanwezig) pct = 100", dekVol && dekVol.pct === 100, JSON.stringify(dekVol));
check("dekkingAandeel(null) = null", C.dekkingAandeel(null) === null);
var dekEtf = C.dekkingEtf({});
check("dekkingEtf({}) pct = 0", dekEtf && dekEtf.pct === 0, JSON.stringify(dekEtf));
check("dekkingEtf(alleen ter) = 35%", C.dekkingEtf({ ter: 0.2 }).pct === 35, JSON.stringify(C.dekkingEtf({ ter: 0.2 })));

check("passesFilters({}) werpt niet", (function () { try { C.passesFilters({}); return true; } catch (e) { return false; } })());
check("passesFilters(undefined) werpt niet", (function () { try { C.passesFilters(undefined); return true; } catch (e) { return false; } })());

// ---------------- B. Opslag & datacache
console.log("\nB. Opslag, cache en historiek");
C.DATA_CACHE = {};
C.dataCachePut("AAPL", { symbol: "AAPL", pe: 20 });
var vers = C.dataCacheGet("aapl");
check("dataCacheGet is hoofdletterongevoelig", !!(vers && vers.pe === 20), JSON.stringify(vers));
check("cache-markering aanwezig", !!(vers && vers._uitCache === true));
C.DATA_CACHE.AAPL.ts = Date.now() - 13 * 60 * 60 * 1000;
check("cache ouder dan 12u is verlopen", C.dataCacheGet("AAPL") === null);
C.DATA_CACHE.MSFT = { ts: Date.now(), d: null };
check("cache zonder data geeft null", C.dataCacheGet("MSFT") === null);

C.DATA_CACHE = { AAPL: { ts: Date.now(), d: { symbol: "AAPL", pe: 25 } } };
C.dataCacheSamenvoegen({ MSFT: { ts: 1, d: { symbol: "MSFT" } } });
check("dataCacheSamenvoegen vult aan vanuit de opslag", !!C.DATA_CACHE.MSFT, JSON.stringify(Object.keys(C.DATA_CACHE)));
C.dataCacheSamenvoegen({ AAPL: { ts: 0, d: { symbol: "AAPL", pe: 99 } } });
check("dataCacheSamenvoegen laat een vers opgehaald aandeel staan", (C.DATA_CACHE.AAPL.d || {}).pe === 25,
  "werd " + ((C.DATA_CACHE.AAPL.d || {}).pe));
C.DATA_CACHE = {};

var schoon = C.sanitizeHistory([
  { ts: 1, date: "2026-01-01", items: [{ symbol: "AAPL", pe: 20, score: 88, totaalscore: 88 }] },
  { ts: 2, date: "2026-01-02", items: [{ symbol: "MSFT", score: 70 }] },
  null,
  "rommel",
  { ts: 3, items: [{ symbol: "NVDA", roe: 30 }] }
]);
check("sanitizeHistory gooit rommel weg", schoon.length === 2, "werd " + schoon.length);
check("sanitizeHistory stript scores", !("score" in (schoon[0].items[0] || {})), JSON.stringify(schoon[0] && schoon[0].items && schoon[0].items[0]));
check("sanitizeHistory bewaart kerndata", (schoon[0].items[0] || {}).pe === 20);
check("sanitizeHistory verwijdert item zonder kernvelden", (schoon[0].items || []).length === 1, JSON.stringify(schoon[0] && schoon[0].items));
check("sanitizeHistory(niet-array) = []", C.sanitizeHistory(null).length === 0);

C.archiefBewaar("aandelen", [{ symbol: "AAPL", price: 100 }]);
C.archiefBewaar("aandelen", [{ symbol: "AAPL", price: 101 }, { symbol: "MSFT", price: 300 }]);
var archief = C.archiefLijst("aandelen");
check("archiefBewaar onbekende soort werpt niet", (function () { try { C.archiefBewaar("onbekend", [{ symbol: "X", price: 1 }]); return true; } catch (e) { return false; } })());
// oude opgeslagen vorm zonder 'etfs'-tak mag het opslaan niet stil blokkeren
C.ARCHIEF = { aandelen: { AAPL: { symbol: "AAPL", price: 1 } } };
C.archiefOpslaan();
check("archiefOpslaan werkt zonder 'etfs'-tak", !!h.opslag["kompas_archief"], "niets weggeschreven");
C.ARCHIEF = { aandelen: {}, etfs: {} };
check("archief dedupliceert op symbool", archief.length === 2, "werd " + archief.length);
check("archief bewaart de nieuwste meting", (archief.find(function (x) { return x.symbol === "AAPL"; }) || {}).price === 101, JSON.stringify(archief));

check("savePortfoliosCloud werkt zonder Firebase-SDK", (function () { try { C.savePortfoliosCloud(); return true; } catch (e) { return false; } })());
check("lokale portefeuille blijft bewaard zonder Firebase", !!h.opslag["kompas_portfolios"], "niets weggeschreven");

var e1 = C.estimateCalls(15, C.UNIVERSE_US.slice(0, 15));
var e2 = C.estimateCalls(75, C.UNIVERSE_US);
check("estimateCalls bevat geen NaN", !isNaN(e1.total) && !isNaN(e2.total), JSON.stringify([e1, e2]));
check("estimateCalls groeit met het universum", e2.total > e1.total, e1.total + " vs " + e2.total);

// ---------------- C. Weergave & formattering
console.log("\nC. Weergave-helpers");
check("fmt(null) = streepje", C.fmt(null) === "\u2014");
check("fmt(NaN) = streepje", C.fmt(NaN) === "\u2014");
check("signed(null) = streepje", C.signed(null) === "\u2014");
check("signed(1.234) = +1.2%", C.signed(1.234) === "+1.2%", C.signed(1.234));
check("num(null) = streepje", C.num(null, String) === "\u2014");

// ---------------- D. Ketens
console.log("\nD. Ketens");
check("sorteerOpScore sorteert aflopend", (function () {
  var r = C.sorteerOpScore([leeg, gezond]);
  return r[0] === gezond;
})());
check("sorteerOpScore([]) = []", C.sorteerOpScore([]).length === 0);
check("buildPeers([]) werpt niet", (function () { try { C.buildPeers([]); return true; } catch (e) { return false; } })());
check("kerngegevens bevat geen score-velden", (function () {
  var k = C.kerngegevens({ symbol: "AAPL", pe: 20, score: 80, totaalscore: 80, m: 70, v: 60, g: 50, q: 40, _src: "x" });
  return !("score" in k) && !("totaalscore" in k) && k.pe === 20;
})(), JSON.stringify(C.kerngegevens({ symbol: "AAPL", pe: 20, score: 80 })));

// ---------------- E. ETF's
console.log("\nE. ETF's");
h.el("ewc").value = "40"; h.el("ewd").value = "25"; h.el("ewl").value = "20"; h.el("ewt").value = "15";
var ew1 = C.etfWeights();
check("etfWeights() telt op tot 1", Math.abs(ew1.wc + ew1.wd + ew1.wl + ew1.wt - 1) < 1e-9, JSON.stringify(ew1));
h.el("ewc").value = "0"; h.el("ewd").value = "0"; h.el("ewl").value = "0"; h.el("ewt").value = "0";
var ew2 = C.etfWeights();
check("etfWeights() met alles 0 valt terug op de standaardweging", Math.abs(ew2.wc - 0.40) < 1e-9 && Math.abs(ew2.wt - 0.15) < 1e-9, JSON.stringify(ew2));
check("etfTotalScore({}) in 0..100", inBereik(C.etfTotalScore({})), "werd " + C.etfTotalScore({}));
check("etfCompounderScore({}) in 0..100", inBereik(C.etfCompounderScore({})), "werd " + C.etfCompounderScore({}));
check("etfGecombineerdeScore({}) in 0..100", inBereik(C.etfGecombineerdeScore({})), "werd " + C.etfGecombineerdeScore({}));
check("hefboomfonds krijgt compounderstraf", C.etfCompounderScore({ isLeveraged: true }) === 25, "werd " + C.etfCompounderScore({ isLeveraged: true }));
check("etfTotalScore(goedkoop fonds) > etfTotalScore(duur fonds)",
  C.etfTotalScore({ ter: 0.05, aum: 50, holdings: 500, return5Y: 12, sharpe: 1.2 }) >
  C.etfTotalScore({ ter: 1.5, aum: 50, holdings: 500, return5Y: 12, sharpe: 1.2 }));
h.el("ewc").value = "40"; h.el("ewd").value = "25"; h.el("ewl").value = "20"; h.el("ewt").value = "15";

// ---------------- F. Weergave met lege en onvolledige data
console.log("\nF. Weergave-robuustheid");
function werptNiet(fn) { try { fn(); return true; } catch (e) { return false; } }
C.CURRENT = []; C.SCORESET = null;
check("render() met lege lijst werpt niet", werptNiet(function () { C.render(); }), "render faalt op lege data");
C.SCORESET = [{}]; C.CURRENT = C.SCORESET;
check("render() met een leeg record werpt niet", werptNiet(function () { C.render(); }), "render faalt op onvolledig record");
C.SCORESET = [gezond]; C.CURRENT = C.SCORESET;
check("render() met volledig record werpt niet", werptNiet(function () { C.render(); }));
C.CURRENT = []; C.SCORESET = null;
C.ETF_CURRENT = [];
check("renderEtf() met lege lijst werpt niet", werptNiet(function () { C.renderEtf(); }));
C.ETF_CURRENT = [{}];
check("renderEtf() met een leeg fonds werpt niet", werptNiet(function () { C.renderEtf(); }));
C.ETF_CURRENT = [];
C.PORTFOLIO = [];
check("renderPortfolio() met lege lijst werpt niet", werptNiet(function () { C.renderPortfolio(); }));
C.PORTFOLIO = [{ symbol: "AAPL" }];
check("renderPortfolio() met een positie zonder cijfers werpt niet", werptNiet(function () { C.renderPortfolio(); }));
C.PORTFOLIO = [];
check("renderPfKiezer() werpt niet", werptNiet(function () { C.renderPfKiezer(); }));
check("archiefLeeftijd(null) = null", C.archiefLeeftijd(null) === null);

// ---------------- G. Broker-import (Saxo)
console.log("\nG. Broker-import (Saxo)");
C.PORTFOLIO = [];
var saxoRegels = [
  ["Symb.", "Aantal", "AK-krs", "Valutadatum", "ISIN", "Koers", "+/- koers %"],
  ["AAPL:xnas", "10", "150,5", "01-okt-2026", "US0378331005", "170", "5,2"],
  ["ASML:xams", "3", "600", "02-okt-2026", "NL0010273215", "650", "8,3"]
];
C.importSaxoRijen(saxoRegels);
var aapl = C.PORTFOLIO.filter(function (p) { return p.symbol === "AAPL"; })[0];
check("Saxo-import voegt twee posities toe", C.PORTFOLIO.length === 2, JSON.stringify(C.PORTFOLIO.map(function (p) { return p.symbol; })));
check("VS-ticker krijgt geen suffix", !!aapl);
check("aantal en aankoopkoers met decimale komma", !!(aapl && aapl.qty === 10 && aapl.buyPrice === 150.5), JSON.stringify(aapl));
check("ISIN wordt overgenomen", !!(aapl && aapl.isin === "US0378331005"), JSON.stringify(aapl && aapl.isin));
check("koers en rendement van de broker", !!(aapl && aapl.brokerPrice === 170 && aapl.brokerReturn === 5.2), JSON.stringify(aapl));
check("Europese beurs krijgt de juiste suffix", C.PORTFOLIO.some(function (p) { return p.symbol === "ASML.AS"; }), JSON.stringify(C.PORTFOLIO.map(function (p) { return p.symbol; })));
check("datum wordt ISO", !!(aapl && aapl.buyDate === "2026-10-01"), aapl && aapl.buyDate);
check("aandelenklasse BRKb -> BRK-B", C.saxoSymbolToTicker("BRKb:xnas") === "BRK-B", C.saxoSymbolToTicker("BRKb:xnas"));
check("CSV-parser houdt komma binnen quotes", C.parseCsvLine('"A, B",2').join("|") === "A, B|2", C.parseCsvLine('"A, B",2').join("|"));
C.importSaxoRijen([saxoRegels[0], saxoRegels[1]]);
check("tweede import dupliceert geen posities", C.PORTFOLIO.length === 2, "werd " + C.PORTFOLIO.length);
check("onbekend formaat geeft een duidelijke fout", (function () {
  try { C.importSaxoRijen([["Foo", "Bar"], ["1", "2"]]); return false; }
  catch (e) { return /onbekend Saxo-formaat/.test(e.message); }
})());
C.PORTFOLIO = [];

// ---------------- I. Ophaalpool: een 429 mag het venster niet wissen
function ophaalpoolTest() {
  var pool = C.OPHAALPOOL;
  var bewaard = pool.aftellen;
  pool.aftellen = function () { return Promise.resolve(); };
  pool.reset();
  pool.markeer(30);
  var n = 0;
  return pool.loop([{
    sym: "X", callsPer: 1, haal: function () {
      n++;
      return n === 1 ? Promise.reject({ msg: "429 Too Many Requests" }) : Promise.resolve({ ok: 1 });
    }
  }], { throttle: true, parallel: 1 }).then(function (u) {
    pool.aftellen = bewaard;
    var na = pool.stempels.length;
    pool.reset();
    return { na: na, geslaagd: u.geslaagd.length, mislukt: u.mislukt.length };
  });
}

// ---------------- H. Archief laden uit een oudere opslagvorm
console.log("\nH. Archief laden");
C.ARCHIEF = { aandelen: {}, etfs: {} };
h.opslag["kompas_archief"] = JSON.stringify({ aandelen: { AAPL: { symbol: "AAPL", price: 1 } } });
C.archiefLaden().then(function () {
  check("archiefLaden vult een ontbrekende 'etfs'-tak aan", !!C.ARCHIEF.etfs, JSON.stringify(Object.keys(C.ARCHIEF)));
  check("archiefLaden bewaart de bestaande aandelen", C.archiefLijst("aandelen").length === 1);
  delete h.opslag["kompas_archief"];
  C.ARCHIEF = { aandelen: { AAPL: { symbol: "AAPL", price: 1 } } };
  C.archiefOpslaan();
  check("archiefOpslaan bewaart ook na het laden van een oude vorm", !!h.opslag["kompas_archief"], "niets weggeschreven");

  return ophaalpoolTest();
}).then(function (r) {
  console.log("\nI. Ophaalpool");
  check("een 429 wist het snelheidsvenster niet", r.na === 31, "stempels na de herkansing: " + r.na);
  check("de 429-herkansing levert het item alsnog", r.geslaagd === 1 && r.mislukt === 0,
    r.geslaagd + " geslaagd, " + r.mislukt + " mislukt");

  console.log("\nJ. Kortetermijn-signaalfactoren");
  check("signaal-factorregistry bevat de kortetermijn-factoren",
    ["rsi", "dagzet", "dagpositie"].every(function (k) {
      return C.SIGNAL_FACTOREN.some(function (f) { return f.k === k; });
    }), JSON.stringify(C.SIGNAL_FACTOREN.map(function (f) { return f.k; })));
  check("rsiScore(null) = null", C.rsiScore(null) === null);
  check("rsiScore zonder waarden = null", C.rsiScore({ c: [] }) === null);
  check("rsiScore(70) is omgekeerd: 30", C.rsiScore({ c: [50, 70] }) === 30, "werd " + C.rsiScore({ c: [50, 70] }));
  check("rsiScore oververkocht (25) geeft hoge score", C.rsiScore({ c: [25] }) === 75, "werd " + C.rsiScore({ c: [25] }));
  var kt = C.kortetermijnScores({ c: 11, h: 12, l: 10, dp: -4 });
  check("dagzet: -4% op de dag geeft score 54 (omkeer)", kt.dagzet === 54, JSON.stringify(kt));
  check("dagpositie: slot in het midden van het bereik geeft 50", kt.dagpositie === 50, JSON.stringify(kt));
  check("kortetermijnScores zonder quote is leeg", Object.keys(C.kortetermijnScores(null)).length === 0);
  check("dagpositie op een vlakke dag (h=l) ontbreekt", C.kortetermijnScores({ c: 10, h: 10, l: 10, dp: 0 }).dagpositie === undefined);
  check("heeftSignaalScores({}) = false", C.heeftSignaalScores({}) === false);
  check("heeftSignaalScores met alleen rsi = true", C.heeftSignaalScores({ rsi: 70 }) === true);
  check("oude snapshot met alleen de vier klassieke factoren blijft geldig",
    C.heeftSignaalScores({ sentiment: 60, insider: null, aanbeveling: 40, target: 55 }) === true);
  check("registry bevat ook MFI, verrassing en de kandidaat-kortetermijnscore",
    ["mfi", "verrassing", "kortT"].every(function (k) {
      return C.SIGNAL_FACTOREN.some(function (f) { return f.k === k; });
    }));
  check("omgekeerdeIndicatorScore(30) = 70", C.omgekeerdeIndicatorScore(30) === 70);
  check("omgekeerdeIndicatorScore(null) = null", C.omgekeerdeIndicatorScore(null) === null);
  check("verrassingScore: +10% verslaan geeft 60", C.verrassingScore({ verrassing: 10 }) === 60,
    "werd " + C.verrassingScore({ verrassing: 10 }));
  check("verrassingScore: -10% missen geeft 40", C.verrassingScore({ verrassing: -10 }) === 40);
  check("verrassingScore zonder data = null", C.verrassingScore(null) === null);
  check("kortetermijnTotaalScore: gemiddelde van beschikbare factoren",
    C.kortetermijnTotaalScore({ rsi: 80, dagzet: 60 }) === 70,
    "werd " + C.kortetermijnTotaalScore({ rsi: 80, dagzet: 60 }));
  check("kortetermijnTotaalScore negeert de klassieke factoren",
    C.kortetermijnTotaalScore({ sentiment: 100, rsi: 60, dagzet: 40 }) === 50,
    "werd " + C.kortetermijnTotaalScore({ sentiment: 100, rsi: 60, dagzet: 40 }));
  check("kortetermijnTotaalScore zonder kortetermijnfactoren = null",
    C.kortetermijnTotaalScore({ sentiment: 60, target: 55 }) === null);
  check("kortetermijnTotaalScore klemt in 0..100",
    C.kortetermijnTotaalScore({ rsi: 100, dagzet: 100, dagpositie: 100, mfi: 100, verrassing: 100 }) === 100);

  process.exit(teller.rapport("Logische audit") ? 1 : 0);
});
