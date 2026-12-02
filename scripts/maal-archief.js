#!/usr/bin/env node
// Bakt data/sleutelloos-archief.json uit sleutelloze open bronnen (draait in de
// nightly action .github/workflows/archief.yml):
//
//   - SEC EDGAR companyfacts (data.sec.gov, publiek domein, geen sleutel):
//     twee fiscale jaren ruwe balans-/cashflowposten per VS-ticker. Precies de
//     posten (debiteuren, COGS, SGA, D&A, operationele cashflow, ...) die de
//     reguliere bronnen niet leveren en waarvoor Beneish M en Montier C gebouwd
//     zijn. Fair-access: eigen User-Agent + 150ms tussen calls.
//   - FinanceDatabase (MIT, ruwe CSV's op raw.githubusercontent.com): naam,
//     sector, land en ISIN per ticker/ISIN uit de eigen universa.
//
// Last-good: faalt een hele bron, dan wordt er niets geschreven en blijft het
// vorige archief staan; losse tickers mogen ontbreken (geteld in het rapport).
// Geen dependencies: alleen Node 20+ met globale fetch.
//
// Gebruik: node scripts/maal-archief.js [--zelftest]
"use strict";

var fs = require("fs");
var path = require("path");

// SEC fair-access vereist het formaat "projectnaam contact-e-mail": URL's, haakjes en
// github.com-aliassen geven HTTP 403 (getest 02-12-2026); dit formaat geeft 200.
var UA = "Conrard444-screener jonas444@duck.com";
var FD_BASE = "https://raw.githubusercontent.com/JerBouma/FinanceDatabase/main/database/equities";
var SEC_TICKERS = "https://www.sec.gov/files/company_tickers.json";
var SEC_FACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK";

// veld -> kandidaat-us-gaap-tags (eerste tag met data wint; tags verschillen per filer)
var EDGAR_VELDEN = {
  revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"],
  receivables: ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent", "AccountsReceivableNet"],
  cogs: ["CostOfGoodsAndServicesSold", "CostOfRevenue", "CostOfGoodsSold"],
  sga: ["SellingGeneralAndAdministrativeExpense", "SellingAndAdministrativeExpense", "GeneralAndAdministrativeExpense"],
  da: ["DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAndAmortization"],
  ocf: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  netIncome: ["NetIncomeLoss", "ProfitLoss"],
  operatingIncome: ["OperatingIncomeLoss"],
  assets: ["Assets"],
  assetsCurrent: ["AssetsCurrent"],
  liabilitiesCurrent: ["LiabilitiesCurrent"],
  longTermDebt: ["LongTermDebtNoncurrent", "LongTermDebt"],
  ppeNet: ["PropertyPlantAndEquipmentNet"],
  inventory: ["InventoryNet", "InventoryFinishedGoodsNet"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"]
};

// universele posten die de app uitleest (zie beneishOnderdelen/montierCScore in index.html)
var JAAR_VELDEN = Object.keys(EDGAR_VELDEN);

// FinanceDatabase-bestanden die de eigen universa dekken: VS-beurzen voor de
// ticker-universa, Europese beurzen voor de ISIN-universa
var FD_EXCHANGES = {
  VS: ["NYQ", "NMS", "PCX"],
  EU: ["AMS", "BRU", "PAR", "GER", "FRA", "MUN", "STU", "HAM", "HAN", "DUS", "BER",
       "HEL", "STO", "OSL", "CPH", "MIL", "MCE", "LIS", "WSE", "VIE", "LIT", "LSE"]
};

function slaap(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

// ---- dagelijkse koersbars (VS-universum): Yahoo primair, Stooq als terugval ----
// Stooq serveert per ticker een keyless CSV, maar vanaf datacenter-IP's (GitHub Actions)
// geeft het een anti-bot-HTML-pagina in plaats van CSV - getest 02-12-2026: de eerste bake
// kreeg daardoor nul reeksen. De chart-API van Yahoo Finance is keyless JSON met volledige
// dagelijkse OHLCV (2 jaar reikt ruim verder dan de 335 handelsdagen die 12-1 momentum
// nodig heeft) en antwoordt w\u00e9l vanaf CI-runners. Uit de reeks wordt de 12-1 momentum in
// CI berekend (traag bewegende factor, een nacht versheid is ruim voldoende) en de laatste
// 40 bars bewaard, waaruit de app zelf patronen, Bollinger, NR4 en relatief volume rekent
// met dezelfde functies als voor Europa - \u00e9\u00e9n implementatie, geen drift.
var YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/";
var STOOQ_BASE = "https://stooq.com/q/d/l/?s=";
function parseerYahooChart(json) {
  var r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !Array.isArray(r.timestamp) || !Array.isArray(r.indicators.quote)) return null;
  var q = r.indicators.quote[0];
  var bars = [];
  for (var i = 0; i < r.timestamp.length; i++) {
    if (q.close[i] == null || !(q.close[i] > 0)) continue;
    var d = new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10);
    bars.push([d,
      q.open[i] != null ? +q.open[i] : null,
      q.high[i] != null ? +q.high[i] : null,
      q.low[i] != null ? +q.low[i] : null,
      +q.close[i],
      q.volume[i] != null ? +q.volume[i] : null]);
  }
  bars.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
  return bars;
}
function parseerStooqCsv(csv) {
  var regels = csv.split("\n").filter(function (r) { return r.trim().length && r.indexOf("Date;") !== 0 && r.indexOf("Date,") !== 0; });
  var bars = [];
  for (var i = 0; i < regels.length; i++) {
    var v = regels[i].split(",");
    if (v.length < 5 || !/^\d{4}-\d{2}-\d{2}$/.test(v[0])) continue;
    var bar = [v[0], +v[1], +v[2], +v[3], +v[4], v.length > 5 && +v[5] ? +v[5] : null];
    if (isNaN(bar[4]) || !(bar[4] > 0)) continue;
    bars.push(bar);
  }
  bars.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
  return bars;
}
function stooqSignalen(bars) {
  if (!bars || bars.length < 60) return null;
  var laatste = bars[bars.length - 1];
  var d = new Date(laatste[0]);
  d = new Date(d.getTime() - 335 * 86400000);
  var grens = d.toISOString().slice(0, 10);
  var basis = null;
  for (var i = bars.length - 1; i >= 0; i--) {
    if (bars[i][0] <= grens) { basis = bars[i][4]; break; }
  }
  if (basis == null || !(basis > 0)) return null;
  return { mom121: +(((laatste[4] - basis) / basis) * 100).toFixed(1), bars: bars.slice(-40) };
}

