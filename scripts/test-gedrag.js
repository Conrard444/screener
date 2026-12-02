#!/usr/bin/env node
// Gedragstest op de echte paginacode (via test-harnas.js): test ketens die
// statisch niet te controleren zijn.
//
// Aanleiding (twee storingen, beide hier gereproduceerd voordat ze gefixt werden):
//  1. S&P 500 leverde "Geen enkel aandeel kon opgehaald worden ... HTTP 401 (finnhub)".
//     De vooranalyse-trechter (universa > 60) haalde de koers met het verborgen losse
//     sleutelveld #apikey; sleutels uit Instellingen/cloud staan in MULTI_KEYS, dus elk
//     aandeel kreeg een leeg token. Kleine universa (zonder trechter) liepen wel.
//  2. Portefeuilles leken niet uit Firestore te laden. loadCloud() verving PORTFOLIOS
//     maar niet de werkkopie PORTFOLIO, waarna pfSync() de geladen posities overschreef
//     met de oude lokale lijst.
// Draait mee in check-all.sh (en dus in CI en de pre-commit hook).
"use strict";
var harnas = require("./test-harnas");
var maakSandbox = harnas.maakSandbox;
var maakFetch = harnas.maakFetch;
var wachtTot = harnas.wachtTot;
var statusTekst = harnas.statusTekst;
var teller = harnas.maakChecker();
var check = teller.check;

// ---------------------------------------------------------------- screening
function screening(velden, keys, losseSleutel) {
  var log = [];
  var h = maakSandbox({ velden: velden, fetch: maakFetch(log) });
  Object.assign(h.ctx.MULTI_KEYS, keys);
  h.el("multiSource").checked = true;
  h.el("apikey").value = losseSleutel;
  h.el("source").value = "finnhub";
  h.ctx.OPHAALPOOL.MAX_PER_MIN = 1e9;   // test: de echte 60s-limiet zou minuten wachten
  h.ctx.run();
  return wachtTot(function () {
    return /Klaar|Geen enkel aandeel|Limiet van je|voldoen aan deze filters/.test(statusTekst(h));
  }, 30000).then(function () {
    var quotes = log.filter(function (u) { return u.indexOf("/quote?") > -1; });
    return {
      tekst: statusTekst(h),
      quotes: quotes.length,
      leegToken: quotes.filter(function (u) { return /[?&]token=($|&)/.test(u); }).length
    };
  });
}

// -------------------------------------------------------------- portefeuille
function portfolio(naam, lokaal, lokaleTs, cloud) {
  var h = maakSandbox({});
  h.opslag["kompas_portfolios"] = JSON.stringify({ actief: "eigen", lijsten: lokaal, ts: lokaleTs });
  h.ctx.LS_PORTFOLIO_TS = lokaleTs;
  h.ctx.PORTFOLIOS = JSON.parse(JSON.stringify(lokaal));
  h.ctx.PORTFOLIO = h.ctx.PORTFOLIOS.eigen.posities;
  var geschreven = [];
  h.ctx.FB.user = { uid: "u1", displayName: "Test" };
  h.ctx.FB.ready = true;
  h.ctx.FB.db = {
    collection: function () {
      return { doc: function () { return {
        get: function () { return Promise.resolve({ exists: true, data: function () { return { portfoliosJson: cloud }; } }); },
        set: function (lading) { geschreven.push(lading); return Promise.resolve(); }
      }; } };
    }
  };
  h.ctx.loadCloud();
  return wachtTot(function () {
    return geschreven.length > 0 || (h.ctx.PORTFOLIOS.eigen.posities || []).length > 0;
  }, 3000).then(function () {
    return {
      naam: naam,
      posities: (h.ctx.PORTFOLIOS.eigen.posities || []).length,
      wisteCloud: geschreven.some(function (l) {
        return l && l.portfoliosJson && ((l.portfoliosJson.lijsten.eigen || {}).posities || []).length === 0;
      })
    };
  });
}

// ------------------------------------------------- herhaalde screening
// Dezelfde screening twee keer achter elkaar: de tweede run hoort de koersen uit
// KOERSCACHE te halen en de pool mag alleen boekhouden wat er echt gebeurt.
function herhaaldeScreening() {
  var log = [];
  var h = maakSandbox({ velden: { exchange: "SP500" }, fetch: maakFetch(log) });
  Object.assign(h.ctx.MULTI_KEYS, { finnhub: "FINNHUB-KEY", eodhd: "", fmp: "", eulerpool: "" });
  h.el("multiSource").checked = true;
  h.el("source").value = "finnhub";
  h.ctx.OPHAALPOOL.MAX_PER_MIN = 1e9;
  function eenRun() {
    h.el("status").textContent = "";
    h.el("status").innerHTML = "";
    h.ctx.run();
    return wachtTot(function () {
      return /Klaar|Geen enkel aandeel/.test(statusTekst(h));
    }, 30000);
  }
  return eenRun().then(function () {
    var eerste = log.length;
    h.ctx.OPHAALPOOL.reset();
    return eenRun().then(function () {
      return {
        eerste: eerste,
        tweede: log.length - eerste,
        stempels: h.ctx.OPHAALPOOL.stempels.length,
        tekst: statusTekst(h)
      };
    });
  });
}

