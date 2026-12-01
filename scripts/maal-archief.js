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

var UA = "Conrard444-screener-archief (github.com/Conrard444/screener)";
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
function parseCsv(regel) {
  var uit = [], veld = "", inQuotes = false;
  for (var i = 0; i < regel.length; i++) {
    var c = regel[i];
    if (inQuotes) {
      if (c === '"' && regel[i + 1] === '"') { veld += '"'; i++; }
      else if (c === '"') { inQuotes = false; }
      else { veld += c; }
    } else if (c === '"') { inQuotes = true; }
    else if (c === ";") { uit.push(veld); veld = ""; }
    else { veld += c; }
  }
  uit.push(veld);
  return uit;
}

function fdIndexVanCsv(csv) {
  var regels = csv.split("\n").filter(function (r) { return r.trim().length; });
  if (!regels.length) return null;
  var kop = parseCsv(regels[0]);
  var kol = {};
  ["symbol", "name", "sector", "country", "isin"].forEach(function (k) {
    kol[k] = kop.indexOf(k);
  });
  var index = {};
  for (var i = 1; i < regels.length; i++) {
    var r = parseCsv(regels[i]);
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
          return slaap(150);
        });
      });
    });
    return sequentieel.then(function () { return fundamentals; });
  }).then(function (fundamentals) {
    if (rapport.edgarOk === 0) throw new Error("EDGAR leverde niets - archief niet geschreven (last-good)");
    if (!rapport.fdBestanden.length) throw new Error("FinanceDatabase onbereikbaar - archief niet geschreven (last-good)");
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
      bronnen: ["SEC EDGAR companyfacts (publiek domein)", "FinanceDatabase (MIT)"],
      rapport: rapport,
      equities: equities,
      fundamentals: fundamentals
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
  function nepFetch(url) {
    if (String(url).indexOf("company_tickers.json") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(JSON.stringify({ "0": { cik_str: 320193, ticker: "AAPL" } })); } });
    }
    if (String(url).indexOf("companyfacts") > -1) {
      return Promise.resolve({ ok: true, text: function () { return Promise.resolve(JSON.stringify(facts)); } });
    }
    return Promise.resolve({ ok: true, text: function () { return Promise.resolve(fdCsv); } });
  }
  var uni = leesUniversa(fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8"));
  ok("universum-extractie vindt VS-tickers", uni.VS.indexOf("AAPL") > -1 && uni.VS.length > 50);
  ok("universum-extractie vindt het EU-universum (ISIN's en EU-tickers)",
    uni.ISIN.indexOf("NL0010273215") > -1 && uni.ISIN.indexOf("AAPL") < 0 && uni.ISIN.length > 50);
  ok("CSV-parser met quotes en puntkomma", parseCsv('a;"b""c";d')[1] === 'b"c');
  var idx = fdIndexVanCsv(fdCsv);
  ok("FD-index op ticker en ISIN", idx.AAPL.naam === "Apple Inc." && idx.NL0010273215.naam.indexOf("ASML") > -1);
  var jaren = edgarJaren(facts);
  ok("EDGAR-jaarselectie: twee 10-K-jaren, kwartaal weggefilterd", jaren.length === 2 && jaren[0].revenue === 1000 && jaren[1].revenue === 900);
  ok("EDGAR-kandidaat-tags: cashflow-post gevonden", jaren[0].ocf === 700);
  return hoofd(nepFetch, { geenSchrijf: true, htmlPad: path.join(__dirname, "..", "index.html") }).then(function (a) {
    ok("archief heeft equities voor VS en ISIN-universum", a.equities.AAPL && a.equities.NL0010273215);
    ok("archief heeft twee EDGAR-jaren voor AAPL", a.fundamentals.AAPL.jaren.length === 2 && a.fundamentals.AAPL.jaren[1].assets === 4500);
    ok("archief bevat geen EU-fundamentals (EDGAR is VS)", !a.fundamentals.NL0010273215);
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