// leest de universa rechtstreeks uit index.html: geen tweede bron van waarheid
function leesUniversa(html) {
  var uni = { VS: [], ISIN: [] };
  var re = /var (UNIVERSE_[A-Z_]+)\s*=\s*\[([\s\S]*?)\];/g, m;
  while ((m = re.exec(html)) !== null) {
    var naam = m[1];
    var lijst = (m[2].replace(/\/\/[^\n]*/g, "").match(/"[^"]+"/g) || [])
      .map(function (q) { return q.slice(1, -1); });
    var isIsinLijst = lijst.every(function (s) { return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s); });
    var doel = (naam === "UNIVERSE_US" || naam === "UNIVERSE_SP_EXTRA" || naam === "UNIVERSE_CHINA_ADR") ? "VS" : "ISIN";
    if (isIsinLijst && doel === "VS" && lijst.length) doel = "ISIN"; // ligator: ISIN's blijven ISIN's
    lijst.forEach(function (s) { if (uni[doel].indexOf(s) < 0) uni[doel].push(s); });
  }
  return uni;
}

// mini-CSV-parser met quote-ondersteuning (FinanceDatabase gebruikt ; als scheiding)
function parseCsv(regel, sep) {
  sep = sep || ";";
  var uit = [], veld = "", inQuotes = false;
  for (var i = 0; i < regel.length; i++) {
    var c = regel[i];
    if (inQuotes) {
      if (c === '"' && regel[i + 1] === '"') { veld += '"'; i++; }
      else if (c === '"') { inQuotes = false; }
      else { veld += c; }
    } else if (c === '"') { inQuotes = true; }
    else if (c === sep) { uit.push(veld); veld = ""; }
    else { veld += c; }
  }
  uit.push(veld);
  return uit;
}