function main() {
  var finnhub = { finnhub: "FINNHUB-KEY", eodhd: "", fmp: "", eulerpool: "" };
  var reeks = [];

  reeks.push(screening({ exchange: "SP500" }, finnhub, "").then(function (r) {
    console.log("\n[S&P 500, sleutel alleen in Instellingen/MULTI_KEYS]");
    console.log("  calls: " + r.quotes + " quote-calls, " + r.leegToken + " met leeg token");
    console.log("  status: " + r.tekst.replace(/\s+/g, " ").slice(0, 150));
    check("S&P 500 haalt aandelen binnen", /Klaar/.test(r.tekst), r.tekst.slice(0, 200));
    check("vooranalyse gebruikt de sleutel uit MULTI_KEYS", r.leegToken === 0, r.leegToken + " calls met leeg token");
  }));

  reeks.push(screening({ exchange: "US_SMALL" }, finnhub, "").then(function (r) {
    console.log("\n[VS compact, sleutel alleen in Instellingen/MULTI_KEYS]");
    console.log("  status: " + r.tekst.replace(/\s+/g, " ").slice(0, 150));
    check("VS compact haalt aandelen binnen", /Klaar/.test(r.tekst), r.tekst.slice(0, 200));
  }));

  reeks.push(screening({ exchange: "SP500" }, finnhub, "FINNHUB-KEY").then(function (r) {
    console.log("\n[S&P 500, sleutel ook in het losse veld]");
    console.log("  status: " + r.tekst.replace(/\s+/g, " ").slice(0, 150));
    check("losse-sleutelmodus blijft werken", /Klaar/.test(r.tekst), r.tekst.slice(0, 200));
  }));

  var leeg = { eigen: { naam: "Mijn portefeuille", posities: [] } };
  var gevuld = { eigen: { naam: "Mijn portefeuille", posities: [{ symbol: "MSFT", qty: 1 }] } };
  reeks.push(portfolio("cloud gevuld, lokaal leeg, lokale ts nieuwer", leeg, 2000,
    { actief: "eigen", lijsten: { eigen: { naam: "Mijn portefeuille", posities: [{ symbol: "AAPL", qty: 1 }] } }, bijgewerkt: 1000 })
    .then(function (r) {
      console.log("\n[" + r.naam + "] posities: " + r.posities);
      check("lege lokale lijst neemt de cloud-portefeuille over", r.posities === 1, "werd " + r.posities);
      check("lege lokale lijst overschrijft de cloud niet", !r.wisteCloud);
    }));

  reeks.push(portfolio("cloud nieuwer dan lokaal", gevuld, 1000,
    { actief: "eigen", lijsten: { eigen: { naam: "Mijn portefeuille", posities: [{ symbol: "AAPL", qty: 2 }, { symbol: "NVDA", qty: 3 }] } }, bijgewerkt: 2000 })
    .then(function (r) {
      console.log("\n[" + r.naam + "] posities: " + r.posities);
      check("nieuwere cloud-lijst wordt geladen", r.posities === 2, "werd " + r.posities);
      check("cloud wordt niet met de lokale lijst overschreven", !r.wisteCloud);
    }));

  reeks.push(portfolio("lokaal nieuwer dan cloud", gevuld, 3000,
    { actief: "eigen", lijsten: { eigen: { naam: "Mijn portefeuille", posities: [{ symbol: "AAPL", qty: 2 }] } }, bijgewerkt: 2000 })
    .then(function (r) {
      console.log("\n[" + r.naam + "] posities: " + r.posities);
      check("nieuwere lokale lijst blijft leidend", r.posities === 1, "werd " + r.posities);
    }));

  reeks.push(portfolio("lege cloud, gevulde lokale lijst", gevuld, 1000,
    { actief: "eigen", lijsten: { eigen: { naam: "Mijn portefeuille", posities: [] } }, bijgewerkt: 5000 })
    .then(function (r) {
      console.log("\n[" + r.naam + "] posities: " + r.posities);
      check("een lege cloud wist de lokale posities niet", r.posities === 1, "werd " + r.posities);
    }));

  reeks.push(herhaaldeScreening().then(function (r) {
    console.log("\n[twee keer dezelfde S&P 500-screening]");
    console.log("  calls: eerste run " + r.eerste + ", tweede run " + r.tweede +
      ", geboekt in de pool " + r.stempels);
    check("tweede run haalt de vooranalyse uit de koerscache", r.tweede < r.eerste / 2,
      r.tweede + " calls tegen " + r.eerste);
    check("de pool boekt alleen wat er echt gebeurt", r.stempels === 75, "geboekt: " + r.stempels);
    check("tweede run levert nog steeds aandelen", /Klaar/.test(r.tekst), r.tekst.slice(0, 200));
  }));

  // ---- Aanbevelingen-tabblad: top-20 over alle horizonnen + mix-advies (synchroon) ----
  (function () {
    console.log("\n[Aanbevelingen: profielscores, regelaar-herstel, al-in-bezit-filter, mix-paneel]");
    var h = maakSandbox({ velden: { horizon: "kort", mode: "stijgers", wm: "10", wv: "0", wg: "30", wq: "60" }, fetch: maakFetch([]) });
    var ctx = h.ctx;
    function aandeel(symbol, sector, market, extra) {
      return Object.assign({ symbol: symbol, sector: sector, market: market, price: 100, chg: 1, mom1m: 5,
        pe: 20, peg: 1.2, pb: 4, roe: 20, margin: 15, de: 0.3, revG: 8, epsG: 10 }, extra || {});
    }
    ctx.CURRENT = [
      aandeel("AAA", "Technologie", "US"), aandeel("BBB", "Financieel", "US"), aandeel("CCC", "Gezondheidszorg", "US"),
      aandeel("DDD", "Technologie", "US", { roicSpread: 5, piotroski: 7, aaqs: 7 }),
      aandeel("EEE", "Energie", "US"), aandeel("FFF", "Consument", "US"), aandeel("GGG", "Industrieel", "US"), aandeel("HHH", "Nuts", "US")
    ];
    ctx.ALLE_ANALYSES = ctx.CURRENT;

    // renderAanbevelingen is asynchroon (wacht op archiefLaden): elke stap wacht op de vorige
    var aanbevelingStappen = Promise.resolve();
    function aanbevelingStap(fn) { aanbevelingStappen = aanbevelingStappen.then(fn).catch(function (e) { console.error("FAALT in aanbevelingstap: " + e); }); }

    // lege portefeuille: alle kandidaten tonen, geen mix-gewichten
    aanbevelingStap(function () {
      return ctx.renderAanbevelingen().then(function () {
        var lijst = ctx.$("aanbLijstWrap").innerHTML;
        check("tabel rendert met panel-card", lijst.indexOf("panel-card") > -1, lijst.slice(0, 120));
        check("alle 8 kandidaten staan in de tabel", (lijst.match(/<tr>/g) || []).length >= 8, "gevonden: " + (lijst.match(/<tr>/g) || []).length);
        check("mix-paneel toont sectordonut van de top-20", ctx.$("aanbMixWrap").innerHTML.indexOf("Top-20 sectoren") > -1);
        check("lege portefeuille: geen portefeuille-donut", ctx.$("aanbMixWrap").innerHTML.indexOf("Huidige portefeuille") === -1);
        check("weging/horizon/modus zijn na afloop hersteld",
          ctx.$("wm").value === "10" && ctx.$("wv").value === "0" && ctx.$("wg").value === "30" && ctx.$("wq").value === "60" &&
          ctx.$("horizon").value === "kort" && ctx.$("mode").value === "stijgers");
      });
    });

    // positie al in bezit: weggefilterd, portefeuille-donut verschijnt, mix-badges geven advies
    aanbevelingStap(function () {
      ctx.PORTFOLIO.push({ symbol: "AAA", qty: 10, buyPrice: 50, isin: "US0123456789", _fresh: { sector: "Technologie", price: 120 } });
      return ctx.renderAanbevelingen().then(function () {
        var lijst = ctx.$("aanbLijstWrap").innerHTML;
        check("positie in bezit is weggefilterd", lijst.indexOf(">AAA<") === -1, "AAA staat nog in de lijst");
        check("melding over weggefilterde posities", lijst.indexOf("al in bezit") > -1);
        check("portefeuille-donut rendert bij gevulde portefeuille", ctx.$("aanbMixWrap").innerHTML.indexOf("Huidige portefeuille") > -1);
        check("mix-badges geven aanvullingsadvies", ctx.$("aanbLijstWrap").innerHTML.indexOf("vult") > -1 || ctx.$("aanbMixWrap").innerHTML.indexOf("interessant om te vullen") > -1);
      });
    });

    // ETF-hint: een passend sectorfonds uit de laatste ETF-vergelijking dekt het gat
    aanbevelingStap(function () {
      ctx.ETF_CURRENT = [
        { symbol: "XLE", name: "Energy Select SPDR", ter: 0.09, top10: 75.0 },
        { symbol: "XLC", name: "Communication Services Select SPDR", ter: 0.13, top10: 60.0 },
        { symbol: "XLE2", name: "Energy Select SPDR duur", ter: 0.25 }
      ];
      return ctx.renderAanbevelingen().then(function () {
        var mix = ctx.$("aanbMixWrap").innerHTML;
        check("ETF-hint noemt het goedkoopste sectorfonds voor het gat", mix.indexOf("ETF voor Energie") > -1 && mix.indexOf("XLE") > -1, mix.slice(0, 200));
        check("ETF-hint toont TER en top-10", mix.indexOf("TER 0.09%") > -1 && mix.indexOf("top-10 75%") > -1);
      });
    });

    // CSV-export werkt op de cache van de laatste berekening
    aanbevelingStap(function () {
      ctx.Blob = function (parts) { this.parts = parts; };
      ctx.URL = { createObjectURL: function () { return "blob:test"; }, revokeObjectURL: function () {} };
      var gedownload = null;
      ctx.document.createElement = function (tag) {
        var e = h.el("export_" + tag);
        e.click = function () { gedownload = e.download; };
        return e;
      };
      ctx.exportAanbevelingenCsv();
      check("CSV-export downloadt een aanbevelingen-bestand", /aanbevelingen-\d{4}-\d{2}-\d{2}\.csv/.test(gedownload || ""), "download: " + gedownload);
      check("CSV-export meldt het aantal rijen", ctx.$("aanbStatus").innerHTML.indexOf("CSV ge\u00ebxporteerd") > -1);
    });

    // archief-unie: kandidaten uit eerdere universa (bv. Europa na een S&P-500-run) verschijnen mee,
    // en bij een dubbele notering wint de recentste meting
    aanbevelingStap(function () {
      ctx.ARCHIEF.aandelen["USZZZ"] = Object.assign({}, ctx.CURRENT[7], { symbol: "ZZZ", market: "EU", sector: "Consument", _opgehaald: Date.now() - 36 * 3600 * 1000 });
      ctx.ARCHIEF.aandelen["USAAA"] = Object.assign({}, ctx.CURRENT[0], { symbol: "AAA", sector: "Verouderd uit archief" });
      return ctx.renderAanbevelingen().then(function () {
        var lijst = ctx.$("aanbLijstWrap").innerHTML;
        check("archief-kandidaat uit een ander universum verschijnt in de top-20", lijst.indexOf(">ZZZ<") > -1, "ZZZ ontbreekt");
        check("archief-kandidaat krijgt een leeftijdslabel (uit archief \u00b7 1 dag geleden)", lijst.indexOf("uit archief") > -1);
        check("dubbele notering: de laatste screening wint van het archief", lijst.indexOf("Verouderd uit archief") === -1);
        check("bron-label telt de laatste screening en het archief apart",
          /laatste screening \(\d+\) \+ archief \(\d+\)/.test(ctx.$("aanbBron").textContent), ctx.$("aanbBron").textContent);
      });
    });

    // lege laatste screening maar gevuld archief: de aanbeveling valt terug op het archief
    aanbevelingStap(function () {
      ctx.CURRENT = []; ctx.ALLE_ANALYSES = [];
      return ctx.renderAanbevelingen().then(function () {
        check("lege laatste screening: aanbeveling valt terug op het archief", ctx.$("aanbBron").textContent.indexOf("archief (2)") > -1, ctx.$("aanbBron").textContent);
      });
    });

    // geen enkele data meer: nette melding en gewiste weergave
    aanbevelingStap(function () {
      ctx.ARCHIEF.aandelen = {};
      return ctx.renderAanbevelingen().then(function () {
        check("melding zonder screening \u00e9n zonder archief", ctx.$("aanbStatus").innerHTML.indexOf("Nog geen screening") > -1);
        check("lijst gewist zonder screening en archief", ctx.$("aanbLijstWrap").innerHTML === "");
        ctx.exportAanbevelingenCsv();
        check("CSV-export zonder cachefouten na wissen", ctx.$("aanbStatus").innerHTML.indexOf("Niets te exporteren") > -1);
      });
    });

    // de eigenlijke regressie: het opgeslagen archief van een vorige sessie laden bij opstarten
    aanbevelingStap(function () {
      ctx.CURRENT = [aandeel("AAA", "Technologie", "US")];
      ctx.ALLE_ANALYSES = ctx.CURRENT;
      ctx.ARCHIEF.aandelen = {};
      ctx.localStorage.setItem("kompas_archief", JSON.stringify({
        aandelen: { "USQQQ": Object.assign(aandeel("QQQ", "Technologie", "US"), { _opgehaald: Date.now() }) },
        etfs: {}
      }));
      return ctx.renderAanbevelingen().then(function () {
        check("opstart-regressie: gearchiveerd effect uit een vorige sessie verschijnt na herlaad",
          ctx.$("aanbBron").textContent.indexOf("archief (1)") > -1, ctx.$("aanbBron").textContent);
        check("opstart-regressie: de archief-teller ziet het opgeslagen effect",
          Object.keys(ctx.ARCHIEF.aandelen).length === 1 && !!ctx.ARCHIEF.aandelen.USQQQ);
        ctx.localStorage.removeItem("kompas_archief");
      });
    });
    reeks.push(aanbevelingStappen);

    // ---- echte dekkingsmeting via Finnhub-holdings (async) ----
    var fetchLog = [];
    var h2 = maakSandbox({ velden: { horizon: "kort", mode: "stijgers" }, fetch: function (url) {
      fetchLog.push(String(url));
      if (String(url).indexOf("/etf/holdings") > -1) {
        return Promise.resolve(harnas.resp(200, { holdings: [
          { symbol: "XOM", percent: 25, sector: "Energy" },
          { symbol: "CVX", percent: 20, industry: "Oil & Gas" },
          { symbol: "NVDA", percent: 30, sector: "Technology" },
          { symbol: "MYST", percent: 5 }
        ] }));
      }
      return Promise.resolve(harnas.resp(200, {}));
    } });
    h2.ctx.MULTI_KEYS.finnhub = "FINNHUB-KEY";
    check("sectornormalisatie: Finnhub-industrie naar eigen taxonomie",
      h2.ctx.normaliseerSector("Financial Services") === "Financieel" &&
      h2.ctx.normaliseerSector("Oil & Gas") === "Energie" &&
      h2.ctx.normaliseerSector("bestaat niet") === null);
    reeks.push(h2.ctx.haalEtfSectorDekking("XLE", "Energie").then(function (d) {
      // 45 van 80 gewicht zit in Energie (XOM+CVX), NVDA is Technologie, MYST zonder sector
      check("dekkingsmeting: 56% van het fonds zit in de doelsector", d && Math.round(d.pct) === 56, "pct: " + (d && d.pct));
      check("dekkingsmeting: vermeldt holdings-aantal en bekende-sector-deel", d && d.n === 4 && Math.round(d.gedekt) === 94, JSON.stringify(d));
      check("dekkingsmeting ging via het holdings-endpoint met token", fetchLog.length === 1 && fetchLog[0].indexOf("/etf/holdings?symbol=XLE") > -1 && fetchLog[0].indexOf("token=FINNHUB-KEY") > -1);
      return h2.ctx.haalEtfSectorDekking("XLE", "Energie");
    }).then(function () {
      check("sessie-cache: tweede meting kost geen extra call", fetchLog.length === 1, "calls: " + fetchLog.length);
    }));
    reeks.push((function () {
      var h3 = maakSandbox({ velden: {}, fetch: function () { return Promise.resolve(harnas.resp(200, {})); } });
      return h3.ctx.haalEtfSectorDekking("XLE", "Energie").then(function (d) {
        check("zonder Finnhub-sleutel geen dekkingsmeting (nette null)", d === null);
      });
    })());
  })();

  // ---- Manipulatie-scores (Beneish M, Montier C), Greenblatt-profiel, sleutelloos archief ----
  (function () {
    console.log("\n[Manipulatie-scores, Greenblatt-profiel en het sleutelloze archief]");
    var h4 = maakSandbox({ velden: { horizon: "kort", mode: "stijgers" }, fetch: maakFetch([]) });
    var ctx4 = h4.ctx;
    // twee fiscale jaren met bewust ronde getallen: handmatig nagerekende M = -2.38, C = 1
    var j0 = { revenue: 1000, receivables: 100, cogs: 600, sga: 100, da: 40, ocf: 80,
      netIncome: 90, assets: 2000, assetsCurrent: 800, liabilitiesCurrent: 400,
      longTermDebt: 600, ppeNet: 1000, inventory: 150, cash: 200 };
    var j1 = { revenue: 900, receivables: 90, cogs: 540, sga: 90, da: 45, ocf: 70,
      netIncome: 80, assets: 1900, assetsCurrent: 750, liabilitiesCurrent: 380,
      longTermDebt: 580, ppeNet: 950, inventory: 140, cash: 190 };
    var vol = { symbol: "TEST", edgarJaren: [j0, j1] };
    var bm = ctx4.beneishMScore(vol);
    check("Beneish M over twee volledige jaren = de nage rekende -2.35", bm === -2.35, "kreeg " + bm);
    check("Montier C over dezelfde jaren = 1 (alleen de afschrijvingsvlag)", ctx4.montierCScore(vol) === 1, "kreeg " + ctx4.montierCScore(vol));
    var zonderDa = { symbol: "TEST2", edgarJaren: [Object.assign({}, j0, { da: null }), j1] };
    check("ontbrekende post maakt M null, nooit een deelmodel", ctx4.beneishMScore(zonderDa) === null);
    check("ontbrekende post maakt C null, geen gedeeltelijke vlaggensom", ctx4.montierCScore(zonderDa) === null);
    check("minder dan twee jaren: geen score", ctx4.beneishMScore({ edgarJaren: [j0] }) === null && ctx4.montierCScore({}) === null);
    var trap = ctx4.valueTrap({ pe: 10, beneishM: -1.5 });
    check("valueTrap markeert numerieke M boven -1.78 als level 2", trap.level === 2 && trap.reason.indexOf("Beneish M -1.5") > -1, trap.reason);
    var trap2 = ctx4.valueTrap({ pe: 10, beneishM: -2.9, montierC: 5 });
    check("Montier C >= 5 krijgt minstens een waarschuwing", trap2.level >= 1 && trap2.reason.indexOf("Montier C 5/6") > -1, trap2.reason);

    // Greenblatt-profiel: rangsom van winstrendement en kapitaalrendement
    var set = [
      { symbol: "A", pe: 10, roicSpread: 5 },
      { symbol: "B", pe: 20, roicSpread: 3 },
      { symbol: "C", pe: 15, roicSpread: 4 },
      { symbol: "D", pe: 12, roicSpread: 6 },
      { symbol: "E", pe: 8, roicSpread: 1 }
    ];

    // ---- kortetermijn-signalen uit de eigen koersreeks ----
    var reeks121 = [];
    for (var ri = 0; ri < 100; ri++) {
      reeks121.push({ t: new Date(Date.now() - (99 - ri) * 4 * 86400000).toISOString().slice(0, 10),
        o: 100 + ri - 1, h: 100 + ri + 1, l: 100 + ri - 2, c: 100 + ri, v: 1000 });
    }
    var m121 = ctx4.mom121Score(reeks121);
    check("12-1 momentum: basis op de laatste slotkoers v\u00f3r dag -335 (nage rekend 73.0)",
      m121 === 73, "kreeg " + m121);
    check("12-1 momentum: te korte historie = null, nooit extrapoleren",
      ctx4.mom121Score(reeks121.slice(-80)) === null);
    var engulreeks = reeks121.slice(0, 60).concat([
      { t: "2026-12-01", o: 110, h: 112, l: 99, c: 100, v: 100 },
      { t: "2026-12-02", o: 99, h: 112, l: 98, c: 111, v: 100 }
    ]);
    var pat = ctx4.patroonScore(engulreeks);
    check("patroon-score: bullish engulfing = 75 met patroonnaam",
      pat.score === 75 && pat.naam === "bullish engulfing", JSON.stringify(pat));
    check("patroon-score: zonder OHLC-velden null, geen deel-patroon",
      ctx4.patroonScore([{ t: "2026-12-01", c: 10 }, { t: "6-12-02", c: 11 }]) === null);
    var bollreeks = [];
    for (var bi = 0; bi < 19; bi++) bollreeks.push({ t: "2026-11-" + ("" + (1 + bi)).slice(-2), c: 100 });
    bollreeks.push({ t: "2026-12-02", c: 110 });
    check("Bollinger z: slot boven de 2σ-band geeft nage rekende z = 2.18",
      ctx4.bollZ(bollreeks) === 2.18, "kreeg " + ctx4.bollZ(bollreeks));
    check("Bollinger z: vlakke reeks (σ = 0) = null", ctx4.bollZ(bollreeks.slice(0, 19).concat([{ t: "2026-12-01", c: 100 }])) === null);
    check("reeksSignalen laat patronen weg bij reeksen zonder OHLC maar houdt Bollinger",
      (function () { var s = ctx4.reeksSignalen(reeks121.slice(0, 20).map(function (r) { return { t: r.t, c: r.c }; }));
        return s.patroon === undefined && s.bollZ != null; })());
    var nr4reeks = reeks121.slice(0, -1).concat([{ t: reeks121[99].t, o: 199, h: 200, l: 199, c: 199, v: 1000 }]);
    check("NR4: smalste bereik van de laatste 4 bars = 1",
      ctx4.nr4Score(nr4reeks) === 1, "kreeg " + ctx4.nr4Score(nr4reeks));
    check("NR4: gelijkblijvend bereik (geen compressie) = 0", ctx4.nr4Score(reeks121) === 0,
      "kreeg " + ctx4.nr4Score(reeks121));
    check("NR4: zonder hoog/laag of minder dan 4 bars = null",
      ctx4.nr4Score([{ t: "2026-12-01", c: 10 }, { t: "2026-12-02", c: 11 }, { t: "2026-12-03", c: 12 }]) === null);
    check("relatief volume: constant volume geeft \u00d71.0",
      ctx4.rvolScore(reeks121) === 1, "kreeg " + ctx4.rvolScore(reeks121));
    check("relatief volume: 3x het gemiddelde van de 20 dagen erv\u00f3\u00f3r = 3.0",
      ctx4.rvolScore(reeks121.slice(0, -1).concat([{ t: reeks121[99].t, o: 199, h: 201, l: 198, c: 199, v: 3000 }])) === 3,
      "kreeg " + ctx4.rvolScore(reeks121.slice(0, -1).concat([{ t: reeks121[99].t, o: 199, h: 201, l: 198, c: 199, v: 3000 }])));
    check("relatief volume: zonder volumenulle = null, nooit invullen",
      ctx4.rvolScore(reeks121.slice(0, 21).map(function (r) { return { t: r.t, c: r.c }; })) === null);
    check("reeksSignalen neemt NR4 en relatief volume mee als kandidaat-velden",
      (function () { var s = ctx4.reeksSignalen(reeks121); return s.nr4 === 0 && s.rvol === 1; })());
    var volReeks = [];
    for (var vi = 0; vi < 40; vi++) volReeks.push({ t: "2026-11-" + ("" + (1 + vi)).slice(-2), c: 100 * Math.pow(1.05, vi) });
    check("volatiliteitUitReeks: constante dagrendementen geven 0.0",
      ctx4.volatiliteitUitReeks(volReeks) === 0, "kreeg " + ctx4.volatiliteitUitReeks(volReeks));
    var volReeks2 = [];
    for (var vj = 0; vj < 41; vj++) volReeks2.push({ t: "2026-11-" + ("" + (1 + vj)).slice(-2), c: vj % 2 ? 105 : 100 });
    check("volatiliteitUitReeks: alternerende beweging geeft nage rekende 77.5",
      ctx4.volatiliteitUitReeks(volReeks2) === 77.5, "kreeg " + ctx4.volatiliteitUitReeks(volReeks2));
    check("volatiliteitUitReeks: te korte reeks = null",
      ctx4.volatiliteitUitReeks(volReeks.slice(0, 20)) === null);
    ctx4.archiefHintTonen(null, [{ symbol: "AAPL", market: "US" }]);
    check("archief-hint verschijnt voor het VS-universum als het archief ontbreekt",
      h4.el("archiefHint").innerHTML.indexOf("Nachtelijk archief") > -1,
      h4.el("archiefHint").innerHTML);
    ctx4.archiefHintTonen(null, [{ symbol: "ASML", market: "EU" }]);
    check("archief-hint blijft leeg zonder VS-aandelen (EU haalt signalen direct uit Eulerpool)",
      h4.el("archiefHint").innerHTML === "",
      h4.el("archiefHint").innerHTML);
    ctx4.archiefHintTonen(null, [{ symbol: "AAPL", market: "US" }]);
    check("archief-hint linkt naar het Run-workflow-knopje op GitHub",
      h4.el("archiefHint").innerHTML.indexOf("actions/workflows/archief.yml") > -1 &&
      h4.el("archiefHint").innerHTML.indexOf("Run workflow") > -1,
      h4.el("archiefHint").innerHTML);
    check("kolomIsLeeg: alleen null/NaN/lege-waarden = leeg",
      ctx4.kolomIsLeeg([{ nr4: null }, { nr4: NaN }, {}, { nr4: "" }], "nr4") === true);
    check("kolomIsLeeg: \u00e9\u00e9n waarde = niet leeg (ook 0 telt)",
      ctx4.kolomIsLeeg([{ nr4: null }, { nr4: 0 }, {}], "nr4") === false,
      "kreeg " + ctx4.kolomIsLeeg([{ nr4: null }, { nr4: 0 }, {}], "nr4"));
    check("verbergLegeKolommen kan zonder tabel-DOM (guard, geen crash)",
      ctx4.verbergLegeKolommen([]) === undefined);
    check("signalenScore: \u00e9\u00e9n factor is te weinig voor een uitspraak = null",
      ctx4.signalenScore({ patroon: 75 }) === null && ctx4.signalenScore({ bollZ: -1.5 }) === null,
      "kreeg " + ctx4.signalenScore({ patroon: 75 }));
    check("signalenScore: bullish patroon + oververkocht Bollinger (nage rekend 78)",
      ctx4.signalenScore({ patroon: 75, bollZ: -1.5 }) === 78,
      "kreeg " + ctx4.signalenScore({ patroon: 75, bollZ: -1.5 }));
    check("signalenScore: alle vijf de signalen mee (nage rekend 77)",
      ctx4.signalenScore({ patroon: 75, bollZ: -1.5, nr4: 1, rvol: 3, mom121: 50 }) === 77,
      "kreeg " + ctx4.signalenScore({ patroon: 75, bollZ: -1.5, nr4: 1, rvol: 3, mom121: 50 }));
    check("signalenScore: extreme oververkooptheid klempt op 100, overrekocht drukt omlaag",
      ctx4.signalenScore({ bollZ: -5, patroon: 50 }) === 100 && ctx4.signalenScore({ bollZ: 2.18, patroon: 50 }) === 28,
      "kreeg " + ctx4.signalenScore({ bollZ: 2.18, patroon: 50 }));
    check("kolomweergave 'beursdag' bevat de sorteerbare KT-kolom",
      ctx4.COL_PRESETS.beursdag.indexOf("kt") > -1);
    check("kolomweergave 'kortetermijn' (swing) toont de trendfactoren, de beursdag-view de 1-3-dagsignalen",
      ctx4.COL_PRESETS.kortetermijn.indexOf("mom121") > -1 &&
      ctx4.COL_PRESETS.kortetermijn.indexOf("nr4") === -1 &&
      ctx4.COL_PRESETS.beursdag.indexOf("nr4") > -1 &&
      ctx4.COL_PRESETS.beursdag.indexOf("rvol") > -1 &&
      ctx4.COL_PRESETS.beursdag.indexOf("patroon") > -1 &&
      ctx4.COL_PRESETS.beursdag.indexOf("mom121") === -1);
    ctx4.marktbreedteBanner([
      { symbol: "A", mom1m: 1 }, { symbol: "B", mom1m: 2 }, { symbol: "C", mom1m: 0.5 },
      { symbol: "D", mom1m: -1 }, { symbol: "E", mom1m: -2 }
    ]);
    check("marktbreedte: 60% boven het eigen momentum toont regime opwaarts",
      h4.el("breedteWrap").innerHTML.indexOf("opwaarts") > -1,
      h4.el("breedteWrap").innerHTML);
    ctx4.marktbreedteBanner([
      { symbol: "A", mom1m: -1 }, { symbol: "B", mom1m: -2 }, { symbol: "C", mom1m: -0.5 },
      { symbol: "D", mom1m: 1 }, { symbol: "E", mom1m: 2 }, { symbol: "F", mom1m: -3 }
    ]);
    check("marktbreedte: minder dan 40% stijgers toont regime defensief",
      h4.el("breedteWrap").innerHTML.indexOf("defensief") > -1,
      h4.el("breedteWrap").innerHTML);
    ctx4.marktbreedteBanner([{ symbol: "A", mom1m: 1 }]);
    check("marktbreedte: minder dan 5 aandelen met momentum = geen uitspraak (leeg)",
      h4.el("breedteWrap").innerHTML === "");
    var gs = ctx4.greenblattScore(set[0], set);
    check("Greenblatt-profiel rangschikt binnen de set (0-100)", gs != null && gs >= 0 && gs <= 100, "kreeg " + gs);
    check("goedkoopste + beste kapitaalrendement scoort hoogst",
      ctx4.greenblattScore(set[3], set) > ctx4.greenblattScore(set[1], set),
      "D=" + ctx4.greenblattScore(set[3], set) + " B=" + ctx4.greenblattScore(set[1], set));
    check("P/E <= 0 valt weg uit het profiel (geen negatief winstrendement)", ctx4.greenblattScore({ symbol: "X", pe: 0, roicSpread: 5 }, set) === null);
    check("te kleine set: geen rang", ctx4.greenblattScore(set[0], set.slice(0, 2)) === null);

    // sleutelloos archief: merge van EDGAR-jaren, naam/sector en Stooq-prijssignalen
    var archief = {
      gegenereerd: "2026-12-02",
      bronnen: ["SEC EDGAR companyfacts (publiek domein)", "FinanceDatabase (MIT)", "Stooq dagelijkse koersen (keyless)"],
      rapport: { edgarOk: 1, fdBestanden: ["NYQ"], edgarMislukt: [], stooqOk: 1 },
      equities: { AAPL: { naam: "Apple Inc.", sector: "Technology", land: "US", isin: "US0378331005" } },
      fundamentals: { AAPL: { cik: 320193, jaren: [j0, j1] } },
      prijssignalen: { AAPL: (function () {
        var bars = [];
        for (var b = 39; b >= 0; b--) {
          var d = new Date(Date.now() - b * 86400000).toISOString().slice(0, 10);
          var slot = 100 + (39 - b);
          bars.push([d, slot - 1, slot + 1, slot - 2, slot, 1000]);
        }
        return { mom121: 71.6, bars: bars };
      })() }
    };
    var h5 = maakSandbox({ velden: {}, fetch: function (url) {
      if (String(url).indexOf("sleutelloos-archief.json") > -1)
        return Promise.resolve({ ok: true, json: function () { return Promise.resolve(archief); } });
      return Promise.resolve(harnas.resp(404, {}));
    } });
    reeks.push(h5.ctx.verrijkMetSleutelloos([
      { symbol: "AAPL", pe: 10, sector: "Overig", name: null, market: "US" }
    ]).then(function (rijen) {
      check("archief-merge zet EDGAR-jaren en berekent beneishM/montierC",
        rijen[0].edgarJaren.length === 2 && rijen[0].beneishM === -2.35 && rijen[0].montierC === 1,
        "beneishM=" + rijen[0].beneishM + " montierC=" + rijen[0].montierC);
      check("FinanceDatabase vult naam en sector aan (vertaald naar de eigen taxonomie)",
        rijen[0].name === "Apple Inc." && rijen[0].sector === "Technologie",
        "naam=" + rijen[0].name + " sector=" + rijen[0].sector);
      check("Stooq-bars vullen 12-1 momentum, patroon en Bollinger via dezelfde functies",
        rijen[0].mom121 === 71.6 && rijen[0].patroon != null && rijen[0].bollZ != null,
        "mom121=" + rijen[0].mom121 + " patroon=" + rijen[0].patroon + " bollZ=" + rijen[0].bollZ);
      check("Stooq-bars vullen ook NR4 (geen compressie: 0) en relatief volume (\u00d71.0)",
        rijen[0].nr4 === 0 && rijen[0].rvol === 1,
        "nr4=" + rijen[0].nr4 + " rvol=" + rijen[0].rvol);
      check("Stooq-bars vullen volatiliteit via de gedeelde functie (nage rekend 1.3)",
        rijen[0].vol === 1.3, "vol=" + rijen[0].vol);
      check("archief-hint blijft leeg zodra het archief inhoud heeft",
        h5.el("archiefHint").innerHTML === "",
        h5.el("archiefHint").innerHTML);
    }));
    var h6 = maakSandbox({ velden: {}, fetch: function () { return Promise.resolve({ ok: false }); } });
    reeks.push(h6.ctx.verrijkMetSleutelloos([{ symbol: "AAPL", pe: 10 }]).then(function (rijen) {
      check("zonder archief (404) verloopt de screening onaangetast",
        rijen[0].beneishM === undefined && rijen[0].edgarJaren === undefined);
    }));
  })();

  // ---- laadfunkties van bewaarde data: opslag -> geheugen (de archiefLaden-foutenklasse) ----
  (function () {
    console.log("\n[Laadfunkties: ISIN-cache, call-log, ETF-aliassen, effectnotities]");
    var hl = maakSandbox({ velden: {}, fetch: maakFetch([]) });
    var cx = hl.ctx;
    reeks.push((function () {
      cx.localStorage.setItem("kompas_isinCache", JSON.stringify({ "NL0010273215": "ASML.AS" }));
      cx.localStorage.setItem("kompas_callLog", JSON.stringify({ finnhub: { day: "1999-01-01", dayCount: 42 } }));
      cx.localStorage.setItem("kompas_etfAliases", JSON.stringify({ "ZZZZ.L": "IE00TEST0000" }));
      cx.localStorage.setItem("kompas_effectNotities", JSON.stringify({ "ASML.AS": { tekst: "test", ts: 1 } }));
      return Promise.all([cx.loadIsinCache(), cx.loadCallLog(), cx.loadAliases(), cx.notitiesLaden()]).then(function () {
        check("ISIN-cache laadt uit de opslag (scheelt herlaad-calls)", cx.ISIN_CACHE["NL0010273215"] === "ASML.AS");
        check("call-log laadt uit de opslag en de dag-teller reset op een nieuwe dag",
          cx.CALL_LOG.finnhub && cx.CALL_LOG.finnhub.dayCount === 0, JSON.stringify(cx.CALL_LOG.finnhub));
        check("nieuwe ETF-aliassen laden uit de opslag", cx.EULER_ETF_ALIASES["ZZZZ.L"] === "IE00TEST0000");
        check("effectnotities laden uit de opslag", cx.EFFECT_NOTITIES["ASML.AS"] && cx.EFFECT_NOTITIES["ASML.AS"].tekst === "test");
      });
    })());
  })();

  return Promise.all(reeks).then(function () {
    process.exit(teller.rapport("Gedragstest") ? 1 : 0);
  });
}

try { main(); }
catch (e) { console.error("Gedragstest kon niet draaien: " + (e && e.stack || e)); process.exit(2); }
