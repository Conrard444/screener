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

    // lege portefeuille: alle kandidaten tonen, geen mix-gewichten
    ctx.renderAanbevelingen();
    var lijst = ctx.$("aanbLijstWrap").innerHTML;
    check("tabel rendert met panel-card", lijst.indexOf("panel-card") > -1, lijst.slice(0, 120));
    check("alle 8 kandidaten staan in de tabel", (lijst.match(/<tr>/g) || []).length >= 8, "gevonden: " + (lijst.match(/<tr>/g) || []).length);
    check("mix-paneel toont sectordonut van de top-20", ctx.$("aanbMixWrap").innerHTML.indexOf("Top-20 sectoren") > -1);
    check("lege portefeuille: geen portefeuille-donut", ctx.$("aanbMixWrap").innerHTML.indexOf("Huidige portefeuille") === -1);
    check("weging/horizon/modus zijn na afloop hersteld",
      ctx.$("wm").value === "10" && ctx.$("wv").value === "0" && ctx.$("wg").value === "30" && ctx.$("wq").value === "60" &&
      ctx.$("horizon").value === "kort" && ctx.$("mode").value === "stijgers");

    // positie al in bezit: weggefilterd, portefeuille-donut verschijnt, mix-badges geven advies
    ctx.PORTFOLIO.push({ symbol: "AAA", qty: 10, buyPrice: 50, isin: "US0123456789", _fresh: { sector: "Technologie", price: 120 } });
    ctx.renderAanbevelingen();
    lijst = ctx.$("aanbLijstWrap").innerHTML;
    check("positie in bezit is weggefilterd", lijst.indexOf(">AAA<") === -1, "AAA staat nog in de lijst");
    check("melding over weggefilterde posities", lijst.indexOf("al in bezit") > -1);
    check("portefeuille-donut rendert bij gevulde portefeuille", ctx.$("aanbMixWrap").innerHTML.indexOf("Huidige portefeuille") > -1);
    check("mix-badges geven aanvullingsadvies", ctx.$("aanbLijstWrap").innerHTML.indexOf("vult") > -1 || ctx.$("aanbMixWrap").innerHTML.indexOf("interessant om te vullen") > -1);

    // ETF-hint: een passend sectorfonds uit de laatste ETF-vergelijking dekt het gat
    ctx.ETF_CURRENT = [
      { symbol: "XLE", name: "Energy Select SPDR", ter: 0.09, top10: 75.0 },
      { symbol: "XLC", name: "Communication Services Select SPDR", ter: 0.13, top10: 60.0 },
      { symbol: "XLE2", name: "Energy Select SPDR duur", ter: 0.25 }
    ];
    ctx.renderAanbevelingen();
    var mix = ctx.$("aanbMixWrap").innerHTML;
    check("ETF-hint noemt het goedkoopste sectorfonds voor het gat", mix.indexOf("ETF voor Energie") > -1 && mix.indexOf("XLE") > -1, mix.slice(0, 200));
    check("ETF-hint toont TER en top-10", mix.indexOf("TER 0.09%") > -1 && mix.indexOf("top-10 75%") > -1);
    // herbereken knop bestaat en CSV-export werkt op de cache van de laatste berekening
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
    // geen data: nette melding en gewiste weergave
    ctx.CURRENT = []; ctx.ALLE_ANALYSES = [];
    ctx.renderAanbevelingen();
    check("melding zonder screening", ctx.$("aanbStatus").innerHTML.indexOf("Nog geen screening") > -1);
    check("lijst gewist zonder screening", ctx.$("aanbLijstWrap").innerHTML === "");
    ctx.exportAanbevelingenCsv();
    check("CSV-export zonder cachefouten na wissen", ctx.$("aanbStatus").innerHTML.indexOf("Niets te exporteren") > -1);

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

  return Promise.all(reeks).then(function () {
    process.exit(teller.rapport("Gedragstest") ? 1 : 0);
  });
}

try { main(); }
catch (e) { console.error("Gedragstest kon niet draaien: " + (e && e.stack || e)); process.exit(2); }