function fdIndexVanCsv(csv) {
  var regels = csv.split("\n").filter(function (r) { return r.trim().length; });
  if (!regels.length) return null;
  // scheidingsteken uit de kopregeldetectie: de echte FinanceDatabase-CSV's gebruiken
  // komma's, de zelftest-fixture puntkomma's - de eerste bake leverde 0 equities omdat
  // alleen op puntkomma's werd gesplitst (getest 02-12-2026)
  var kopRuw = regels[0];
  var inQ = false, telPunt = 0, telKomma = 0;
  for (var k = 0; k < kopRuw.length; k++) {
    if (kopRuw[k] === '"') inQ = !inQ;
    else if (!inQ && kopRuw[k] === ";") telPunt++;
    else if (!inQ && kopRuw[k] === ",") telKomma++;
  }
  var sep = telPunt > telKomma ? ";" : ",";
  var kop = parseCsv(regels[0], sep);
  var kol = {};
  ["symbol", "name", "sector", "country", "isin"].forEach(function (k) {
    kol[k] = kop.indexOf(k);
  });
  var index = {};
  for (var i = 1; i < regels.length; i++) {
    var r = parseCsv(regels[i], sep);
    var it = {
      ticker: kol.symbol >= 0 ? r[kol.symbol] : null,
      naam: kol.name >= 0 ? r[kol.name] : null,
      sector: kol.sector >= 0 ? r[kol.sector] : null,
      land: kol.country >= 0 ? r[kol.country] : null,
      isin: kol.isin >= 0 ? r[kol.isin] : null
    };
    if (!it.ticker && !it.isin) continue;
    if (it.ticker) index[it.ticker.toUpperCase()] = it;
    if (it.isin) index[it.isin.toUpperCase()] = it;
  }
  return index;
}

// jaarlijkse waarden uit EDGAR companyfacts: form 10-K, duur 300-380 dagen,
// twee recentste jaareinden per veld
function edgarJaren(facts) {
  var usgaap = (facts && facts.facts && facts.facts["us-gaap"]) || {};
  var jaren = {};
  Object.keys(EDGAR_VELDEN).forEach(function (veld) {
    for (var k = 0; k < EDGAR_VELDEN[veld].length; k++) {
      var tag = usgaap[EDGAR_VELDEN[veld][k]];
      if (!tag || !tag.units || !tag.units.USD) continue;
      var jaars = tag.units.USD.filter(function (u) {
        if (!u.start || !u.end || u.form !== "10-K" || u.val == null) return false;
        var duur = (Date.parse(u.end) - Date.parse(u.start)) / 86400000;
        return duur >= 300 && duur <= 380;
      }).sort(function (a, b) { return Date.parse(b.end) - Date.parse(a.end); });
      var gekozen = [], einden = {};
      for (var j = 0; j < jaars.length && gekozen.length < 2; j++) {
        if (einden[jaars[j].end]) continue;
        einden[jaars[j].end] = true;
        gekozen.push(jaars[j]);
      }
      if (!gekozen.length) continue;
      gekozen.forEach(function (u) {
        if (!jaren[u.end]) jaren[u.end] = { fy: u.end };
        jaren[u.end][veld] = u.val;
      });
      break; // eerste tag met data wint
    }
  });
  return Object.keys(jaren).sort().reverse().slice(0, 2)
    .map(function (end) { return jaren[end]; });
}

