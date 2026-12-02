#!/usr/bin/env node
// Bereikbaarheidscontrole: elke top-level functie in de inline scriptblokken moet ergens
// aangeroepen of gerefereerd worden - in index.html of in de scripts (tests, bakscript).
//
// Aanleiding: twee stille storingen die maanden onopgemerkt bleven.
//  1. archiefLaden() bestond om het bewaarde archief bij het opstarten te laden, maar
//     werd nergens aangeroepen - de "laatst opgehaalde data" verscheen dus nooit na een
//     herlaad (gerapporteerd door de eigenaar, 2026-12).
//  2. De demo-hooks wezen naar DOM-id's die allang niet meer bestonden; de structuurcheck
//     waarschuwde er al drie keer voor bij elke run, maar waarschuwingen lezen niemand.
//
// De telling is bewust ruim: een naam telt zodra hij buiten de definitie voorkomt - ook
// als string (onclick="foo()", window.foo=foo, ctx.foo in de testscripts). Een functie
// die nergens opduikt is per definitie onbereikbaar, en dat wil je weten bij de commit,
// niet maanden later via een bugmelding.
//
// Bekende uitzonderingen: ALLOWLIJST hieronder, altijd met reden.
// Gebruik: node scripts/check-dode-code.js [html-bestand]
"use strict";

var fs = require("fs");
var path = require("path");

var ALLOWLIJST = {
  "compounderDetail": "begeleidende tooltip-tekst bij compounderScore, de kandidaat-factor die bewust in de code blijft voor het geval de accuratessemeting het verband terugbrengt",
  "etfCompounderDetail": "idem, de ETF-variant van het compounder-profiel"
};

var htmlPad = process.argv[2] || path.join(__dirname, "..", "index.html");
var html = fs.readFileSync(htmlPad, "utf8");

// top-level `function naam(` in de inline scriptblokken (ingesprongen = lokaal, telt niet)
var re = /<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi;
var functies = [];
var gezien = {};
var m;
while ((m = re.exec(html)) !== null) {
  m[1].split("\n").forEach(function (regel) {
    var t = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(regel.trim());
    if (t && !gezien[t[1]]) { gezien[t[1]] = true; functies.push(t[1]); }
  });
}

// referentie-bronnen: de app zelf + alle scripts in dezelfde map (tests, bakscript)
var bronnen = [html];
fs.readdirSync(__dirname).forEach(function (f) {
  // dit script zelf uitsluiten: zijn commentaar noemt juist de functienamen die het
  // vangt (archiefLaden enz.), en dat zou zijn eigen detector kunnen verblinden
  if (/\.js$/.test(f) && f !== "check-dode-code.js") bronnen.push(fs.readFileSync(path.join(__dirname, f), "utf8"));
});
var al = bronnen.join("\n");

// tel voorkomens op karaktergrenzen (geen regex: $ is geen woordteken en \b matcht
// daar niet op) - een voorkomen telt als de buren geen woordtekens zijn
function telNaam(s, naam) {
  var n = 0, idx = 0;
  while ((idx = s.indexOf(naam, idx)) > -1) {
    var voor = idx === 0 ? "" : s.charAt(idx - 1);
    var na = s.charAt(idx + naam.length);
    if (!/[\w$]/.test(voor) && !/[\w$]/.test(na)) n++;
    idx += naam.length;
  }
  return n;
}

var dood = [], toegestaan = [];
functies.forEach(function (naam) {
  if (Object.prototype.hasOwnProperty.call(ALLOWLIJST, naam)) { toegestaan.push(naam); return; }
  var n = telNaam(al, naam);
  if (n < 2) dood.push(naam + " (" + n + " voorkomen: alleen de definitie)");
});

console.log("Bereikbaarheidscontrole: " + functies.length + " top-level functies gecontroleerd in " + path.basename(htmlPad) + ".");
if (toegestaan.length) console.log("  toegestaan volgens allowlijst: " + toegestaan.join(", "));
if (dood.length) {
  console.log("NIET-BEREIKBAAR (geen enkele aanroeper of verwijzing):");
  dood.forEach(function (d) { console.log("  \u2717 " + d); });
  console.log("");
  console.log("Bereikbaarheidscontrole MISLUKT \u2014 elke functie zonder aanroeper is verdachte dode code.");
  console.log("Voeg er \u00e9\u00e9n van deze toe: een aanroeper, een verwijdering, of een regel in de ALLOWLIJST van scripts/check-dode-code.js met reden.");
  process.exit(1);
}
console.log("OK \u2014 elke top-level functie heeft minstens \u00e9\u00e9n aanroeper of verwijzing.");