function hoofd(fetchImpl, opties) {
  opties = opties || {};
  var vertraging = opties.vertraging == null ? 1 : opties.vertraging; // zelftest: 0ms
  var pad = opties.htmlPad || path.join(__dirname, "..", "index.html");
  var html = fs.readFileSync(pad, "utf8");
  var uni = leesUniversa(html);
  var rapport = { vsTickers: uni.VS.length, isins: uni.ISIN.length, fdBestanden: [], edgarOk: 0, edgarMislukt: [] };

  function tekst(url) {
    return fetchImpl(url, { headers: { "User-Agent": UA } }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " bij " + url);
      return r.text();
    });
  }

  // 1) FinanceDatabase: naam/sector/land/ISIN voor eigen universa (VS op ticker, EU op ISIN)
  var fdIndex = {};
  var fdTaken = FD_EXCHANGES.VS.concat(FD_EXCHANGES.EU).map(function (ex) {
    return tekst(FD_BASE + "/" + ex + ".csv").then(function (csv) {
      rapport.fdBestanden.push(ex);
      var idx = fdIndexVanCsv(csv);
      Object.keys(idx || {}).forEach(function (k) {
        if (!fdIndex[k]) fdIndex[k] = idx[k];
      });
    });
  });

  // 2) SEC EDGAR: twee fiscale jaren ruwe posten per VS-ticker
  return Promise.all(fdTaken).then(function () {
    return tekst(SEC_TICKERS);
  }).then(function (txt) {
    // 0) dagelijkse koersbars per VS-ticker: Yahoo primair, Stooq terugval (keyless)
    var prijssignalen = {};
    rapport.stooqOk = 0; rapport.stooqMislukt = [];
    rapport.koersBronnen = { yahoo: 0, stooq: 0 };
    var koersTaken = Promise.resolve();
    uni.VS.forEach(function (sym) {
      koersTaken = koersTaken.then(function () {
        var bars = tekst(YAHOO_CHART + encodeURIComponent(sym) + "?range=2y&interval=1d")
          .then(function (t) {
            var b = parseerYahooChart(JSON.parse(t));
            if (!b || !b.length) throw new Error("lege reeks");
            rapport.koersBronnen.yahoo++;
            return b;
          })
          .catch(function () {
            return tekst(STOOQ_BASE + sym.toLowerCase() + ".us&i=d").then(function (csv) {
              var b = parseerStooqCsv(csv);
              if (!b || !b.length) throw new Error("lege reeks");
              rapport.koersBronnen.stooq++;
              return b;
            });
          });
        return bars.then(function (b) {
          var sig = stooqSignalen(b);
          if (sig) { prijssignalen[sym] = sig; rapport.stooqOk++; }
          else rapport.stooqMislukt.push(sym);
        }).catch(function (e) {
          rapport.stooqMislukt.push(sym + " (" + (e && e.message ? e.message.slice(0, 50) : "fout") + ")");
        }).then(function () { return slaap(250 * vertraging); });
      });
    });
    return koersTaken.then(function () { return [txt, prijssignalen]; });
  }).then(function (uit) {
    var txt = uit[0], prijssignalen = uit[1];
    var tickers = JSON.parse(txt);
    var ciks = {};
    Object.keys(tickers).forEach(function (i) {
      var t = tickers[i];
      ciks[String(t.ticker).toUpperCase()] = String(t.cik_str).padStart(10, "0");
    });
    var fundamentals = {};
    var sequentieel = Promise.resolve();
    uni.VS.forEach(function (sym) {
      var cik = ciks[sym];
      if (!cik) { rapport.edgarMislukt.push(sym + " (geen CIK)"); return; }
      sequentieel = sequentieel.then(function () {
        return tekst(SEC_FACTS + cik + ".json").then(function (json) {
          var jaren = edgarJaren(JSON.parse(json));
          if (jaren.length === 2) {
            fundamentals[sym] = { cik: +cik, jaren: jaren };
            rapport.edgarOk++;
          } else {
            rapport.edgarMislukt.push(sym + " (onvoldoende jaarcijfers)");
          }
        }).catch(function (e) {
          rapport.edgarMislukt.push(sym + " (" + (e && e.message ? e.message.slice(0, 60) : "fout") + ")");
        }).then(function () {
          return slaap(150 * vertraging);
        });
      });
    });
    return sequentieel.then(function () { return [fundamentals, prijssignalen]; });
  }).then(function (uit) {
    var fundamentals = uit[0], prijssignalen = uit[1];
    if (rapport.edgarOk === 0) throw new Error("EDGAR leverde niets - archief niet geschreven (last-good)");
    if (!rapport.fdBestanden.length) throw new Error("FinanceDatabase onbereikbaar - archief niet geschreven (last-good)");
    if (rapport.stooqOk === 0) throw new Error("Yahoo \u00e9n Stooq leverden geen enkele koersreeks - archief niet geschreven (last-good)");
    var equities = {};
    uni.VS.forEach(function (sym) {
      var it = fdIndex[sym];
      if (it) equities[sym] = { naam: it.naam, sector: it.sector, land: it.land, isin: it.isin };
    });
    uni.ISIN.forEach(function (isin) {
      var it = fdIndex[isin];
      if (it) {
        var rec = { naam: it.naam, sector: it.sector, land: it.land, isin: isin };
        equities[isin] = rec;
        if (it.ticker) equities[it.ticker.toUpperCase()] = rec;
      }
    });
    var archief = {
      gegenereerd: new Date().toISOString().slice(0, 10),
      bronnen: ["SEC EDGAR companyfacts (publiek domein)", "FinanceDatabase (MIT)", "Yahoo Finance dagelijkse koersen (keyless, terugval Stooq)"],
      rapport: rapport,
      equities: equities,
      fundamentals: fundamentals,
      prijssignalen: prijssignalen
    };
    var uit = JSON.stringify(archief);
    if (!opties.geenSchrijf) {
      var doelpad = path.join(__dirname, "..", "data");
      if (!fs.existsSync(doelpad)) fs.mkdirSync(doelpad);
      fs.writeFileSync(path.join(doelpad, "sleutelloos-archief.json"), uit);
    }
    return archief;
  });
}

// ---- zelftest op fixtures (draait mee in check-all.sh) ----
function zelftest() {
  var checks = 0;
  function ok(naam, voorwaarde) {
    checks++;
    if (!voorwaarde) { console.error("FAALT: " + naam); process.exit(1); }
    console.log("  OK   " + naam);
  }
  var fdCsv = 'symbol;name;summary;currency;sector;industry_group;industry;exchange;mic;market;country;isin\n' +
    'AAPL;"Apple Inc.";"techbedrijf";USD;Technology;Tech;Electronics;NASDAQ;XNGS;US;US;US0378331005\n' +
    'ASML.AS;"ASML Holding NV";"litho";EUR;Technology;Semi;Equipment;Euronext;XAMS;NL;NL;NL0010273215';
  var facts = { facts: { "us-gaap": {
    Revenues: { units: { USD: [
      { start: "2023-01-01", end: "2023-12-31", val: 1000, form: "10-K", fy: 2023 },
      { start: "2022-01-01", end: "2022-12-31", val: 900, form: "10-K", fy: 2022 },
      { start: "2023-04-01", end: "2023-06-30", val: 300, form: "10-Q", fy: 2023 }
    ] } },
    Assets: { units: { USD: [
      { start: "2023-01-01", end: "2023-12-31", val: 5000, form: "10-K", fy: 2023 },
      { start: "2022-01-01", end: "2022-12-31", val: 4500, form: "10-K", fy: 2022 }
    ] } },
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { start: "2023-01-01", end: "2023-12-31", val: 700, form: "10-K", fy: 2023 },
      { start: "2022-01-01", end: "2022-12-31", val: 600, form: "10-K", fy: 2022 }
    ] } },
    "OnbekendeTag": { units: { EUR: [{ val: 1 }] } }
  } } };
  var stooqCsv = (function () {
    var regels = ["Date,Open,High,Low,Close,Volume"];
    for (var i = 400; i >= 0; i--) {
      var d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      var slot = 100 + (400 - i) * 0.5;
      regels.push(d + "," + (slot - 1).toFixed(2) + "," + (slot + 1).toFixed(2) + "," + (slot - 2).toFixed(2) + "," + slot.toFixed(2) + ",1000");
    }
    return regels.join("\n");
  })();
  var yahooJson = (function () {
    var ts = [], o = [], h = [], l = [], c = [], v = [];
    for (var j = 400; j >= 0; j--) {
      ts.push(Math.floor((Date.now() - j * 86400000) / 1000));
      var slot = 100 + (400 - j) * 0.5;
      o.push(slot - 1); h.push(slot + 1); l.push(slot - 2); c.push(slot); v.push(1000);
    }
    return JSON.stringify({ chart: { result: [{ timestamp: ts, indicators: { quote: [{ open: o, high: h, low: l, close: c, volume: v }] } }] } });
  })();
  function nepFetch(url) {
    if (String(url).indexOf("finance.yahoo.com") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(yahooJson); } });
    }
    if (String(url).indexOf("company_tickers.json") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(JSON.stringify({ "0": { cik_str: 320193, ticker: "AAPL" } })); } });
    }
    if (String(url).indexOf("companyfacts") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(JSON.stringify(facts)); } });
    }
    if (String(url).indexOf("stooq.com") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(stooqCsv); } });
    }
    return Promise.resolve({ ok: true, text: function () { return Promise.resolve(fdCsv); } });
  }
  var uni = leesUniversa(fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8"));
  ok("universum-extractie vindt VS-tickers", uni.VS.indexOf("AAPL") > -1 && uni.VS.length > 50);
  ok("universum-extractie vindt het EU-universum (ISIN's en EU-tickers)",
    uni.ISIN.indexOf("NL0010273215") > -1 && uni.ISIN.indexOf("AAPL") < 0 && uni.ISIN.length > 50);
  ok("CSV-parser met quotes en puntkomma", parseCsv('a;"b""c";d')[1] === 'b"c');
  var fdCsvKomma = 'symbol,name,summary,currency,sector,industry_group,industry,exchange,mic,market,country,isin\n' +
    'AAPL,"Apple Inc., Cupertino","techbedrijf",USD,Technology,Tech,Electronics,NASDAQ,XNGS,US,US,US0378331005';
  var idxKomma = fdIndexVanCsv(fdCsvKomma);
  ok("FD-index op komma-CSV (echt FinanceDatabase-formaat): naam met komma intact",
    idxKomma.AAPL.naam === "Apple Inc., Cupertino" && idxKomma.US0378331005.naam === "Apple Inc., Cupertino");
  var idx = fdIndexVanCsv(fdCsv);
  ok("FD-index op ticker en ISIN", idx.AAPL.naam === "Apple Inc." && idx.NL0010273215.naam.indexOf("ASML") > -1);
  var jaren = edgarJaren(facts);
  ok("EDGAR-jaarselectie: twee 10-K-jaren, kwartaal weggefilterd", jaren.length === 2 && jaren[0].revenue === 1000 && jaren[1].revenue === 900);
  ok("EDGAR-kandidaat-tags: cashflow-post gevonden", jaren[0].ocf === 700);
  var sbars = parseerStooqCsv(stooqCsv);
  ok("Stooq-parser: 401 geldige bars met datum en slotkoers", sbars.length === 401 && sbars[0][0].length === 10);
  var ybars = parseerYahooChart(JSON.parse(yahooJson));
  ok("Yahoo-parser: 401 bars met datum, OHLC en volume", ybars != null && ybars.length === 401 && ybars[0][4] === 100 && ybars[400][4] === 300 && ybars[0][5] === 1000);
  ok("Yahoo-parser: onvolledige of lege respons = null", parseerYahooChart({}) === null && parseerYahooChart(null) === null);
  var ssig = stooqSignalen(sbars);
  ok("Stooq-signalen: 12-1 momentum over de eigen reeks (basis op dag 335-terug)",
    ssig != null && ssig.mom121 > 20 && ssig.bars.length === 40, JSON.stringify(ssig && ssig.mom121));
  return hoofd(nepFetch, { geenSchrijf: true, vertraging: 0, htmlPad: path.join(__dirname, "..", "index.html") }).then(function (a) {
    ok("archief heeft equities voor VS en ISIN-universum", a.equities.AAPL && a.equities.NL0010273215);
    ok("archief heeft twee EDGAR-jaren voor AAPL", a.fundamentals.AAPL.jaren.length === 2 && a.fundamentals.AAPL.jaren[1].assets === 4500);
    ok("archief bevat geen EU-fundamentals (EDGAR is VS)", !a.fundamentals.NL0010273215);
    ok("archief heeft Stooq-koersbars en 12-1 momentum voor het VS-universum",
      a.prijssignalen.AAPL && a.prijssignalen.AAPL.bars.length === 40 && a.prijssignalen.AAPL.mom121 > 20);
    console.log("\nZelftest maal-archief: " + checks + " controles geslaagd");
  });
}

if (process.argv.indexOf("--zelftest") > -1) {
  zelftest().catch(function (e) { console.error("Zelftest maal-archief mislukt: " + (e && e.stack || e)); process.exit(2); });
} else {
  hoofd(fetch).then(function (a) {
    console.log("Archief gebakken: " + Object.keys(a.equities).length + " equities, " +
      a.rapport.edgarOk + " EDGAR-fundamenten (" + a.rapport.edgarMislukt.length + " gemist)");
  }).catch(function (e) {
    console.error("Archief NIET geschreven: " + (e && e.message || e));
    process.exit(1);
  });
}
